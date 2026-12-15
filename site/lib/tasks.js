import {createHash, createHmac, randomBytes} from 'node:crypto'
import {constants,mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {signedInSubject} from './auth.js'

const keyLifetime = 30 * 86400000
const shortLifetime = 5 * 60000
const maxResult = 768 * 1024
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
  result: ['key', 'id', 'box'], send: ['pin', 'box']
}
function valid(body) {
  if (!body || typeof body.op !== 'string' || !Object.hasOwn(fields, body.op)) return false
  const names = fields[body.op]
  if (Object.keys(body).length !== 1 + names.length) return false
  return names.every(name => {
    const value = body[name]
    if (!Object.hasOwn(body, name) || typeof value !== 'string') return false
    if (name === 'id') return /^[a-f0-9]{32}$/.test(value)
    if (name === 'pin') return /^[a-f0-9]{64}$/.test(value)
    if (name !== 'box') return /^[A-Za-z0-9_-]{43}$/.test(value)
    // The server cannot authenticate ciphertext. Clients verify the GCM tag.
    return value.length >= 38 && value.length <= (body.op === 'send' ? 32768 : maxResult) &&
      /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, 'base64url').toString('base64url') === value
  })
}

// Only keyed credential digests, routing relationships and expiration times
// survive a restart. A credential update becomes visible after atomic rename.
function registry(dir) {
  mkdirSync(dir, {recursive:true, mode:0o700})
  const file = join(dir, 'tasks.json')
  let keys = new Map(), pins = new Map()
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
    if (saved.version !== 1 || !Array.isArray(saved.keys) || !Array.isArray(saved.pins) ||
        saved.keys.length > 128 || saved.pins.length > 2048) throw Error('Invalid inbox configuration')
    for (const [key, expires] of saved.keys) {
      if (!hash(key) || !Number.isSafeInteger(expires)) throw Error('Invalid coordinator')
      keys.set(key, expires)
    }
    for (const [pin, key, expires] of saved.pins) {
      if (!hash(pin) || !keys.has(key) || !Number.isSafeInteger(expires) || expires > keys.get(key)) {
        throw Error('Invalid inbox route')
      }
      pins.set(pin, {key, expires})
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('Cannot read inbox configuration')
  }
  function prune(now) {
    for (const [key, expires] of keys) if (expires <= now) keys.delete(key)
    for (const [pin, grant] of pins) if (grant.expires <= now) pins.delete(pin)
  }
  prune(Date.now())
  function commit(edit) {
    prune(Date.now())
    const nextKeys = new Map(keys), nextPins = new Map(pins)
    edit(nextKeys, nextPins)
    const data = {version:1, keys:[...nextKeys], pins:[...nextPins].map(([pin, g]) => [pin, g.key, g.expires])}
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
    keys = nextKeys
    pins = nextPins
  }
  return {
    commit,
    key: key => keys.get(key) > Date.now() ? keys.get(key) : undefined,
    pin: pin => pins.get(pin)?.expires > Date.now() ? pins.get(pin) : undefined
  }
}

// Single-process only. Every claim, revocation and reply is synchronous up to
// the point where a specific HTTP request must wait for its counterpart.
export function tasks({clientId, secret, supabase, origin, dir, receiveMs = 39000, sendMs = 38000}) {
  const host = new URL(origin).host
  const root = Buffer.from(secret || '', 'base64url')
  const proof = (name, value) => createHmac('sha256', root).update('tasks:v1:'+name+':'+value).digest('hex')
  const routes = dir && root.length === 32 ? registry(dir) : null
  const tickets = new Map(), rates = new Map(), pending = new Map(), receivers = new Map()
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
      const timer = setTimeout(() => item.finish(timeout, timeout ? 0 : 504), ms)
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
    return item.expires > Date.now() && routes.pin(item.pin)?.key === item.key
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
      const sub = await signedInSubject(req, {clientId, secret, origin, supabase})
      requireThat(sub, 401)
      requireThat(routes, 503)
      limit(proof('account', sub), 6, 3600000)
      for (const [id, expires] of tickets) if (expires <= Date.now()) tickets.delete(id)
      requireThat(tickets.size < 256, 429)
      const ticket = token()
      tickets.set(proof('ticket', ticket), Date.now() + shortLifetime)
      return {ticket}
    }
    requireThat(routes, 503)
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
    const grant = pin && routes.pin(pin)
    const key = op === 'send' ? grant?.key : proof('key', b.key)
    requireThat(key && routes.key(key))
    if (op === 'send') {
      limit('send:'+pin, 150)
      limit('inbox:'+key, 300)
      let count = 0
      for (const item of pending.values()) if (item.key === key) count++
      requireThat(pending.size < 256 && count < 24, 429)
      const item = {key, pin, pinHash:digest(b.pin), box:b.box, expires:Date.now()+sendMs}
      const waiting = wait(res, pending, randomBytes(16).toString('hex'), item, sendMs)
      const receiver = receivers.get(key)
      if (receiver) receiver.finish({tasks:read(key)})
      return waiting
    }
    if (op === 'peek' || op === 'receive') {
      limit('poll:'+key, 300)
      if (op === 'peek') return {pending:read(key, true)}
      const tasks = read(key)
      if (tasks.length || receivers.has(key)) return {tasks}
      return wait(res, receivers, key, {}, receiveMs, {tasks:[]})
    }
    if (op === 'result') {
      limit('result:'+key, 300)
      const item = pending.get(b.id)
      requireThat(item?.key === key && item.claimed && available(item))
      item.finish({box:b.box})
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
        pins.set(pin, {key, expires:Math.min(keys.get(key), Date.now()+shortLifetime)})
      } else {
        requireThat(pins.get(pin)?.key === key)
        if (op === 'activate') pins.set(pin, {key, expires:keys.get(key)})
        else if (op === 'remove') pins.delete(pin)
        else throw new Failure(400)
      }
    })
    if (op === 'disable') receivers.get(key)?.finish(null, 403)
    if (op === 'disable' || op === 'remove') {
      for (const item of pending.values()) {
        if (item.key === key && (op === 'disable' || item.pin === pin)) item.finish(null, 403)
      }
    }
    return {ok:true}
  }

  return async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Vary', 'Cookie, Origin')
    const reply = (status, data = {error:'Task unavailable.'}) => {
      if (res.destroyed || res.writableEnded) return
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
