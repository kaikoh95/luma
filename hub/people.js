// @ts-check
// The one place that decides about a person who is not the owner. Deny is the default everywhere.
import {createHash} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem} from './core.js'
import {appInvitation} from './pairing-code.js'
import {inventoryOwner} from './session-inventory.js'

const desktops = ['macos', 'windows', 'linux']
// What a ticked machine gives. No note or clipboard (they write into the owner's), no shortcut (it runs anything) and
// never ask_ai.
export const everyday = ['timer', 'open_url', 'maps', 'launch', 'volume', 'window', 'browse']
const LEVELS = ['off', 'view', 'edit']
const LIFETIME = 7 * 86_400_000
const WAITING = 10
const MEMBERS = 20

const digest = text => createHash('sha256').update(text).digest('hex')
const coded = (status, code, message = code) => Object.assign(new Problem(status, message), {code})
const waits = account => !!account.invite && account.invite.expires > Date.now()
export const unjoined = account => !!account.invite && !account.joined

// Another person asks for the owner's things with of:'owner'. Nothing that is not listed here.
const READS = new Set(
  [
    ['notes', 'enrol feed acknowledge heads open file manifest'],
    ['workflows', 'list read run schedules goals slots'],
    ['knowledge', 'list map'],
    // The machine picker of a schedule or a goal. A member is answered with the ticked machines alone.
    ['providers', 'list']
  ].flatMap(([area, names]) => names.split(' ').map(name => area + '.' + name))
)
const READ_STARTS = new Set(['universe.search', 'universe.read'])
const WRITES = new Set('submit part begin piece finish choose status'.split(' ').map(name => 'notes.' + name))
// The ops of the two actions that change a schedule or a goal. None of them lets one run.
const CHANGES = {
  'workflows.save': null,
  'schedules.change': new Set(['create', 'edit', 'remove', 'skip', 'unskip']),
  'goals.change': new Set(['create', 'edit', 'stop', 'accept', 'cancel', 'remove'])
}
// base is the version that was edited. The pages send the other three with it.
const START = new Set(['action', 'input', 'key', 'base', 'universe', 'wait', 'review'])

export function allows(hub, id, entry, input) {
  if (id === 'owner') return false
  const {on, level} = of(hub, id)
  if (!on || (level !== 'view' && level !== 'edit') || !input || typeof input !== 'object') return false
  if (READS.has(entry)) return true
  const edits = level === 'edit'
  if (WRITES.has(entry)) return edits && input.chat === undefined && !shares(input.edit)
  if (entry !== 'start' || Object.keys(input).some(name => !START.has(name))) return false
  if (READ_STARTS.has(input.action)) return true
  if (!edits || !Object.hasOwn(CHANGES, input.action) || !input.input || typeof input.input !== 'object') return false
  const ops = CHANGES[input.action]
  if (!ops) return input.input.draft === undefined
  // A goal or schedule that names a chat or its file would hand that chat to a run.
  const chats = input.input.references?.some(one => one?.kind === 'chat' || one?.kind === 'file')
  return ops.has(input.input.op) && !chats
}

/** Publishing a note shares it, which is the owner's to do. */
export const shares = edit => ['publish', 'unpublish'].includes(edit?.change?.op)

// An answer about the owner's things names no chat and holds no text of one.
export function borrowed(value) {
  if (Array.isArray(value))
    return value.filter(one => one?.kind !== 'chat' && one?.kind !== 'file').map(one => borrowed(one))
  if (!value || typeof value !== 'object') return value
  const kept = {}
  for (const [name, held] of Object.entries(value)) {
    if (['chat', 'chatId', 'rest', 'classic', 'suggested'].includes(name)) continue
    if (name === 'chats') kept[name] = Array.isArray(held) ? [] : 0
    else if (name === 'can' && held && typeof held === 'object')
      kept[name] = {...held, edit: false, remove: false, disconnect: false}
    else kept[name] = borrowed(held)
  }
  return kept
}

/** What anyone may be told of an account. */
export const named = ({id, role, name}) => ({id, role, name})

