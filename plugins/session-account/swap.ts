import type { Plugin } from "@opencode/plugin"

type Context = Parameters<Plugin.Plugin["setup"]>[0]
export type Credential = NonNullable<Awaited<ReturnType<Context["integration"]["connection"]["resolve"]>>>

export interface Target {
  url: string
  headers: Record<string, string>
}

// Shorter values, such as a region or a flag, could match unrelated text in a URL.
const MIN_IDENTIFIER = 8

const secret = (credential: Credential) => {
  if (credential.type === "oauth") return credential.access
  if (credential.type === "key") return credential.key
}

/**
 * Rewrites a request built with one credential to use another, by replacing the first credential's token and saved
 * account identifiers wherever they appear. Returns undefined when the request does not carry the first credential's
 * token, which means the provider authenticates some other way (request signing, a configured key).
 */
export function swapCredential(target: Target, from: Credential | undefined, to: Credential): Target | undefined {
  const next = secret(to)
  if (!next) return undefined
  const carries = (value: string) => Object.values(target.headers).some((header) => header.includes(value))
  // Another plugin already authenticated this request as the pinned account.
  if (carries(next)) return target
  const previous = from && secret(from)
  if (!previous || from.type !== to.type) return undefined
  if (!carries(previous) && !target.url.includes(previous)) return undefined

  let url = target.url.replaceAll(previous, next)
  const headers = Object.fromEntries(
    Object.entries(target.headers).map(([name, value]) => [name, value.replaceAll(previous, next)]),
  )
  for (const [key, value] of Object.entries(from.metadata ?? {})) {
    if (typeof value !== "string" || value.length < MIN_IDENTIFIER) continue
    const replacement = to.metadata?.[key]
    for (const [name, header] of Object.entries(headers)) {
      if (header !== value) continue
      if (typeof replacement === "string") headers[name] = replacement
      else delete headers[name]
    }
    if (typeof replacement === "string") url = url.replaceAll(value, replacement)
  }
  return { url, headers }
}
