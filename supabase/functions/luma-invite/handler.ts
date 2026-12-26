// Sends one invitation mail for the portal, which alone holds LUMA_INVITE_KEY and vouches for the inviter. The link
// starts with LUMA_PORTAL, never with an address from the caller. Nothing is stored but the owner's hash and a time,
// for the limits. Neither an address nor the mail provider's answer is logged or returned.
import { hidden, type Invitation, invitation } from "./mail.ts"

type Environment = (name: string) => string | undefined
type Fetch = typeof fetch

const MAX_BODY = 8192
const HEX = /^[a-f0-9]{64}$/
const CODE = /^[0-9A-HJKMNP-TV-Z]{24}$/
const ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/
const ORIGIN = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Cache-Control": "no-store", ...(body !== undefined && { "Content-Type": "application/json" }) },
  })

async function bodyOf(request: Request): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let raw = "", bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_BODY) {
      await reader.cancel()
      return null
    }
    raw += decoder.decode(value, { stream: true })
  }
  return JSON.parse(raw + decoder.decode())
}

async function same(said: string, expected: string) {
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))
  const a = await digest(said), b = await digest(expected)
  return a.reduce((differ, byte, i) => differ | (byte ^ b[i]), 0) === 0
}

const address = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && ADDRESS.test(value) && value.search(hidden) < 0

function parsed(value: unknown) {
  const said = Object(value)
  const inviter = Object(said.inviter)
  if (
    typeof said.owner !== "string" || !HEX.test(said.owner) ||
    typeof inviter.name !== "string" || !address(inviter.email) || !address(said.to) ||
    typeof said.code !== "string" || !CODE.test(said.code) ||
    !Array.isArray(said.machines) || !said.machines.every((name: unknown) => typeof name === "string") ||
    !["off", "view", "edit"].includes(said.level)
  ) return null
  return { ...said, inviter } as Omit<Invitation, "portal"> & { owner: string }
}

export async function handle(request: Request, env: Environment, send: Fetch = fetch): Promise<Response> {
  if (request.method !== "POST") return reply(405)
  const off = () => reply(503, { reason: "off" })
  let service: string | undefined, modern: string | undefined
  try {
    modern = JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}").default
    service = modern || env("SUPABASE_SERVICE_ROLE_KEY")
  } catch {
    return off()
  }
  const project = env("SUPABASE_URL")
  const provider = env("RESEND_API_KEY"), from = env("LUMA_INVITE_FROM"), expected = env("LUMA_INVITE_KEY")
  const portal = env("LUMA_PORTAL")?.replace(/\/$/, "")
  if (!project || !service || !provider || !from || !expected || !portal || !ORIGIN.test(portal)) return off()
  const said = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "")
  if (!await same(said, expected)) return reply(401)
  const asked = parsed(await bodyOf(request).catch(() => null))
  if (!asked) return reply(400)
  const failed = () => reply(503, { reason: "failed" })
  try {
    const mail = invitation({ ...asked, portal })
    // Both calls together end within the ten seconds that the portal waits.
    const taken = await send(new URL("/rest/v1/rpc/invite_mail_take", project), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Profile": "luma",
        apikey: service,
        ...(!modern && { Authorization: "Bearer " + service }),
      },
      body: JSON.stringify({ p_owner: asked.owner }),
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    })
    if (!taken.ok) {
      await taken.body?.cancel().catch(() => {})
      return failed()
    }
    const limit = await taken.json()
    if (limit !== "ok") return ["soon", "day", "busy"].includes(limit) ? reply(429, { reason: limit }) : failed()
    const went = await send("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + provider, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: asked.to, ...mail }),
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    })
    await went.body?.cancel().catch(() => {})
    return went.ok ? reply(200, { sent: true }) : failed()
  } catch {
    return failed()
  }
}
