# session-account

Runs one thread on a different saved account of the same provider while every other thread stays on the default account. OpenCode's own account switch is global: it changes every thread on every server that shares the database.

Requires OpenCode 2.6.7 or later and at least two saved accounts for a provider.

## Usage

- **TUI:** run `/account` and pick an account, or **Follow default** to undo. From the home screen it starts a new thread, so the first message already uses the chosen account.
- **Any client:** ask the agent, for example "switch this thread to my Personal account" or "put this thread back on the default account". It calls the `switch_account` tool.

A pin lasts until it is changed. Subagents use their parent thread's account, and a fork starts with a copy of the pin.

If the pinned account is removed, can't sign in, or runs out of usage, the thread returns to the default account, retries the request and adds a notice to the transcript. It does not go back to the pinned account by itself.

## Limits

- Both accounts must sign in the same way: subscription to subscription, or API key to API key. Anthropic is the exception when `opencode-claude-auth` is installed, which sends each request in the format its account needs, so a thread can use an API key while the default account is a subscription, and the other way round.
- While the default Anthropic account is a subscription, OpenCode shows no cost for any Claude thread, including one that uses an API key and is billed for it.
- Providers that sign requests instead of sending a token, such as Amazon Bedrock, can't be switched. The thread falls back to the default account with a notice.
- The model list and model settings still come from the default account.
- Only a thread's own model requests are switched. Image and video generation use the default account.
- Prompt caches belong to an account, so the first request after a switch re-reads the whole thread uncached.

## How it works

OpenCode picks a credential per provider and gives plugins no way to choose one per session. The plugin rewrites each outgoing request instead: it finds the default account's token and saved account identifiers in the headers and URL and replaces them with the pinned account's (`swap.ts`). The swap has no provider-specific code. `canReplace` in `rpc.ts` lists the providers that can mix subscriptions and API keys. It covers HTTP requests and the WebSocket connection OpenAI uses.

Pins are stored in the root session's metadata as `sessionAccount: { [integrationID]: credentialID }`.

Plugins that read the active connection can ask for a session's account instead through the `session-account` RPC method `connection` (`rpc.ts`). `overage-guard` and `opencode-claude-auth` do, and use the active connection when this plugin isn't installed.
