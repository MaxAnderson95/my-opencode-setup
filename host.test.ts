import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, it } from "bun:test"
import { adapters } from "./lib/adapters.ts"
import { ALLOW, OverageGuard } from "./lib/guard.ts"
import { createHost, serverConnectionFromProcess } from "./lib/host.ts"

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function stateDir(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const noLog = () => {}

it("uses authenticated native forms without a tool call and persists the gate", async () => {
  const directory = await stateDir("overage-api-")
  const calls: { path: string; body: Record<string, unknown> }[] = []
  let form: Record<string, unknown> | undefined
  let state: Record<string, unknown> = { status: "pending" }
  const server = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, `Basic ${Buffer.from("opencode:test-password").toString("base64")}`)
    let text = ""
    for await (const chunk of request) text += chunk
    const body = text ? JSON.parse(text) : {}
    const path = request.url!
    calls.push({ path, body })
    response.setHeader("content-type", "application/json")
    if (path === "/api/session/root") response.end(JSON.stringify({ data: { id: "root" } }))
    else if (path === "/api/session/root/form") {
      form = body
      response.end(JSON.stringify({ data: { ...body, sessionID: "root" } }))
    } else if (form && path === `/api/session/root/form/${form.id}` && request.method === "GET")
      response.end(JSON.stringify({ data: { ...form, sessionID: "root", state } }))
    else if (form && path === `/api/session/root/form/${form.id}` && request.method === "DELETE") {
      state = { status: "cancelled" }
      response.writeHead(204).end()
    } else if (path.startsWith("/api/session?")) response.end(JSON.stringify({ data: [], cursor: {} }))
    else if (path.endsWith("/interrupt")) response.writeHead(204).end()
    else response.writeHead(404).end("{}")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  await writeFile(
    join(directory, "service.json"),
    JSON.stringify({ pid: process.pid, url: `http://127.0.0.1:${address.port}`, password: "test-password" }),
  )
  const host = createHost(async (id) => ({ id }), adapters, noLog, { directory })
  const guard = new OverageGuard(host)
  cleanups.push(() => guard.close())
  const codex = async () => ({ provider: "openai", id: "account" })
  const ticket = await guard.before("root", codex)
  await guard.observe(ticket, { using: true, reset: Date.now() + 1_000_000 })
  assert.deepEqual(form?.metadata, { kind: "question", source: "overage-guard", provider: "openai" })
  assert.equal(form?.title, "OpenAI credits")
  const fields = form?.fields as { options: { value: string; label: string }[] }[]
  assert.deepEqual(
    fields[0]!.options.map((option) => option.label),
    ["Resume after reset", "Allow credits", "Stop session and subagents"],
  )
  assert.equal("tool" in (form!.metadata as object), false)
  let proceeded = false
  const pending = guard.before("root", codex).then(() => {
    proceeded = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(proceeded, false)
  // A reply missed while disconnected is recovered by reading the form's state after reconnect.
  state = { status: "answered", answer: { decision: ALLOW } }
  await guard.event({ type: "server.connected", data: {} })
  await pending
  const disk = JSON.parse(await readFile(join(directory, "overage-guard.json"), "utf8"))
  assert.equal(disk.gates[0].provider, "openai")
  assert.equal(disk.gates[0].account, "account")
  assert.ok(disk.gates[0].allowedUntil > Date.now())
  assert.equal(
    calls.some((call) => call.path.includes("prompt")),
    false,
  )
  assert.equal(JSON.stringify(disk).includes("test-password"), false)
})

it("admits requests through the local session API when another process owns the service", async () => {
  const directory = await stateDir("overage-private-")
  await writeFile(join(directory, "service.json"), JSON.stringify({ pid: process.pid + 1, url: "http://127.0.0.1:1" }))
  const lookedUp: string[] = []
  const host = createHost(
    async (id) => {
      lookedUp.push(id)
      return id === "child" ? { id, parentID: "root" } : { id }
    },
    adapters,
    noLog,
    { directory },
  )
  const guard = new OverageGuard(host)
  cleanups.push(() => guard.close())
  assert.equal((await guard.before("child")).root, "root")
  assert.equal((await guard.before("root", async () => ({ provider: "anthropic", id: "account" }))).root, "root")
  assert.deepEqual(lookedUp, ["child", "root"])
  await assert.rejects(host.form("root", "question", "anthropic"), /own the managed service/)
})

it("fails closed on malformed persistent spending state", async () => {
  const directory = await stateDir("overage-state-")
  await writeFile(
    join(directory, "overage-guard.json"),
    JSON.stringify({ version: 1, gates: [{ root: "root", account: "account", allowedUntil: "forever" }] }),
  )
  await assert.rejects(
    createHost(async (id) => ({ id }), adapters, noLog, { directory }).load(),
    /Invalid overage guard state/,
  )
})

it("lets guard instances prune expired gates concurrently in one state directory", async () => {
  const directory = await stateDir("overage-concurrent-")
  const host = () => createHost(async (id) => ({ id }), adapters, noLog, { directory })
  const active = { root: "active", provider: "openai", account: "account" }
  await host().save([active, { ...active, root: "expired", reset: 1 }])

  const guards = Array.from({ length: 16 }, () => new OverageGuard(host()))
  const results = await Promise.allSettled(guards.map((guard) => guard.before("other")))
  await Promise.allSettled(guards.map((guard) => guard.close()))
  for (const result of results) {
    if (result.status === "rejected") throw result.reason
  }
  assert.deepEqual(await host().load(), [active])
})

it("derives the current foreground server connection from OpenCode's process arguments", () => {
  assert.deepEqual(
    serverConnectionFromProcess(["serve", "--hostname=127.0.0.1", "--port=54968"], {
      OPENCODE_SERVER_PASSWORD: "private-password",
    }),
    { url: "http://127.0.0.1:54968", password: "private-password" },
  )
  assert.deepEqual(
    serverConnectionFromProcess(["serve", "--port=54968"], {
      OPENCODE_PASSWORD: "current-password",
      OPENCODE_SERVER_PASSWORD: "legacy-password",
    }),
    { url: "http://127.0.0.1:54968", password: "current-password" },
  )
  assert.equal(serverConnectionFromProcess(["serve", "--service"], { OPENCODE_PASSWORD: "private-password" }), undefined)
})

it("uses an explicit foreground server instead of another process's managed service registration", async () => {
  const directory = await stateDir("overage-foreground-")
  await writeFile(join(directory, "service.json"), JSON.stringify({ pid: process.pid + 1, url: "http://127.0.0.1:1" }))
  let authorization: string | undefined
  let form = ""
  const server = createServer(async (request, response) => {
    authorization = request.headers.authorization
    form = ""
    for await (const chunk of request) form += chunk
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ data: {} }))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const host = createHost(async (id) => ({ id }), adapters, noLog, {
    directory,
    server: { url: `http://127.0.0.1:${address.port}`, password: "foreground-password" },
  })

  await host.form("root", "question", "anthropic")

  assert.equal(
    authorization,
    `Basic ${Buffer.from("opencode:foreground-password").toString("base64")}`,
  )
  assert.match(form, /is billing this session to extra usage/)

  // Nothing has been billed when the guard stops a request first, so the question must not say so.
  await host.form("root", "question", "anthropic", Date.now() + 60_000, "limit")
  assert.doesNotMatch(form, /is billing/)
  assert.match(form, /at least 98% of a limit/)
  await host.form("root", "question", "anthropic", undefined, "unknown")
  assert.doesNotMatch(form, /is billing/)
  assert.match(form, /could not be read/)
  assert.match(form, /Permission lasts five minutes/)
})
