// Contract 4B: the record of a host, <dir>/host.json. It holds nothing secret. The secrets, the machine ID among
// them, stay in the secrets port.
import {createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID} from 'node:crypto'
import {existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {machineId} from './engine-identity.js'
import {flushFolder, openTombstones} from './engine-tombstones.js'

const phases = ['active', 'moving', 'retired', 'incoming']
const pkcs8 = (type, options) => generateKeyPairSync(type, options).privateKey.export({format: 'der', type: 'pkcs8'})
// the order in which a new record makes them
const made = {
  machine: () => randomUUID(),
  operation: () => randomBytes(32).toString('base64'),
  store: () => randomBytes(32).toString('base64'),
  host: () => pkcs8('ed25519').toString('base64'),
  transport: () => pkcs8('ec', {namedCurve: 'prime256v1'}).toString('base64'),
  'workspace.1': () => randomBytes(32).toString('base64')
}
// the machine ID is text, every other secret is binary in base64
const bytes = (name, text) => Buffer.from(text, name === 'machine' ? 'utf8' : 'base64')
const publicOf = der => createPublicKey(createPrivateKey({key: der, format: 'der', type: 'pkcs8'}))

function read(path) {
  let state
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
  }
  if (
    state?.v !== 1 ||
    typeof state.storeId !== 'string' ||
    typeof state.made !== 'boolean' ||
    !Number.isSafeInteger(state.epoch) ||
    state.epoch < 0 ||
    !Number.isSafeInteger(state.keyVersion) ||
    state.keyVersion < 1 ||
    !phases.includes(state.phase)
  )
    throw new Error('host_record_damaged')
  return state
}

function write(dir, state) {
  const path = join(dir, 'host.json'),
    temp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify(state), {flag: 'wx', mode: 0o600, flush: true})
    renameSync(temp, path)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {}
    throw error
  }
  flushFolder(dir)
}

// No host.json: a new record, or a start that was cut off, which left secrets and at most an empty tombstones file.
async function create(dir, secrets, program, incoming) {
  const tombstones = join(dir, 'tombstones')
  const stands = statSync(tombstones, {throwIfNoEntry: false})
  const cutOff = async () => stands.size === 0 && (await secrets.get('machine')) !== null
  if (existsSync(join(dir, 'engine.db')) || (stands && !incoming && !(await cutOff())))
    throw new Error('host_record_missing')
  for (const [name, mint] of Object.entries(made))
    if ((await secrets.get(name)) === null) await secrets.set(name, mint())
  openTombstones({file: tombstones}).close()
  const state = {
    v: 1,
    storeId: randomUUID(),
    made: false,
    program,
    workspace: null,
    account: null,
    epoch: 0,
    keyVersion: 1,
    phase: incoming ? 'incoming' : 'active',
    transfer: null,
    statement: null,
    pending: [],
    portalRead: null,
    backups: []
  }
  write(dir, state)
  return state
}

export async function openRecord({dir, secrets, program, incoming = false}) {
  let state = read(join(dir, 'host.json')) ?? (await create(dir, secrets, program, incoming))
  const loaded = new Map()
  const secret = name => (loaded.has(name) ? Buffer.from(loaded.get(name)) : null)
  async function load(name) {
    const text = await secrets.get(name)
    if (text !== null) loaded.set(name, bytes(name, text))
    return secret(name)
  }
  async function keep(name, value) {
    await secrets.set(name, value.toString(name === 'machine' ? 'utf8' : 'base64'))
    loaded.set(name, Buffer.from(value))
  }

  const current = 'workspace.' + state.keyVersion
  const needed = ['machine', 'operation', 'store', 'host', 'transport', current]
  for (const name of needed) await load(name)
  for (let version = 1; version < state.keyVersion; version++) await load('workspace.' + version)
  const machine = secret('machine')?.toString()
  if (needed.some(name => !loaded.has(name)) || !machineId(machine).ok) throw new Error('host_secret_missing')
  if (state.made && !existsSync(join(dir, 'tombstones'))) throw new Error('tombstones_missing')

  const at = version => secret('workspace.' + version)
  async function raise() {
    const version = state.keyVersion + 1
    await keep('workspace.' + version, randomBytes(32))
    update({keyVersion: version})
    return keys.current()
  }
  // calls of next() stand in a row: two at once would take one version, and one key would be lost
  let row = Promise.resolve()
  const keys = {
    current: () => ({version: state.keyVersion, key: at(state.keyVersion)}),
    at,
    next() {
      const mine = row.then(raise)
      row = mine.catch(() => {})
      return mine
    }
  }
  function update(change) {
    if ('epoch' in change && !(change.epoch >= state.epoch)) throw new Error('epoch_falls')
    const next = JSON.parse(JSON.stringify({...state, ...change}))
    write(dir, next)
    state = next
  }

  const record = {
    keys,
    machine,
    secret,
    load,
    keep,
    update,
    hostKey: publicOf(secret('host')).export({format: 'der', type: 'spki'}).toString('base64'),
    // the raw public point: 4, x, y
    transportKey: publicOf(secret('transport'))
      .export({format: 'der', type: 'spki'})
      .subarray(-65)
      .toString('base64url')
  }
  for (const name of Object.keys(state))
    Object.defineProperty(record, name, {enumerable: true, get: () => structuredClone(state[name])})
  return record
}
