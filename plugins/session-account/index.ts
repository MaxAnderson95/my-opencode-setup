/**
 * session-account: runs one thread on a different saved account of the same provider, while every other thread
 * stays on the default account.
 *
 * OpenCode resolves credentials per provider with no session input, so this rewrites each outgoing request instead
 * (swap.ts). accounts.ts owns the pins; this file is wiring.
 */
import { Plugin } from "@opencode/plugin"
import { createAccounts, Refused } from "./accounts.ts"
import { SessionAccountRpc, type ConnectionInput, type CredentialConnection, type SetInput } from "./rpc.ts"
import { swapCredential, type Target } from "./swap.ts"

type Setup = Plugin.Plugin["setup"]
type RequestScope = { sessionID: string; model: { providerID: string }; kind: string }

// Host error types that mean the account itself was refused, as opposed to the request or the service.
const REFUSED = new Set([
  "provider.auth",
  "provider.quota",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
  "provider.free-limit",
  "provider.budget-limit",
  "provider.model-budget-limit",
  "provider.go-limit",
  "provider.go-access",
])
// Per-minute limits clear within a minute. A longer wait is a used-up plan window.
const LONGEST_RATE_LIMIT_MS = 60_000

// Anthropic reports an API key without credit as an ordinary invalid request.
const OUT_OF_CREDIT = /credit balance is too low/i

/** Why a failure means the account can't serve requests, or undefined when it is some other failure. */
export function refusal(error: { type: string; message?: string; retryAfterMs?: number }): string | undefined {
  if (error.type === "provider.auth") return "was refused by the provider"
  if (REFUSED.has(error.type)) return "is out of usage"
  if (error.message && OUT_OF_CREDIT.test(error.message)) return "is out of credit"
  if (error.type === "provider.rate-limit" && (error.retryAfterMs ?? 0) > LONGEST_RATE_LIMIT_MS)
    return "is out of usage"
}

function responseRefusal(response: Response): string | undefined {
  if (response.status === 401) return refusal({ type: "provider.auth" })
  if (response.status === 402) return refusal({ type: "provider.quota" })
  if (response.status !== 429) return undefined
  return refusal({
    type: "provider.rate-limit",
    retryAfterMs: Number(response.headers.get("retry-after") ?? 0) * 1000,
  })
}

const TOOL_DESCRIPTION = [
  "Switch this thread to another saved account of a provider, such as from a work to a personal Anthropic account.",
  "Other threads keep using the default account. The switch covers this thread's subagents, starts with the next model request and lasts until it is changed.",
  'Call it only when the user asks. Omit `account` to list the saved accounts; pass `"default"` to follow the default account again.',
].join(" ")

