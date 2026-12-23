import type { ConnectionInfo } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import { METADATA_KEY, readPins, type CredentialConnection } from "./rpc.ts"
import type { Credential } from "./swap.ts"

export type Context = Pick<Parameters<Plugin.Plugin["setup"]>[0], "integration" | "session">

export interface Pinned {
  connection: CredentialConnection
  credential: Credential
}

/** An expected refusal, with a message written for the user. */
export class Refused extends Error {}

/** Owns which saved account each thread uses. A thread is a root session with its subagents. */
export interface Accounts {
  /** Integrations with at least two saved accounts, and the account this session's thread is pinned to on each. */
  list(sessionID: string): Promise<{ id: string; name: string; accounts: CredentialConnection[]; pinned?: string }[]>
  /** Pins the thread, or returns it to the default with `null`. Resolves to a sentence for the user. */
  set(sessionID: string, integrationID: string, credentialID: string | null): Promise<string>
  /** The usable account a session is pinned to. An account that can't be used falls back to the default first. */
  pinned(sessionID: string, integrationID: string): Promise<Pinned | undefined>
  /**
   * Returns the thread to the default account, unless it already left the pinned one, and tells the user why. False
   * when there is nothing to fall back to because the pinned account is also the default.
   */
  fallBack(sessionID: string, integrationID: string, pinned: { id: string; label?: string }, reason: string): Promise<boolean>
}

// Every location's plugin instance shares this process and can write the same session.
let writes: Promise<unknown> = Promise.resolve()

export function createAccounts(ctx: Context): Accounts {
  const root = async (sessionID: string) => {
    let session = await ctx.session.get({ sessionID })
    while (session.parentID) session = await ctx.session.get({ sessionID: session.parentID })
    return session
  }

  const integration = async (integrationID: string) => {
    const { data } = await ctx.integration.get({ integrationID })
    return {
      id: data.id,
      name: data.name,
      // The host lists the default connection first.
      active: data.connections[0],
      accounts: data.connections.filter((item): item is CredentialConnection => item.type === "credential"),
    }
  }

  const label = (connection: { type: string; label?: string; name?: string } | undefined) =>
    connection?.label ?? connection?.name ?? "none"

  // Requests are built for the default account's kind of login, so only an account of the same kind can replace it.
  const replaces = (account: CredentialConnection, active: ConnectionInfo | undefined) =>
    account.method === (active?.type === "credential" ? active.method : "key")

  /** Applies `change` to the thread's pin. Metadata updates replace the whole object, so each one re-reads it first. */
  const write = (sessionID: string, integrationID: string, change: (current?: string) => string | undefined) => {
    const result = writes.then(async () => {
      const session = await root(sessionID)
      const pins = readPins(session.metadata)
      const current = pins[integrationID]
      const next = change(current)
      if (next === current) return { rootID: session.id, changed: false }
      if (next) pins[integrationID] = next
      else delete pins[integrationID]
      const metadata = { ...session.metadata, [METADATA_KEY]: pins }
      await ctx.session.update({ sessionID: session.id, metadata })
      return { rootID: session.id, changed: true }
    })
    writes = result.catch(() => {})
    return result
  }

  const fallBack: Accounts["fallBack"] = async (sessionID, integrationID, pinned, reason) => {
    const { name, active } = await integration(integrationID)
    if (active?.type === "credential" && active.id === pinned.id) return false
    // Subagents share the pin and can fail together; only the first one reports it.
    const { rootID, changed } = await write(sessionID, integrationID, (current) =>
      current === pinned.id ? undefined : current,
    )
    if (!changed) return true
    const account = pinned.label ? `${name} account "${pinned.label}"` : `The ${name} account this thread was using`
    const message = `${account} ${reason}. This thread now uses the default account, "${label(active)}".`
    await ctx.session.synthetic({
      sessionID: rootID,
      text: `<account-notice>${message} Mention this to the user in one sentence in your next reply. It needs no other action.</account-notice>`,
      description: message,
      resume: false,
    })
    return true
  }

  return {
    async list(sessionID) {
      const pins = readPins((await root(sessionID)).metadata)
      const { data } = await ctx.integration.list()
      return data.flatMap((item) => {
        const accounts = item.connections.filter(
          (connection): connection is CredentialConnection => connection.type === "credential",
        )
        return accounts.length < 2 ? [] : [{ id: item.id, name: item.name, accounts, pinned: pins[item.id] }]
      })
    },

    async set(sessionID, integrationID, credentialID) {
      const { name, active, accounts } = await integration(integrationID)
      if (credentialID === null) {
        await write(sessionID, integrationID, () => undefined)
        return `This thread follows the default ${name} account, "${label(active)}".`
      }
      const account = accounts.find((item) => item.id === credentialID)
      if (!account) throw new Refused(`That ${name} account is no longer saved.`)
      if (!replaces(account, active))
        throw new Refused(
          `"${account.label}" signs in a different way from the default ${name} account, "${label(active)}", so a thread can't switch to it.`,
        )
      await write(sessionID, integrationID, () => account.id)
      return `This thread uses the ${name} account "${account.label}". Other threads are unchanged.`
    },

    async pinned(sessionID, integrationID) {
      const id = readPins((await root(sessionID)).metadata)[integrationID]
      if (!id) return undefined
      const { active, accounts } = await integration(integrationID)
      const connection = accounts.find((item) => item.id === id)
      if (!connection) {
        await fallBack(sessionID, integrationID, { id }, "was removed")
        return undefined
      }
      if (!replaces(connection, active)) {
        await fallBack(sessionID, integrationID, connection, "signs in differently from the new default account")
        return undefined
      }
      const credential = await ctx.integration.connection.resolve(connection).catch(() => undefined)
      if (!credential) {
        await fallBack(sessionID, integrationID, connection, "couldn't sign in")
        return undefined
      }
      return { connection, credential }
    },

    fallBack,
  }
}
