import { expect, test } from "bun:test"
import plugin from "./index.ts"

type Hook = (evt: Record<string, unknown>) => Promise<void>

test("requests refused together all retry on the default account, with one notice", async () => {
  const hooks = new Map<string, Hook>()
  const sessions: Record<string, { id: string; parentID?: string; metadata?: object }> = {
    root: { id: "root", metadata: { sessionAccount: { acme: "home" } } },
    one: { id: "one", parentID: "root" },
    two: { id: "two", parentID: "root" },
  }
  const connections = ["work", "home"].map((id) => ({ type: "credential", id, label: id, method: "key" }))
  let notices = 0
  await plugin.setup({
    session: {
      get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID],
      update: async ({ sessionID, metadata }: { sessionID: string; metadata: object }) => {
        sessions[sessionID] = { ...sessions[sessionID], metadata }
      },
      synthetic: async () => void notices++,
      hook: async (name: string, hook: Hook) => void hooks.set(name, hook),
    },
    integration: {
      get: async () => ({ data: { id: "acme", name: "Acme", connections } }),
      connection: {
        active: async () => connections[0],
        resolve: async ({ id }: { id: string }) => ({ type: "key", key: `key-${id}` }),
      },
    },
    provider: { get: async () => ({ data: { id: "acme-models", integrationID: "acme" } }) },
    rpc: { register: async () => {} },
    tool: { transform: async () => {} },
  } as never)

  const send = async (sessionID: string) => {
    const request = new Request("https://api.test", { headers: { "x-api-key": "key-work" } })
    const evt = { sessionID, kind: "primary", model: { providerID: "acme-models" }, request }
    await hooks.get("http.request")!(evt)
    expect(evt.request).toBe(request)
    return request.headers.get("x-api-key")
  }
  const refuse = async (sessionID: string) => {
    const evt = { sessionID, error: { type: "provider.quota" }, decision: { retry: false } }
    await hooks.get("retry")!(evt)
    return evt.decision
  }

  expect(await Promise.all([send("one"), send("two")])).toEqual(["key-home", "key-home"])
  expect(await refuse("one")).toEqual({ retry: true, delay: 0 } as never)
  expect(await refuse("two")).toEqual({ retry: true, delay: 0 } as never)
  expect(notices).toBe(1)

  // The default account running out is an ordinary failure.
  expect(await send("one")).toBe("key-work")
  expect(await refuse("one")).toEqual({ retry: false })
})
