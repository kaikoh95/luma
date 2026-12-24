// @ts-check
// Contract 6.6, BACKUP: the six entries of the Storage page, the one backup a day while Luma runs, and the opening of
// a backup on an empty folder. All of it stands over backup, checkBackup and restore of Contract 4F. The recovery
// key is given once, in the answer of the call that made it. Luma keeps its public half alone.
import {existsSync, readFileSync} from 'node:fs'
import {readdir, rm, stat} from 'node:fs/promises'
import {basename, isAbsolute, join} from 'node:path'
import {recoveryKeys} from '../web/workspace-crypto.js'
import {realClock} from './engine-clock.js'
import {backup, checkBackup, restore} from './engine-transfer.js'

const DAY = 86_400_000,
  HOUR = 3_600_000,
  KEEP = 7
// The name of a backup that Luma made, with its time in UTC.
const NAME = /^luma-backup-\d{8}-\d{6}(-\d+)?$/
const CHOICE = 'backup.choice',
  RECOVERY = 'backup.recovery'
const FAULTS = {
  ENOENT: 'folder_missing',
  ENOTDIR: 'folder_missing',
  ENOSPC: 'folder_full',
  EDQUOT: 'folder_full',
  EACCES: 'folder_refused',
  EPERM: 'folder_refused',
  EROFS: 'folder_refused'
}

const refused = (code, status = 400) => Object.assign(Error(code), {code, status})
const faultOf = error => FAULTS[error?.code] ?? 'backup_failed'
const stamp = at => new Date(at).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
const secretText = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)

function headOf(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'head.json'), 'utf8'))
  } catch {
    return null
  }
}

/**
 * @param {{host: any, clock?: import('../types/engine.js').Clock, carry?: any, keyIn?: 'keychain'|'file'}} given
 *   host is that of startHost. carry is the CARRY of Contract 5.21, so that the local Universe goes along with its
 *   key. keyIn says where the wrapping key of this host lies.
 */
