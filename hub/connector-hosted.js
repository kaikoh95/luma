// @ts-check
// Contract 5.26, part 1: the host's side of the hosted door. The coordinator alone makes, judges and ends the tokens of
// the door, and its two private keys never leave the secrets of this host. It logs nothing.
//
// THE FORMS THAT THE WORKER BUILDS AGAINST, where the contract leaves them open:
//   sign and seal of a VOUCHER are the raw public keys in base64url (32 bytes, and the 65 bytes of the point), and
//   route is the SHA-256 of the 32 bytes of sign in lower-case hex. signature is base64url
//   CALL = {id, handle, box:{envelope, sealed}}. envelope = wrap({key, keyVersion:1, workspace:route, recipient:seal})
//   of web/workspace-crypto.js. sealed = base64url of seal(key, ['hosted', 'call', id], canonical JSON of
//   {id, key, token, handle, op, body}), key in base64url and token null where the op has none
//   the reply = base64url of seal(key, ['hosted', 'reply', id], JSON of the answer). receive answers null for a box
//   that cannot be opened, because nothing could seal an answer to it
//   answers: {ok:false, code} for every no. authorize {ok:true, approve}, and asked again with the same fields
//   {ok:true, approve} while the owner has not answered and {ok:true, code} after. token, with body
//   {grant:'authorization_code', code, verifier, client, document, redirect} or
//   {grant:'refresh_token', refresh, client, document}: {ok:true, access, refresh, expires, scope}. revoke {token}:
//   {ok:true}. list: {ok:true, revision, tools:[name]}. call {tool, input}: {ok:true, result}
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  sign as signWith,
  verify as verifyWith
} from 'node:crypto'
import {closeSync, existsSync, fchmodSync, fsyncSync, openSync, readFileSync, renameSync, writeSync} from 'node:fs'
import {canonical, open as openBox, seal as sealBox, unwrap} from '../web/workspace-crypto.js'
import {reportOf} from './connector-rows.js'
import {limits as usualLimits, refusal} from './engine-contract.js'

const second = 1000,
  day = 86400 * second
const LIFE = {
  voucher: 90 * second,
  code: 60 * second,
  access: 3600 * second,
  idle: 7 * day,
  family: 30 * day,
  resend: 60 * second,
  pending: 600 * second,
  contact: 15 * second
}
const POLL = {held: 35 * second, again: 2 * second}
const OPS = ['authorize', 'token', 'revoke', 'list', 'call']
const KINDS = ['code', 'access', 'refresh']
const PRESS_SWITCHES = {
  version: 2,
  reasoning_start: 'press',
  task_and_workflow_start: 'press',
  device_action: 'press',
  own_note_save: 'press',
  web_address: 'press'
}
// The words of the scope status, as the rows of a connection say them.
const STATUS = 'Check and stop its own requests'
const SENTENCES = [
  'The operator of this door can read what passes through it and send as this connection.',
  'Sites this agent chooses will see this computer’s network address.'
]
const LOOPBACK = 'Another program of that computer can take this answer.'
const NO = Object.freeze({ok: false, code: 'not_connected'})

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value, most = 2048) => typeof value === 'string' && value !== '' && value.length <= most
const isTime = value => Number.isSafeInteger(value) && value >= 0
const hex = value => createHash('sha256').update(value).digest('hex')
const only = (value, names) =>
  isObject(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
const failure = code => Object.assign(new Error(code), {code})

const goodFile = value =>
  only(value, ['v', 'generation', 'tokens', 'pending', 'bound']) &&
  value.v === 1 &&
  isTime(value.generation) &&
  Array.isArray(value.tokens) &&
  value.tokens.every(
    row =>
      only(row, ['hash', 'kind', 'handle', 'family', 'expires', 'usedAt', 'resend']) &&
      isText(row.hash) &&
      KINDS.includes(row.kind) &&
      isText(row.handle) &&
      isText(row.family) &&
      isTime(row.expires) &&
      (row.usedAt === null || isTime(row.usedAt)) &&
      (row.resend === null ||
        (only(row.resend, ['pair', 'box']) && Array.isArray(row.resend.pair) && isText(row.resend.box)))
  ) &&
  Array.isArray(value.pending) &&
  value.pending.every(
    row =>
      only(row, ['handle', 'expires', 'usedAt']) &&
      isText(row.handle) &&
      isTime(row.expires) &&
      (row.usedAt === null || isTime(row.usedAt))
  ) &&
  Array.isArray(value.bound) &&
  value.bound.every(
    row =>
      only(row, ['account', 'handle', 'client', 'document', 'redirect', 'challenge']) &&
      Object.values(row).every(one => isText(one))
  )

// The copy of a new pair for THE RESEND, under a key that only the presented refresh token gives.
const resendKey = token => Buffer.from(hkdfSync('sha256', token, Buffer.alloc(0), 'luma.hosted.resend.v1', 32))
function sealPair(token, pair, nonce) {
  const cipher = createCipheriv('aes-256-gcm', resendKey(token), nonce)
  const sealed = Buffer.concat([cipher.update(JSON.stringify(pair)), cipher.final()])
  return Buffer.concat([nonce, sealed, cipher.getAuthTag()]).toString('base64')
}
function openPair(token, box) {
  try {
    const bytes = Buffer.from(box, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', resendKey(token), bytes.subarray(0, 12))
    decipher.setAuthTag(bytes.subarray(bytes.length - 16))
    const text = Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()])
    return JSON.parse(text.toString())
  } catch {
    return null
  }
}

