// @ts-check
// The grant challenge of Contract 5.5: the portal proves to the coordinator that its owner, signed in at most
// five minutes ago, approved one exact grant. It stores and sees digests, a kind, an ID and a number.
import {freshSignIn} from './auth.js'

const lifetime = 5 * 60000,
  claimedLifetime = 60000
const kinds = ['grant', 'change', 'resume', 'press']
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const secret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const bound = ['kind', 'grant', 'connection', 'revision']
const checks = {
  key: secret,
  verifier: secret,
  challenge: hex,
  grant: hex,
  shown: hex,
  kind: value => kinds.includes(value),
  connection: value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value),
  revision: value => Number.isSafeInteger(value) && value >= 1
}

export const grantFields = {
  startGrant: ['key', 'challenge', ...bound, 'shown'],
  readGrant: ['challenge'],
  claimGrant: ['challenge', ...bound],
  finishGrant: ['key', 'verifier']
}
export const validGrant = body =>
  Object.keys(body).length === 1 + grantFields[body.op].length &&
  grantFields[body.op].every(name => Object.hasOwn(body, name) && checks[name](body[name]))

export class Refused extends Error {
  constructor(status) {
    super()
    this.status = status
  }
}
function requireThat(ok, status = 403) {
  if (!ok) throw new Refused(status)
}

// Entries stand in this Map alone. A restart drops them and the coordinator starts again.
export function createGrants({now, limit, proof, routes, account, digest}) {
  const entries = new Map()
  const sweep = () => {
    for (const [challenge, entry] of entries) if (entry.until <= now()) entries.delete(challenge)
  }
  const owned = entry => routes.computer(entry.machine)?.owner === entry.owner
  const values = entry => Object.fromEntries([...bound, 'shown'].map(name => [name, entry[name]]))

  function start(body) {
    const machine = proof('key', body.key),
      owner = routes.computer(machine)?.owner
    requireThat(routes.key(machine) && owner)
    limit('grantStart:' + machine, 12)
    sweep()
    requireThat(!entries.has(body.challenge), 409)
    requireThat(entries.size < 128 && [...entries.values()].filter(e => e.machine === machine).length < 4, 429)
    const expires = now() + lifetime
    entries.set(body.challenge, {machine, owner, ...values(body), until: expires})
    return {ok: true, expires}
  }

  function finish(body) {
    sweep()
    const challenge = digest(body.verifier),
      entry = entries.get(challenge)
    requireThat(entry && entry.machine === proof('key', body.key) && routes.key(entry.machine) && owned(entry))
    if (!entry.approvedAt) return {pending: true}
    entries.delete(challenge)
    return {ok: true, ...values(entry), signedInAt: entry.signedInAt, approvedAt: entry.approvedAt}
  }

  return async function run(req, body) {
    const {op} = body
    if (op === 'startGrant' || op === 'finishGrant') {
      requireThat(!req.headers.origin)
      return op === 'startGrant' ? start(body) : finish(body)
    }
    // Nothing is awaited after the account, so a claim is taken once.
    const {user, signedInAt} = await account(req)
    if (op === 'claimGrant') limit('grantClaim:' + user.account, 12)
    sweep()
    const entry = entries.get(body.challenge)
    requireThat(entry && entry.owner === user.account && owned(entry), 404)
    const at = now(),
      fresh = freshSignIn(signedInAt, at)
    if (op === 'readGrant') return {...values(entry), expires: entry.until, fresh, claimed: !!entry.approvedAt}
    requireThat(fresh, 401)
    requireThat(bound.every(name => body[name] === entry[name]) && !entry.approvedAt, 409)
    Object.assign(entry, {signedInAt, approvedAt: at, until: Math.min(entry.until, user.expires, at + claimedLifetime)})
    return {ok: true}
  }
}
