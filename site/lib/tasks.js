import {createHash, createHmac, randomBytes} from 'node:crypto'
import {constants,mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {workspaceSession, signInMethods, publicSupabase, handedOut} from './auth.js'
import {createGrants, grantFields, validGrant, Refused} from './connector-grants.js'
import {createRecords, signer} from './workspace-record.js'
import {createPairing, pairFields, validPair} from './pairing.js'
import {transcripts,storedTranscripts} from './history.js'
import {supabaseAcl} from './acl.js'
import {fitsNoteDocument} from '../../web/note-lines.js'
import {universeSupabase} from '../../hub/universe-store.js'

// Durable device enrollment, separate from session lifetimes.
// Finite for older clients that pass the value to Date and JSON.
const untilRemoved = Date.UTC(9999,11,31)
const shortLifetime = 5 * 60000
const inviteLifetime = 7 * 86400000
const maxResult = 768 * 1024
const maxPools = 256
const receiptLifetime = 120000
const token = () => randomBytes(32).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('hex')

class Failure extends Error {
  constructor(status, code) { super(); this.status = status; if (code) this.code = code }
}
function requireThat(ok, status = 403) {
  if (!ok) throw new Failure(status)
}

const fields = {
  startDevice:['challenge','label'], verifyDevice:['challenge','label','key','id'], finishDevice:['verifier'],
  provisionUniverse:['key','challenge','publicKey'], authorizeUniverse:['challenge'],
  claimDevice:['challenge'], myComputers:[], createWorkspace:['key','pin'], createInvite:['key','pin'],
  publicNoteStatus:['key','note'], sharePublicNote:['key','note','text'], revokePublicNote:['key','note'],
  persist: ['key'], create: ['key', 'pin'], activate: ['key', 'pin'],
  remove: ['key', 'pin'], disable: ['key'], peek: ['key'], receive: ['key'],
  legacy: ['key','pin'], migrated: ['key','pin','id','baseHash'], stored: ['key','id','result'],
  result: ['key', 'id', 'box'], send: ['pin', 'box'], connectorSend: ['pin', 'box'], chatMessage: ['pin','box'], screen: ['pin','box'], clipFile: ['pin','box'], noteFile: ['pin','box'],
  pools: [], link: ['pin', 'receipt', 'box'], leave: ['id'],
  transcript: ['id'], saveTranscript: ['id', 'revision', 'box']
}
// The record judges every value but the key.
const recordFields = {
  recordRead: ['key','workspace'], recordOpen: ['key','workspace','transfer','kind','from','destination'],
  recordPromote: ['key','workspace','transfer','from','to','destination'], recordAbort: ['key','workspace','transfer'],
  recordEnd: ['key','workspace','connection'], recordApplied: ['key','workspace','ids','epoch'],
  recordTell: ['key','workspace','epoch','live','route'], recordState: ['workspace'],
  recordDisconnect: ['workspace','connection'], recordRoot: []
}
const recordCalls = {recordRead:'read', recordOpen:'open', recordPromote:'promote', recordAbort:'abort',
  recordEnd:'end', recordApplied:'applied', recordTell:'tell'}
const accountOps = new Set(['pools', 'link', 'leave', 'transcript', 'saveTranscript'])
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const identifier = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
// The server never interprets these ciphertexts. Clients verify the GCM tag.
function box(value, max) {
  return typeof value === 'string' && value.length >= 38 && value.length <= max &&
    /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, 'base64url').toString('base64url') === value
}
function stored(r){
  if(!r || typeof r!=='object' || !Object.hasOwn(r,'status')) return false
  const n=Object.keys(r).length
  if(r.status!==200) return n===1 && [400,403,409,503].includes(r.status)
  if(n===1) return true
  if(n===2 && box(r.box,4096)) return true
  if(!Number.isSafeInteger(r.revision) || r.revision<0) return false
  return n===2 || n===3 && (r.revision===0 ? r.box===null : box(r.box,131072)) ||
    n===4 && r.unchanged===true && hash(r.baseHash)
}
// The fields of one invitation mail. The portal hands them on and keeps none.
function validInvite(body){
  const {key,proof,to,code,machines,level}=body
  return Object.keys(body).length===7 &&
    typeof key==='string' && /^[A-Za-z0-9_-]{43}$/.test(key) &&
    typeof proof==='string' && proof.length<=2048 && /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(proof) &&
    typeof to==='string' && to.length<=254 && /^[^\s@]+@[^\s@]+$/.test(to) &&
    typeof code==='string' && /^[0-9A-HJKMNP-TV-Z]{24}$/.test(code) &&
    Array.isArray(machines) && machines.length<=128 && machines.every(name=>typeof name==='string' && name.length<=200) &&
    ['off','view','edit'].includes(level)
}
function valid(body) {
  if (body?.op === 'sendInvite') return validInvite(body)
  if (typeof body?.op === 'string' && Object.hasOwn(pairFields, body.op)) return validPair(body)
  if (typeof body?.op === 'string' && Object.hasOwn(grantFields, body.op)) return validGrant(body)
  if (typeof body?.op === 'string' && Object.hasOwn(recordFields, body.op)) {
    const names = recordFields[body.op]
    return Object.keys(body).length === 1 + names.length && names.every(name => Object.hasOwn(body, name)) &&
      (!names.includes('key') || typeof body.key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.key))
  }
  if (!body || !Object.hasOwn(body, 'op') || typeof body.op !== 'string' || !Object.hasOwn(fields, body.op)) return false
  const conditional = ['transcript','saveTranscript'].includes(body.op) && Object.hasOwn(body,'baseHash')
  const names = conditional ? ['id','revision','baseHash',...(body.op==='saveTranscript'?['box']:[])] : fields[body.op]
  if (Object.keys(body).length !== 1 + names.length) return false
  return names.every(name => {
    const value = body[name]
    if (!Object.hasOwn(body, name)) return false
    if (name === 'result') return stored(value)
    if (name === 'revision') return Number.isSafeInteger(value) && value >= 0
    if (typeof value !== 'string') return false
    if (name === 'publicKey') return /^[A-Za-z0-9_-]{350,440}$/.test(value)
    if(name==='note') return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
    if(name==='text') return value.isWellFormed() && !!value.trim() && fitsNoteDocument(value)
    if (name === 'label') return ['macos','windows','linux'].includes(value)
    if (name === 'challenge') return hash(value)
    if (name === 'id') return identifier(value)
    if (name === 'pin' || name === 'baseHash') return hash(value)
    if (name !== 'box') return /^[A-Za-z0-9_-]{43}$/.test(value)
    return box(value, {send:65536, connectorSend:760000, chatMessage:760000, screen:760000, clipFile:760000, noteFile:760000, result:maxResult, link:4096, saveTranscript:131072}[body.op])
  })
}