/** A member's own account as their state gives it: what they hold, and whose things those are. */
export const holding = (hub, account) => ({
  ...named(account),
  access: {level: of(hub, account.id).level},
  owner: hub.data.accounts.find(one => one.id === 'owner').name
})

/** The accounts as the state gives them: the owner hears who was invited, and nobody hears a pin or a key. */
export function accountsFor(hub, viewer) {
  if (viewer !== 'owner') return hub.data.accounts.filter(one => !unjoined(one)).map(named)
  return hub.data.accounts.map(one => ({
    ...named(one),
    ...(one.email && {email: one.email}),
    ...(one.access && !one.access.legacy && {access: one.access}),
    ...(one.role === 'member' && {screen: !!hub.data.assistAccounts?.includes(one.id)}),
    ...(one.invite && {invited: {expires: one.invite.expires}}),
    ...(one.role === 'member' && {
      linked: (hub.data.devices ?? []).some(device => device.accountId === one.id && device.platform === 'web')
    })
  }))
}

/** The machines that the owner can tick: this computer and each desktop that is paired with the owner's account. */
export const machinesOf = hub => [
  baseId,
  ...(hub.data.devices ?? [])
    .filter(device => device.accountId === 'owner' && desktops.includes(device.platform))
    .map(device => device.id)
]

/**
 * What a person holds, read anew at each call. legacy is a member from before invitations, whose rights stay as they
 * were until the owner saves them.
 */
export function of(hub, id) {
  if (id === 'owner') return {on: true, level: 'edit', machines: new Set(machinesOf(hub)), screen: true, legacy: false}
  const account = (hub.data.accounts ?? []).find(one => one.id === id)
  if (account?.role !== 'member') return {on: false, level: 'off', machines: new Set(), screen: false, legacy: false}
  const legacy = !account.access || account.access.legacy === true
  const offered = new Set(machinesOf(hub))
  const ticked = (hub.data.shares ?? [])
    .filter(share => share.accountId === id && offered.has(share.deviceId))
    .map(share => share.deviceId)
  return {
    on: !account.access || account.access.on === true,
    level: !legacy && LEVELS.includes(account.access.level) ? account.access.level : 'off',
    machines: new Set(ticked),
    screen: !!hub.data.assistAccounts?.includes(id),
    legacy
  }
}

/** A member who may see a screen of that machine, and a terminal inside the allowed session. */
export const screenOn = (hub, id, machine) => {
  const held = of(hub, id)
  return id !== 'owner' && held.on && held.screen && (held.legacy ? machine === baseId : held.machines.has(machine))
}

/** Who may open a terminal inside a screen session on that machine: the owner as before, or screenOn. */
export const terminalMay = (hub, self, target) =>
  inventoryOwner(hub, self) || screenOn(hub, hub.identity(self).id, target)

/**
 * The rights of a member as the engine names them: own is the engine's ID of this computer, which the hub calls 'mac',
 * and owner the engine's ID of the owner's account.
 */
export function rights(hub, id, own, owner) {
  const held = of(hub, id)
  const engineId = machine => (machine === baseId ? own : machine)
  return {
    on: held.on,
    level: held.level,
    legacy: held.legacy,
    owner,
    grants: (hub.data.shares ?? [])
      .filter(share => share.accountId === id)
      .map(share => ({
        device: engineId(share.deviceId),
        actions: share.capabilities.map(name => 'devices.run.' + name)
      })),
    hosts: held.legacy ? [] : [...held.machines].map(engineId)
  }
}

const closedPin = hub => pin => {
  const cloud = hub.data.cloud
  if (pin && cloud?.expires > Date.now()) cloud.removals = [...new Set([...(cloud.removals || []), pin])].slice(-64)
}

/** Ends an open invitation, so that the portal drops its link too. */
export function withdraw(hub, account) {
  closedPin(hub)(account.invite?.pin)
  delete account.invite
}

const emailOf = value => {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text.length > 254 || !/^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u.test(text))
    throw coded(400, 'not_email', 'Enter an email address.')
  return text
}

/**
 * The owner's four operations. Who may ask is settled by the caller: the app's own page (POST /v1/people) or the relay
 * from the owner's verified browser.
 * @param {{hub: any, cloud: any, assistance: any, site: string}} given
 */
