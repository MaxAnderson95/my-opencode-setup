import assert from "node:assert/strict"
import { describe, it } from "bun:test"
import { ALLOW, OverageGuard, RESUME, STOP, type Account, type GuardHost, type SavedGate } from "./lib/guard.ts"
import { UsageLedger, type Usage } from "./lib/usage.ts"

const A: Account = { provider: "anthropic", id: "account" }
const B: Account = { provider: "anthropic", id: "other" }
const CODEX: Account = { provider: "openai", id: "codex" }
const active = (account: Account) => async () => account

function fixture(
  saved: SavedGate[] = [],
  probeTimeout = 60_000,
  pollInterval = 5_000,
  clock = { now: 1_000_000 },
  ledger = new UsageLedger(() => clock.now),
) {
  let stored = structuredClone(saved)
  const forms = new Map<
    string,
    { status: "pending" } | { status: "cancelled" } | { status: "answered"; answer: Record<string, unknown> }
  >()
  const created: { id: string; provider: string; prevented?: string }[] = []
  const interrupted: string[] = []
  const parents: Record<string, string> = { child: "root", sibling: "root", grandchild: "child" }
  const host: GuardHost = {
    load: async () => structuredClone(stored),
    save: async (gates) => {
      stored = structuredClone(gates)
    },
    session: async (id) => ({ id, parentID: parents[id] }),
    children: async (id) => Object.keys(parents).filter((child) => parents[child] === id),
    interrupt: async (id) => {
      interrupted.push(id)
    },
    form: async (root, id, provider, _reset, prevented) => {
      assert.ok(root === "root" || root === "elsewhere")
      created.push({ id, provider, prevented })
      forms.set(id, { status: "pending" })
    },
    state: async (_root, id) => forms.get(id),
    cancel: async (_root, id) => {
      forms.set(id, { status: "cancelled" })
    },
    error: (error) => {
      throw error
    },
  }
  const guard = new OverageGuard(host, () => clock.now, probeTimeout, pollInterval, ledger)
  const answer = async (choice: string) => {
    const id = created.at(-1)!.id
    const reply = { decision: choice }
    forms.set(id, { status: "answered", answer: reply })
    await guard.event({ type: "form.replied", data: { id, sessionID: "root", answer: reply } })
  }
  return {
    guard,
    host,
    forms,
    created,
    interrupted,
    answer,
    saved: () => stored,
    advance: (ms: number) => {
      clock.now += ms
    },
  }
}

const using = { using: true, reset: 2_000_000 }
const subscription = { using: false, reset: 2_000_000 }
const unknown = { reset: 2_000_000 }

async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