// New links persist only opaque routing and account references. Older
// ciphertext is retained until its own coordinator confirms the handoff.
function fileRegistry(dir) {
  mkdirSync(dir, {recursive:true, mode:0o700})
  const file = join(dir, 'tasks.json')
  // This process is the only writer. A crash before atomic replacement may
  // have left an obsolete temporary registry containing pre-upgrade records.
  for(const name of readdirSync(dir)){
    if(/^tasks\.json\.[0-9a-f]{24}$/.test(name)) rmSync(join(dir,name),{force:true})
  }
  const history=transcripts(dir)
  function load(){
    try{return JSON.parse(readFileSync(file,'utf8'))}
    catch(error){
      if(error.code==='ENOENT') return {version:3,keys:[],pins:[]}
      throw Error('Cannot read inbox configuration')
    }
  }
  function save(data){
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
  }
  return {load,save,history,timer:true}
}

function decodeRegistry(saved){
  const machines=new Map(),keys=new Map(),pins=new Map()
  if (![1,2,3].includes(saved.version) || !Array.isArray(saved.keys) || !Array.isArray(saved.pins) ||
      saved.keys.length > 128 || saved.pins.length > 2048) throw Error('Invalid inbox configuration')
  for (const row of saved.keys) {
    if (!Array.isArray(row) || row.length !== 2) throw Error('Invalid coordinator')
    const [key, expires] = row
    if (!hash(key) || keys.has(key) || !Number.isSafeInteger(expires)) throw Error('Invalid coordinator')
    keys.set(key, expires)
  }
  if(saved.machines!==undefined){
    if(!Array.isArray(saved.machines) || saved.machines.length>128) throw Error()
    for(const row of saved.machines){
      if(!Array.isArray(row) || row.length!==3) throw Error('Invalid machine')
      const [key,owner,label]=row
      if(!keys.has(key) || machines.has(key) || !hash(owner) || !['macos','linux','windows'].includes(label)) throw Error()
      machines.set(key,{owner,label})
    }
  }
  const ids = new Set(), counts = new Map()
  for (const row of saved.pins) {
    if (!Array.isArray(row) || (saved.version === 1 ? row.length!==3 : row.length!==5 && !(saved.version===3 && row.length===6 && row[5]===true))) throw Error('Invalid route')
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
          !(box(link.box,4096) || saved.version===3 && hash(link.route)) || Object.keys(link).length !== 3) throw Error('Invalid account link')
      ids.add(link.id)
      const count = (counts.get(link.account) || 0) + 1
      if (count > maxPools) throw Error('Invalid pool count')
      counts.set(link.account, count)
    }
    if(row[5] && (!machines.has(key) || link && machines.get(key).owner!==link.account)) throw Error()
    pins.set(pin, {key, expires, active, link,...(row[5]?{personal:true}:{})})
  }
  return {keys,pins,machines}
}
function encodeRegistry(nextKeys,nextPins,nextMachines){
  const data = {version:3, keys:[...nextKeys], pins:[...nextPins].map(([pin, g]) =>
    [pin, g.key, g.expires, g.active, g.link ?? null,...(g.personal?[true]:[])])}
  if(nextMachines.size) data.machines=[...nextMachines].map(([key,m])=>[key,m.owner,m.label])
  return data
}

