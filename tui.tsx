/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { For, Show, createMemo, createSignal } from "solid-js"

/** Accounts the session-account plugin pinned this thread to, stored on the root session by integration ID. */
function pins(context: Plugin.Context, sessionID: string): Record<string, unknown> {
  const root = context.data.session.get(context.data.session.root(sessionID))
  const value = root?.metadata?.sessionAccount
  return value && typeof value === "object" ? { ...value } : {}
}

export default Plugin.define({
  id: "active-provider-account",
  setup(context) {
    if (context.options.enabled === false) return

    const location = context.location ?? context.data.location.default()
    const [revision, setRevision] = createSignal(0)
    const sync = async () => {
      context.data.location.integration.invalidate(location)
      await context.data.location.integration.sync(location)
      setRevision((value) => value + 1)
    }

    const stop = context.data.listen(({ details }) => {
      if (details.type === "credential.updated" || details.type === "credential.switched") void sync()
    })
    void sync()

    const release = context.ui.slot({
      prepend: "sidebar.content",
      render: (input) => {
        const accounts = createMemo(() => {
          revision()
          const pinned = pins(context, input.sessionID)
          return (context.data.location.integration.list(location) ?? []).flatMap((integration) => {
            const credentials = integration.connections.filter((connection) => connection.type === "credential")
            if (credentials.length < 2) return []
            const own = credentials.find((credential) => credential.id === pinned[integration.id])
            const shown = own ?? credentials[0]
            return shown ? [`${integration.name} · ${shown.label}${own ? " (this thread)" : ""}`] : []
          })
        })

        return (
          <Show when={accounts().length > 0}>
            <box flexDirection="column">
              <text fg={context.theme.text.base}>
                <b>Accounts</b>
              </text>
              <For each={accounts()}>
                {(account) => <text fg={context.theme.text.muted}>{account}</text>}
              </For>
            </box>
          </Show>
        )
      },
    })

    return () => {
      stop()
      release()
    }
  },
})