const isLoopback = name =>
  name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' || /^127(\.\d{1,3}){3}$/.test(name)

/**
 * @param {{
 *   secrets: {get(name: string): Promise<string | null>, set(name: string, value: string): Promise<any>},
 *   file: string,
 *   host: any,
 *   challenges: {open(ask: any): Promise<any>},
 *   address: string,
 *   clients: string[],
 *   account: string,
 *   constellation: string,
 *   workspace: string,
 *   clock: {now(): number, sleep(ms: number, signal?: AbortSignal): Promise<any>},
 *   random: (bytes: number) => Uint8Array,
 *   post: (path: string, body: any, options: {signal: AbortSignal}) => Promise<{status: number, body: any}>
 * }} ports
 */
export function createHosted({
  secrets,
  file,
  host,
  challenges,
  address,
  clients,
  account,
  constellation,
  workspace,
  clock,
  random,
  post
}) {
  const ended = new AbortController()
  // The consents that wait for the owner, by handle. They are not kept: after a restart a new address is opened.
  /** @type {Map<string, any>} */
  const flows = new Map()
  /** @type {any} */
  let keys = null
  let started = false

  // THE FILE. One that stands and cannot be read keeps the door shut and is never written over.
  let broken = false
  /** @type {any} */
  let state = {v: 1, generation: 0, tokens: [], pending: [], bound: []}
  if (existsSync(file)) {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'))
      if (goodFile(value)) state = value
      else broken = true
    } catch {
      broken = true
    }
  }
  // Written before it counts: a change that did not reach the file did not happen.
  function update(change) {
    if (broken) throw failure('not_connected')
    const next = structuredClone(state)
    change(next)
    const fresh = file + '.new'
    const fd = openSync(fresh, 'w', 0o600)
    try {
      fchmodSync(fd, 0o600)
      writeSync(fd, JSON.stringify(next))
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(fresh, file)
    state = next
  }
  const without = (next, handle) => {
    for (const name of ['tokens', 'pending', 'bound']) next[name] = next[name].filter(row => row.handle !== handle)
  }

  // KEYS. Both private keys stand under the one name 'hosted' of the secrets, as PKCS8 in base64.
  function keysOf(text) {
    const held = JSON.parse(text)
    const signKey = createPrivateKey({key: Buffer.from(held.sign, 'base64'), format: 'der', type: 'pkcs8'})
    const sealKey = createPrivateKey({key: Buffer.from(held.seal, 'base64'), format: 'der', type: 'pkcs8'})
    const verifyKey = createPublicKey(signKey)
    const point = createPublicKey(sealKey).export({format: 'jwk'})
    const raw = Buffer.from(String(verifyKey.export({format: 'jwk'}).x), 'base64url')
    return {
      signKey,
      verifyKey,
      sealPrivate: Buffer.from(held.seal, 'base64'),
      sign: raw.toString('base64url'),
      seal: Buffer.concat([
        Buffer.from([4]),
        Buffer.from(String(point.x), 'base64url'),
        Buffer.from(String(point.y), 'base64url')
      ]).toString('base64url'),
      route: hex(raw)
    }
  }
  const on = () => host.view.setting('connections') === true && host.view.setting('hosted') === true
  // They are made at the first switching on, and never before it. One at a time, so that no second pair is made.
  /** @type {Promise<void> | null} */
  let loading = null
  const loadKeys = () =>
    (loading ??= readKeys().finally(() => {
      loading = null
    }))
  async function readKeys() {
    if (keys) return
    let text = await secrets.get('hosted')
    if (text === null) {
      if (!on()) return
      const pkcs8 = pair => pair.privateKey.export({format: 'der', type: 'pkcs8'}).toString('base64')
      text = JSON.stringify({
        sign: pkcs8(generateKeyPairSync('ed25519')),
        seal: pkcs8(generateKeyPairSync('ec', {namedCurve: 'prime256v1'}))
      })
      await secrets.set('hosted', text)
    }
    keys = keysOf(text)
  }
  const signed = text => signWith(null, Buffer.from(text), keys.signKey).toString('base64url')

  function voucher() {
    if (!keys) throw failure('not_connected')
    const {route, sign, seal} = keys
    const epoch = host.epoch(),
      {generation} = state,
      expires = clock.now() + LIFE.voucher
    const signature = signed(canonical(['luma.hosted.v1', route, sign, seal, epoch, generation, expires]))
    return {v: 1, route, sign, seal, epoch, generation, expires, signature}
  }

  // TOKENS. One form, made here and read here, with node:crypto alone.
  function mint(next, kind, handle, family, expires) {
    const body = Buffer.from(
      canonical({
        k: kind,
        h: handle,
        e: expires,
        p: host.epoch(),
        g: next.generation,
        r: Buffer.from(random(24)).toString('base64url')
      })
    ).toString('base64url')
    const token = body + '.' + signed(body)
    next.tokens.push({hash: hex(token), kind, handle, family, expires, usedAt: null, resend: null})
    return token
  }
  // The one verify function: the row of a token that this host made, of that kind, of this epoch and generation, and
  // not past. null for everything else. The row is found by the hash of the exact characters.
  function judge(token, kind) {
    if (!keys || broken || !isText(token, 600)) return null
    const [body, signature, ...more] = token.split('.')
    if (!body || !signature || more.length) return null
    let value
    try {
      if (!verifyWith(null, Buffer.from(body), keys.verifyKey, Buffer.from(signature, 'base64url'))) return null
      value = JSON.parse(Buffer.from(body, 'base64url').toString())
    } catch {
      return null
    }
    const now = clock.now()
    if (
      !only(value, ['k', 'h', 'e', 'p', 'g', 'r']) ||
      value.k !== kind ||
      value.p !== host.epoch() ||
      value.g !== state.generation ||
      !(value.e > now)
    )
      return null
    const hash = hex(token)
    const row = state.tokens.find(one => one.hash === hash)
    return row && row.kind === kind && row.handle === value.h && row.expires === value.e ? row : null
  }
  // A family begins with its first pair, and the time of that stands at the start of its name.
  function pairOf(next, handle, family) {
    const now = clock.now()
    const expires = now + LIFE.access
    const access = mint(next, 'access', handle, family, expires)
    const refresh = mint(next, 'refresh', handle, family, Math.min(now + LIFE.idle, parseInt(family, 10) + LIFE.family))
    return {access, refresh, expires}
  }

  const recordOf = handle => {
    const record = host.view.connection(handle)
    return record?.door === 'hosted' ? record : null
  }
  const stateOf = handle => host.parts.access.stateOf(host.view, handle).state
  const scopeOf = handle =>
    recordOf(handle)
      .scopes.map(grant => grant.scope)
      .join(' ')

  // Pause, suspension and end drop what a connection has here. receive and the poll call it first.
  function look() {
    if (broken) return
    const now = clock.now()
    const gone = new Set(),
      held = new Set()
    for (const {handle} of [...state.tokens, ...state.bound, ...state.pending]) {
      const record = recordOf(handle)
      if (!record || record.base === 'ended') gone.add(handle)
      else if (record.base === 'active' && stateOf(handle) !== 'active') held.add(handle)
    }
    const late = row => row.expires <= now
    if (
      !gone.size &&
      !state.tokens.some(row => late(row) || (row.resend && held.has(row.handle))) &&
      !state.pending.some(late)
    )
      return
    update(next => {
      for (const handle of gone) without(next, handle)
      next.tokens = next.tokens.filter(row => !late(row))
      next.pending = next.pending.filter(row => !late(row))
      for (const row of next.tokens) if (held.has(row.handle)) row.resend = null
    })
    for (const handle of gone) flows.get(handle)?.cancel()
  }

  // The coordinator keeps its side shut by itself.
  function shut() {
    const contact = host.contact()
    return broken || !keys || !on() || contact === null || clock.now() - contact > LIFE.contact
  }

  async function open({label, requester, confirmed}) {
    await loadKeys()
    if (broken || !keys || !on()) throw failure('unsupported')
    const {registry} = host.parts
    const id = 'conn_' + Buffer.from(random(16)).toString('base64url')
    const record = {
      v: 1,
      id,
      account: requester.account.id,
      confirmedBy: account,
      constellation: requester.constellation,
      door: 'hosted',
      device: 'none',
      label,
      reportedName: label,
      // status alone at the start, whatever is asked.
      scopes: [
        {
          scope: 'status',
          targets: 'none',
          providers: 'none',
          universes: 'none',
          automations: 'none',
          actions: registry.actions.filter(row => row.scope === 'status' || row.second === 'status').map(row => row.id)
        }
      ],
      registryRevision: registry.revision,
      grantRevision: 1,
      limits: structuredClone(usualLimits),
      switches: {...PRESS_SWITCHES},
      approved: null,
      lastUse: null,
      base: 'pending',
      holds: [],
      away: null
    }
    const made = await host.change({requester, change: {op: 'make', id, record, by: null, confirmed}})
    if (!made.ok) throw failure(made.code)
    const expires = clock.now() + LIFE.pending
    update(next => next.pending.push({handle: id, expires, usedAt: null}))
    return {connection: id, address: `${address}/${keys.route}/c/${id}/mcp`, expires}
  }

  // CONSENT. One pending connection, once, within its 10 minutes. Everything else opens no challenge.
  async function authorize(handle, body) {
    if (!only(body, ['handle', 'client', 'redirect', 'challenge', 'resource', 'state', 'browser'])) return NO
    const {client, redirect, challenge, resource, state: flowState, browser} = body
    if (
      body.handle !== handle ||
      !only(client, ['id', 'host', 'name', 'document']) ||
      ![client.id, client.host, client.document, redirect, challenge, resource, flowState, browser].every(one =>
        isText(one)
      ) ||
      typeof client.name !== 'string'
    )
      return NO
    const same = canonical([client.id, client.document, redirect, challenge, flowState, browser])
    const flow = flows.get(handle)
    if (flow) {
      // The page that waits asks again. Another asker of the same handle learns nothing.
      if (flow.same !== same || flow.refused) return NO
      return flow.code ? {ok: true, code: flow.code} : {ok: true, approve: flow.url}
    }
    const record = recordOf(handle)
    const pending = state.pending.find(row => row.handle === handle)
    const now = clock.now()
    if (record?.base !== 'pending' || !pending || pending.usedAt !== null || pending.expires <= now) return NO
    let clientUrl, redirectUrl
    try {
      clientUrl = new URL(client.id)
      redirectUrl = new URL(redirect)
    } catch {
      return NO
    }
    if (
      clientUrl.protocol !== 'https:' ||
      clientUrl.host !== client.host ||
      !clients.includes(client.host) ||
      resource !== `${address}/${keys.route}/c/${handle}/mcp`
    )
      return NO
    update(next => {
      next.pending.find(row => row.handle === handle).usedAt = now
    })
    const name = Array.from(client.name.replace(/\p{Cc}/gu, ' '))
      .slice(0, 60)
      .join('')
    const note = text => ({label: 'Note', text})
    const lines = [
      {label: 'Client', text: client.host},
      {label: 'Redirect', text: redirectUrl.host},
      {label: 'Name', text: `“${name}”`},
      {label: 'Constellation', text: constellation},
      {label: 'Access', text: STATUS},
      ...(isLoopback(redirectUrl.hostname) ? [note(LOOPBACK)] : []),
      ...SENTENCES.map(note)
    ]
    /** @type {any} */
    const mine = {same, url: null, code: null, refused: false, cancel: () => {}}
    flows.set(handle, mine)
    let opened
    try {
      opened = await challenges.open({
        kind: 'grant',
        grant:
          'sha256:' +
          hex(canonical(['luma.hosted.consent.v1', handle, client.id, client.document, redirect, challenge, 'status'])),
        connection: handle,
        revision: 1,
        label: record.label,
        lines
      })
    } catch {
      flows.delete(handle)
      return NO
    }
    mine.url = opened.url
    mine.cancel = () => {
      mine.refused = true
      opened.cancel()
    }
    opened.done
      .then(async () => {
        // Five minutes may have passed: the record is read again.
        const stored = recordOf(handle)
        if (mine.refused || stored?.base !== 'pending' || shut()) throw failure('not_connected')
        const answer = await host.change({
          requester: 'host',
          change: {
            op: 'regrant',
            id: handle,
            record: {...stored, reportedName: name, approved: {by: account, at: clock.now(), surface: 'portal'}},
            by: null,
            confirmed: {passport: true, owner: true}
          }
        })
        if (!answer.ok) throw failure(answer.code)
        update(next => {
          next.bound = next.bound.filter(row => row.handle !== handle)
          next.bound.push({account, handle, client: client.id, document: client.document, redirect, challenge})
          mine.code = mint(next, 'code', handle, 'code', clock.now() + LIFE.code)
        })
      })
      .catch(() => {
        mine.refused = true
      })
    return {ok: true, approve: opened.url}
  }

  async function token(handle, body) {
    const bound = state.bound.find(row => row.handle === handle)
    if (!bound || !isObject(body) || body.client !== bound.client) return NO
    // A changed client document refuses, and ends nothing.
    if (body.document !== bound.document || stateOf(handle) !== 'active') return NO
    const now = clock.now()
    const answer = pair => ({ok: true, ...pair, scope: scopeOf(handle)})
    if (body.grant === 'authorization_code') {
      const row = judge(body.code, 'code')
      if (
        row?.handle !== handle ||
        row.usedAt !== null ||
        body.redirect !== bound.redirect ||
        !isText(body.verifier) ||
        createHash('sha256').update(body.verifier).digest('base64url') !== bound.challenge
      )
        return NO
      let pair
      update(next => {
        next.tokens.find(one => one.hash === row.hash).usedAt = now
        pair = pairOf(next, handle, `${now}.${Buffer.from(random(12)).toString('base64url')}`)
      })
      flows.delete(handle)
      return answer(pair)
    }
    if (body.grant !== 'refresh_token') return NO
    const row = judge(body.refresh, 'refresh')
    if (row?.handle !== handle) return NO
    if (row.usedAt === null) {
      let pair
      update(next => {
        pair = pairOf(next, handle, row.family)
        const used = next.tokens.find(one => one.hash === row.hash)
        used.usedAt = now
        used.resend = {
          pair: [hex(pair.access), hex(pair.refresh)],
          box: sealPair(body.refresh, pair, Buffer.from(random(12)))
        }
      })
      return answer(pair)
    }
    // THE RESEND: the same pair once more, within 60 s and while neither of the two was used.
    const fresh = hash => state.tokens.some(one => one.hash === hash && one.usedAt === null)
    if (row.resend && now - row.usedAt <= LIFE.resend && row.resend.pair.every(fresh)) {
      const pair = openPair(body.refresh, row.resend.box)
      if (pair) {
        update(next => {
          next.tokens.find(one => one.hash === row.hash).resend = null
        })
        return answer(pair)
      }
    }
    // A refresh token that is used twice ends the connection.
    await host.end(handle)
    update(next => without(next, handle))
    return NO
  }

  // It answers alike for a token that it knows and one that it does not.
  function revoke(handle, body) {
    const row = isObject(body) ? (judge(body.token, 'refresh') ?? judge(body.token, 'access')) : null
    if (row?.handle === handle)
      update(next => {
        next.generation++
        next.tokens = next.tokens.filter(one => one.handle !== handle)
      })
    return {ok: true}
  }

  // THE CEILING: a tool whose rows all say no for this door is refused here, whatever came sealed and signed. Where
  // only some say no, the gate judges the row that the input names, by the same word.
  function overCeiling(tool) {
    const rows = host.parts.registry.actions.filter(
      row => (row.family === 'none' ? row.id.replaceAll('.', '_') : row.family) === tool
    )
    return rows.length > 0 && rows.every(row => row.door.hosted === 'no')
  }

  async function use(handle, inner, signal) {
    const row = judge(inner.token, 'access')
    if (row?.handle !== handle || !recordOf(handle)) return NO
    if (row.usedAt === null)
      update(next => {
        next.tokens.find(one => one.hash === row.hash).usedAt = clock.now()
      })
    const channel = {
      via: 'hosted',
      account: {id: account, standing: 'owner'},
      constellation,
      workspace,
      machine: 'none',
      deviceClass: 'worker',
      shares: 0,
      label: null,
      handle,
      capability: null,
      peer: null,
      insideRun: false,
      proof: null
    }
    const who = host.stamp(channel)
    if (!who.ok) return NO
    if (inner.op === 'list') {
      const described = await host.contract.describe({channel, requester: who.requester, input: {}, signal})
      if (described.problem !== null) return {ok: false, code: described.problem}
      const tools = described.data.find(item => item.kind === 'tools')?.value ?? []
      return {ok: true, revision: host.parts.registry.revision, tools: tools.map(tool => tool.name)}
    }
    const {body} = inner
    if (!only(body, ['tool', 'input']) || !isText(body.tool, 64) || !isObject(body.input))
      return {ok: false, code: 'invalid_input'}
    if (overCeiling(body.tool)) return {ok: true, result: refusal('unsupported')}
    return {
      ok: true,
      result: await host.toolCall({channel, requester: who.requester, tool: body.tool, input: body.input, signal})
    }
  }

  async function answerOf(call, inner, signal) {
    try {
      if (inner.id !== call.id || inner.handle !== call.handle || !OPS.includes(inner.op)) return NO
      look()
      if (shut() || !recordOf(call.handle)) return NO
      if (inner.op === 'authorize') return await authorize(call.handle, inner.body)
      if (inner.op === 'token') return await token(call.handle, inner.body)
      if (inner.op === 'revoke') return revoke(call.handle, inner.body)
      return await use(call.handle, inner, signal)
    } catch {
      // A fault of this side, a file that could not be written among them, never opens anything.
      return NO
    }
  }

  async function receive(call, signal = ended.signal) {
    if (!keys || !only(call, ['id', 'handle', 'box']) || !isText(call.id, 64) || !isText(call.handle, 64)) return null
    let key, inner
    try {
      const {envelope, sealed} = call.box
      key = await unwrap({envelope, workspace: keys.route, publicKey: keys.seal, privateKey: keys.sealPrivate})
      const text = await openBox(key, ['hosted', 'call', call.id], Buffer.from(sealed, 'base64url'))
      inner = JSON.parse(Buffer.from(text).toString())
      if (!only(inner, ['id', 'key', 'token', 'handle', 'op', 'body'])) return null
      if (inner.key !== Buffer.from(key).toString('base64url')) return null
    } catch {
      return null
    }
    const answer = await answerOf(call, inner, signal)
    const sealed = await sealBox(key, ['hosted', 'reply', call.id], Buffer.from(JSON.stringify(answer)))
    return Buffer.from(sealed).toString('base64url')
  }

  async function endAll() {
    // The generation first, so that a stop in between leaves no token that still counts.
    if (!broken)
      update(next => {
        next.generation++
        next.tokens = []
        next.pending = []
        next.bound = []
      })
    for (const flow of flows.values()) flow.cancel()
    flows.clear()
    const reports = []
    for (const {id} of host.view.connections().filter(record => record.door === 'hosted' && record.base !== 'ended')) {
      const before = {
        operations: host.view.recent('connection:' + id, null),
        waiting: host.view.waiting({connection: id})
      }
      const answer = await host.end(id)
      reports.push(reportOf({before, after: host.view, connection: id, answer}))
    }
    return {reports}
  }

  // THE POLL. A fresh voucher goes with each one, and each call is answered by itself.
  async function reply(call) {
    const box = await receive(call)
    if (box !== null) await post('/reply', {voucher: voucher(), id: call.id, box}, {signal: ended.signal})
  }
  async function poll() {
    while (!ended.signal.aborted) {
      /** @type {any[] | null} */
      let calls = null
      const began = clock.now()
      try {
        await loadKeys()
        look()
        if (keys && !broken && on()) {
          const over = new AbortController()
          const stop = () => over.abort()
          ended.signal.addEventListener('abort', stop, {once: true})
          try {
            const answer = await Promise.race([
              post('/poll', {voucher: voucher()}, {signal: over.signal}),
              clock.sleep(POLL.held, over.signal).then(() => null)
            ])
            if (answer?.status === 200 && Array.isArray(answer.body?.calls)) calls = answer.body.calls
          } finally {
            over.abort()
            ended.signal.removeEventListener('abort', stop)
          }
        }
      } catch {
        calls = null
      }
      for (const call of calls ?? []) reply(call).catch(() => {})
      // No answer, or an empty one that was not held: the next poll waits.
      if (!calls?.length && clock.now() - began < second) await clock.sleep(POLL.again, ended.signal)
    }
  }

  return {
    route: () => keys?.route ?? null,
    voucher,
    open,
    receive,
    endAll,
    async start() {
      if (started) return
      started = true
      await loadKeys().catch(() => {})
      poll().catch(() => {})
    },
    close() {
      ended.abort()
      for (const flow of flows.values()) flow.cancel()
      flows.clear()
    }
  }
}
