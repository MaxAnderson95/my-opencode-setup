import type { IntegrationInfo } from "@opencode/client"
import { Plugin } from "@opencode/plugin/tui"
import { readPins, SessionAccountRpc, type CredentialConnection, type SetInput } from "./rpc.ts"

export interface Choice {
  title: string
  value: string
  category: string
  description?: string
  footer?: string
  target: Omit<SetInput, "sessionID">
}

/**
 * Picker rows for every provider with at least two accounts that sign in the same way as the default one, the
 * current model's provider first.
 */
export function choices(
  integrations: readonly Pick<IntegrationInfo, "id" | "name" | "connections">[],
  pins: Readonly<Record<string, string>>,
  currentProvider?: string,
): Choice[] {
  return integrations
    .toSorted((a, b) => Number(b.id === currentProvider) - Number(a.id === currentProvider))
    .flatMap((integration) => {
      // The host lists the default connection first.
      const active = integration.connections[0]
      const kind = active?.type === "credential" ? active.method : "key"
      const accounts = integration.connections.filter(
        (item): item is CredentialConnection => item.type === "credential" && item.method === kind,
      )
      if (accounts.length < 2) return []
      const pinned = accounts.find((item) => item.id === pins[integration.id])
      const row = (credentialID: string | null) => ({
        value: `${integration.id}/${credentialID ?? "default"}`,
        category: integration.name,
        target: { integrationID: integration.id, credentialID },
        ...(credentialID === (pinned?.id ?? null) ? { footer: "this thread" } : {}),
      })
      return [
        {
          ...row(null),
          title: "Follow default",
          description: active.type === "credential" ? active.label : active.name,
        },
        ...accounts.map((item) => ({ ...row(item.id), title: item.label })),
      ]
    })
}

function reason(error: unknown): string {
  // RPC failures arrive as plain `{ type, message }` objects.
  if (error && typeof error === "object" && "message" in error) return String(error.message)
  return String(error)
}

async function pick(context: Plugin.Context) {
  const route = context.ui.router.current()
  const shown = route.type === "session" ? route.sessionID : undefined
  if (shown) await context.data.session.sync(shown)
  const root = shown && context.data.session.root(shown)
  if (root && root !== shown) await context.data.session.sync(root)
  const session = root ? context.data.session.get(root) : undefined
  const location = session?.location ?? context.location ?? context.data.location.default()

  context.data.location.integration.invalidate(location)
  await context.data.location.integration.sync(location)
  const model = context.ui.model.current()
  const options = choices(
    context.data.location.integration.list(location) ?? [],
    readPins(session?.metadata),
    model?.providerID,
  )
  if (!options.length) {
    context.ui.toast.show({ message: "No provider has another saved account to switch to.", variant: "info" })
    return
  }

  const value = await context.ui.dialog.select({
    title: root ? "Account for this thread" : "Account for a new thread",
    options,
    current: options.find((item) => item.footer)?.value,
  })
  const target = options.find((item) => item.value === value)?.target
  if (!target) return

  // From the home screen, start the thread now so its first message already uses the chosen account.
  const sessionID =
    root ??
    (
      await context.client.session.create({
        location: { directory: location.directory },
        ...(model ? { model: { id: model.modelID, providerID: model.providerID, variant: model.variant } } : {}),
      })
    ).id
  const message = await context.client.rpc(SessionAccountRpc).set({ sessionID, ...target }, { location })
  if (!root) context.ui.router.navigate({ type: "session", sessionID })
  context.ui.toast.show({ message: String(message), variant: "success" })
}

export default Plugin.define({
  id: "session-account",
  setup(context) {
    return context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "session-account.switch",
              title: "Switch account for this thread",
              group: "Session",
              palette: true,
              slash: { name: "account" },
              run: () =>
                pick(context).catch((error) =>
                  context.ui.toast.show({ title: "Account not switched", message: reason(error), variant: "error" }),
                ),
            },
          ],
        }))
        return null
      },
    })
  },
})
