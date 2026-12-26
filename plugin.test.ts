import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The plugin picks its log path while loading and its state path during setup, so point both away from the real ones.
const directory = mkdtempSync(join(tmpdir(), "overage-plugin-"))
const { XDG_STATE_HOME, XDG_DATA_HOME } = process.env
Object.assign(process.env, { XDG_STATE_HOME: directory, XDG_DATA_HOME: directory })
const { default: plugin } = await import("./overage-guard.ts")
const originalFetch = globalThis.fetch

afterAll(() => {
  globalThis.fetch = originalFetch
  for (const [name, value] of Object.entries({ XDG_STATE_HOME, XDG_DATA_HOME }))
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  rmSync(directory, { recursive: true, force: true })
})

test("a full account holds a thread before its first request, and an API key never waits or reads usage", async () => {
  type Hook = (evt: Record<string, unknown>) => Promise<void>
  const hooks = new Map<string, Hook>()
  const credentials: Record<string, object> = {
    work: { type: "oauth", access: "work-token" },
    credits: { type: "key", key: "api-key" },
  }
  let pinned = "credits"
  const tokens: (string | null)[] = []
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    tokens.push(new Headers(init?.headers).get("authorization"))
    return Response.json({
      five_hour: { utilization: 100, resets_at: new Date(Date.now() + 3_600_000).toISOString() },
      seven_day: { utilization: 5, resets_at: null },
      spend: { enabled: true },
    })
  }) as typeof fetch

  const dispose = await plugin.setup({
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
      hook: async (name: string, hook: Hook) => {
        hooks.set(name, hook)
        return { dispose: async () => {} }
      },
    },
    rpc: () => ({ connection: async () => ({ type: "credential", id: pinned }) }),
    integration: { connection: { resolve: async ({ id }: { id: string }) => credentials[id] } },
    event: {
      subscribe: async function* ({ signal }: { signal: AbortSignal }) {
        await new Promise((resolve) => signal.addEventListener("abort", resolve))
      },
    },
  } as never)

  const send = () =>
    hooks.get("http.request")!({
      sessionID: "thread",
      model: { providerID: "anthropic", id: "claude-opus-5-6" },
      request: new Request("https://api.test"),
    })

  await send()
  expect(tokens).toEqual([])

  pinned = "work"
  let sent = false
  const held = send().then(
    () => (sent = true),
    () => {},
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(sent).toBe(false)
  expect(tokens).toEqual(["Bearer work-token"])

  await dispose?.()
  await held
  expect(sent).toBe(false)
  for (const file of ["opencode/overage-guard.json", "opencode/overage-guard.log"])
    expect(readFileSync(join(directory, file), "utf8")).not.toContain("work-token")
})