// A single Durable Object owns the inbox. A route can include a legacy
// ciphertext, so the complete registry can exceed SQLite's per-row limit.
// Keep one row per pin and a small ordered index. Only edit changed rows.
export function createTaskStore(storage){
  const sql=storage?.sql
  if(typeof sql?.exec!=='function' || typeof storage.transactionSync!=='function')
    throw Error('Synchronous SQLite storage is required')
  sql.exec('CREATE TABLE IF NOT EXISTS luma_task_routes (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
  const {seed,...history}=storedTranscripts(sql)
  const index='registry'
  let rows=new Map([...sql.exec('SELECT id,payload FROM luma_task_routes')].map(({id,payload})=>[id,payload]))
  const ready=()=>rows.has(index)
  function load(){
    const data=JSON.parse(rows.get(index))
    if(data.version!==3 || !Array.isArray(data.pins) || data.pins.length+1!==rows.size) throw Error('Invalid task index')
    data.pins=data.pins.map(id=>{
      const route=JSON.parse(rows.get(id))
      if(route[0]!==id) throw Error('Invalid task index')
      return route
    })
    return data
  }
  if(rows.size){
    try{decodeRegistry(load())}
    catch{throw Error('Cannot read inbox configuration')}
  }else if([...sql.exec('SELECT 1 FROM luma_legacy_history LIMIT 1')].length) throw Error('Missing inbox configuration')
  function save(data,initial){
    const next=new Map(data.pins.map(row=>[row[0],JSON.stringify(row)]))
    next.set(index,JSON.stringify({...data,pins:data.pins.map(row=>row[0])}))
    storage.transactionSync(()=>{
      if(initial){
        // The unique marker prevents a second import, including after every
        // coordinator has been removed. Failed validation rolls it all back.
        sql.exec('INSERT INTO luma_task_routes (id,payload) VALUES (?,?)',index,next.get(index))
        seed(initial,new Set(data.pins.filter(row=>row[4]?.box).map(row=>row[4].id)))
      }
      for(const [id,payload] of next){
        if((!initial || id!==index) && rows.get(id)!==payload)
          sql.exec('INSERT OR REPLACE INTO luma_task_routes (id,payload) VALUES (?,?)',id,payload)
      }
      for(const [id,payload] of rows){
        if(payload===next.get(id) || id===index) continue
        if(!next.has(id)) sql.exec('DELETE FROM luma_task_routes WHERE id=?',id)
        const before=JSON.parse(payload)[4]
        if(before?.box){
          const after=next.has(id) && JSON.parse(next.get(id))[4]
          if(!after?.box || after.id!==before.id) history.remove(before.id)
        }
      }
    })
    // Do not publish an in-memory change until the transaction succeeds.
    rows=next
  }
  function initialize(input,histories=[]){
    if(ready()) throw Error('Task routing is already initialized')
    try{
      if(!arguments.length) input={version:3,keys:[],pins:[]}
      if(!Array.isArray(histories)) throw Error()
      const {keys,pins,machines}=decodeRegistry(typeof input==='string'?JSON.parse(input):input)
      save(encodeRegistry(keys,pins,machines),histories)
    }catch{throw Error('Cannot initialize task routing')}
  }
  return {ready,initialize,history,load,save,atomicHistory:true}
}

function registry(store, changed, removedKey) {
  let machines,keys,pins,nextExpiry=Infinity,timer
  try{({machines,keys,pins}=decodeRegistry(store.load()))}
  catch{throw Error('Cannot read inbox configuration')}
  function schedule() {
    if(timer!==undefined) clearTimeout(timer)
    nextExpiry = Math.min(...keys.values(), ...Array.from(pins.values(), g => g.expires))
    // Durable Objects sweep on request. A year-9999 route must not keep an
    // otherwise idle instance alive with a permanent timeout.
    if (store.timer && nextExpiry !== Infinity) {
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
    const nextMachines=new Map([...machines].filter(([k])=>nextKeys.has(k)))
    edit(nextKeys, nextPins, nextMachines)
    for(const key of nextMachines.keys()) if(!nextKeys.has(key)) nextMachines.delete(key)
    store.save(encodeRegistry(nextKeys,nextPins,nextMachines))
    const lost = [...keys.keys()].filter(key => !nextKeys.has(key))
    machines=nextMachines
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
    computer:key=>machines.get(key),
    devices:owner=>[...machines].filter(([,m])=>m.owner===owner),
    linked: () => [...pins].filter(([,g]) => g.link && g.expires > Date.now()),
    key: key => keys.get(key) > Date.now() ? keys.get(key) : undefined,
    pin: pin => pins.get(pin)?.expires > Date.now() ? pins.get(pin) : undefined
  }
}

// Single-process only. Every claim, revocation and reply is synchronous up to
// the point where a specific HTTP request must wait for its counterpart.
export function tasks({clientId, secret, supabase, origin, dir, store, publicNotes, record, inviteKey, receiveMs = 39000, sendMs = 38000}) {
  const host = new URL(origin).host
  const acl = supabase?.acl === true ? supabaseAcl(supabase) : null
  const root = Buffer.from(secret || '', 'base64url')
  const proof = (name, value) => createHmac('sha256', root).update('tasks:v1:'+name+':'+value).digest('hex')
  const rates = new Map(), pending = new Map(), receivers = new Map()
  const deviceCodes=new Map(), universeCodes=new Map()
  const receipts = new WeakMap(), migrationUntil=new Map()
  const persistence=root.length===32 ? (store ? (store.ready()?store:null) : dir && fileRegistry(dir)) : null
  const history=persistence?.history
  const routes = history ? registry(persistence,changed,key=>{migrationUntil.delete(key); receivers.get(key)?.finish(null,403)}) : null
  if (routes) history.prune(new Set(routes.linked().filter(([,g])=>g.link.box).map(([,g]) => g.link.id)))
  const signed = record && root.length === 32 ? signer({secret}) : null
  const records = signed && createRecords({storage:record, sign:signed, clock:{now:()=>Date.now()}, random:randomBytes})
  // A pending row was added: the receive of that record's computer ends, or its next one answers at once.
  const woken = new Set()
  function wake(computer) {
    woken.add(computer)
    receivers.get(computer)?.finish(true)
  }
  // An account link that ends, where no other link of that account to that computer is left. It never fails the op
  // of today that ended the link: a record that cannot be read gets no row, and its host suspends by itself.
  async function unlinked(owner, computer, link, left = () => true) {
    if (!records || routes.linked().some(([,g]) =>
      g.key === computer && g.link.account === owner && g.link.id !== link && left(g.link.id))) return
    try { if ((await records.unlink({owner, computer, link})).rows) wake(computer) } catch { /* Nothing is written. */ }
  }
  // A grant row was revoked elsewhere when a good membership answer lacks a link of this account. Once for a link,
  // and one link for a computer, the first by its ID, so that two lacking links never take turns.
  async function revoked(user, ids) {
    const lost = routes.linked().map(([,g]) => g).filter(g => g.link.account === user.account && !ids.has(g.link.id))
      .sort((a, b) => a.link.id < b.link.id ? -1 : 1)
    const seen = new Set()
    for (const g of lost) {
      if (seen.has(g.key)) continue
      seen.add(g.key)
      await unlinked(user.account, g.key, g.link.id, id => ids.has(id))
    }
  }
  function changed(pin, before, after) {
    receipts.delete(before)
    const removed = !after || before.key !== after.key || before.expires <= Date.now()
    for (const item of pending.values()) {
      if (item.pin === pin && (removed || (after.link && after.link.account !== item.user?.account)))
        item.finish(null,403)
    }
    if (!persistence.atomicHistory && before.link && (before.link.id !== after?.link?.id || before.link.box && !after?.link?.box))
      history.remove(before.link.id)
  }
  async function account(req) {
    requireThat(req.headers.origin === origin)
    const s = await workspaceSession(req,{clientId, secret, origin, supabase})
    requireThat(s && s.expires > Date.now() && (!acl || s.jwt),401)
    requireThat(req.headers['x-luma-binding'] === s.binding)
    const user = {account:proof('account',s.sub), session:proof('session',s.binding), expires:s.expires}
    return {user,jwt:s.jwt,email:s.email,name:s.name,universeScope:s.universeScope,signedInAt:s.signedInAt}
  }
  const grants = createGrants({now:()=>Date.now(), limit, proof, routes, account, digest})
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
  // Relay storage operations only after the same checks as a machine
  // request. The queue is bounded, never spooled, and shared with send().
  function deliver(res,item,ms=sendMs){
    let count=0
    for(const row of pending.values()) if(row.key===item.key && !row.connector) count++
    requireThat(pending.size<256 && count<24,429)
    const waiting=wait(res,pending,randomBytes(16).toString('hex'),item,ms)
    receivers.get(item.key)?.finish(true)
    return waiting
  }
  async function storage(res,user,pin,grant,pinHash,storage){
    // Allow a cold connection to the coordinator while leaving headroom
    // for the account lookup within the portal's eight-second list deadline.
    const ms=Math.min(sendMs,storage.op==='access'?4800:6800)
    const reply=await deliver(res,{key:grant.key,pin,pinHash,storage,user,expires:Date.now()+ms},ms)
    fresh(user)
    requireThat(routes.pin(pin)===grant)
    return reply
  }
  const linking=new WeakSet()
  async function poolRequest(b, auth, res) {
    const {user,jwt} = auth
    const {op} = b
    const owned = () => routes.linked().filter(([,g]) => g.link.account === user.account)
    fresh(user)
    if (op === 'pools') {
      limit('list:'+user.account,120)
      const ids = acl ? await membership(auth) : null
      if (ids) await revoked(user, ids)
      const links=owned().filter(([,g]) => !ids || ids.has(g.link.id))
      const pools=await Promise.all(links.map(async([pin,g])=>{
        const {id,route}=g.link, expires=g.expires
        // The same Mac behind two links: a page hides the one that it cannot open.
        const computer=routes.computer(g.key)?{computer:machineId(g.key)}:{}
        if(g.link.box) return {id,box:g.link.box,expires,...computer}
        try{
          const reply=await storage(res,user,pin,g,route,{op:'access',pool:id})
          requireThat(box(reply.box,4096),503)
          return {id,box:reply.box,expires,...computer}
        }catch(error){
          if(![403,503,504].includes(error.status)) throw error
          return {id,offline:true,expires,...computer}
        }
      }))
      fresh(user)
      return {pools:pools.filter((_,i)=>routes.pin(links[i][0])===links[i][1])}
    }
    if (op === 'link') {
      limit('link:'+user.account,30)
      const pin = proof('pin',b.pin), grant = routes.pin(pin)
      requireThat(grant?.active && (!grant.personal || routes.computer(grant.key)?.owner===user.account))
      if (grant.link) throw new Failure(grant.link.account === user.account ? 409 : 403)
      function check() {
        fresh(user)
        requireThat(routes.pin(pin) === grant)
        const issued = receipts.get(grant)?.get(proof('receipt',b.receipt))
        requireThat(issued && issued.expires > Date.now() && issued.account === user.account && issued.session === user.session)
        requireThat(owned().length < maxPools,429)
      }
      check()
      requireThat(!linking.has(grant))
      linking.add(grant)
      const id=randomBytes(16).toString('hex'),route=digest(b.pin)
      try {
        if (acl) {
          await remote(() => acl.add(jwt,id,grant.expires))
          // Another browser may have linked the route or its coordinator
          // may have revoked it while the membership write was in flight.
          check()
        }
        await storage(res,user,pin,grant,route,{op:'bind',pool:id,access:b.box})
        check()
        routes.commit((_,pins) => {
          requireThat(pins.get(pin) === grant && user.expires > Date.now())
          pins.set(pin, {...grant, link:{id, account:user.account, route}})
        })
      } catch (error) {
        if (acl && routes.pin(pin)?.link?.id !== id) {
          try { await acl.revoke(jwt,id) } catch { /* No local grant exists for this id. */ }
        }
        throw error
      } finally {linking.delete(grant)}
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
      await unlinked(user.account, grant.key, grant.link.id)
      return {ok:true}
    }
    if(grant.link.box){
      // An old coordinator can read its existing history during upgrade.
      // Never add to it or overwrite the only copy on the hosted service.
      requireThat(op==='transcript',426)
      return history.read(b.id)
    }
    const {id,...request}=b
    if(op==='saveTranscript') requireThat(b.revision<Number.MAX_SAFE_INTEGER,409)
    return storage(res,user,pin,grant,grant.link.route,{pool:id,...request})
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
    // Another request may settle a waiter. Resolve only plain data there.
    // Clean up timers and response listeners in the originating continuation.
    const cancel = () => item.finish(null, 504)
    let timer
    return new Promise((resolve, reject) => {
      const sessionMs = item.user ? item.user.expires - Date.now() : Infinity
      timer = setTimeout(() => item.finish(timeout, timeout ? 0 : sessionMs <= ms ? 403 : 504),
        Math.min(ms,sessionMs))
      item.finish = (data, status) => {
        if (map.get(id) !== item) return
        map.delete(id)
        if (status) reject(new Failure(status))
        else resolve(data)
      }
      map.set(id, item)
      if (res.destroyed) cancel()
      else res.once?.('close', cancel)
    }).finally(()=>{
      clearTimeout(timer)
      res.off?.('close', cancel)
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
    let bytes=0
    for (const [id, item] of pending) {
      if (item.key !== key) continue
      if (!available(item)) { item.finish(null, 403); continue }
      if (item.claimed) continue
      if (peek) return true
      // Keep an eight-item delivery below the coordinator's 1 MiB ceiling.
      if(item.storage?.box && batch.filter(t=>t.storage?.box).length>=5) break
      const size=(item.storage?.box?.length||item.box?.length||0)+1024
      if(bytes+size>1024000) break
      bytes+=size
      batch.push({pinHash:item.pinHash,id,...item.who,...(item.storage?{storage:item.storage}:{box:item.box,...(item.chatMessage?{chatMessage:true}:{}),...(item.connector?{class:'connector'}:{})})})
      item.claimed = true
      item.box = undefined
      if(item.storage){item.operation=item.storage.op;item.storage=undefined}
      if (batch.length === 8) break
    }
    return peek ? false : batch
  }

  // A machine holds the random verifier. The browser only sees its digest.
  // Signing in registers a computer for discovery, never a device token.
  const machineId=key=>proof('machine',key).slice(0,32)
  function pairingFor(key,owner){
    return routes.linked().some(([,g])=>g.key===key && g.link.account===owner)
  }
  function checkOwner(entry,owner){
    if(!entry.key) return
    requireThat(routes.key(entry.key))
    const computer=routes.computer(entry.key)
    requireThat(!computer || computer.owner===owner,409)
    if(entry.pool) requireThat(routes.linked().some(([,g])=>
      g.key===entry.key && g.link.id===entry.pool && g.link.account===owner),409)
  }
  async function signInDevice(req,b){
    const {op}=b
    routes.sweep()
    for(const [code,entry] of deviceCodes) if(entry.until<=Date.now()) deviceCodes.delete(code)
    if(op==='myComputers'||op==='claimDevice'){
      const auth=await account(req),{user}=auth
      const ids=acl?await membership(auth):null
      fresh(user)
      if(op==='myComputers'){
        if(ids) await revoked(user,ids)
        limit('computers:'+user.account,60)
        const links=routes.linked().filter(([,g])=>g.link.account===user.account && (!ids||ids.has(g.link.id)))
        return {computers:routes.devices(user.account).map(([key,{label}])=>({
          id:machineId(key),label,paired:links.some(([,g])=>g.key===key)
        }))}
      }
      limit('claim:'+user.account,12)
      const entry=deviceCodes.get(b.challenge)
      requireThat(entry && entry.from!=='browser' && !entry.owner && !entry.taken && entry.until>Date.now(),409)
      checkOwner(entry,user.account)
      requireThat(!entry.pool || !ids || ids.has(entry.pool),403)
      // Read only the three status flags during the approved sign-in. A
      // machine registration alone cannot query the account service.
      const project=publicSupabase(supabase)
      const methods=project?.passportClientId && auth.jwt ?
        await signInMethods(project,{jwt:auth.jwt,exp:user.expires/1000}):null
      fresh(user)
      requireThat(entry===deviceCodes.get(b.challenge) && !entry.owner && entry.until>Date.now(),409)
      checkOwner(entry,user.account)
      entry.name=auth.name
      entry.methods=methods
      entry.universeAccount=universeAccount(auth)
      entry.owner=user.account
      entry.email=typeof auth.email==='string'?auth.email.slice(0,320):undefined
      entry.until=Math.min(entry.until,user.expires,Date.now()+60000)
      return {ok:true,linked:!!entry.key && pairingFor(entry.key,user.account)}
    }
    requireThat(!req.headers.origin)
    if(op==='startDevice'||op==='verifyDevice'){
      const key=b.key && proof('key',b.key)
      if(key) requireThat(routes.key(key))
      limit('device:'+proof('source',req.clientAddress||req.socket?.remoteAddress||'local'),30)
      requireThat(deviceCodes.size<256,429)
      requireThat(!deviceCodes.has(b.challenge),409)
      deviceCodes.set(b.challenge,{key,label:b.label,pool:b.id && !/^0+$/.test(b.id)?b.id:null,until:Date.now()+shortLifetime})
      return {ok:true}
    }
    const code=digest(b.verifier),entry=deviceCodes.get(code)
    requireThat(entry && entry.from!=='browser' && !entry.taken && entry.until>Date.now(),403)
    if(!entry.owner) return {pending:true}
    checkOwner(entry,entry.owner)
    const registration=entry.key?null:token()
    const key=entry.key||proof('key',registration)
    routes.commit((keys,pins,machines)=>{
      if(!entry.key){
        requireThat(keys.size<128,429)
        keys.set(key,untilRemoved)
      }
      requireThat(keys.has(key))
      machines.set(key,{owner:entry.owner,label:entry.label})
    })
    deviceCodes.delete(code)
    return {id:machineId(key),email:entry.email,name:entry.name,
      proof:pairing.signIdentity({account:entry.owner,email:entry.email,name:entry.name,universeAccount:entry.universeAccount}),
      ...(entry.methods?{methods:entry.methods}:{}),...(entry.universeAccount?{universeAccount:entry.universeAccount}:{}),...(registration?{key:registration,expires:untilRemoved}:{})}
  }

  const universeAccount=auth=>typeof auth.universeScope==='string'?createHash('sha256').update(auth.universeScope).digest('base64url'):undefined
  // One way to pair. Its offers and the codes of computers are one map, so that a browser takes either.
  const pairing=routes && createPairing({secret:root,now:()=>Date.now(),random:randomBytes,offers:deviceCodes,routes,
    account,limit,proof,digest,universe:universeAccount,requireThat,refuse:(status,code)=>new Failure(status,code),
    async methods(auth){
      const project=publicSupabase(supabase)
      return project?.passportClientId && auth.jwt?signInMethods(project,{jwt:auth.jwt,exp:auth.user.expires/1000}):null
    }})

  async function enrollUniverse(req,{op,key,challenge,publicKey}){
    requireThat(acl)
    const now=Date.now()
    for(const [id,row] of universeCodes) if(row.until<=now) universeCodes.delete(id)
    if(op==='provisionUniverse'){
      requireThat(!req.headers.origin)
      const machine=proof('key',key)
      const registered=routes.computer(machine)
      requireThat(routes.key(machine) && registered?.owner)
      limit('universe-provision:'+machine,12)
      requireThat(universeCodes.size<128 && !universeCodes.has(challenge),429)
      const pub=await crypto.subtle.importKey('spki',Buffer.from(publicKey,'base64url'),
        {name:'RSA-OAEP',hash:'SHA-256'},false,['wrapKey'])
      requireThat(pub.algorithm.modulusLength===2048)
      universeCodes.set(challenge,{machine,owner:registered.owner,pub,until:now+180000})
      return {ok:true}
    }
    const auth=await account(req)
    const row=universeCodes.get(challenge)
    requireThat(row?.owner===auth.user.account && auth.universeScope && auth.jwt && row.until>Date.now() &&
      routes.computer(row.machine)?.owner===row.owner)
    limit('universe-authorize:'+auth.user.account,12)
    // Check the live Auth session and linked ACL service before minting a
    // package. The bearer only goes to the registered coordinator's key.
    const project=publicSupabase(supabase)
    await remote(()=>universeSupabase({jwt:auth.jwt,subject:auth.universeScope.split('/').at(-1),project}).active())
    fresh(auth.user)
    requireThat(universeCodes.get(challenge)===row && row.until>Date.now() &&
      routes.computer(row.machine)?.owner===row.owner)
    universeCodes.delete(challenge)
    handedOut(auth.jwt)
    const keyEnvelope=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt'])
    const iv=randomBytes(12)
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,
      additionalData:Buffer.from('luma.universe.enroll.v1:'+challenge)},
      keyEnvelope,Buffer.from(JSON.stringify({jwt:auth.jwt,scope:auth.universeScope,project,expires:auth.user.expires})))
    const wrapped=await crypto.subtle.wrapKey('raw',keyEnvelope,row.pub,'RSA-OAEP')
    return {key:Buffer.from(wrapped).toString('base64url'),box:Buffer.concat([iv,Buffer.from(encrypted)]).toString('base64url')}
  }

  // The ops of the record. The owner and the computer come from the key or the session that asked, never from
  // the body, and the record makes every answer: a yes and a no are both 200.
  async function recordOp(req, {op, key, ...values}) {
    requireThat(records && record.ok, 503)
    if (op === 'recordRoot') return {root:signed.root}
    if (op === 'recordState' || op === 'recordDisconnect') {
      const {user} = await account(req)
      fresh(user)
      if (op === 'recordState') return records.state({owner:user.account, ...values})
      const answer = await records.disconnect({owner:user.account, ...values})
      if (!answer.ok) return answer
      wake(answer.computer)
      return {ok:true, id:answer.id}
    }
    requireThat(!req.headers.origin)
    routes.sweep()
    const computer = proof('key', key), owner = routes.computer(computer)?.owner
    requireThat(routes.key(computer) && owner)
    return records[recordCalls[op]]({owner, computer, ...values})
  }

  // Name and address of the inviter are what this portal signed for the computer, never what the computer says.
  async function sendInvite(req,{key,proof:signed,to,code,machines,level}){
    requireThat(!req.headers.origin)
    routes.sweep()
    const computer=proof('key',key), owner=routes.computer(computer)?.owner
    requireThat(routes.key(computer) && owner)
    const identity=pairing.readIdentity(signed)
    requireThat(identity.account===owner && identity.email)
    limit('invite:'+owner,30)
    const project=publicSupabase(supabase)
    const unsent=reason=>({sent:false,reason})
    if(!project || !inviteKey) return unsent('off')
    try{
      const response=await fetch(project.url+'/functions/v1/luma-invite',{
        method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+inviteKey},
        body:JSON.stringify({owner,inviter:{name:identity.name||identity.email,email:identity.email},to,code,machines,level})
      })
      const {reason}=await response.json().catch(()=>({}))
      if(response.status===200) return {sent:true}
      if(response.status===429 && ['soon','day','busy'].includes(reason)) return unsent(reason)
      return unsent(response.status===503 && reason==='off' ? 'off' : 'failed')
    }catch{return unsent('failed')}
  }

  async function run(req, res) {
    const b = req.body, {op} = b
    requireThat(routes, 503)
    if(Object.hasOwn(pairFields,op) && op!=='createJoin' && op!=='joinMac') return pairing.run(req,b)
    if(['publicNoteStatus','sharePublicNote','revokePublicNote'].includes(op)){
      requireThat(publicNotes,503)
      requireThat(!req.headers.origin)
      routes.sweep()
      const machine=proof('key',b.key),owner=routes.computer(machine)?.owner
      requireThat(routes.key(machine) && owner)
      limit('publicNotes:'+owner,60)
      return publicNotes.manage(op,proof('publicNote',owner+':'+b.note),b.text)
    }
    if(op==='sendInvite') return sendInvite(req,b)
    if(op==='provisionUniverse' || op==='authorizeUniverse') return enrollUniverse(req,b)
    if(Object.hasOwn(grantFields,op)) return grants(req,b)
    if(Object.hasOwn(recordFields,op)) return recordOp(req,b)
    if(['startDevice','verifyDevice','finishDevice','claimDevice','myComputers'].includes(op)){
      return signInDevice(req,b)
    }
    if (accountOps.has(op)) {
      return poolRequest(b,await account(req),res)
    }
    const nativeUpload = op === 'screen' || op === 'clipFile'
    const joining = op === 'joinMac'
    const connector = op === 'connectorSend'
    if (op === 'send' || joining || op === 'chatMessage' || nativeUpload || op === 'noteFile' || connector) {
      const pin = proof('pin', b.pin)
      const joiner = !routes.pin(pin)?.active && pairing.joiner(pin)
      requireThat(joining ? joiner && joiner === proof('key', b.key) && !req.headers.origin : !joiner)
      // Legacy native clients send no cookie or binding. They retain access
      // only on unlinked routes. Always re-read the route after verifying a cookie.
      const bound = routes.pin(pin)?.personal || routes.pin(pin)?.link || req.headers['x-luma-binding'] !== undefined
      // The class connector is for a native pairing alone: no web pin and no browser.
      if (connector) requireThat(!bound && !req.headers.origin)
      const auth = bound ? await account(req) : null
      const user = auth?.user
      routes.sweep()
      const grant = routes.pin(pin), key = grant?.key
      requireThat(key && routes.key(key) && (!grant.link || grant.link.account === user?.account) &&
        (!grant.personal || routes.computer(key)?.owner===user?.account))
      // Extra space is reserved for authenticated, linked workspace prompts.
      if(op==='send' && b.box.length>32768) requireThat(grant.active && user && (grant.link || grant.personal),413)
      if(op==='chatMessage'){
        requireThat(grant.active && (bound?!!user:!req.headers.origin))
        requireThat(![...pending.values()].some(item=>item.pin===pin && item.chatMessage),429)
      }
      // One encrypted attachment chunk at a time on a signed-in web link.
      // Only the receiving notebook can validate its contents and version.
      if(op==='noteFile'){
        requireThat(grant.active && user && (grant.link || grant.personal),413)
        requireThat(![...pending.values()].some(item=>item.pin===pin && item.noteFile),429)
        limit('noteFile:'+pin,100)
      }
      // Frames and clipboard chunks share a single in-memory upload slot per
      // active native pairing. Only the coordinator can inspect their contents.
      if(nativeUpload){
        requireThat(grant.active && !bound && !grant.link && !req.headers.origin && !user)
        requireThat(![...pending.values()].some(item=>item.pin===pin && item.nativeUpload),429)
        limit(op+':'+pin,op==='clipFile'?100:90)
      }
      // Buckets and places of its own, apart from those of send.
      if (connector) {
        requireThat(grant.active)
        try {
          limit('connector:'+pin, 1200)
          limit('connectorInbox:'+key, 1200)
        } catch (error) { throw error.status === 429 ? new Failure(429, 'busy') : error }
        // The memory of the Worker.
        if (pending.size >= 256) throw new Failure(429, 'busy')
        const waiting = wait(res, pending, randomBytes(16).toString('hex'),
          {key, pin, connector:true, pinHash:digest(b.pin), box:b.box, expires:Date.now()+sendMs}, sendMs)
        receivers.get(key)?.finish(true)
        return waiting
      }
      limit('send:'+pin, 150)
      limit('inbox:'+key, 300)
      if (acl && grant.link) {
        const ids = await membership(auth)
        requireThat(routes.pin(pin) === grant && ids.has(grant.link.id))
      }
      // A first message with a session says who sends it, so that an invitation opens for its own address alone.
      const who=op==='send' && !grant.active && typeof auth?.email==='string' ? {email:auth.email,name:auth.name} : undefined
      return deliver(res,{key,pin,who,nativeUpload,chatMessage:op==='chatMessage',noteFile:op==='noteFile',pinHash:digest(b.pin),box:b.box,expires:Date.now()+sendMs,
        user,active:grant.active && !grant.link ? grant : null})
    }
    routes.sweep()
    if (op === 'createJoin') {
      const key = pairing.createJoin(b)
      limit('manage:'+key, 60)
      routes.commit((keys, pins) => {
        const pin = proof('pin', b.pin)
        requireThat(keys.has(key) && !pins.has(pin) && pins.size < 2048, 429)
        pins.set(pin, {key, expires:Math.min(keys.get(key), Date.now()+shortLifetime), active:false})
      })
      return {ok:true}
    }
    const pin = b.pin && proof('pin', b.pin)
    const key = proof('key', b.key)
    requireThat(key && routes.key(key))
    if (op === 'persist') {
      // Only a current coordinator can migrate its own still-live pairings.
      // Leave invitations untouched. Revoked pins are never reconstructed.
      limit('persist:'+key, 6)
      if(routes.key(key)!==untilRemoved) routes.commit((keys,pins)=>{
        requireThat(keys.has(key))
        keys.set(key,untilRemoved)
        for(const [id,g] of pins) if(g.key===key && g.active)
          pins.set(id,{...g,expires:untilRemoved})
      })
      return {expires:untilRemoved}
    }
    if (op === 'peek' || op === 'receive') {
      limit('poll:'+key, 300)
      if (op === 'peek') return {pending:read(key, true)}
      if (read(key, true) || receivers.has(key) || woken.has(key)) return true
      if(routes.linked().some(([,g])=>g.key===key && g.link.box) && !(migrationUntil.get(key)>Date.now())){
        migrationUntil.set(key,Date.now()+30000)
        return true
      }
      return wait(res, receivers, key, {}, receiveMs, true)
    }
    if(op==='legacy' || op==='migrated'){
      limit('transfer:'+key,150)
      const grant=routes.pin(pin)
      requireThat(grant?.key===key && grant.active)
      if(!grant.link?.box) return {}
      const {id,box:access}=grant.link
      const {revision,box:sealed}=history.read(id)
      if(op==='legacy') return {record:{pool:id,access,revision,box:sealed}}
      requireThat(id===b.id && digest(JSON.stringify([id,access,revision,sealed]))===b.baseHash,409)
      routes.commit((_,pins)=>{
        requireThat(pins.get(pin)===grant)
        pins.set(pin,{...grant,link:{id,account:grant.link.account,route:digest(b.pin)}})
      })
      return {ok:true}
    }
    if(op==='stored'){
      limit('result:'+key,300)
      const item=pending.get(b.id)
      requireThat(item?.key===key && item.claimed && item.operation && available(item))
      const {status,...value}=b.result
      if(status===200){
        const expected={bind:0,access:1,transcript:value.unchanged?3:2,saveTranscript:1}[item.operation]
        requireThat(Object.keys(value).length===expected &&
          (item.operation!=='access' || box(value.box,4096)) &&
          (item.operation!=='saveTranscript' || Number.isSafeInteger(value.revision)),400)
      }
      item.finish(value,status===200?0:status)
      return {ok:true}
    }
    if (op === 'result') {
      // One for each carried call, beside the others.
      limit('result:'+key, 1500)
      const item = pending.get(b.id)
      requireThat(item?.key === key && item.claimed && !item.operation && available(item))
      item.finish({box:b.box, receipt:receipt(item)})
      return {ok:true}
    }

    if (op !== 'disable') limit('manage:'+key, 60)
    let ended
    routes.commit((keys, pins) => {
      requireThat(keys.has(key))
      if (op === 'disable') {
        keys.delete(key)
        for (const [id, route] of pins) if (route.key === key) pins.delete(id)
      } else if (op === 'create' || op === 'createWorkspace' || op === 'createInvite') {
        requireThat(!pins.has(pin))
        let count = 0
        for (const route of pins.values()) if (route.key === key) count++
        requireThat(pins.size < 2048 && count < 64, 429)
        if(op==='createWorkspace') requireThat(routes.computer(key))
        pins.set(pin, {key, expires:Math.min(keys.get(key), Date.now()+(op==='createInvite'?inviteLifetime:shortLifetime)), active:false,
          ...(op==='createWorkspace'?{personal:true}:{})})
      } else {
        requireThat(pins.get(pin)?.key === key)
        if (op === 'activate') {
          if (!pins.get(pin).active) pins.set(pin, {...pins.get(pin),key, expires:keys.get(key), active:true})
        }
        else if (op === 'remove') { ended = pins.get(pin).link; pins.delete(pin) }
        else throw new Failure(400)
      }
    })
    if (ended) await unlinked(ended.account, key, ended.id)
    if (op === 'activate') pairing.joined(pin)
    return {ok:true}
  }

  async function handler(req, res) {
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
        if(routes.linked().some(([,g])=>g.key===key && g.link.box)) data.migrate=true
        if(woken.delete(key)) data.record=true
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
      // One 32 MiB upload and download behind the same router need 86
      // writes plus 430 sends, polls and replies. Reserve part of the
      // Worker's 600 requests per minute for the new native write route.
      const write=req.body?.op==='clipFile'
      limit(proof(write?'clipAddress':'address', req.clientAddress || req.socket?.remoteAddress || 'local'), write?120:480)
      if (!/^application\/json(?:;|$)/i.test(h['content-type'] || '')) return reply(415)
      if (Number(h['content-length']) > maxResult + 1024) return reply(413)
      if (!valid(req.body)) return reply(400)
      return reply(200, await run(req, res))
    } catch (error) {
      if (error instanceof Failure && error.code) return reply(error.status, {error:'Task unavailable.', code:error.code})
      return reply(error instanceof Failure || error instanceof Refused ? error.status : 503)
    }
  }
  // An error, another form and a record that cannot be read are a no.
  handler.current = async question => {
    try {
      const {route, epoch, handle = null} = question
      if (!records || !(handle === null || typeof handle === 'string')) return {ok:false}
      return await records.current({route, epoch, handle})
    } catch { return {ok:false} }
  }
  return handler
}
