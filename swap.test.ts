import { describe, expect, test } from "bun:test"
import { swapCredential, type Credential } from "./swap.ts"

const oauth = (access: string, metadata?: Record<string, unknown>) =>
  ({ type: "oauth", methodID: "login", access, refresh: "r", expires: 0, metadata }) as Credential
const key = (value: string) => ({ type: "key", key: value }) as Credential

describe("swapCredential", () => {
  test("replaces a bearer token and leaves other headers alone", () => {
    const target = { url: "https://api.test/v1", headers: { authorization: "Bearer work-token", accept: "*/*" } }
    expect(swapCredential(target, oauth("work-token"), oauth("home-token"))).toEqual({
      url: "https://api.test/v1",
      headers: { authorization: "Bearer home-token", accept: "*/*" },
    })
  })

  test("replaces an API key in whichever header or query string carries it", () => {
    const target = { url: "https://api.test/v1?key=work-key", headers: { "x-api-key": "work-key" } }
    expect(swapCredential(target, key("work-key"), key("home-key"))).toEqual({
      url: "https://api.test/v1?key=home-key",
      headers: { "x-api-key": "home-key" },
    })
  })

  test("replaces account identifiers saved with the credential, as OpenAI and Cloudflare send them", () => {
    const from = oauth("work-token", { accountID: "acct-work-1" })
    const headers = { authorization: "Bearer work-token", "chatgpt-account-id": "acct-work-1" }
    const url = "https://api.test/accounts/acct-work-1/run"
    expect(swapCredential({ url, headers }, from, oauth("home-token", { accountID: "acct-home-1" }))).toEqual({
      url: "https://api.test/accounts/acct-home-1/run",
      headers: { authorization: "Bearer home-token", "chatgpt-account-id": "acct-home-1" },
    })
    expect(swapCredential({ url: "https://api.test", headers }, from, oauth("home-token"))?.headers).toEqual({
      authorization: "Bearer home-token",
    })
  })

  test("keeps a request another plugin already authenticated as the pinned account", () => {
    const target = { url: "https://api.test", headers: { authorization: "Bearer home-token" } }
    expect(swapCredential(target, key("work-key"), oauth("home-token"))).toBe(target)
  })

  test("refuses a request that doesn't carry the default token, or accounts of different kinds", () => {
    const signed = { url: "https://api.test", headers: { authorization: "AWS4-HMAC-SHA256 abc" } }
    expect(swapCredential(signed, key("work-key"), key("home-key"))).toBeUndefined()
    const target = { url: "https://api.test", headers: { authorization: "Bearer work-token" } }
    expect(swapCredential(target, oauth("work-token"), key("home-key"))).toBeUndefined()
    expect(swapCredential(target, undefined, oauth("home-token"))).toBeUndefined()
  })
})
