# overage-guard

Pauses a session family before Anthropic bills extra usage, or as soon as another subscription provider bills beyond the plan, and asks whether to wait for the reset, allow the paid usage, or stop.

## What it does

Every model request passes through the guard, which closes a gate for a session family (the parent session and every subagent under it) in two cases:

- **Before billing.** An Anthropic subscription with extra usage on has used 98% or more of its 5-hour window, its weekly window, or the weekly window of the requested model. The request is held before it is sent. See [Stopping before Anthropic bills](#stopping-before-anthropic-bills).
- **After billing.** A response shows that the request was paid for outside the subscription (Anthropic extra usage, OpenAI Codex credits).

Requests already in flight finish; the next request from any session in the family, on any provider, waits. Only requests that use an API key or an environment credential still go out.

The parent session receives a native question form (visible in the TUI and in clients that render forms, such as T3 Code). No model tool call is involved. Leaving it unanswered keeps the family paused.

- **Resume after reset** keeps the family paused without asking again until the provider-reported reset time, then reopens the gate. For a request held before billing, that is all it does. After billing, chosen past that time (or when no reset time is known), it releases one waiting request on the provider that tripped the gate; the rest stay paused until that response confirms subscription usage. Continued paid usage, a response with no usable signal, or no response within a minute asks again.
- **Allow extra usage / Allow credits** permits paid usage until the provider's reported reset time, or for five minutes when no future reset time is known. The allowance belongs to the credential that tripped the gate; switching to another credential on that provider discards it.
- **Stop session and subagents** interrupts the parent and all descendants. Dismissing the form does the same. Continuing a stopped session later asks again if the gate is still closed.

A closed gate is discarded once the provider-reported reset time passes, whether or not a request is waiting. The next request or response can close it again.

Switching the provider's active credential, or the thread's pin in session-account, releases a paused family without an answer (from any OpenCode client or Tally), including a switch to an API key. Waiting requests re-read the active credential every five seconds, because a switch made through another OpenCode process changes only the shared database.

One gate exists per family. Whichever provider first reports paid usage owns the question; if the family also uses another guarded provider, that provider's responses can take over the question after the current decision lapses, but the two are not tracked independently.

## Stopping before Anthropic bills

`lib/usage.ts` keeps one record per account, shared by every session family and open directory in the process, so usage that one family's responses report holds the others too. Each OpenCode process keeps its own record.

- **Response headers** update the record on every response, for free. They can raise a window's usage but not lower it until its reset passes, and they can report extra usage as on but not as off, because a response can be matched to the wrong account around a switch.
- **The usage endpoint** (`GET https://api.anthropic.com/api/oauth/usage`, with the account's own token) uses no quota and replaces the record. The guard asks it before an account's first request in the process. After that it asks only when the last reading is over a minute old and the account could have reached 98% since, assuming 6% per minute. It asks once every five minutes while requests wait on a full account, once an hour for an account with extra usage off, and at most once a minute per account in any case.

**When the endpoint can't be read**, requests that depend on the answer wait, and the question says usage could not be read. They continue on their own after a later read succeeds; retries come after 1, 2, 4, then every 5 minutes. Sending them would risk exactly the paid request this exists to prevent, and a wait costs only time. An account already known to have extra usage off is not held, since it refuses instead of billing. If the question itself can't be shown, the requests wait without it, and the thread is not interrupted.

Only a request for that model trips a limit that covers one model, though the rest of its family then waits with it. The endpoint names the model. In headers, any `7d_<suffix>` window counts for the model that made the request; Claude Code 2.1.355 reads one called `7d_oi`. That version also reads `anthropic-ratelimit-unified-usage-scopes`, whose format has not been seen, so the guard ignores it.

### How far usage can overshoot

Max set the threshold at 98%, for every window. It does not guarantee that nothing is billed: requests in flight when an account reaches 98% still finish, and their usage counts afterwards.

Measured on one machine from about 4,600 requests on a Team Premium account through December 26, 2026, at API prices, where 1% of the 5-hour window came to about $3.17:

| | Cost | Share of the 5-hour window |
|---|---|---|
| Room left at 98% | $6.30 | 2% |
| One request, median / largest | $0.13 / $1.98 | 0.04% / 0.6% |
| In flight at once, 99th percentile / peak (23 requests) | $6.60 / $10.27 | 2.1% / 3.2% |
| Fastest minute | $25 | 8% |
| Fastest five minutes | $85 | 5.4% per minute |

- **One machine:** usage in flight was above 2% for 1.2% of the time the account was busy. Reaching 98% at the worst of those moments overshoots by about 1.2%, or $4.
- **Two machines at that peak together:** about 4.5%, or $14.
- **Another machine at its fastest minute too, while this one's last reading is up to a minute old:** about 12.5%, or $40.

These are estimates. Usage from other machines in the same window would make 1% worth more than $3.17. The weekly window is larger, so 2% of it leaves more room for the same requests.

## Providers

`lib/adapters.ts` holds one adapter per provider. An adapter names the provider, supplies the words for the question, and turns a response into a reading: `using` (true: billed beyond the plan, false: subscription confirmed, undefined: no signal), `reset` (epoch milliseconds) and, where the response says, `usage`. An adapter with a `usage(token)` method also gets the check before each request.

| Provider | Guarded when | Signal |
|---|---|---|
| `anthropic` | active connection is an OAuth credential (Claude Pro/Max via a plugin such as opencode-claude-auth) | `anthropic-ratelimit-unified-overage-in-use: true`; `false` or `anthropic-ratelimit-unified-status: allowed*` confirms subscription usage; reset from `anthropic-ratelimit-unified-reset`. Before billing: `-5h-utilization`, `-7d-utilization`, `-7d_<suffix>-utilization` and their `-reset`, with `-overage-status: allowed*` meaning extra usage is on |
| `openai` | active connection is an OAuth credential (ChatGPT sign-in, requests go to the Codex backend) | inferred: a 200 with `x-codex-primary-used-percent` or `x-codex-secondary-used-percent` at or above 100 while `x-codex-credits-has-credits` is `True`; reset from the exhausted window's `x-codex-*-reset-at` |

API-key and environment connections are never guarded, and their requests never wait on a guarded provider.

The Codex backend does not state that a request was billed to credits, so the OpenAI reading is an inference from the usage headers it returns on every response. The header values at exactly 100% have not been observed yet; the threshold logic is the untested part.

Adding a provider means adding one `Adapter` object and appending it to `adapters`.

## How it fits with other plugins

The guard registers unscoped `http.request` and `http.response` hooks. OpenCode routes a provider over HTTP instead of WebSockets whenever an `http.*` hook applies to it, so Codex requests run over HTTP while this plugin is loaded.

The wait happens in `http.request`, after other plugins that run earlier have built the request. Plugins that inject a short-lived token (opencode-claude-auth resolves the Claude access token in its own `http.request` hook) should run after the guard so the token is resolved once the wait ends. OpenCode activates directory-discovered plugins before plugins listed in `opencode.jsonc`, which puts this plugin ahead of a configured one; that is an observed order, not a documented contract.

## Server requirements

Session-family lookups use the in-process plugin API and work on any server. Forms and interrupts use the current foreground server when OpenCode was launched with `--port`, including private servers hosted by T3, authenticating with `OPENCODE_PASSWORD` (or the legacy `OPENCODE_SERVER_PASSWORD` when it is unset), the same precedence OpenCode uses. Managed service processes use their registration in `$XDG_STATE_HOME/opencode/service.json` (default `~/.local/state/opencode/service.json`) and reject a registration owned by another process.

## State and logs

- `~/.local/state/opencode/overage-guard.json` (honours `XDG_STATE_HOME`): closed gates and time-limited allowances, as session, credential and model IDs plus reset times. Usage records are not saved, so a restart reads them again. No tokens. Malformed state fails closed rather than being discarded.
- `~/.local/share/opencode/overage-guard.log` (honours `XDG_DATA_HOME`): guard errors, failed usage reads and event-stream reconnects only.

Pending forms live in the OpenCode process. After a restart, the next request in a paused family recreates the missing form before proceeding.

## Tests

```
bun test
bunx tsc --noEmit
```

`guard.test.ts` drives the state machine and the usage record through a fake host; `plugin.test.ts` runs the hooks with a fake OpenCode and a fake usage endpoint; `adapters.test.ts` covers header parsing with captured header sets; `host.test.ts` runs the form and persistence path against a local HTTP server.
