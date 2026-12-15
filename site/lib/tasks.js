import {createHash, createHmac, randomBytes} from 'node:crypto'
import {constants,mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {signedInSubject, workspaceSession} from './auth.js'
import {transcripts} from './history.js'
import {supabaseAcl} from './acl.js'

const keyLifetime = 30 * 86400000
const shortLifetime = 5 * 60000
const maxResult = 768 * 1024
const maxPools = 16
const receiptLifetime = 120000
const token = () => randomBytes(32).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('hex')

class Failure extends Error {
  constructor(status) { super(); this.status = status }
}
function requireThat(ok, status = 403) {
  if (!ok) throw new Failure(status)
}

const fields = {
  issue: [], register: ['ticket'], create: ['key', 'pin'], activate: ['key', 'pin'],
  remove: ['key', 'pin'], disable: ['key'], peek: ['key'], receive: ['key'],
  result: ['key', 'id', 'box'], send: ['pin', 'box'],
  pools: [], link: ['pin', 'receipt', 'box'], leave: ['id'],
  transcript: ['id'], saveTranscript: ['id', 'revision', 'box']
}
const accountOps = new Set(['pools', 'link', 'leave', 'transcript', 'saveTranscript'])
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const identifier = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
// The server never interprets these ciphertexts. Clients verify the GCM tag.
function box(value, max) {
  return typeof value === 'string' && value.length >= 38 && value.length <= max &&
    /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, 'base64url').toString('base64url') === value
}
function valid(body) {
  if (!body || !Object.hasOwn(body, 'op') || typeof body.op !== 'string' || !Object.hasOwn(fields, body.op)) return false
  const conditional = ['transcript','saveTranscript'].includes(body.op) && Object.hasOwn(body,'baseHash')
  const names = conditional ? ['id','revision','baseHash',...(body.op==='saveTranscript'?['box']:[])] : fields[body.op]
  if (Object.keys(body).length !== 1 + names.length) return false
  return names.every(name => {
    const value = body[name]
    if (!Object.hasOwn(body, name)) return false
    if (name === 'revision') return Number.isSafeInteger(value) && value >= 0
    if (typeof value !== 'string') return false
    if (name === 'id') return identifier(value)
    if (name === 'pin' || name === 'baseHash') return hash(value)
    if (name !== 'box') return /^[A-Za-z0-9_-]{43}$/.test(value)
    return box(value, {send:32768, result:maxResult, link:4096, saveTranscript:131072}[body.op])
  })
}