const setup: Setup = async (ctx) => {
  const accounts = createAccounts(ctx)

  // The pinned account each session last sent a request with. Requests that share a pin can fail together, and by the
  // time the second failure arrives the first one has already cleared the pin.
  const sentWith = new Map<string, { integrationID: string; connection: CredentialConnection }>()
  // Titles and side questions run alongside the agent loop; compaction runs within it.
  const isSideRequest = (kind: string) => kind === "title" || kind === "generate"
  const sentKey = (sessionID: string, kind: string) => (isSideRequest(kind) ? `${sessionID}/${kind}` : sessionID)

  /** The request rewritten for the thread's pinned account, or undefined when it should go out unchanged. */
  const authenticate = async (scope: RequestScope, target: Target) => {
    const key = sentKey(scope.sessionID, scope.kind)
    sentWith.delete(key)
    const { data: provider } = await ctx.provider.get({ providerID: scope.model.providerID })
    const integrationID = provider.integrationID ?? scope.model.providerID
    const pinned = await accounts.pinned(scope.sessionID, integrationID)
    if (!pinned) return undefined
    const active = await ctx.integration.connection.active(integrationID)
    const from = active && (await ctx.integration.connection.resolve(active))
    const swapped = swapCredential(target, from, pinned.credential)
    if (swapped) sentWith.set(key, { integrationID, connection: pinned.connection })
    else await accounts.fallBack(scope.sessionID, integrationID, pinned.connection, "can't be used for this request")
    return swapped
  }

  /** Whether a refused request should be sent again because its thread has moved off the account that refused it. */
  const movedOff = async (sessionID: string, key: string, reason: string) => {
    const sent = sentWith.get(key)
    return sent !== undefined && accounts.fallBack(sessionID, sent.integrationID, sent.connection, reason)
  }

  await ctx.session.hook("http.request", async (evt) => {
    const headers = Object.fromEntries(evt.request.headers)
    const swapped = await authenticate(evt, { url: evt.request.url, headers })
    if (!swapped) return
    // Edit in place when possible: other plugins and the host track the Request object by identity.
    for (const name of Object.keys(headers)) if (!(name in swapped.headers)) evt.request.headers.delete(name)
    for (const [name, value] of Object.entries(swapped.headers))
      if (headers[name] !== value) evt.request.headers.set(name, value)
    if (swapped.url !== evt.request.url) evt.request = new Request(swapped.url, evt.request)
  })

  await ctx.session.hook("experimental.ws.handshake", async (evt) => {
    const swapped = await authenticate(evt, evt)
    if (!swapped) return
    evt.url = swapped.url
    evt.headers = swapped.headers
  })

  // Failures of replies and compaction reach this hook already classified, over HTTP and WebSocket alike.
  await ctx.session.hook("retry", async (evt) => {
    const reason = refusal(evt.error)
    if (reason && (await movedOff(evt.sessionID, evt.sessionID, reason))) evt.decision = { retry: true, delay: 0 }
  })

  // Side requests never reach the retry hook. Marking the refusal retryable lets the host send them again.
  await ctx.session.hook("http.response", async (evt) => {
    if (!isSideRequest(evt.kind)) return
    const reason = responseRefusal(evt.response)
    if (!reason || !(await movedOff(evt.sessionID, sentKey(evt.sessionID, evt.kind), reason))) return
    const headers = new Headers(evt.response.headers)
    headers.delete("retry-after")
    headers.set("x-should-retry", "true")
    evt.response = new Response(evt.response.body, { status: evt.response.status, headers })
  })

  await ctx.rpc.register(SessionAccountRpc, {
    set: async (input, call) => {
      const { sessionID, integrationID, credentialID } = input as SetInput
      try {
        return await accounts.set(sessionID, integrationID, credentialID)
      } catch (error) {
        if (error instanceof Refused) return call.error("refused", error.message, {})
        throw error
      }
    },
    connection: async (input) => {
      const { sessionID, integrationID } = input as ConnectionInput
      return (await accounts.pinned(sessionID, integrationID))?.connection ?? null
    },
  })

  await ctx.tool.transform((tools) => {
    tools.add({
      name: "switch_account",
      description: TOOL_DESCRIPTION,
      input: {
        type: "object",
        properties: {
          account: { type: "string", description: 'Account label as saved, or "default".' },
          provider: {
            type: "string",
            description: "Provider ID or name, such as anthropic. Needed only when the label exists on several providers.",
          },
        },
        additionalProperties: false,
      },
      options: { pinned: true },
      async execute(input, call) {
        const { account, provider } = input as { account?: string; provider?: string }
        try {
          return { content: await switchAccount(call.sessionID, account, provider) }
        } catch (error) {
          // A thrown error from a Promise tool becomes a defect, so expected refusals return as content.
          if (error instanceof Refused) return { content: `Not switched. ${error.message}` }
          throw error
        }
      },
    })
  })

  async function switchAccount(sessionID: string, account?: string, provider?: string): Promise<string> {
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    const all = await accounts.list(sessionID)
    const listing = all
      .map(({ id, name, accounts, pinned }) => {
        const rows = accounts.map((item, index) => {
          const notes = [index === 0 && "default", item.id === pinned && "this thread"].filter(Boolean)
          return `- ${item.label}${notes.length ? ` (${notes.join(", ")})` : ""}`
        })
        return [`${name} (${id})${pinned ? "" : ", this thread follows the default"}:`, ...rows].join("\n")
      })
      .join("\n\n")
    if (!account) return listing || "No provider has more than one saved account."

    const scoped = provider ? all.filter((item) => same(item.id, provider) || same(item.name, provider)) : all
    if (same(account, "default")) {
      const targets = provider ? scoped : scoped.filter((item) => item.pinned)
      if (!targets.length) return "This thread already follows the default account."
      const results: string[] = []
      for (const item of targets) results.push(await accounts.set(sessionID, item.id, null))
      return results.join("\n")
    }
    const matches = scoped.flatMap((item) =>
      item.accounts.filter((entry) => same(entry.label, account)).map((entry) => ({ item, entry })),
    )
    if (matches.length !== 1)
      throw new Refused(
        `${matches.length ? "Several accounts match" : "No saved account matches"} "${account}". Saved accounts:\n\n${listing}`,
      )
    return accounts.set(sessionID, matches[0].item.id, matches[0].entry.id)
  }
}

export default Plugin.define({ id: "session-account", setup })
