import type { ConnectionInfo } from "@opencode/client"
import type { Rpc } from "@opencode/plugin/rpc"

/** Session metadata key holding a thread's pins: `{ [integrationID]: credentialID }`, on the root session. */
export const METADATA_KEY = "sessionAccount"

export type CredentialConnection = Extract<ConnectionInfo, { type: "credential" }>

export interface SetInput {
  sessionID: string
  integrationID: string
  /** `null` returns the thread to the default account. */
  credentialID: string | null
}

export interface ConnectionInput {
  sessionID: string
  integrationID: string
}

const text = { type: "string" } as const

export const SessionAccountRpc = {
  id: "session-account",
  methods: {
    /** Pins or unpins a thread. Returns the sentence to show the user. */
    set: {
      input: {
        type: "object",
        properties: {
          sessionID: text,
          integrationID: text,
          credentialID: { anyOf: [text, { type: "null" }] },
        },
        required: ["sessionID", "integrationID", "credentialID"],
        additionalProperties: false,
      },
      output: text,
      errors: { refused: { type: "object" } },
    },
    /**
     * The connection a session's requests use when its thread is pinned, or null when it follows the default.
     * For plugins that would otherwise read the active connection.
     */
    connection: {
      input: {
        type: "object",
        properties: { sessionID: text, integrationID: text },
        required: ["sessionID", "integrationID"],
        additionalProperties: false,
      },
      output: { anyOf: [{ type: "object" }, { type: "null" }] },
    },
  },
  events: {},
} as const satisfies Rpc.PortableDefinition

// Integrations with a plugin that sends each request in the format its thread's account needs. opencode-claude-auth does
// this for Anthropic, where a subscription and an API key differ in more than the token.
const MIXED_LOGINS = new Set(["anthropic"])

/** Whether a thread can use `account` while OpenCode builds its requests for `active`, the default connection. */
export function canReplace(
  integrationID: string,
  account: CredentialConnection,
  active: ConnectionInfo | undefined,
): boolean {
  if (account.method === (active?.type === "credential" ? active.method : "key")) return true
  return MIXED_LOGINS.has(integrationID) && account.method !== "external"
}

export function readPins(metadata: Readonly<Record<string, unknown>> | undefined): Record<string, string> {
  const value = metadata?.[METADATA_KEY]
  if (!value || typeof value !== "object") return {}
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
}