// Account ciphertext is attached to the route itself. A successful atomic
// rename revokes the pin and its account link together, even across restarts.
function registry(dir, changed, removedKey) {
  mkdirSync(dir, {recursive:true, mode:0o700})
  const file = join(dir, 'tasks.json')
  let keys = new Map(), pins = new Map(), nextExpiry = Infinity, timer
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (![1,2].includes(saved.version) || !Array.isArray(saved.keys) || !Array.isArray(saved.pins) ||
        saved.keys.length > 128 || saved.pins.length > 2048) throw Error('Invalid inbox configuration')
    for (const row of saved.keys) {
      if (!Array.isArray(row) || row.length !== 2) throw Error('Invalid coordinator')
      const [key, expires] = row
      if (!hash(key) || keys.has(key) || !Number.isSafeInteger(expires)) throw Error('Invalid coordinator')
      keys.set(key, expires)
    }
    const ids = new Set(), counts = new Map()
    for (const row of saved.pins) {
      if (!Array.isArray(row) || row.length !== (saved.version === 1 ? 3 : 5)) throw Error('Invalid route')
      const [pin, key, expires, activation, link = null] = row
      // V1 extended a paired route to the coordinator expiry. In its last
      // five minutes, v1 invitations are ambiguous and cannot be linked.
      const active = saved.version === 1 ? expires === keys.get(key) && expires > Date.now()+shortLifetime : activation
      if (!hash(pin) || pins.has(pin) || !keys.has(key) || !Number.isSafeInteger(expires) ||
          expires > keys.get(key) || typeof active !== 'boolean' || (active && expires !== keys.get(key))) {
        throw Error('Invalid inbox route')
      }
      if (link !== null) {
        if (!active || !hash(link.account) || !identifier(link.id) || ids.has(link.id) ||
            !box(link.box,4096) || Object.keys(link).length !== 3) throw Error('Invalid account link')
        ids.add(link.id)
        const count = (counts.get(link.account) || 0) + 1
        if (count > maxPools) throw Error('Invalid pool count')
        counts.set(link.account, count)
      }
      pins.set(pin, {key, expires, active, link})
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('Cannot read inbox configuration')
  }
  function schedule() {
    clearTimeout(timer)
    nextExpiry = Math.min(...keys.values(), ...Array.from(pins.values(), g => g.expires))
    if (nextExpiry !== Infinity) {
      const delay = Math.min(2_000_000_000, Math.max(1,nextExpiry-Date.now()))
      timer = setTimeout(expire,delay)
      timer.unref?.()
    }
  }
  function expire() {
    try {
      if (nextExpiry <= Date.now()) commit()
      else schedule()
    } catch {
      // Authorization always checks wall time, including when cleanup fails.
      clearTimeout(timer)
      timer = setTimeout(expire,60000)
      timer.unref?.()
    }
  }
  function commit(edit = () => {}) {
    const now = Date.now(), previous = pins
    const nextKeys = new Map([...keys].filter(([, expires]) => expires > now))
    const nextPins = new Map([...pins].filter(([, g]) => g.expires > now))
    edit(nextKeys, nextPins)
    const data = {version:2, keys:[...nextKeys], pins:[...nextPins].map(([pin, g]) =>
      [pin, g.key, g.expires, g.active, g.link ?? null])}
    const temp = file + '.' + randomBytes(12).toString('hex')
    try {
      // Node's permission model disables fsync, including writeFileSync's
      // flush option. Request synchronous writes on the exclusive file itself.
      const flag=constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_SYNC
      writeFileSync(temp, JSON.stringify(data), {flag, mode:0o600})
      renameSync(temp, file)
    } finally {
      rmSync(temp, {force:true})
    }
    const lost = [...keys.keys()].filter(key => !nextKeys.has(key))
    keys = nextKeys
    pins = nextPins
    schedule()
    for (const key of lost) removedKey(key)
    // A transcript cleanup failure must not prevent other pending sends
    // from being cancelled. Startup pruning handles any orphaned files.
    let cleanupFailed = false
    for (const [pin, before] of previous) {
      if (before === pins.get(pin)) continue
      try { changed(pin, before, pins.get(pin)) } catch { cleanupFailed = true }
    }
    if (cleanupFailed) throw new Failure(503)
  }
  schedule()
  function sweep() { if (nextExpiry <= Date.now()) commit() }
  sweep()
  return {
    commit, sweep,
    linked: () => [...pins].filter(([,g]) => g.link && g.expires > Date.now()),
    key: key => keys.get(key) > Date.now() ? keys.get(key) : undefined,
    pin: pin => pins.get(pin)?.expires > Date.now() ? pins.get(pin) : undefined
  }
}