export function createBackups({host, clock = realClock(), carry = null, keyIn = 'file'}) {
  const {record} = host.inside
  /** @type {string|null} */
  let fault = null
  /** @type {number|null} */
  let lastAt = null
  /** @type {Promise<{bundle: string, at: number}>|null} */
  let running = null
  /** @type {(() => void)|null} */
  let stop = null

  // A choice counts on the computer where it was made: a folder of another computer is no folder of this one.
  const mine = view => {
    const choice = view.setting(CHOICE)
    return choice?.machine === host.machine ? choice : null
  }
  const recipient = view => {
    const key = view.setting(RECOVERY)
    return typeof key === 'string' ? key : null
  }

  function state(view, choice = mine(view)) {
    const last = record.backups.at(-1) ?? null
    return {
      on: choice?.on === true,
      folder: choice ? basename(choice.folder) : null,
      last: last && {at: last.at, checked: last.checked},
      keyIn,
      fault
    }
  }

  // The backups in a folder that this host made itself, the newest first: by their name and by the ID that the
  // record holds. Every other file there is none of Luma's.
  async function own(folder) {
    const made = record.backups.map(each => each.bundle)
    const found = []
    for (const name of await readdir(folder)) {
      if (!NAME.test(name)) continue
      const head = headOf(join(folder, name))
      const order = head?.purpose === 'backup' ? made.indexOf(head.bundle) : -1
      if (order >= 0) found.push({name, bundle: head.bundle, order})
    }
    return found.sort((a, b) => b.order - a.order)
  }

  async function prune(folder) {
    const gone = (await own(folder)).slice(KEEP)
    for (const {name} of gone) await rm(join(folder, name), {recursive: true})
    if (!gone.length) return
    const ids = gone.map(each => each.bundle)
    record.update({backups: record.backups.filter(each => !ids.includes(each.bundle))})
  }

  async function make() {
    const choice = mine(host.view),
      to = recipient(host.view)
    try {
      if (!(await stat(choice.folder)).isDirectory()) throw Object.assign(Error('ENOTDIR'), {code: 'ENOTDIR'})
      const base = join(choice.folder, 'luma-backup-' + stamp(clock.now()))
      let out = base
      for (let count = 2; existsSync(out) || existsSync(out + '.part'); count++) out = base + '-' + count
      const made = await backup({host, out, recipients: [to], universe: carry})
      fault = null
      lastAt = clock.now()
      // The backup stands. One that is too many and could not be removed stays for the next time.
      await prune(choice.folder).catch(() => {})
      return made
    } catch (error) {
      fault = faultOf(error)
      throw error
    }
  }
  // One at a time: the day's backup and the owner's own never write side by side.
  const once = () => (running ??= make().finally(() => (running = null)))

  // One a day while Luma runs. Days that were missed make one, because only the last one counts.
  async function tick() {
    if (!mine(host.view)?.on || !recipient(host.view)) return
    const last = lastAt ?? record.backups.at(-1)?.at ?? null
    if (last !== null && clock.now() - last < DAY) return
    await once().catch(() => {})
  }

  // ---------------------------------------------------------------- the entries

  function entry(fields, run, setting = false) {
    return Object.freeze({
      read: !setting,
      long: false,
      through: setting ? 'setting' : null,
      lane: () => (setting ? 'backup' : null),
      run: async call => {
        const {requester, channel, input} = call
        if (channel?.via !== 'app' || requester?.account?.standing !== 'owner') throw refused('not_owner', 403)
        if (
          input === null ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          !Object.keys(input).every(name => Object.hasOwn(fields, name)) ||
          !Object.entries(fields).every(([name, test]) => test(input[name]))
        )
          throw refused('invalid_input')
        return run(call)
      }
    })
  }
  const setting = (name, value) => ({type: 'setting', name, value})

  // The folder, and with it the switch. The first choice makes the recovery key, which this answer alone holds.
  async function choose({view, input: {folder = null}}) {
    const path = folder ?? mine(view)?.folder
    if (typeof path !== 'string' || !isAbsolute(path)) throw refused('invalid_input')
    const found = await stat(path).catch(() => null)
    if (!found?.isDirectory()) throw refused('folder_missing')
    const made = recipient(view) ? null : await recoveryKeys()
    return {
      write(now) {
        const fresh = recipient(now) ? null : made
        const choice = {machine: host.machine, on: true, folder: path}
        return {
          ok: true,
          entries: [setting(CHOICE, choice), ...(fresh ? [setting(RECOVERY, fresh.publicKey)] : [])],
          changes: [],
          value: {state: state(now, choice), key: fresh?.secret ?? null}
        }
      }
    }
  }

  function off() {
    return {
      write(now) {
        const choice = mine(now)
        const next = choice && {...choice, on: false}
        return {ok: true, entries: next ? [setting(CHOICE, next)] : [], changes: [], value: {state: state(now, next)}}
      }
    }
  }

  // A new recovery key in the place of the one before. What was written until now opens with the earlier key alone.
  async function replace() {
    const made = await recoveryKeys()
    return {
      write: now => ({
        ok: true,
        entries: [setting(RECOVERY, made.publicKey)],
        changes: [],
        value: {state: state(now), key: made.secret}
      })
    }
  }

  async function now({view}) {
    if (!mine(view) || !recipient(view)) throw refused('not_chosen', 409)
    try {
      const {at} = await once()
      return {ok: true, at, state: state(view)}
    } catch {
      return {ok: false, code: fault, state: state(view)}
    }
  }

  // The newest backup is opened whole with the key that the owner kept. Nothing of it is written anywhere.
  async function check({view, input: {secret}}) {
    const choice = mine(view),
      publicKey = recipient(view)
    if (!choice || !publicKey) throw refused('not_chosen', 409)
    const no = code => ({ok: false, code, state: state(view)})
    let newest
    try {
      ;[newest] = await own(choice.folder)
    } catch (error) {
      fault = faultOf(error)
      return no(fault)
    }
    if (!newest) return no('no_backup')
    try {
      const found = await checkBackup({dir: join(choice.folder, newest.name), publicKey, secret, record})
      return found.ok ? {ok: true, at: found.at, state: state(view)} : no('backup_damaged')
    } catch (error) {
      if (FAULTS[error?.code]) return no(FAULTS[error.code])
      return no(error?.message === 'bundle_newer' ? 'bundle_newer' : 'key_refused')
    }
  }

  const none = v => v === undefined || v === null

  return Object.freeze({
    doors: Object.freeze({
      'backup.state': entry({}, ({view}) => state(view)),
      'backup.choose': entry({folder: v => none(v) || text(v)}, choose, true),
      'backup.now': entry({}, now),
      'backup.check': entry({secret: secretText}, check),
      'backup.key': entry({}, replace, true),
      'backup.off': entry({}, off, true)
    }),
    // Looks once now and then every hour.
    start() {
      stop ??= clock.every(HOUR, tick)
      return tick()
    },
    tick,
    on: () => mine(host.view)?.on === true && recipient(host.view) !== null,
    // What a move asks for: a backup first, where backups are on.
    now: () => once(),
    async close() {
      stop?.()
      stop = null
      await running?.catch(() => {})
    }
  })
}

/**
 * 'Open a backup' of a new, empty Luma: restore of Contract 4F with the key that the owner kept. from is one backup,
 * or the folder that holds them, and then the newest is taken.
 * @param {{dir: string, from: string, secret: string, secrets: any, program: string, carry?: any, portal?: any,
 *   fence?: boolean, onStep?: (name: string) => unknown}} given
 * @returns {Promise<{epoch: number, backupAt: number, lost: string[], locked: string[]}>}
 */
export async function openBackup({
  dir,
  from,
  secret,
  secrets,
  program,
  carry = null,
  portal = null,
  fence = false,
  onStep
}) {
  if (!secretText(secret)) throw refused('key_refused')
  let at = from,
    head = headOf(from)
  if (!head) {
    const names = await readdir(from).catch(() => [])
    const newest = names
      .filter(name => NAME.test(name) && headOf(join(from, name)))
      .sort()
      .at(-1)
    if (!newest) throw refused('no_backup', 404)
    at = join(from, newest)
    head = headOf(at)
  }
  // The key names no backup by itself: each recipient of the bundle is tried with it.
  for (const envelope of Array.isArray(head.keys) ? head.keys : []) {
    try {
      return await restore({
        dir,
        from: at,
        recovery: {publicKey: envelope?.recipient, secret},
        secrets,
        portal,
        fence,
        program,
        onStep,
        universe: carry
      })
    } catch (error) {
      if (!['no_recipient', 'box_refused'].includes(error.message)) throw error
    }
  }
  throw refused('key_refused')
}
