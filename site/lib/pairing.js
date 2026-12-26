// @ts-check
// One way to pair. One side shows a code and offers its challenge (the hash of the verifier that the code gives); the
// other side looks at who offers it, then takes it, which puts both sides into one account. A code of a computer
// that was made the old way (startDevice) is one of these offers too, so that a browser takes it the same way.
// Everything here lives in memory: the open offers, the pins that only one computer may join, and which sides of an
// account are near. None of it is written to a store or a log. The code itself never comes here.
import {createHmac, timingSafeEqual} from 'node:crypto'

const offerLifetime = 5 * 60000
// What a taken code has left to be finished.
const takenLifetime = 60000
const nearLifetime = 150000
const untilRemoved = Date.UTC(9999, 11, 31)

const hex32 = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
const hex64 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const secretText = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const nameText = value => typeof value === 'string' && !!value.trim() && value.length <= 80 && !/\p{C}/u.test(value)
const checks = {
  challenge: hex64,
  verifier: secretText,
  key: secretText,
  pin: hex64,
  box: value => typeof value === 'string' && /^[A-Za-z0-9_-]{38,65536}$/.test(value),
  label: value => ['macos', 'windows', 'linux'].includes(value),
  name: nameText,
  proof: value => typeof value === 'string' && value.length <= 2048 && /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(value),
  paired: value => typeof value === 'boolean',
  joined: value => typeof value === 'boolean',
  gone: value => value === true,
  id: hex32,
  ids: value => Array.isArray(value) && value.length <= 64 && value.every(hex32)
}
/** @type {Record<string, {need: string[], may?: string[]}>} */
export const pairFields = {
  offerPair: {need: ['challenge'], may: ['label', 'name', 'key', 'proof', 'paired', 'joined']},
  lookPair: {need: ['challenge'], may: ['key']},
  takePair: {need: ['challenge'], may: ['label', 'name', 'key', 'proof', 'paired', 'joined']},
  waitPair: {need: ['verifier']},
  cancelPair: {need: ['verifier']},
  near: {need: ['name', 'ids'], may: ['id', 'key', 'gone']},
  createJoin: {need: ['key', 'pin', 'challenge']},
  joinMac: {need: ['key', 'pin', 'box']}
}
export function validPair(body) {
  const {need, may = []} = pairFields[body.op]
  return (
    need.every(name => Object.hasOwn(body, name)) &&
    Object.entries(body).every(
      ([name, value]) => name === 'op' || ([...need, ...may].includes(name) && checks[name](value))
    )
  )
}

/**
 * @param {{
 *   secret: Buffer, now: () => number, random: (size: number) => Buffer, offers: Map<string, any>, routes: any,
 *   account: (req: any) => Promise<any>, limit: (name: string, max: number) => void,
 *   proof: (name: string, value: string) => string, digest: (value: string) => string,
 *   methods: (auth: any) => Promise<any>, universe: (auth: any) => string | undefined,
 *   requireThat: (ok: any, status?: number) => void, refuse: (status: number, code: string) => Error
 * }} parts
 */