describe("session-family overage guard", () => {
  it("handles an answer arriving before form creation returns", async () => {
    const f = fixture()
    const create = f.host.form
    f.host.form = async (root, id, provider, reset) => {
      await create(root, id, provider, reset)
      await f.answer(ALLOW)
    }
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    await f.guard.before("child", active(A))
    assert.equal(f.created.length, 1)
    assert.equal(f.interrupted.length, 0)
    await f.guard.close()
  })

  it("shares one root question across concurrent descendants and pauses other providers", async () => {
    const f = fixture()
    const tickets = await Promise.all([f.guard.before("child", active(A)), f.guard.before("sibling", active(A))])
    await Promise.all(tickets.map((ticket) => f.guard.observe(ticket, using)))
    assert.equal(f.created.length, 1)
    assert.equal(f.created[0]!.provider, "anthropic")
    let sent = 0
    const pending = Promise.all([
      f.guard.before("root").then(() => sent++),
      f.guard.before("grandchild", active(A)).then(() => sent++),
    ])
    await settle()
    assert.equal(sent, 0)
    await f.answer(ALLOW)
    await pending
    assert.equal(sent, 2)
    await f.guard.close()
  })

  it("resumes only one guarded request before releasing the family", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const first = f.guard.before("child", active(A))
    let siblingSent = false
    const sibling = f.guard.before("sibling", active(A)).then(() => {
      siblingSent = true
    })
    const parent = f.guard.before("root")
    await settle()
    f.advance(1_000_001)
    await f.answer(RESUME)
    const probe = await first
    await settle()
    assert.equal(siblingSent, false)
    await f.guard.observe(probe, subscription)
    await Promise.all([sibling, parent])
    assert.equal(siblingSent, true)
    assert.deepEqual(f.saved(), [])
    await f.guard.close()
  })

  it("holds requests without probing or asking again when Resume is chosen before the reset", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), { using: true, reset: 1_000_020 })
    let sent = 0
    const pending = Promise.all([
      f.guard.before("child", active(A)).then(() => sent++),
      f.guard.before("sibling", active(A)).then(() => sent++),
    ])
    await settle()
    await f.answer(RESUME)
    await settle()
    assert.equal(sent, 0)
    assert.equal(f.created.length, 1)
    f.advance(21)
    await pending
    assert.equal(sent, 2)
    assert.deepEqual(f.saved(), [])
    await f.guard.close()
  })

  it("releases a paused family when the guarded account is switched", async () => {
    const f = fixture([], 60_000, 10)
    let current = A
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const pending = f.guard.before("child", async () => current)
    await settle()
    current = B
    const ticket = await pending
    assert.deepEqual(ticket.account, B)
    assert.equal(f.forms.get(f.created[0]!.id)?.status, "cancelled")
    assert.deepEqual(f.saved(), [])
    await f.guard.observe(ticket, { using: true })
    assert.equal(f.saved()[0]!.account, B.id)
    assert.equal(f.saved()[0]!.reset, undefined)
    await f.guard.close()
  })

  it("repauses on overage or an unreadable probe response", async () => {
    for (const reading of [using, unknown]) {
      const f = fixture()
      await f.guard.observe(await f.guard.before("root", active(A)), using)
      f.advance(1_000_001)
      await f.answer(RESUME)
      await f.guard.observe(await f.guard.before("child", active(A)), reading)
      assert.equal(f.created.length, 2)
      assert.equal(f.saved()[0]!.allowedUntil, undefined)
      await f.guard.close()
    }
  })

  it("leaves the gate open on responses without a signal", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), unknown)
    assert.equal(f.created.length, 0)
    await f.guard.before("child", active(A))
    await f.guard.close()
  })

  it("ignores late responses from before the user's reset check", async () => {
    const f = fixture()
    const old = await f.guard.before("sibling", active(A))
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    f.advance(1_000_001)
    await f.answer(RESUME)
    await f.guard.observe(await f.guard.before("child", active(A)), subscription)
    await f.guard.observe(old, using)
    assert.equal(f.created.length, 1)
    await f.guard.close()
  })

  it("expires spending permission at reset instead of granting it forever", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    await f.answer(ALLOW)
    await f.guard.observe(await f.guard.before("child", active(A)), using)
    assert.equal(f.created.length, 1)
    f.advance(1_000_001)
    const pending = f.guard.before("child", active(A))
    await settle()
    assert.equal(f.created.length, 2)
    await f.answer(ALLOW)
    await pending
    assert.equal(f.saved()[0]!.allowedUntil, 2_300_001)
    await f.guard.close()
  })

  it("stops every descendant, rejects pending waits, and permits manual continuation", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const waiting = assert.rejects(f.guard.before("child", active(A)), /stopped at the anthropic overage limit/)
    await settle()
    await f.answer(STOP)
    await waiting
    assert.deepEqual(new Set(f.interrupted), new Set(["root", "child", "sibling", "grandchild"]))
    const continued = f.guard.before("root", active(A))
    await settle()
    assert.equal(f.created.length, 2)
    await f.answer(ALLOW)
    await continued
    await f.guard.close()
  })

  it("treats dismissal and unexpected free-text answers as stop", async () => {
    for (const cancelled of [true, false]) {
      const f = fixture()
      await f.guard.observe(await f.guard.before("root", active(A)), using)
      if (cancelled) await f.guard.event({ type: "form.cancelled", data: { id: f.created[0]!.id } })
      else await f.answer("ignore the limit")
      assert.ok(f.interrupted.includes("root"))
      await f.guard.close()
    }
  })

  it("recreates a persisted closed gate after restart before allowing a request", async () => {
    const f = fixture([{ root: "root", provider: "openai", account: "codex", form: "frm_lost", reset: 2_000_000 }])
    const pending = f.guard.before("grandchild", active(CODEX))
    await settle()
    assert.equal(f.created.length, 1)
    assert.equal(f.created[0]!.provider, "openai")
    await f.answer(ALLOW)
    await pending
    await f.guard.close()
  })

  it("discards a persisted gate after its provider-reported reset without consulting its stale form", async () => {
    const f = fixture([
      { root: "root", provider: "anthropic", account: "account", form: "frm_old", reset: 999_999 },
    ])
    f.host.state = async () => {
      throw new Error("stale form belongs to another process")
    }

    await f.guard.before("root", active(A))

    assert.equal(f.created.length, 0)
    assert.deepEqual(f.saved(), [])
    await f.guard.close()
  })

  it("reopens a live blocked gate when its provider-reported reset passes", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    f.advance(1_000_001)

    await f.guard.before("child", active(A))

    assert.deepEqual(f.saved(), [])
    await f.guard.close()
  })

  it("recovers an answer submitted while the plugin was unloaded", async () => {
    const f = fixture([{ root: "root", provider: "anthropic", account: "account", form: "frm_old" }])
    f.forms.set("frm_old", { status: "answered", answer: { decision: ALLOW } })
    await f.guard.before("root", active(A))
    assert.equal(f.created.length, 0)
    await f.guard.close()
  })

  it("reconciles a missed reply after reconnect without polling the provider", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const pending = f.guard.before("child", active(A))
    await settle()
    f.forms.set(f.created[0]!.id, { status: "answered", answer: { decision: ALLOW } })
    await f.guard.event({ type: "server.connected", data: {} })
    await pending
    assert.equal(f.created.length, 1)
    await f.guard.close()
  })

  it("does not carry an allowance to a different account or accept old-account responses", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    await f.answer(ALLOW)
    const old = await f.guard.before("child", active(A))
    const fresh = await f.guard.before("root", active(B))
    await f.guard.observe(old, using)
    await f.guard.observe(fresh, using)
    assert.equal(f.created.length, 2)
    assert.equal(f.saved()[0]!.account, "other")
    await f.guard.close()
  })

  it("keeps the gate when another provider's account joins the family", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const pending = f.guard.before("child", active(CODEX))
    await settle()
    assert.equal(f.created.length, 1)
    assert.equal(f.saved()[0]!.provider, "anthropic")
    await f.answer(ALLOW)
    await pending
    await f.guard.close()
  })

  it("lets the second provider take over the question once the allowance lapses", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    await f.answer(ALLOW)
    f.advance(1_000_001)
    const pending = f.guard.before("child", active(CODEX))
    await settle()
    assert.equal(f.created.length, 2)
    assert.equal(f.created[1]!.provider, "anthropic")
    await f.answer(RESUME)
    const probe = await pending
    await f.guard.observe(probe, using)
    assert.equal(f.created.length, 3)
    assert.equal(f.created[2]!.provider, "openai")
    assert.equal(f.saved()[0]!.account, "codex")
    await f.guard.close()
  })

  it("cleans up aborted waits and blocks again if a probe never returns", async () => {
    const f = fixture([], 15)
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const abort = new AbortController()
    const pending = assert.rejects(f.guard.before("child", active(A), abort.signal), /interrupted/)
    await settle()
    abort.abort()
    await pending
    f.advance(1_000_001)
    await f.answer(RESUME)
    await f.guard.before("root", active(A))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(f.created.length, 2)
    await f.guard.close()
  })

  it("stops the family if the question cannot be displayed", async () => {
    const f = fixture()
    f.host.form = async () => {
      throw new Error("form API unavailable")
    }
    await assert.rejects(f.guard.observe(await f.guard.before("root", active(A)), using), /form API/)
    assert.ok(f.interrupted.includes("root"))
    assert.equal(f.saved().length, 1)
    await f.guard.close()
  })

  it("propagates root Stop while waiting and cancels the pending form", async () => {
    const f = fixture()
    await f.guard.observe(await f.guard.before("root", active(A)), using)
    const pending = assert.rejects(f.guard.before("child", active(A)), /stopped/)
    await settle()
    await f.guard.event({
      type: "session.execution.interrupted",
      data: { sessionID: "root", reason: "user" },
    })
    await pending
    assert.equal(f.forms.get(f.created[0]!.id)?.status, "cancelled")
    await f.guard.close()
  })
})

