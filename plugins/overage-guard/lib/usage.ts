/** One usage limit of an account. `used` runs from 0 to 1 and `reset` is in epoch milliseconds. */
export interface Window {
  id: string
  used: number
  reset?: number
  /** Set when the limit covers only models whose ID contains this. */
  model?: string
}

/** `extra` says whether the account can be billed past its limits, when the source states it. */
export interface Usage {
  extra?: boolean
  windows: Window[]
}

/** Why a request must not be sent: a limit is nearly used up, or nothing recent says how full the account is. */
export interface Limit {
  reason: "limit" | "unknown"
  reset?: number
}

/** An account that can bill past its limits, with a way to ask the provider how full it is. */
export interface MeteredAccount {
  provider: string
  id: string
  usage(): Promise<Usage>
}

/** Max's choice: 2% left. The README's "How far usage can overshoot" section has the consequences. */
export const STOP_AT = 0.98
/** The fastest five minutes measured, rounded up. Also in the README. */
const BURN_PER_MS = 0.06 / 60_000

const MINUTE = 60_000
/** A younger reading is taken at face value, and the endpoint is asked at most this often. */
const FRESH = MINUTE
/** How often to ask whether a full account got room early, and the longest pause between failed reads. */
const RECHECK = 5 * MINUTE
/** How often to ask whether extra usage was turned on. */
const RECHECK_OFF = 60 * MINUTE
/** Reported resets are rounded to the second, and a request sent just before the real one would be billed. */
const RESET_MARGIN = 5_000

interface Entry {
  extra?: boolean
  windows: Map<string, Window & { at: number }>
  reading?: Promise<void>
  readAt: number
  failures: number
  retryAt: number
}

/**
 * What this process knows about each account's usage, shared by every session
 * family. Response headers can only make it more careful, because a response can
 * be matched to the wrong account around a switch. Only the provider's usage
 * endpoint, asked with the account's own token, can lower a reading.
 */
export class UsageLedger {
  private entries = new Map<string, Entry>()
  private now: () => number

  constructor(now = Date.now) {
    this.now = now
  }

  /** Adds what a response's headers said. */
  record(account: { provider: string; id: string }, usage: Usage) {
    const entry = this.entry(account)
    if (usage.extra) entry.extra = true
    const now = this.now()
    for (const window of usage.windows) {
      const seen = entry.windows.get(window.id)
      const same = seen && !this.passed(seen)
      entry.windows.set(window.id, {
        ...window,
        used: same ? Math.max(seen.used, window.used) : window.used,
        reset: same ? (seen.reset ?? window.reset) : window.reset,
        at: now,
      })
    }
  }

  /** Why a request to `model` could be billed past the account's limits, or undefined when it can be sent. */
  async limit(account: MeteredAccount, model: string): Promise<Limit | undefined> {
    const entry = this.entry(account)
    if (this.due(entry, model)) await this.read(entry, account)
    return entry.extra === false ? undefined : this.judge(entry, model)
  }

  private entry({ provider, id }: { provider: string; id: string }): Entry {
    const key = `${provider}/${id}`
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { windows: new Map(), readAt: -Infinity, failures: 0, retryAt: -Infinity }
      this.entries.set(key, entry)
    }
    return entry
  }

  private passed(window: Window) {
    return window.reset !== undefined && window.reset + RESET_MARGIN <= this.now()
  }

  /** The windows that apply to a model. One whose reset has passed counts as empty from that moment. */
  private windows(entry: Entry, model: string) {
    return [...entry.windows.values()]
      .filter((window) => !window.model || model.toLowerCase().includes(window.model))
      .map((window) =>
        this.passed(window)
          ? { ...window, used: 0, at: Math.max(window.at, window.reset! + RESET_MARGIN), reset: undefined }
          : window,
      )
  }

  private judge(entry: Entry, model: string): Limit | undefined {
    const windows = this.windows(entry, model)
    const full = windows.filter((window) => window.used >= STOP_AT)
    if (full.length) {
      const resets = full.flatMap((window) => (window.reset === undefined ? [] : [window.reset + RESET_MARGIN]))
      return { reason: "limit", reset: resets.length === full.length ? Math.max(...resets) : undefined }
    }
    // The account may have been used elsewhere since, so an old reading grows by the fastest burn seen.
    const outgrown = windows.some(({ used, at }) => {
      const age = this.now() - at
      return age > FRESH && used + age * BURN_PER_MS >= STOP_AT
    })
    return entry.extra === undefined || !windows.length || outgrown ? { reason: "unknown" } : undefined
  }

  private due(entry: Entry, model: string): boolean {
    const now = this.now()
    if (now < entry.retryAt) return false
    if (entry.extra === false) return now - entry.readAt >= RECHECK_OFF
    const limit = this.judge(entry, model)
    if (limit?.reason !== "limit") return limit !== undefined
    return this.windows(entry, model).every(({ used, at }) => used < STOP_AT || now - at >= RECHECK)
  }

  private read(entry: Entry, account: MeteredAccount): Promise<void> {
    entry.reading ??= account
      .usage()
      .then(
        ({ extra, windows }) => {
          const now = this.now()
          entry.extra = extra
          entry.windows = new Map(windows.map((window) => [window.id, { ...window, at: now }]))
          entry.readAt = now
          entry.failures = 0
          entry.retryAt = now + FRESH
        },
        () => {
          entry.retryAt = this.now() + Math.min(FRESH * 2 ** entry.failures++, RECHECK)
        },
      )
      .finally(() => {
        entry.reading = undefined
      })
    return entry.reading
  }
}