export function createPairing(parts) {
  const {secret, now, random, offers, routes, account, limit, proof, digest, requireThat, refuse} = parts
  // challenge -> the two computers of a pairing between computers. pin -> the only computer that may join it.
  const pairs = new Map(),
    joins = new Map(),
    near = new Map(),
    identities = new Map()
  const machineId = (/** @type {string} */ key) => proof('machine', key).slice(0, 32)
  const token = () => random(32).toString('base64url')

  const mac = payload =>
    createHmac('sha256', secret)
      .update('tasks:v1:identity:' + payload)
      .digest('hex')
  // What a computer of an account shows for whose it is: it keeps the text and cannot change it.
  function signIdentity(identity) {
    const payload = Buffer.from(JSON.stringify(identity)).toString('base64url')
    return payload + '.' + mac(payload)
  }
  function readIdentity(text) {
    const [payload, tag] = String(text).split('.')
    const expected = Buffer.from(mac(payload))
    requireThat(tag?.length === expected.length && timingSafeEqual(Buffer.from(tag), expected))
    return JSON.parse(Buffer.from(payload, 'base64url').toString())
  }
  const identityOf = auth => ({
    account: auth.user.account,
    ...(typeof auth.email === 'string' ? {email: auth.email.slice(0, 320)} : {}),
    ...(typeof auth.name === 'string' ? {name: auth.name} : {}),
    ...(parts.universe(auth) ? {universeAccount: parts.universe(auth)} : {})
  })

  function sweep() {
    routes.sweep()
    const at = now()
    for (const map of [offers, pairs, joins]) for (const [id, row] of map) if (row.until <= at) map.delete(id)
    for (const [owner, rows] of near) {
      for (const [id, row] of rows) if (row.until <= at) rows.delete(id)
      if (!rows.size) near.delete(owner)
    }
    for (const [owner, row] of identities) if (row.until <= at) identities.delete(owner)
  }

  // Who asks: a signed-in browser, a computer with its key, or a computer that has no registration yet.
  async function asker(req, b) {
    if (req.headers.origin !== undefined) {
      const auth = await account(req)
      return {browser: true, owner: auth.user.account, by: 'b:' + auth.user.session, auth}
    }
    if (!b.key) return {by: null}
    const key = proof('key', b.key)
    requireThat(routes.key(key))
    const owner = routes.computer(key)?.owner
    const identity = b.proof ? readIdentity(b.proof) : null
    requireThat(!identity || identity.account === owner)
    return {key, owner, identity, by: 'k:' + key}
  }
  function rate(req, who) {
    if (who.browser) limit('pair:' + who.owner, 12)
    else if (who.key) limit('pair:' + who.key, 12)
    else limit('pairSource:' + proof('source', req.clientAddress || req.socket?.remoteAddress || 'local'), 30)
  }

  // A wrong code, an expired one, a used one and one of another account get the same answer.
  function read(who, challenge) {
    const entry = offers.get(challenge)
    requireThat(entry && !entry.taken && !entry.owner && entry.until > now())
    const offered = entry.from === 'browser' ? entry.identity.account : entry.key && routes.computer(entry.key)?.owner
    if (who.browser) {
      if (entry.from === 'browser') {
        requireThat(offered === who.owner)
        throw refuse(409, 'other_browser')
      }
      requireThat(!offered || offered === who.owner)
      return {entry, offered}
    }
    // Made by a Mac before the update: it makes an invitation for a browser alone.
    if (!entry.from) throw refuse(409, 'update_needed')
    requireThat(!who.key || entry.key !== who.key)
    requireThat(!who.owner || !offered || offered === who.owner)
    if (!who.owner) {
      if (!offered) throw refuse(409, 'no_account')
      if (!entry.identity) throw refuse(409, 'no_proof')
    } else if (!offered && !who.identity) throw refuse(409, 'no_proof')
    return {entry, offered}
  }

  // The registration of a computer, as finishDevice makes it.
  function register(key, label, owner) {
    const registration = key ? null : token()
    const id = key || proof('key', String(registration))
    routes.commit((keys, pins, machines) => {
      if (!key) {
        requireThat(keys.size < 128, 429)
        keys.set(id, untilRemoved)
      }
      requireThat(keys.has(id))
      const known = machines.get(id)
      requireThat(!known || known.owner === owner, 403)
      machines.set(id, {owner, label})
    })
    return {key: id, registered: registration ? {key: registration, expires: untilRemoved} : {}}
  }
  const profile = (identity, methods) => ({
    ...(identity.email ? {email: identity.email} : {}),
    ...(identity.name ? {name: identity.name} : {}),
    ...(identity.universeAccount ? {universeAccount: identity.universeAccount} : {}),
    ...(methods ? {methods} : {}),
    proof: signIdentity(identity)
  })

  async function offer(who, b) {
    requireThat(!offers.has(b.challenge), 409)
    // One open code for a side.
    if (who.by) for (const [id, row] of offers) if (row.by === who.by) offers.delete(id)
    requireThat(offers.size < 256, 429)
    const entry = {by: who.by, until: now() + offerLifetime}
    if (who.browser) {
      const methods = await parts.methods(who.auth)
      Object.assign(entry, {from: 'browser', identity: identityOf(who.auth), methods, name: b.name})
      entry.until = Math.min(entry.until, who.auth.user.expires)
    } else {
      requireThat(b.label && typeof b.paired === 'boolean', 400)
      Object.assign(entry, {
        from: 'mac',
        key: who.key || null,
        label: b.label,
        name: b.name,
        paired: b.paired,
        joined: b.joined === true,
        identity: who.identity || null,
        pool: null
      })
    }
    offers.set(b.challenge, entry)
    return {ok: true, expires: entry.until}
  }

  async function take(who, b) {
    const {entry, offered} = read(who, b.challenge)
    if (who.browser) {
      const methods = await parts.methods(who.auth)
      requireThat(read(who, b.challenge).entry === entry)
      // What claimDevice writes: the computer learns it at finishDevice or waitPair.
      const identity = identityOf(who.auth)
      Object.assign(entry, {
        owner: who.owner,
        email: identity.email,
        name: identity.name,
        universeAccount: identity.universeAccount,
        methods,
        computerName: entry.name,
        until: Math.min(entry.until, who.auth.user.expires, now() + takenLifetime)
      })
      const linked = !!entry.key && routes.linked().some(([, g]) => g.key === entry.key && g.link.account === who.owner)
      return {ok: true, linked, ...(entry.computerName ? {peerName: entry.computerName} : {})}
    }
    requireThat(b.label && typeof b.paired === 'boolean', 400)
    const owner = who.owner || offered
    const identity = who.owner ? who.identity || entry.identity : entry.identity
    // The side that is registered now learns whose it is, so somebody has to have shown that.
    requireThat(identity?.account === owner || (who.owner && offered), 409)
    const browser = entry.from === 'browser'
    const taker = register(who.key, b.label, owner)
    const mine = {peer: browser ? 'browser' : 'mac', ...(entry.name ? {peerName: entry.name} : {})}
    const theirs = {peer: 'mac', ...(b.name ? {peerName: b.name} : {})}
    let takerMain = true
    if (!browser) {
      const offerer = register(entry.key, entry.label, owner)
      // A computer that works with another one already cannot join, then the one with pairings is the main one.
      const joined = b.joined === true
      takerMain = joined !== entry.joined ? joined : b.paired && !entry.paired
      const main = takerMain ? taker.key : offerer.key
      pairs.set(b.challenge, {main, joiner: takerMain ? offerer.key : taker.key, until: now() + offerLifetime})
      entry.taken = {
        role: takerMain ? 'join' : 'main',
        ...theirs,
        id: machineId(offerer.key),
        ...offerer.registered,
        ...(identity ? profile(identity, entry.methods) : {})
      }
    } else entry.taken = {done: true, ...theirs}
    entry.until = now() + takenLifetime
    return {
      role: takerMain ? 'main' : 'join',
      ...mine,
      id: machineId(taker.key),
      ...taker.registered,
      ...(identity ? profile(identity, entry.methods) : {})
    }
  }

  async function wait(who, b) {
    const challenge = digest(b.verifier),
      entry = offers.get(challenge)
    requireThat(entry && entry.until > now())
    requireThat(who.browser ? entry.from === 'browser' && entry.identity.account === who.owner : entry.from === 'mac')
    if (entry.taken) {
      offers.delete(challenge)
      return entry.taken
    }
    if (!entry.owner) return {pending: true}
    // A browser took the computer's code: the computer is registered now, as at finishDevice.
    requireThat(!entry.key || !routes.computer(entry.key) || routes.computer(entry.key).owner === entry.owner, 409)
    const made = register(entry.key, entry.label, entry.owner)
    offers.delete(challenge)
    const identity = {
      account: entry.owner,
      ...(entry.email ? {email: entry.email} : {}),
      ...(entry.name ? {name: entry.name} : {}),
      ...(entry.universeAccount ? {universeAccount: entry.universeAccount} : {})
    }
    return {
      role: 'main',
      peer: 'browser',
      id: machineId(made.key),
      ...made.registered,
      ...profile(identity, entry.methods)
    }
  }

  // Sides of one account that are open now and are not paired: the id, the kind and the name, nothing else.
  function report(who, b) {
    requireThat(who.owner)
    const id = who.browser ? b.id : machineId(who.key)
    requireThat(id, 400)
    limit('near:' + who.owner, 120)
    let rows = near.get(who.owner)
    if (b.gone) {
      rows?.delete(id)
      return {found: []}
    }
    if (!rows) {
      requireThat(near.size < 256, 429)
      near.set(who.owner, (rows = new Map()))
    }
    requireThat(rows.has(id) || rows.size < 32, 429)
    const kind = who.browser ? 'browser' : 'mac'
    const paired = new Set(b.ids)
    rows.set(id, {kind, name: b.name, paired, until: now() + nearLifetime})
    if (who.browser) identities.set(who.owner, {identity: identityOf(who.auth), until: now() + nearLifetime})
    const found = [...rows]
      .filter(
        ([other, row]) =>
          other !== id && !paired.has(other) && !row.paired.has(id) && !(kind === 'browser' && row.kind === 'browser')
      )
      .map(([other, row]) => ({id: other, kind: row.kind, name: row.name}))
    const seen = !who.browser && identities.get(who.owner)
    return {found, ...(seen ? {proof: signIdentity(seen.identity)} : {})}
  }

  return {
    signIdentity,
    readIdentity,
    machineId,
    // The route of an invitation for one computer takes its first message from that computer alone.
    joiner: pin => joins.get(pin)?.joiner,
    joined: pin => joins.delete(pin),
    createJoin(b) {
      sweep()
      const key = proof('key', b.key),
        pair = pairs.get(b.challenge)
      requireThat(pair && pair.main === key && routes.key(key))
      pairs.delete(b.challenge)
      joins.set(proof('pin', b.pin), {joiner: pair.joiner, until: now() + offerLifetime})
      return key
    },
    async run(req, b) {
      sweep()
      const who = await asker(req, b)
      if (b.op === 'near') return report(who, b)
      if (b.op === 'waitPair' || b.op === 'cancelPair') {
        limit('pairWait:' + (who.by || proof('source', req.clientAddress || req.socket?.remoteAddress || 'local')), 90)
        if (b.op === 'waitPair') return wait(who, b)
        const challenge = digest(b.verifier)
        if (!offers.get(challenge)?.taken) offers.delete(challenge)
        return {ok: true}
      }
      rate(req, who)
      if (b.op === 'offerPair') return offer(who, b)
      if (b.op === 'takePair') return take(who, b)
      const {entry} = read(who, b.challenge)
      return {
        from: entry.from === 'browser' ? 'browser' : 'mac',
        ...(entry.name ? {peerName: entry.name} : {}),
        ...(!who.browser && !who.owner ? {email: entry.identity.email} : {})
      }
    }
  }
}
