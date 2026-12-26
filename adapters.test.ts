import { afterEach, describe, expect, it } from "bun:test"
import { anthropic, openai } from "./lib/adapters.ts"

const response = (headers: Record<string, string>, status = 200) => new Response("", { status, headers })

describe("anthropic adapter", () => {
  it("reports overage from the explicit in-use header", () => {
    expect(
      anthropic.read(
        response({
          "anthropic-ratelimit-unified-overage-in-use": "true",
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-reset": "2000",
        }),
      ),
    ).toEqual({ using: true, reset: 2_000_000 })
  })

  it("confirms subscription usage from in-use false or an allowed status", () => {
    expect(anthropic.read(response({ "anthropic-ratelimit-unified-overage-in-use": "false" }))).toEqual({
      using: false,
      reset: undefined,
    })
    expect(anthropic.read(response({ "anthropic-ratelimit-unified-status": "allowed_warning" })).using).toBe(false)
  })

  it("does not mistake overage availability or an error response for a signal", () => {
    expect(anthropic.read(response({ "anthropic-ratelimit-unified-overage-status": "allowed" })).using).toBeUndefined()
    expect(anthropic.read(response({ "anthropic-ratelimit-unified-status": "allowed" }, 429)).using).toBeUndefined()
  })

  it("reads every usage window, and gives a model's own window to the model that made the request", () => {
    const headers = {
      "anthropic-ratelimit-unified-5h-utilization": "0.95",
      "anthropic-ratelimit-unified-5h-reset": "2000",
      "anthropic-ratelimit-unified-7d-utilization": "0.16",
      "anthropic-ratelimit-unified-7d-reset": "3000",
      "anthropic-ratelimit-unified-7d_oi-utilization": "0.4",
      "anthropic-ratelimit-unified-7d_oi-reset": "3000",
      "anthropic-ratelimit-unified-overage-utilization": "0.9",
      "anthropic-ratelimit-unified-grace-5h-utilization": "0.9",
      "anthropic-ratelimit-unified-overage-status": "allowed_warning",
    }
    const { usage } = anthropic.read(response(headers), "claude-fable-5-2")
    expect(usage?.extra).toBe(true)
    expect(usage?.windows).toHaveLength(3)
    expect(usage?.windows).toContainEqual({ id: "5h", used: 0.95, reset: 2_000_000 })
    expect(usage?.windows).toContainEqual({ id: "7d", used: 0.16, reset: 3_000_000 })
    expect(usage?.windows).toContainEqual({
      id: "7d_oi/claude-fable-5-2",
      used: 0.4,
      reset: 3_000_000,
      model: "claude-fable-5-2",
    })
  })
})

describe("anthropic usage endpoint", () => {
  const original = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = original
  })
  const answer = (body: unknown, status = 200) => {
    const requests: Request[] = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push(new Request(String(input), init))
      return Response.json(body, { status })
    }) as typeof fetch
    return requests
  }

  it("reads the limits and whether extra usage is on, with the account's own token", async () => {
    const requests = answer({
      five_hour: { utilization: 18, resets_at: "2030-09-07T22:00:00Z" },
      seven_day: { utilization: 22, resets_at: "2030-09-12T00:00:00Z" },
      limits: [
        { kind: "weekly_scoped", percent: 40, resets_at: null, scope: { model: { id: null, display_name: "Fable" } } },
        { kind: "weekly_all", percent: 25, resets_at: "2030-09-12T00:00:00Z", scope: null },
        { kind: "weekly_scoped", percent: 99, resets_at: null, scope: null },
        { kind: "daily", percent: null, resets_at: null, scope: null },
      ],
      spend: { enabled: true },
    })
    expect(await anthropic.usage!("secret-token")).toEqual({
      extra: true,
      windows: [
        { id: "5h", used: 0.18, reset: Date.parse("2030-09-07T22:00:00Z") },
        { id: "7d", used: 0.25, reset: Date.parse("2030-09-12T00:00:00Z") },
        { id: "fable", used: 0.4, reset: undefined, model: "fable" },
      ],
    })
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer secret-token")
  })

  it("reports extra usage off, and fails on anything it does not understand", async () => {
    const windows = { five_hour: { utilization: 100, resets_at: null }, seven_day: null }
    answer({ ...windows, extra_usage: { is_enabled: false } })
    expect((await anthropic.usage!("token")).extra).toBe(false)
    answer(windows)
    await expect(anthropic.usage!("token")).rejects.toThrow("does not understand")
    answer({ spend: { enabled: true } })
    await expect(anthropic.usage!("token")).rejects.toThrow("does not understand")
    answer({}, 429)
    await expect(anthropic.usage!("token")).rejects.toThrow("429")
  })
})

describe("openai codex adapter", () => {
  const base = {
    "x-codex-credits-has-credits": "True",
    "x-codex-credits-unlimited": "False",
    "x-codex-primary-used-percent": "93",
    "x-codex-primary-reset-at": "1789438901",
    "x-codex-secondary-used-percent": "0",
    "x-codex-secondary-reset-after-seconds": "0",
  }

  it("confirms subscription usage while every window is under 100%", () => {
    expect(openai.read(response(base))).toEqual({ using: false, reset: undefined })
  })

  it("reports overage when an exhausted window is served with credits", () => {
    expect(
      openai.read(
        response({
          ...base,
          "x-codex-primary-used-percent": "100",
          "x-codex-secondary-used-percent": "100.0",
          "x-codex-secondary-reset-at": "1789470073",
        }),
      ),
    ).toEqual({ using: true, reset: 1_789_470_073_000 })
  })

  it("does not report overage without credits or on a rejected request", () => {
    expect(
      openai.read(
        response({ ...base, "x-codex-primary-used-percent": "100", "x-codex-credits-has-credits": "False" }),
      ).using,
    ).toBe(false)
    expect(openai.read(response({ ...base, "x-codex-primary-used-percent": "100" }, 429))).toEqual({})
  })

  it("has no signal when the header family is absent", () => {
    expect(openai.read(response({ "x-codex-credits-has-credits": "True" }))).toEqual({})
  })
})