// Single-process only. Every claim, revocation and reply is synchronous up to
// the point where a specific HTTP request must wait for its counterpart.
export function tasks({clientId, secret, supabase, origin, dir, receiveMs = 39000, sendMs = 38000}) {
  const host = new URL(origin).host
  const acl = supabase?.acl === true ? supabaseAcl(supabase) : null
  const root = Buffer.from(secret || '', 'base64url')
  const proof = (name, value) => createHmac('sha256', root).update('tasks:v1:'+name+':'+value).digest('hex')
  const tickets = new Map(), rates = new Map(), pending = new Map(), receivers = new Map()
  const receipts = new WeakMap()
  const history = dir && root.length === 32 ? transcripts(dir) : null
  const routes = history ? registry(dir, changed, key => receivers.get(key)?.finish(null,403)) : null
  if (routes) history.prune(new Set(routes.linked().map(([,g]) => g.link.id)))
  function changed(pin, before, after) {
    receipts.delete(before)
    const removed = !after || before.key !== after.key || before.expires <= Date.now()
    for (const item of pending.values()) {
      if (item.pin === pin && (removed || (after.link && after.link.account !== item.user?.account)))
        item.finish(null,403)
    }
    if (before.link && before.link.id !== after?.link?.id) history.remove(before.link.id)
  }
  async function account(req) {
    requireThat(req.headers.origin === origin)
    const s = await workspaceSession(req,{clientId, secret, origin, supabase})
    requireThat(s && s.expires > Date.now() && (!acl || s.jwt),401)
    requireThat(req.headers['x-luma-binding'] === s.binding)
    const user = {account:proof('account',s.sub), session:proof('session',s.binding), expires:s.expires}
    return {user,jwt:s.jwt}
  }
  async function remote(action) {
    try { return await action() }
    catch (error) { throw new Failure(error?.status === 401 ? 401 : 503) }
  }
  function fresh(user) {
    requireThat(user.expires > Date.now(),401)
    routes.sweep()
  }
  async function membership({user,jwt}) {
    const ids = await remote(() => acl.list(jwt))
    requireThat(ids instanceof Set,503)
    fresh(user)
    return ids
  }
  // A receipt proves delivery on an already active, unlinked route. The
  // coordinator ignores ciphertext it cannot authenticate. Only the browser
  // can decrypt the reply and check for a successful state response.
  function receipt(item) {
    const grant = routes.pin(item.pin)
    if (!item.user || !item.active || grant !== item.active || grant.link) return
    let issued = receipts.get(grant)
    if (!issued) receipts.set(grant, issued = new Map())
    const value = token(), now = Date.now()
    for (const [id, info] of issued) if (info.expires <= now) issued.delete(id)
    if (issued.size >= 16) issued.delete(issued.keys().next().value)
    issued.set(proof('receipt',value), {...item.user, expires:Math.min(item.user.expires,now+receiptLifetime)})
    return value
  }
  async function poolRequest(b, auth) {
    const {user,jwt} = auth
    const {op} = b
    const owned = () => routes.linked().filter(([,g]) => g.link.account === user.account)
    fresh(user)
    if (op === 'pools') {
      limit('list:'+user.account,120)
      const ids = acl ? await membership(auth) : null
      return {pools:owned().filter(([,g]) => !ids || ids.has(g.link.id))
        .map(([,g]) => ({id:g.link.id, box:g.link.box, expires:g.expires}))}
    }
    if (op === 'link') {
      limit('link:'+user.account,30)
      const pin = proof('pin',b.pin), grant = routes.pin(pin)
      requireThat(grant?.active)
      if (grant.link) throw new Failure(grant.link.account === user.account ? 409 : 403)
      function check() {
        fresh(user)
        requireThat(routes.pin(pin) === grant)
        const issued = receipts.get(grant)?.get(proof('receipt',b.receipt))
        requireThat(issued && issued.expires > Date.now() && issued.account === user.account && issued.session === user.session)
        requireThat(owned().length < maxPools,429)
      }
      check()
      const id = randomBytes(16).toString('hex')
      try {
        if (acl) {
          await remote(() => acl.add(jwt,id,grant.expires))
          // Another browser may have linked the route or its coordinator
          // may have revoked it while the membership write was in flight.
          check()
        }
        routes.commit((_,pins) => {
          requireThat(pins.get(pin) === grant && user.expires > Date.now())
          pins.set(pin, {...grant, link:{id, account:user.account, box:b.box}})
        })
      } catch (error) {
        if (acl && routes.pin(pin)?.link?.id !== id) {
          try { await acl.revoke(jwt,id) } catch { /* No local grant exists for this id. */ }
        }
        throw error
      }
      return {id, expires:grant.expires}
    }
    const match = owned().find(([,g]) => g.link.id === b.id)
    requireThat(match)
    const [pin,grant] = match
    limit((op === 'leave' ? 'leave:' : 'history:')+user.account,op === 'leave' ? 30 : 120)
    if (acl) {
      const ids = await membership(auth)
      requireThat(routes.pin(pin) === grant)
      if (op === 'leave') {
        if (ids.has(b.id)) await remote(() => acl.revoke(jwt,b.id))
        fresh(user)
      } else requireThat(ids.has(b.id))
    }
    if (op === 'leave') {
      routes.commit((_,pins) => {
        requireThat(pins.get(pin) === grant)
        pins.delete(pin)
      })
      return {ok:true}
    }
    if (op === 'transcript') {
      const snapshot = history.read(b.id)
      if (b.baseHash && snapshot.box && snapshot.revision === b.revision && digest(snapshot.box) === b.baseHash)
        return {revision:snapshot.revision,unchanged:true,baseHash:b.baseHash}
      return snapshot
    }
    requireThat(op === 'saveTranscript',400)
    requireThat(b.revision < Number.MAX_SAFE_INTEGER,409)
    const result = history.save(b.id,b.revision,b.box,b.baseHash)
    requireThat(result,409)
    return result
  }
  function limit(name, max, span = 60000) {
    const now = Date.now()
    let bucket = rates.get(name)
    if (!bucket || bucket.until <= now) {
      if (rates.size >= 4096) {
        for (const [k, r] of rates) if (r.until <= now) rates.delete(k)
        requireThat(rates.size < 4096, 429)
      }
      bucket = {until:now+span, n:0}
      rates.set(name, bucket)
    }
    requireThat(++bucket.n <= max, 429)
  }
  function wait(res, map, id, item, ms, timeout) {
    return new Promise((resolve, reject) => {
      const cancel = () => item.finish(null, 504)
      const sessionMs = item.user ? item.user.expires - Date.now() : Infinity
      const timer = setTimeout(() => item.finish(timeout, timeout ? 0 : sessionMs <= ms ? 403 : 504),
        Math.min(ms,sessionMs))
      item.finish = (data, status) => {
        if (map.get(id) !== item) return
        map.delete(id)
        clearTimeout(timer)
        res.off?.('close', cancel)
        if (status) reject(new Failure(status))
        else resolve(data)
      }
      map.set(id, item)
      if (res.destroyed) cancel()
      else res.once?.('close', cancel)
    })
  }
  function available(item) {
    const grant = routes.pin(item.pin)
    return item.expires > Date.now() && grant?.key === item.key &&
      (!item.user || item.user.expires > Date.now()) &&
      (!grant.link || grant.link.account === item.user?.account)
  }
  function read(key, peek = false) {
    const batch = []
    for (const [id, item] of pending) {
      if (item.key !== key) continue
      if (!available(item)) { item.finish(null, 403); continue }
      if (item.claimed) continue
      if (peek) return true
      batch.push({pinHash:item.pinHash, id, box:item.box})
      item.claimed = true
      item.box = undefined
      if (batch.length === 8) break
    }
    return peek ? false : batch
  }

  async function run(req, res) {
    const b = req.body, {op} = b
    if (op === 'issue') {
      requireThat(req.headers.origin === origin)
      // Older workspace clients do not yet send a login binding on setup.
      let owner
      if (req.headers['x-luma-binding'] !== undefined) owner = (await account(req)).user.account
      else {
        const sub = await signedInSubject(req,{clientId,secret,origin,supabase})
        requireThat(sub,401)
        owner = proof('account',sub)
      }
      requireThat(routes, 503)
      limit(owner, 6, 3600000)
      for (const [id, expires] of tickets) if (expires <= Date.now()) tickets.delete(id)
      requireThat(tickets.size < 256, 429)
      const ticket = token()
      tickets.set(proof('ticket', ticket), Date.now() + shortLifetime)
      return {ticket}
    }
    requireThat(routes, 503)
    if (accountOps.has(op)) {
      return poolRequest(b,await account(req))
    }
    if (op === 'send') {
      const pin = proof('pin', b.pin)
      // Legacy native clients send no cookie or binding. They retain access
      // only on unlinked routes. Always re-read the route after verifying a cookie.
      const bound = routes.pin(pin)?.link || req.headers['x-luma-binding'] !== undefined
      const auth = bound ? await account(req) : null
      const user = auth?.user
      routes.sweep()
      const grant = routes.pin(pin), key = grant?.key
      requireThat(key && routes.key(key) && (!grant.link || grant.link.account === user?.account))
      limit('send:'+pin, 150)
      limit('inbox:'+key, 300)
      if (acl && grant.link) {
        const ids = await membership(auth)
        requireThat(routes.pin(pin) === grant && ids.has(grant.link.id))
      }
      let count = 0
      for (const item of pending.values()) if (item.key === key) count++
      requireThat(pending.size < 256 && count < 24, 429)
      const item = {key, pin, pinHash:digest(b.pin), box:b.box, expires:Date.now()+sendMs,
        user, active:grant.active && !grant.link ? grant : null}
      const waiting = wait(res, pending, randomBytes(16).toString('hex'), item, sendMs)
      const receiver = receivers.get(key)
      // Wake the poller. It claims work synchronously at the response write.
      if (receiver) receiver.finish(true)
      return waiting
    }
    routes.sweep()
    if (op === 'register') {
      const id = proof('ticket', b.ticket)
      requireThat(tickets.get(id) > Date.now())
      const key = token(), expires = Date.now() + keyLifetime
      routes.commit(keys => {
        requireThat(keys.size < 128, 429)
        keys.set(proof('key', key), expires)
      })
      tickets.delete(id)
      return {key, expires}
    }

    const pin = b.pin && proof('pin', b.pin)
    const key = proof('key', b.key)
    requireThat(key && routes.key(key))
    if (op === 'peek' || op === 'receive') {
      limit('poll:'+key, 300)
      if (op === 'peek') return {pending:read(key, true)}
      if (read(key, true) || receivers.has(key)) return true
      return wait(res, receivers, key, {}, receiveMs, true)
    }
    if (op === 'result') {
      limit('result:'+key, 300)
      const item = pending.get(b.id)
      requireThat(item?.key === key && item.claimed && available(item))
      item.finish({box:b.box, receipt:receipt(item)})
      return {ok:true}
    }

    if (op !== 'disable') limit('manage:'+key, 60)
    routes.commit((keys, pins) => {
      requireThat(keys.has(key))
      if (op === 'disable') {
        keys.delete(key)
        for (const [id, route] of pins) if (route.key === key) pins.delete(id)
      } else if (op === 'create') {
        requireThat(!pins.has(pin))
        let count = 0
        for (const route of pins.values()) if (route.key === key) count++
        requireThat(pins.size < 2048 && count < 64, 429)
        pins.set(pin, {key, expires:Math.min(keys.get(key), Date.now()+shortLifetime), active:false})
      } else {
        requireThat(pins.get(pin)?.key === key)
        if (op === 'activate') {
          if (!pins.get(pin).active) pins.set(pin, {key, expires:keys.get(key), active:true})
        }
        else if (op === 'remove') pins.delete(pin)
        else throw new Failure(400)
      }
    })
    return {ok:true}
  }

  return async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Vary', 'Cookie, Origin')
    const reply = (status, data = {error:'Task unavailable.'}) => {
      if (res.destroyed || res.writableEnded || res.socket?.destroyed) return
      // A matched receiver can disappear while run() is settling. Until this
      // synchronous handoff the original boxes stay available to a reconnect.
      // Never requeue after res.end, when delivery is uncertain.
      if (status === 200 && req.body.op === 'receive') {
        const key = proof('key', req.body.key)
        requireThat(routes.key(key))
        data = {tasks:read(key)}
      }
      res.statusCode = status
      res.end(JSON.stringify(data))
    }
    const h = req.headers
    if (req.method !== 'POST') return reply(405)
    if (h.host !== host || (h.origin !== undefined && h.origin !== origin) ||
        (h['sec-fetch-site'] !== undefined && (h['sec-fetch-site'] !== 'same-origin' || h.origin !== origin))) {
      return reply(403)
    }
    try {
      limit(proof('address', req.clientAddress || req.socket?.remoteAddress || 'local'), 480)
      if (!/^application\/json(?:;|$)/i.test(h['content-type'] || '')) return reply(415)
      if (Number(h['content-length']) > maxResult + 1024) return reply(413)
      if (!valid(req.body)) return reply(400)
      return reply(200, await run(req, res))
    } catch (error) {
      return reply(error instanceof Failure ? error.status : 503)
    }
  }
}
