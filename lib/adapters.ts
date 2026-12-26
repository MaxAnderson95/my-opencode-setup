import type { Reading } from "./guard.ts"
import type { Usage, Window } from "./usage.ts"

/**
 * One guarded provider. `providerID` matches OpenCode's model ref; `name` and
 * `term` feed the question copy ("Anthropic extra usage", "OpenAI credits").
 */
export interface Adapter {
  providerID: string
  name: string
  term: string
  read(response: Response, model?: string): Reading
  /**
   * Reads an account's limits with its own token, without using any of them. Only for a provider whose limits can
   * stop a request before it is billed. Rejects on an answer that doesn't say whether paid usage is on.
   */
  usage?(token: string): Promise<Usage>
}

const number = (headers: Headers, name: string) => {
  const raw = headers.get(name)
  if (raw === null) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

const UNIFIED = "anthropic-ratelimit-unified-"

/**
 * The 5-hour and weekly windows. Claude Code also reads a weekly window under
 * the name `7d_oi` that covers one model. A captured Opus response has none, so
 * a suffixed window is taken to belong to the model that made the request.
 */
function windows(headers: Headers, model: string): Window[] {
  return [...headers.keys()].flatMap((header) => {
    const name = /^anthropic-ratelimit-unified-(5h|7d(?:_[a-z0-9_]+)?)-utilization$/.exec(header)?.[1]
    const used = number(headers, header)
    if (!name || used === undefined) return []
    const reset = number(headers, `${UNIFIED}${name}-reset`)
    const window = { id: name, used, reset: reset ? reset * 1000 : undefined }
    return [name.includes("_") ? { ...window, id: `${name}/${model}`, model: model.toLowerCase() } : window]
  })
}

interface Meter {
  utilization?: number | null
  resets_at?: string | null
}

interface UsageResponse {
  five_hour?: Meter | null
  seven_day?: Meter | null
  limits?:
    | {
        kind: string
        percent?: number | null
        resets_at?: string | null
        scope?: { model?: { id?: string | null; display_name?: string | null } | null } | null
      }[]
    | null
  spend?: { enabled?: boolean } | null
  extra_usage?: { is_enabled?: boolean } | null
}

const LIMIT_IDS: Record<string, string> = { session: "5h", weekly_all: "7d" }

function parseUsage(body: UsageResponse): Usage {
  const extra = [body.spend?.enabled, body.extra_usage?.is_enabled].filter((value) => typeof value === "boolean")
  if (!extra.length || body.five_hour === undefined || body.seven_day === undefined)
    throw new Error("Anthropic returned usage data the guard does not understand")
  const found = new Map<string, Window>()
  const add = (id: string, percent: number, resets?: string | null, model?: string) =>
    found.set(id, { id, used: percent / 100, reset: (resets && Date.parse(resets)) || undefined, ...(model ? { model } : {}) })
  add("5h", body.five_hour?.utilization ?? 0, body.five_hour?.resets_at)
  add("7d", body.seven_day?.utilization ?? 0, body.seven_day?.resets_at)
  // `limits` is the newer shape and wins over the two fields above.
  for (const { kind, percent, resets_at, scope } of body.limits ?? []) {
    const model = (scope?.model?.display_name ?? scope?.model?.id)?.toLowerCase()
    // A scoped limit that names no model covers something other than these requests.
    if (typeof percent !== "number" || (!model && (scope || kind === "weekly_scoped"))) continue
    add(model ?? LIMIT_IDS[kind] ?? kind, percent, resets_at, model)
  }
  return { extra: extra.some(Boolean), windows: [...found.values()] }
}

/**
 * Anthropic states overage explicitly: `anthropic-ratelimit-unified-overage-in-use`
 * is "true" on requests billed to extra usage. `anthropic-ratelimit-unified-status`
 * of allowed/allowed_warning also confirms subscription usage on responses that
 * omit the overage header. `anthropic-ratelimit-unified-overage-status` only says
 * whether extra usage is available, not whether it was used. An account with it
 * available is billed instead of refused at 100%, so its windows are read too.
 */
export const anthropic: Adapter = {
  providerID: "anthropic",
  name: "Anthropic",
  term: "extra usage",
  read(response, model = "") {
    const headers = response.headers
    const extra = /^allowed/.test(headers.get(`${UNIFIED}overage-status`) ?? "") || undefined
    const usage = { extra, windows: windows(headers, model) }
    const overage = headers.get("anthropic-ratelimit-unified-overage-in-use")
    const status = headers.get("anthropic-ratelimit-unified-status")
    const reset = number(headers, "anthropic-ratelimit-unified-reset")
    const using =
      overage === "true"
        ? true
        : response.ok && (overage === "false" || status === "allowed" || status === "allowed_warning")
          ? false
          : undefined
    return {
      using,
      reset: reset === undefined ? undefined : reset * 1000,
      ...(usage.windows.length ? { usage } : {}),
    }
  },
  async usage(token) {
    const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`Anthropic's usage endpoint returned ${response.status}`)
    return parseUsage((await response.json()) as UsageResponse)
  },
}

/**
 * The ChatGPT Codex backend never states that a request was billed to credits.
 * It reports each rolling window's consumption (`x-codex-<window>-used-percent`,
 * `x-codex-<window>-reset-at` in epoch seconds) and whether the account holds
 * credits (`x-codex-credits-has-credits`, Python-style "True"/"False"). A 200 with
 * a window at or past 100% and credits available can only have been paid from
 * credits, which is what this adapter reports as overage. Without credits an
 * exhausted window returns 429, which OpenCode surfaces on its own.
 */
export const openai: Adapter = {
  providerID: "openai",
  name: "OpenAI",
  term: "credits",
  read(response) {
    const headers = response.headers
    const windows = ["primary", "secondary"].flatMap((window) => {
      const used = number(headers, `x-codex-${window}-used-percent`)
      return used === undefined ? [] : [{ used, reset: number(headers, `x-codex-${window}-reset-at`) }]
    })
    if (!response.ok || windows.length === 0) return {}
    const exhausted = windows.filter((window) => window.used >= 100)
    const credits = /^true$/i.test(headers.get("x-codex-credits-has-credits") ?? "")
    const resets = exhausted.flatMap((window) => (window.reset === undefined ? [] : [window.reset * 1000]))
    return {
      using: exhausted.length > 0 && credits,
      reset: resets.length ? Math.max(...resets) : undefined,
    }
  },
}

export const adapters: readonly Adapter[] = [anthropic, openai]