export function createPeople({hub, cloud, assistance, site}) {
  const member = id => {
    const account = hub.data.accounts.find(one => one.id === id && one.role === 'member')
    if (!account) throw coded(404, 'not_found', 'No such Luma account.')
    return account
  }
  const exactly = (data, needed, more = []) => {
    const names = Object.keys(data).filter(name => name !== 'op')
    if (
      needed.some(name => data[name] === undefined) ||
      names.some(name => !needed.includes(name) && !more.includes(name))
    )
      throw coded(400, 'invalid_input', 'Invalid request.')
  }
  const checked = ({machines, level, screen, on}) => {
    const offered = machinesOf(hub)
    if (
      (machines !== undefined && !(Array.isArray(machines) && machines.every(id => offered.includes(id)))) ||
      (level !== undefined && !LEVELS.includes(level)) ||
      (screen !== undefined && typeof screen !== 'boolean') ||
      (on !== undefined && typeof on !== 'boolean')
    )
      throw coded(400, 'invalid_input', 'Invalid request.')
  }
  const waitingRoom = () => {
    if (hub.data.accounts.filter(waits).length >= WAITING)
      throw coded(409, 'too_many_waiting', '10 invitations are waiting. Cancel one first.')
  }

  // The pending jobs of a person, on the machines that the test names.
  function cancelJobs(id, reaches) {
    for (const job of hub.data.jobs) {
      if (job.status !== 'pending' || !reaches(job.target)) continue
      const from = hub.data.devices.find(device => device.id === job.from)
      if (from?.accountId === id || job.fromAccountId === id)
        Object.assign(job, {status: 'cancelled', result: 'Sharing permission withdrawn.'})
    }
  }

  function tick(id, machines) {
    const wanted = new Set(machines)
    const kept = hub.data.shares.filter(share => share.accountId !== id)
    const before = new Map(
      hub.data.shares.filter(share => share.accountId === id).map(share => [share.deviceId, share])
    )
    const all = hub.allDevices()
    for (const deviceId of wanted)
      kept.push(
        before.get(deviceId) ?? {
          deviceId,
          accountId: id,
          capabilities: (all.find(device => device.id === deviceId)?.capabilities ?? []).filter(name =>
            everyday.includes(name)
          )
        }
      )
    hub.data.shares = kept
    cancelJobs(id, target => before.has(target) && !wanted.has(target))
  }

  function screen(id, on) {
    const grants = new Set(hub.data.assistAccounts)
    if (on) grants.add(id)
    else grants.delete(id)
    hub.data.assistAccounts = [...grants]
    if (!on) leaveScreen(id)
  }

  const devicesOf = id => hub.data.devices.filter(device => device.accountId === id)
  function leaveScreen(id) {
    for (const device of devicesOf(id)) assistance.unpaired(device.id)
  }

  // What the person has open ends now. Their choices, chats and links stay.
  async function cut(id) {
    cancelJobs(id, () => true)
    hub.save()
    leaveScreen(id)
    await hub.adapters?.chat?.stopMember(hub, id)
  }

  async function dropNotebooks(id) {
    const ids = devicesOf(id).map(device => device.id + ':owner')
    if (ids.length) await hub.adapters?.notes?.drop(hub, ids)
  }

  const names = id => {
    const held = of(hub, id)
    const all = hub.devices()
    return [...held.machines].map(machine => all.find(one => one.id === machine)?.name ?? machine).slice(0, 20)
  }

  const listen = () => {
    cloud.maintain()
    cloud.delay = 0
    cloud.wake()
  }

  const signedIn = () => {
    if (!cloud.signedIn) throw coded(409, 'not_signed_in', 'To invite people, sign in to kaikoh.io first.')
  }

  // A new pin and code. The code is in the mail alone: only its hash is kept.
  async function prepare() {
    const made = appInvitation()
    const key = hub.data.cloud.key
    try {
      await cloud.send({op: 'createInvite', key, pin: made.pin}, {signal: cloud.controller.signal, timeout: 12000})
    } catch (error) {
      if (error.relayStatus === 400)
        throw coded(409, 'portal_old', 'This portal needs an update before it can invite people.')
      throw error
    }
    if (!cloud.current(key)) throw coded(409, 'sync_changed', 'Sync settings changed.')
    return {
      invite: {pin: made.pin, key: digest(made.code), expires: Date.now() + LIFETIME, sentAt: Date.now()},
      code: made.shortCode.replaceAll('-', '')
    }
  }

  // A mail that did not go out keeps the invitation and gives the link.
  async function mail(account, code) {
    const {key, proof} = hub.data.cloud
    let reason = 'failed'
    try {
      const answer = await cloud.send(
        {
          op: 'sendInvite',
          key,
          proof,
          to: account.email,
          code,
          machines: names(account.id),
          level: account.access.level
        },
        {signal: cloud.controller.signal, timeout: 15000}
      )
      if (answer?.sent === true) return {id: account.id, sent: true}
      if (['off', 'soon', 'day', 'busy'].includes(answer?.reason)) reason = answer.reason
    } catch {}
    return {id: account.id, sent: false, link: site + '/workspace#join=' + code, reason}
  }

  async function invite(data) {
    exactly(data, ['email', 'machines', 'level', 'screen'])
    checked(data)
    signedIn()
    const email = emailOf(data.email)
    const room = () => {
      if (email === hub.data.cloud.email?.trim().toLowerCase())
        throw coded(409, 'own_address', 'That is your own address.')
      const held = hub.data.accounts.find(one => one.email === email)
      if (held)
        throw unjoined(held)
          ? coded(409, 'already_invited', email + ' is already invited. Use Resend.')
          : coded(409, 'already_access', email + ' already has access.')
      waitingRoom()
      if (hub.data.accounts.length >= MEMBERS) throw coded(409, 'too_many_members', 'Remove an old member first.')
    }
    room()
    const made = await prepare()
    room()
    const account = {
      id: crypto.randomUUID(),
      role: 'member',
      name: email,
      email,
      access: {on: true, level: data.level},
      invite: made.invite
    }
    hub.data.accounts.push(account)
    tick(account.id, data.machines)
    screen(account.id, data.screen)
    hub.save()
    listen()
    return mail(account, made.code)
  }

  async function resend(data) {
    exactly(data, ['id'])
    signedIn()
    const account = member(data.id)
    if (!account.email) throw coded(409, 'no_email', 'Invite this person by email address.')
    if (!waits(account)) waitingRoom()
    const made = await prepare()
    if (!hub.data.accounts.includes(account)) throw coded(404, 'not_found', 'No such Luma account.')
    withdraw(hub, account)
    account.invite = made.invite
    hub.save()
    listen()
    return mail(account, made.code)
  }

  async function access(data) {
    exactly(data, ['id'], ['on', 'machines', 'level', 'screen'])
    checked(data)
    const account = member(data.id)
    const {id} = account
    const before = of(hub, id)
    const saved = data.machines !== undefined || data.level !== undefined || data.screen !== undefined
    // The switch alone never turns an earlier member's rights into the wider new ones.
    const legacy = before.legacy && !saved
    account.access = {
      on: data.on ?? before.on,
      level: data.level ?? before.level,
      ...(legacy && {legacy: true})
    }
    // After a Save the person has what the page shows, and nothing that it cannot show.
    if (saved) tick(id, data.machines ?? [...before.machines])
    if (data.screen !== undefined) screen(id, data.screen)
    hub.save()
    const now = of(hub, id)
    if (!now.on) await cut(id)
    if (!now.on || now.level === 'off') await dropNotebooks(id)
    return {ok: true}
  }

  async function remove(data) {
    exactly(data, ['id'])
    const {id} = member(data.id)
    leaveScreen(id)
    await hub.manage({op: 'remove', accountId: id})
    hub.data.assistAccounts = hub.data.assistAccounts.filter(one => one !== id)
    hub.save()
    cloud.maintain()
    return {ok: true}
  }

  const ops = {invite, resend, access, remove}
  return {
    handle(data) {
      if (!data || typeof data !== 'object' || !Object.hasOwn(ops, data.op))
        throw coded(400, 'invalid_input', 'Invalid request.')
      return ops[data.op](data)
    }
  }
}