describe("prevention before a request is billed", () => {
  const RESET = 5_000_000
  const at = (used: number, extra = true, model?: string): Usage => ({
    extra,
    windows: [{ id: "5h", used, reset: RESET, model }],
  })

  /** An account whose usage endpoint answers with `usage`, or fails while it is undefined. */
  function metered(id: string, usage?: Usage) {
    const account = {
      provider: "anthropic",
      id,
      answer: usage,
      reads: 0,
      usage: async () => {
        account.reads++
        if (!account.answer) throw new Error("usage endpoint unavailable")
        return account.answer
      },
    }
    return account
  }

  /** Whether a request is sent now, without waiting for an answer to the question. */
  async function outcome(request: Promise<unknown>) {
    let sent = false
    void request.then(
      () => (sent = true),
      () => {},
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    return sent ? "sent" : "held"
  }

  it("sends at 97% and holds at 98%, in every window", async () => {
    const cases = ["5h", "7d", "7d_oi/claude-fable-5-2"].flatMap(
      (id) => [[id, 0.97, "sent"], [id, 0.98, "held"]] as const,
    )
    for (const [id, used, expected] of cases) {
      const f = fixture()
      const work = metered("work", at(0.2))
      const ticket = await f.guard.before("root", active(work))
      await f.guard.observe(ticket, { using: false, usage: { extra: true, windows: [{ id, used, reset: RESET }] } })
      assert.equal(f.created.length, 0)
      assert.equal(await outcome(f.guard.before("child", active(work))), expected)
      assert.equal(f.created[0]?.prevented, expected === "held" ? "limit" : undefined)
      assert.equal(work.reads, 1)
      await f.guard.close()
    }
  })

  it("stops a second family, in another guard, without it sending anything", async () => {
    const clock = { now: 1_000_000 }
    const ledger = new UsageLedger(() => clock.now)
    const one = fixture([], 60_000, 5_000, clock, ledger)
    const two = fixture([], 60_000, 5_000, clock, ledger)
    const work = metered("work", at(0.5))
    await one.guard.observe(await one.guard.before("root", active(work)), { using: false, usage: at(0.99) })
    assert.equal(await outcome(two.guard.before("elsewhere", active(work))), "held")
    assert.equal(work.reads, 1)
    assert.equal(two.created[0]!.prevented, "limit")
    await one.guard.close()
    await two.guard.close()
  })

  it("holds the very first request when the account is already full", async () => {
    const f = fixture()
    const work = metered("work", at(1))
    const requests = ["root", "child", "sibling"].map((id) => outcome(f.guard.before(id, active(work))))
    assert.deepEqual(await Promise.all(requests), ["held", "held", "held"])
    assert.equal(work.reads, 1)
    assert.equal(f.created.length, 1)
    assert.equal(f.interrupted.length, 0)
    await f.guard.close()
  })

  it("never holds an account with extra usage off, once that is known", async () => {
    const f = fixture()
    const personal = metered("personal", at(1, false))
    const ticket = await f.guard.before("root", active(personal))
    await f.guard.observe(ticket, { usage: { windows: at(1).windows } })
    personal.answer = undefined
    f.advance(2 * 60 * 60_000)
    assert.equal(await outcome(f.guard.before("root", active(personal))), "sent")
    assert.equal(personal.reads, 2)
    // Someone turns extra usage on: the next response says so.
    await f.guard.observe(ticket, { using: false, usage: { extra: true, windows: [{ id: "7d", used: 0.99, reset: 9e9 }] } })
    assert.equal(await outcome(f.guard.before("root", active(personal))), "held")
    await f.guard.close()
  })

  it("never holds an API key, and releases a family that moves to one", async () => {
    const f = fixture([], 60_000, 10)
    const work = metered("work", at(1))
    const key: Account = { provider: "anthropic", id: "key", exempt: true }
    let current: Account = work
    const pending = f.guard.before("root", async () => current)
    assert.equal(await outcome(pending), "held")
    current = key
    assert.equal((await pending).account, undefined)
    assert.equal(f.forms.get(f.created[0]!.id)?.status, "cancelled")
    assert.equal(await outcome(f.guard.before("child", active(key))), "sent")
    // A gate another provider closed does not hold it either.
    await f.guard.observe(await f.guard.before("root", active(CODEX)), using)
    assert.equal(await outcome(f.guard.before("child", active(key))), "sent")
    await f.guard.close()
  })

  it("continues without an answer when the thread moves to an account with room", async () => {
    const f = fixture([], 60_000, 10)
    const work = metered("work", at(0.99))
    const personal = metered("personal", at(0.1, false))
    let current: Account = work
    const pending = f.guard.before("root", async () => current)
    assert.equal(await outcome(pending), "held")
    current = personal
    assert.equal((await pending).account?.id, "personal")
    assert.equal(f.forms.get(f.created[0]!.id)?.status, "cancelled")
    assert.deepEqual(f.saved(), [])
    assert.equal(f.interrupted.length, 0)
    await f.guard.close()
  })

  it("releases at the latest reset of the full windows", async () => {
    const f = fixture([], 60_000, 10)
    const work = metered("work", {
      extra: true,
      windows: [
        { id: "5h", used: 0.99, reset: RESET },
        { id: "7d", used: 0.98, reset: 2 * RESET },
      ],
    })
    const pending = f.guard.before("root", active(work))
    assert.equal(await outcome(pending), "held")
    f.advance(RESET)
    assert.equal(await outcome(pending), "held")
    f.advance(RESET)
    await pending
    assert.equal(f.forms.get(f.created[0]!.id)?.status, "cancelled")
    await f.guard.close()
  })

  it("holds while usage cannot be read, and continues by itself once it can", async () => {
    const f = fixture([], 60_000, 10)
    const work = metered("work")
    const pending = f.guard.before("root", active(work))
    assert.equal(await outcome(pending), "held")
    assert.equal(f.created[0]!.prevented, "unknown")
    assert.equal(work.reads, 1)
    work.answer = at(0.3)
    assert.equal(await outcome(pending), "held")
    f.advance(60_000)
    await pending
    assert.equal(work.reads, 2)
    await f.guard.close()
  })

  it("keeps holding when Resume is chosen while usage is unknown", async () => {
    const f = fixture([], 60_000, 10)
    const work = metered("work")
    const pending = f.guard.before("root", active(work))
    assert.equal(await outcome(pending), "held")
    await f.answer(RESUME)
    assert.equal(await outcome(pending), "held")
    assert.equal(f.created.length, 1)
    await f.guard.close()
    await assert.rejects(pending, /unloaded/)
  })

  it("reads again only when an old reading could have reached the limit", async () => {
    const f = fixture()
    const work = metered("work", at(0.5))
    await f.guard.before("root", active(work))
    f.advance(7 * 60_000)
    await f.guard.before("root", active(work))
    assert.equal(work.reads, 1)
    f.advance(2 * 60_000)
    work.answer = at(1)
    assert.equal(await outcome(f.guard.before("root", active(work))), "held")
    assert.equal(work.reads, 2)
    await f.guard.close()
  })

  it("lets only the usage endpoint lower a reading, and rechecks a full account", async () => {
    const f = fixture([], 60_000, 10)
    const work = metered("work", at(0.5))
    const ticket = await f.guard.before("root", active(work))
    await f.guard.observe(ticket, { using: false, usage: at(0.99) })
    await f.guard.observe(ticket, { using: false, usage: at(0.1) })
    const pending = f.guard.before("root", active(work))
    assert.equal(await outcome(pending), "held")
    work.answer = at(0)
    f.advance(5 * 60_000)
    await pending
    assert.equal(work.reads, 2)
    await f.guard.close()
  })

  it("holds only the model whose own limit is full", async () => {
    const f = fixture()
    const work = metered("work", at(0.99, true, "fable"))
    work.answer!.windows.push({ id: "7d", used: 0.1, reset: RESET })
    const request = (session: string, model: string) => f.guard.before(session, active(work), undefined, model)
    assert.equal(await outcome(request("elsewhere", "claude-opus-5-6")), "sent")
    assert.equal(await outcome(request("root", "claude-fable-5-2")), "held")
    await f.guard.close()
  })

  it("sends after Allow until the reset, then checks again instead of asking", async () => {
    const f = fixture()
    const work = metered("work", at(0.99))
    const pending = f.guard.before("root", active(work))
    assert.equal(await outcome(pending), "held")
    await f.answer(ALLOW)
    await f.guard.observe(await pending, { using: true, reset: RESET, usage: at(1) })
    await f.guard.before("child", active(work))
    assert.equal(f.created.length, 1)
    f.advance(RESET)
    assert.equal(await outcome(f.guard.before("child", active(work))), "sent")
    assert.equal(f.created.length, 1)
    await f.guard.close()
  })

  it("waits quietly, rather than failing the thread, when the question cannot be shown", async () => {
    const f = fixture([], 60_000, 10)
    f.host.form = async () => {
      throw new Error("form API unavailable")
    }
    const work = metered("work", at(0.99))
    let current: Account = work
    const pending = f.guard.before("root", async () => current)
    assert.equal(await outcome(pending), "held")
    assert.equal(f.interrupted.length, 0)
    current = metered("personal", at(0.1, false))
    await pending
    await f.guard.close()
  })

  it("rechecks a held family after a restart instead of asking again", async () => {
    const f = fixture([
      { root: "root", provider: "anthropic", account: "work", prevented: "limit", form: "frm_lost", reset: RESET },
    ])
    await f.guard.before("root", active(metered("work", at(0.2))))
    assert.equal(f.created.length, 0)
    assert.deepEqual(f.saved(), [])
    await f.guard.close()
  })
})
