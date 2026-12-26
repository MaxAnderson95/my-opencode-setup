/**
 * overage-guard — pauses a session family before a subscription provider bills
 * beyond the plan, or as soon as it does, and asks the user whether to wait,
 * allow it, or stop.
 *
 * Detection is per provider (lib/adapters.ts); what is known about each account
 * is shared (lib/usage.ts), and so is the pause/question state machine
 * (lib/guard.ts); lib/host.ts connects it to one OpenCode server. This file is
 * wiring only.
 */
import { appendFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Plugin } from "@opencode/plugin"
import { adapters, type Adapter } from "./lib/adapters.ts"
import { OverageGuard, type Account, type Ticket } from "./lib/guard.ts"
import { createHost, serverConnectionFromProcess } from "./lib/host.ts"
import { UsageLedger } from "./lib/usage.ts"

const LOG = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "opencode/overage-guard.log")

const log = (line: string) => {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} pid=${process.pid} ${line}\n`)
  } catch {}
}

// OpenCode runs setup once per open directory, and all of them spend from the same accounts.
const ledger = new UsageLedger()

type Context = Parameters<Plugin.Plugin["setup"]>[0]
type Connection = Awaited<ReturnType<Context["integration"]["connection"]["active"]>>

// The session-account plugin can pin a thread to another saved account. It is optional.
const SessionAccount = {
  id: "session-account",
  methods: { connection: { input: { type: "object" }, output: {} } },
  events: {},
} as const

async function connectionFor(ctx: Context, provider: string, sessionID: string): Promise<Connection> {
  const pinned = await ctx
    .rpc(SessionAccount)
    .connection({ sessionID, integrationID: provider })
    .catch(() => null)
  return (pinned as Connection | null) ?? ctx.integration.connection.active(provider)
}

/** Subscription OAuth connections are guarded; API keys and environment credentials are exempt. */
async function account(ctx: Context, adapter: Adapter, sessionID: string): Promise<Account | undefined> {
  const provider = adapter.providerID
  try {
    const connection = await connectionFor(ctx, provider, sessionID)
    if (!connection) return undefined
    const id = connection.type === "credential" ? connection.id : connection.name
    const credential = await ctx.integration.connection.resolve(connection)
    if (!credential) return undefined
    if (credential.type !== "oauth") return { provider, id, exempt: true }
    if (!adapter.usage) return { provider, id }
    const read = adapter.usage
    return {
      provider,
      id,
      usage: () =>
        read(credential.access).catch((error) => {
          log(`usage read failed for ${id}: ${error instanceof Error ? error.message : String(error)}`)
          throw error
        }),
    }
  } catch (error) {
    log(`account lookup failed for ${provider}: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

export default Plugin.define({
  id: "overage-guard",
  setup: async (ctx) => {
    const byProvider = new Map(adapters.map((adapter) => [adapter.providerID, adapter]))
    const guard = new OverageGuard(
      createHost((sessionID) => ctx.session.get({ sessionID }), adapters, log, {
        server: serverConnectionFromProcess(),
      }),
      undefined,
      undefined,
      undefined,
      ledger,
    )
    // Other plugins may replace the Request object between the two hooks, so
    // tickets are matched to responses per session and provider, in request
    // order. A mismatch between concurrent requests of one session is harmless:
    // they share root, epoch, and account.
    const inflight = new Map<string, Ticket[]>()
    const key = (evt: { sessionID: string; model: { providerID: string } }) =>
      `${evt.sessionID}/${evt.model.providerID}`

    const registrations = [
      await ctx.session.hook("http.request", async (evt) => {
        const adapter = byProvider.get(evt.model.providerID)
        const ticket = await guard.before(
          evt.sessionID,
          adapter ? () => account(ctx, adapter, evt.sessionID) : undefined,
          evt.request.signal,
          evt.model.id,
        )
        if (!ticket.account) return
        const queue = inflight.get(key(evt)) ?? []
        queue.push(ticket)
        inflight.set(key(evt), queue)
      }),
      await ctx.session.hook("http.response", async (evt) => {
        const adapter = byProvider.get(evt.model.providerID)
        const ticket = inflight.get(key(evt))?.shift()
        if (!adapter || !ticket) return
        await guard.observe(ticket, adapter.read(evt.response, evt.model.id))
      }),
    ]

    const abort = new AbortController()
    void (async () => {
      while (!abort.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ signal: abort.signal })) {
            try {
              await guard.event(event)
            } catch (error) {
              log(`event handling failed: ${error instanceof Error ? error.message : String(error)}`)
            }
          }
        } catch (error) {
          log(`event stream ended: ${error instanceof Error ? error.message : String(error)}`)
        }
        if (abort.signal.aborted) break
        await delay(1000, undefined, { signal: abort.signal }).catch(() => {})
        try {
          await guard.event({ type: "server.connected", data: {} })
        } catch (error) {
          log(`reconcile failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    })()

    return async () => {
      abort.abort()
      await guard.close()
      for (const registration of registrations) {
        try {
          await registration.dispose()
        } catch {
          // Host may already have torn the registration down.
        }
      }
    }
  },
})
