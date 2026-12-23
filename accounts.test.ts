import { describe, expect, test } from "bun:test"
import { createAccounts, Refused, type Context } from "./accounts.ts"
import { refusal } from "./index.ts"
import { choices } from "./tui.tsx"

interface FakeSession {
  id: string
  parentID?: string
  metadata?: Record<string, unknown>
}

const work = { type: "credential", id: "cred_work", label: "Work", method: "oauth" } as const
const home = { type: "credential", id: "cred_home", label: "Personal", method: "oauth" } as const
const api = { type: "credential", id: "cred_api", label: "API", method: "key" } as const

function harness(options: { broken?: string; id?: string } = {}) {
  const sessions = new Map<string, FakeSession>([
    ["root", { id: "root", metadata: { other: 1 } }],
    ["child", { id: "child", parentID: "root", metadata: { sessionAccount: { anthropic: "cred_stale" } } }],
  ])
  const integration = {
    id: options.id ?? "anthropic",
    name: "Anthropic",
    connections: [work, home, api] as (typeof work | typeof home | typeof api)[],
  }
  const notices: { sessionID: string; description?: string }[] = []
  const ctx = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => sessions.get(sessionID),
      update: async ({ sessionID, metadata }: { sessionID: string; metadata: Record<string, unknown> }) => {
        sessions.set(sessionID, { ...sessions.get(sessionID)!, metadata })
      },
      synthetic: async (notice: { sessionID: string; description?: string }) => void notices.push(notice),
    },
    integration: {
      get: async () => ({ data: integration }),
      list: async () => ({ data: [integration] }),
      connection: {
        resolve: async ({ id }: { id: string }) => {
          if (id === options.broken) throw new Error("refresh failed")
          return { type: "oauth", access: `token-${id}` }
        },
      },
    },
  } as unknown as Context
  return { accounts: createAccounts(ctx), sessions, integration, notices }
}

describe("accounts", () => {
  test("pins the whole thread from a subagent and keeps other metadata", async () => {
    const { accounts, sessions } = harness()
    await accounts.set("child", "anthropic", "cred_home")
    expect(sessions.get("root")?.metadata).toEqual({ other: 1, sessionAccount: { anthropic: "cred_home" } })
    expect((await accounts.pinned("child", "anthropic"))?.connection.label).toBe("Personal")
    expect((await accounts.pinned("root", "anthropic"))?.connection.label).toBe("Personal")

    await accounts.set("root", "anthropic", null)
    expect(await accounts.pinned("child", "anthropic")).toBeUndefined()
  })

  test("refuses an account that signs in differently from the default", async () => {
    const { accounts } = harness({ id: "openai" })
    await expect(accounts.set("root", "openai", "cred_api")).rejects.toBeInstanceOf(Refused)
  })

  test("mixes subscriptions and API keys on Anthropic, whichever is the default", async () => {
    const { accounts, integration, notices } = harness()
    await accounts.set("root", "anthropic", "cred_api")
    expect((await accounts.pinned("root", "anthropic"))?.connection.label).toBe("API")
    integration.connections = [api, work, home]
    await accounts.set("root", "anthropic", "cred_home")
    expect((await accounts.pinned("root", "anthropic"))?.connection.label).toBe("Personal")
    expect(notices).toHaveLength(0)
  })

  test("falls back with one notice on the root when the account is removed", async () => {
    const { accounts, integration, notices } = harness()
    await accounts.set("root", "anthropic", "cred_home")
    integration.connections = [work, api]
    const results = await Promise.all([accounts.pinned("child", "anthropic"), accounts.pinned("root", "anthropic")])
    expect(results).toEqual([undefined, undefined])
    expect(notices.map((item) => [item.sessionID, item.description])).toEqual([
      ["root", 'The Anthropic account this thread was using was removed. This thread now uses the default account, "Work".'],
    ])
  })

  test("falls back when the account can't sign in", async () => {
    const { accounts, notices } = harness({ broken: "cred_home" })
    await accounts.set("root", "anthropic", "cred_home")
    expect(await accounts.pinned("root", "anthropic")).toBeUndefined()
    expect(notices).toHaveLength(1)
  })

  test("falls back when the default changes to a different kind of login", async () => {
    const { accounts, integration, notices } = harness({ id: "openai" })
    await accounts.set("root", "openai", "cred_home")
    integration.connections = [api, work, home]
    expect(await accounts.pinned("root", "openai")).toBeUndefined()
    expect(notices).toHaveLength(1)
  })

  test("has nothing to fall back to when the pinned account is the default", async () => {
    const { accounts, notices } = harness()
    await accounts.set("root", "anthropic", "cred_work")
    expect(await accounts.fallBack("root", "anthropic", work, "is out of usage")).toBe(false)
    expect((await accounts.pinned("root", "anthropic"))?.connection.label).toBe("Work")
    expect(notices).toHaveLength(0)
  })
})

test("refusal separates a used-up plan from a short rate limit and other failures", () => {
  expect(refusal({ type: "provider.rate-limit", retryAfterMs: 9_305_000 })).toBe("is out of usage")
  expect(refusal({ type: "provider.rate-limit", retryAfterMs: 20_000 })).toBeUndefined()
  expect(refusal({ type: "provider.quota" })).toBe("is out of usage")
  expect(refusal({ type: "provider.auth" })).toBe("was refused by the provider")
  expect(refusal({ type: "provider.invalid-request", message: "Your credit balance is too low to access the Anthropic API." })).toBe(
    "is out of credit",
  )
  expect(refusal({ type: "provider.internal" })).toBeUndefined()
})

test("choices lists providers with several accounts, marks the thread's and leaves out unusable ones", () => {
  const rows = choices(
    [
      { id: "xai", name: "xAI", connections: [home] },
      { id: "openai", name: "OpenAI", connections: [work, home, api] },
      { id: "anthropic", name: "Anthropic", connections: [work, home, api] },
    ],
    { anthropic: "cred_home" },
    "anthropic",
  )
  expect(rows.map((row) => [row.category, row.title, row.footer])).toEqual([
    ["Anthropic", "Follow default", undefined],
    ["Anthropic", "Work", undefined],
    ["Anthropic", "Personal", "this thread"],
    ["Anthropic", "API", undefined],
    ["OpenAI", "Follow default", "this thread"],
    ["OpenAI", "Work", undefined],
    ["OpenAI", "Personal", undefined],
  ])
})
