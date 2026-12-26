// Pure over the view it is given: what must be written comes back as entries.
import {requester, requesterOf, bridgeOf, scopes as allScopes} from './engine-contract.js'
// What a press switch may hold is judged in connector-standing.js alone.
import {covers, digestOf, lasting, nameOf, read, shownBy} from './connector-standing.js'

// The times without the portal after which a connection may stop by itself.
const AWAY = [900_000, 3_600_000, 86_400_000]
// Status is always held. A later status row joins no grant by itself.
const STATUS = ['luma.status', 'luma.check', 'luma.stop']
// Under these, targets 'none' means that the grant names no single item and mayRead decides.
const UNNAMED = new Set(['notes:read', 'notes:draft', 'notes:write', 'media:read', 'owner_chats:read'])
const HOLD_BY = {
  pause: ['owner', 'connection', 'declines', 'idle', 'portal-away'],
  suspension: ['sign-out', 'machine', 'account-link'],
  restore: ['backup']
}
// What a pending revocation holds by when its reason names no holder of its kind.
const REVOKED = {paused: {kind: 'pause', by: 'owner'}, suspended: {kind: 'suspension', by: 'account-link'}}
// What each act of resume lifts. The owner's press lifts a plain pause, the one of three declines and the one of a
// time without the portal.
const LIFTS = {
  connection: ['connection'],
  owner: ['owner', 'declines', 'portal-away'],
  declines: ['declines'],
  'sign-out': ['sign-out']
}
const GRANT_STEPS = ['idle', 'machine', 'account-link', 'backup']
const VIA = {app: 'coordinator', portal: 'web', device: 'device', schedule: 'schedule'}
const DOORS = ['local', 'paired', 'hosted']
const CHANNEL = new Set([
  'via',
  'account',
  'constellation',
  'workspace',
  'machine',
  'deviceClass',
  'shares',
  'label',
  'handle',
  'capability',
  'peer',
  'insideRun',
  'proof',
  // Set by hub/connector-asked.js alone, on the owner's answer that was given in a program's own window.
  'answeredIn'
])
const SETTINGS = ['connections', 'hosted']
// CONFIRMED BY of a connection that a press alone confirmed, with nobody signed in: no sign-out touches it.
export const NO_ACCOUNT = 'local'
const LABEL = /^[a-z0-9][a-z0-9-]{0,31}$/
const RIGHTS_OF_A_RECORD = ['scopes', 'actions', 'targets', 'providers', 'universes', 'automations']
// Each row is judged by its account, so no single item is named.
const MEMBER = {
  ask: ['luma.ask'],
  'notes:read': ['notes.search', 'notes.read'],
  'notes:draft': ['notes.draft.new', 'notes.draft.change'],
  'notes:write': ['notes.save']
}
const LENT = 'devices:propose'

// Requests of unknown programs that wait for the owner at one time.
const ASKS = 3
const no = (code, at = null) => ({ok: false, code, at, entries: []})
const yes = entries => ({ok: true, entries})
const entry = record => ({type: 'connection', record})
const marker = id => 'revocation.' + id

// The standing grants of a record, each by its digest, which holds its name and everything that it covers.
const grantsOf = record =>
  Object.values(record.switches ?? {}).flatMap(value =>
    Array.isArray(value?.grants) ? value.grants.map(grant => grant?.digest) : []
  )
const goodAway = away =>
  away === null ||
  (away !== undefined &&
    typeof away === 'object' &&
    Object.keys(away).length === 2 &&
    AWAY.includes(away.after) &&
    Number.isFinite(away.since))
// Stopping later, or never, in place of a set time. The first time only takes away.
const awayWider = (record, next) =>
  (record.away ?? null) !== null && ((next.away ?? null) === null || next.away.after > record.away.after)

// Labels that a person could take for one another fold to one word.
const fold = label =>
  label.replaceAll('-', '').replaceAll('rn', 'm').replaceAll('0', 'o').replaceAll('5', 's').replace(/[1l]/g, 'i')

function stateFrom(record) {
  if (record.base !== 'active') return record.base
  const held = kind => record.holds.some(hold => hold.kind === kind)
  return held('restore') ? 'restored' : held('suspension') ? 'suspended' : held('pause') ? 'paused' : 'active'
}
function codeFrom(record) {
  const state = stateFrom(record)
  if (state === 'active') return null
  if (state === 'pending') return 'not_connected'
  if (state === 'suspended') return record.holds.some(hold => hold.by === 'sign-out') ? 'signed_out' : 'paused'
  return state
}

// RIGHTS with nothing in them, and the union of several.
const nothing = revision => ({
  scopes: new Set(),
  actions: new Set(),
  targets: new Map(),
  providers: new Set(),
  universes: new Set(),
  automations: new Map(),
  revision
})
const join = (into, from) => (from === 'all' || into === 'all' ? 'all' : new Set([...into, ...from]))
function merge(rights, other) {
  if (other.all) rights.all = true
  for (const name of RIGHTS_OF_A_RECORD) {
    // automations of all is the plain word, which stays whatever joins it.
    if (rights[name] === 'all' || other[name] === 'all') rights[name] = 'all'
    // targets and automations stand by scope, and join scope by scope.
    else if (name === 'targets' || name === 'automations')
      for (const [scope, held] of other[name]) rights[name].set(scope, join(rights[name].get(scope) ?? new Set(), held))
    else rights[name] = join(rights[name], other[name])
  }
  return rights
}

export function createAccess({clock, registry, authority, bridge, machineId = null}) {
  // The record with the pending revocations of the authority counted, and the rows that it met.
  // A row counts as applied as soon as its setting is not null.
  function revoked(view, record) {
    const met = []
    let next = record
    for (const {id, connection, to, reason, at} of authority.revocations()) {
      if (connection !== record.id || view.setting(marker(id)) != null) continue
      met.push({id, at})
      if (next.base === 'ended') continue
      if (to === 'ended') next = {...next, base: 'ended'}
      else {
        const {kind, by} = REVOKED[to]
        next = held(next, kind, HOLD_BY[kind].includes(reason) ? reason : by)
      }
    }
    return {record: next, met}
  }
  // The settings that mark the rows met: the time of the row, and the newest activity row when it was applied.
  // activity() copies the whole list, so one call of applying or change asks it once at most.
  const marking = view => {
    let seq
    return met =>
      met.map(({id, at}) => {
        seq ??= view.activity().at(-1)?.seq ?? 0
        return {type: 'setting', name: marker(id), value: {at: at ?? null, seq}}
      })
  }
  const current = (view, id) => {
    const record = view.connection(id)
    return record ? revoked(view, record).record : null
  }
  // At most one hold of each pair (kind, by).
  const held = (record, kind, by) =>
    record.holds.some(hold => hold.kind === kind && hold.by === by)
      ? record
      : {...record, holds: [...record.holds, {kind, by, at: clock.now()}]}

  function recordRights(record) {
    const rights = nothing(registry.revision)
    if (stateFrom(record) !== 'active') return rights
    // Allow gave all that the owner has, the later rows too. all tells the gate that no press stands before a call.
    if (record.access === 'all') return {...ownerRights(), all: true}
    const pressed = read(record).ok
    const add = action => {
      const row = registry.action(action)
      // With switches that are not good, nothing that waits for a press is held.
      if (row && (pressed || row.review.connection !== 'press')) rights.actions.add(action)
    }
    rights.scopes.add('status')
    STATUS.forEach(add)
    for (const grant of record.scopes) {
      const {scope, targets, providers, universes, automations} = grant
      rights.scopes.add(scope)
      grant.actions.forEach(add)
      const named = targets === 'none' ? (UNNAMED.has(scope) ? 'all' : new Set()) : new Set(targets)
      rights.targets.set(scope, join(rights.targets.get(scope) ?? new Set(), named))
      if (providers !== 'none')
        for (const {machine, provider} of providers) rights.providers.add(machine + '/' + provider)
      if (universes !== 'none') for (const id of universes) rights.universes.add(id)
      if (automations !== 'none')
        rights.automations.set(scope, join(rights.automations.get(scope) ?? new Set(), automations))
    }
    return rights
  }

  // A connection that only its own pause holds keeps the one action that lifts it, so that the gate can let it.
  function ownPauseRights(record) {
    const rights = nothing(registry.revision)
    const row = registry.action('luma.continue')
    const only = stateFrom(record) === 'paused' && record.holds.every(hold => hold.by === 'connection')
    const held = record.access === 'all' || record.scopes.some(g => g.scope === row.scope && g.actions.includes(row.id))
    if (only && held) {
      rights.scopes.add(row.scope)
      rights.actions.add(row.id)
    }
    return rights
  }

  const ownerRights = () => ({
    scopes: new Set(allScopes),
    actions: new Set(registry.actions.map(row => row.id)),
    targets: new Map(allScopes.map(scope => [scope, 'all'])),
    providers: 'all',
    universes: 'all',
    automations: 'all',
    revision: registry.revision
  })

  // What the hub holds of an account at this moment: {on, level, legacy, owner, grants: [{device, actions}], hosts}
  // (hub/people.js). The door hands the source in (hub/cutover.js). Without one a member holds no device.
  let grants = () => null
  const people = source => {
    grants = source
  }

  const memberRights = (view, account) => {
    const rights = nothing(registry.revision)
    const held = grants(account)
    rights.models = {hosts: new Set(), local: null}
    if (held && !held.on) return rights
    for (const [scope, actions] of Object.entries(MEMBER)) {
      rights.scopes.add(scope)
      rights.targets.set(scope, 'all')
      for (const action of actions) if (registry.action(action)) rights.actions.add(action)
    }
    rights.scopes.add(LENT)
    rights.devices = new Map()
    for (const {device, actions} of held?.grants ?? []) {
      const lent = actions.filter(action => registry.action(action)?.scope === LENT)
      if (!lent.length) continue
      rights.devices.set(device, new Set(lent))
      for (const action of lent) rights.actions.add(action)
    }
    rights.targets.set(LENT, new Set(rights.devices.keys()))
    // A member from before invitations keeps a local model of this computer. A tick gives every AI of that machine.
    const hosts = new Set(held?.hosts ?? [])
    rights.models = {hosts, local: !held || held.legacy ? machineId : null}
    const run = hosts.size ? registry.action('tasks.run') : null
    if (run) {
      rights.scopes.add(run.scope)
      rights.actions.add(run.id)
      rights.targets.set(run.scope, new Set(hosts))
      // A chat and a task may name a ticked machine, and no other.
      for (const host of hosts) {
        const lent = rights.devices.get(host) ?? new Set()
        rights.devices.set(host, lent.add(run.id).add('luma.ask'))
      }
    }
    // The owner's notes, Universes and workflows, for the tools of a turn. Changing them goes through the door alone.
    if (held?.level === 'view' || held?.level === 'edit') {
      rights.shared = held.owner
      for (const id of ['universe.search', 'universe.read', 'goals.list', 'schedules.list']) {
        const row = registry.action(id)
        if (!row) continue
        rights.scopes.add(row.scope)
        rights.actions.add(id)
        rights.targets.set(row.scope, 'all')
      }
      rights.universes = 'all'
      rights.automations = 'all'
    }
    return rights
  }

  /** Which AI a member's calls may reach. */
  const models = account => memberRights(null, account).models ?? {hosts: new Set(), local: null}

  // A door finds by its own key: local the label, paired the device and label, hosted the handle.
  function find(view, channel) {
    const {via, account, label, machine, handle} = channel
    if (!DOORS.includes(via)) return null
    const found = view
      .connections()
      .filter(
        record =>
          record.door === via &&
          record.account === account.id &&
          (via === 'hosted'
            ? record.id === handle
            : record.label === label && (via === 'local' || record.device === machine))
      )
    return found.find(record => record.base !== 'ended') ?? found.at(-1) ?? null
  }

  function requesterOfRun(view, channel) {
    const found = bridge.find(channel.capability, channel.peer)
    const run = found.ok && found.run !== null ? view.run(found.run) : null
    if (!run) return null
    const head = view.operation(run.operation)
    const launched = view.launch(found.launch)
    return head && launched ? bridgeOf(requesterOf(head, head.admission), run.id, launched.launch.provider) : null
  }

  function stamp(view, channel) {
    // Nothing but the channel names a requester: one that carries more was filled from a call.
    const extra = Object.keys(channel).find(key => !CHANNEL.has(key))
    if (extra) return no('invalid_input', extra)
    const {via, account, constellation, workspace, machine} = channel
    if (via === 'bridge') {
      const from = requesterOfRun(view, channel)
      return from ? {ok: true, requester: from} : no('not_connected')
    }
    const base = {account: {id: account.id, standing: account.standing}, constellation, workspace, machine}
    if (DOORS.includes(via)) {
      const record = find(view, channel)
      if (!record) return no('not_connected')
      const {id, grantRevision: grant} = record
      return {
        ok: true,
        requester: requester({
          ...base,
          kind: 'connection',
          id,
          grant,
          origin: {connection: id, grant},
          author: {kind: 'connection', id, label: 'none'}
        })
      }
    }
    const kind = Object.hasOwn(VIA, via) ? VIA[via] : null
    const id = {coordinator: machine, device: machine, web: channel.handle ?? account.id, schedule: channel.handle}[
      kind
    ]
    if (!id || id === 'none') return no('not_connected')
    const author = ['owner', 'member'].includes(account.standing) ? account.standing : 'external'
    return {
      ok: true,
      requester: requester({
        ...base,
        kind,
        id,
        grant: 'none',
        origin: 'none',
        author: {kind: author, id: account.id, label: 'none'}
      })
    }
  }

  function rights(view, from) {
    if (from.origin !== 'none') {
      const record = current(view, from.origin.connection)
      if (!record || record.account !== from.account.id) return nothing(registry.revision)
      return stateFrom(record) === 'active' ? recordRights(record) : ownPauseRights(record)
    }
    const {standing} = from.account
    if (standing === 'owner') return ownerRights()
    // A member's run has exactly what the member has.
    return standing === 'member' ? memberRights(view, from.account.id) : nothing(registry.revision)
  }

  // The machine's union: every active connection of one OS user on one machine. A hosted one has no machine.
  function union(view, connectionId) {
    const all = nothing(registry.revision)
    const mine = view.connection(connectionId)
    if (!mine) return all
    const beside = record =>
      record.id === mine.id ||
      (mine.door !== 'hosted' &&
        record.door === mine.door &&
        record.device === mine.device &&
        record.account === mine.account)
    for (const record of view.connections().filter(beside)) merge(all, recordRights(revoked(view, record).record))
    return all
  }

  function stateOf(view, connectionId) {
    const record = current(view, connectionId)
    return record ? {state: stateFrom(record), code: codeFrom(record)} : {state: null, code: 'not_connected'}
  }

  function applying(view) {
    const entries = [],
      changed = [],
      marks = marking(view)
    for (const record of view.connections()) {
      const {record: next, met} = revoked(view, record)
      if (next !== record) {
        entries.push(entry(next))
        changed.push(record.id)
      }
      entries.push(...marks(met))
    }
    return {entries, changed}
  }

  // The machine that a label is one of a kind on: the device of a paired one, the coordinator for a local one.
  const sameDoorAndMachine = (a, b) => a.door === b.door && (a.door !== 'paired' || a.device === b.device)
  const labelRefused = (view, record) =>
    !LABEL.test(record.label) ||
    view
      .connections()
      .some(
        other =>
          other.id !== record.id &&
          other.base !== 'ended' &&
          sameDoorAndMachine(other, record) &&
          fold(other.label) === fold(record.label)
      )

  // Whether the grant of next holds a right that the grant of record does not.
  function grantWider(record, next) {
    // Nothing is wider than all.
    if (record.access === 'all') return false
    if (next.access === 'all') return true
    const listed = (grant, name, items) => (items === 'none' ? [] : items.map(item => `${grant.scope} ${name} ${item}`))
    const flat = of =>
      of.scopes.flatMap(grant => [
        grant.scope,
        ...grant.actions.map(action => 'action ' + action),
        ...listed(grant, 'target', grant.targets === 'none' && UNNAMED.has(grant.scope) ? ['*'] : grant.targets),
        ...listed(grant, 'universe', grant.universes),
        ...listed(grant, 'automation', grant.automations),
        ...listed(
          grant,
          'provider',
          grant.providers === 'none' ? 'none' : grant.providers.map(item => item.machine + '/' + item.provider)
        )
      ])
    const before = new Set(flat(record))
    // A grant that names no single item covers every named one.
    return flat(next).some(item => !before.has(item) && !before.has(item.replace(/ target .*/, ' target *')))
  }

  // A standing grant that is new or changed. One that is gone is not wider.
  function standingWider(record, next) {
    const before = new Set(grantsOf(record))
    return grantsOf(next).some(digest => !before.has(digest))
  }
  const anyWider = (record, next) => grantWider(record, next) || standingWider(record, next) || awayWider(record, next)

  // Whether record holds a right that the stored grant of the connection does not.
  function wider(view, {id, record}) {
    const stored = view.connection(id)
    return anyWider(stored ?? {scopes: []}, record)
  }

  function standing(view, ask) {
    const record = typeof ask.connection === 'string' ? current(view, ask.connection) : null
    if (!record) return {ok: false, why: 'connection'}
    const {id, door} = record
    const machine = door === 'paired' ? record.device : door === 'local' ? machineId : null
    return covers({
      ...ask,
      switches: record.switches,
      connection: {id, door, state: stateFrom(record), machine},
      union: [...union(view, id).scopes]
    })
  }

  // What Always allow on the card of this call would give, or null. The card offers only what covers() would then
  // let through: the call itself is asked against a grant of exactly that.
  function always(view, call) {
    const record = current(view, call.connection)
    const shown = record && shownBy(call)
    const held = shown && read(record)
    if (!held?.ok) return null
    const [action, what] = shown
    const row = registry.action(action)
    const name = nameOf({row})
    const given = {by: record.account, at: call.now, surface: 'app'}
    const id = 'stand_' + '0'.repeat(22)
    const bound = lasting(name, what, call.now)
    const grant = {id, connection: record.id, covers: bound, given, digest: digestOf(id, record.id, name, bound, given)}
    const host = call.launch?.machine,
      provider = call.launch?.provider
    const answer = standing(
      {
        ...view,
        connection: () => ({...record, switches: {...held.switches, [name]: {value: 'standing', grants: [grant]}}})
      },
      {
        ...call,
        name,
        row,
        route: provider ? {provider, host, model: call.launch.model} : null,
        consentedAt: provider ? (view.setting(`providers.consent.${host}.${provider}`)?.at ?? null) : null,
        steered: null,
        origin: null,
        hop: null
      }
    )
    return answer.ok ? {connection: record.id, name, covers: what} : null
  }

  // 'owner' is never granted, and an action stands only under a scope that its row names.
  const grantRefused = record =>
    record.scopes.some(
      ({scope, actions}) =>
        scope === 'owner' ||
        actions.some(action => {
          const row = registry.action(action)
          return !row || (row.scope !== scope && row.second !== scope)
        })
    )

  const limitsChanged = (record, next) => JSON.stringify(record.limits) !== JSON.stringify(next.limits)
  // At the local door the owner's press is the whole proof. Elsewhere a fresh sign-in goes with it.
  const passed = (confirmed, door) => confirmed?.owner === true && (door === 'local' || confirmed.passport === true)

  const sinceNow = away => (away ? {after: away.after, since: clock.now()} : null)

  function change(view, {op, id, record, by, confirmed}) {
    // An unknown program asks. The record holds no right until the owner answers, so it needs no proof.
    if (op === 'ask') {
      if (record.id !== id || view.connection(id)) return no('invalid_input', 'id')
      if (
        record.door !== 'local' ||
        record.base !== 'pending' ||
        record.access === 'all' ||
        record.scopes.length ||
        !record.asked
      )
        return no('invalid_input', 'record')
      if (view.connections().filter(one => one.base === 'pending' && one.asked?.refused === false).length >= ASKS)
        return no('limit_reached')
      if (labelRefused(view, record)) return no('invalid_input', 'label')
      return yes([entry(record)])
    }
    if (op === 'make') {
      if (!passed(confirmed, record.door)) return no('needs_person')
      // The request of a program is made over into the connection that the owner chose for it.
      const earlier = view.connection(id)
      if (record.id !== id || (earlier && !(earlier.base === 'pending' && earlier.asked)))
        return no('invalid_input', 'id')
      if (!DOORS.includes(record.door)) return no('invalid_input', 'door')
      const held = read(record)
      if (!held.ok) return no('invalid_input', 'switches')
      const away = record.away ?? null
      if (!goodAway(away)) return no('invalid_input', 'away')
      if (grantRefused(record)) return no('invalid_input', 'scopes')
      if (labelRefused(view, record)) return no('invalid_input', 'label')
      const base = record.base === 'pending' ? 'pending' : 'active'
      return yes([entry({...record, switches: held.switches, away: sinceNow(away), base, holds: []})])
    }
    const stored = view.connection(id)
    if (!stored) return no('not_connected')
    // A pending revocation goes into the same append, so that this record does not write over it.
    const {record: now, met} = revoked(view, stored)
    if (now.base === 'ended') return no('ended')
    // Good switches are written in the version of today. Others stay as they are, and the journal refuses them.
    const write = next => {
      const held = read(next)
      return yes([entry(held.ok ? {...next, switches: held.switches} : next), ...marking(view)(met)])
    }

    if (op === 'narrow' || op === 'widen' || op === 'regrant') {
      // The new grant keeps who the connection is and what holds it.
      const next = record
        ? {...record, id, account: now.account, door: now.door, device: now.device, base: now.base, holds: now.holds}
        : {...now}
      next.away ??= null
      if (!goodAway(next.away)) return no('invalid_input', 'away')
      const needs = op !== 'narrow' || anyWider(now, next) || limitsChanged(now, next)
      if (needs && !passed(confirmed, now.door)) return no('needs_person')
      if (!read(next).ok) return no('invalid_input', 'switches')
      // since is the time at which after was set: a time that stays keeps it.
      next.away = next.away?.after === now.away?.after ? (now.away ?? null) : sinceNow(next.away)
      if (grantRefused(next)) return no('invalid_input', 'scopes')
      if (next.label !== now.label && labelRefused(view, next)) return no('invalid_input', 'label')
      next.grantRevision = now.grantRevision + 1
      if (op === 'regrant') {
        next.base = 'active'
        next.holds = next.holds.filter(
          // A press that took the account off a local connection lifts the hold of its sign-out too.
          hold =>
            !GRANT_STEPS.includes(hold.by) &&
            !(hold.by === 'sign-out' && next.door === 'local' && next.confirmedBy === NO_ACCOUNT)
        )
        // A local connection runs on the machine of this access, which a move may have changed.
        if (next.door === 'local' && machineId !== null) next.device = machineId
        // After the grant steps a full time without the portal begins.
        next.away = sinceNow(next.away)
      }
      return write(next)
    }
    if (op === 'end') return write({...now, base: 'ended'})
    if (op === 'no') {
      if (now.base !== 'pending' || !now.asked) return no('invalid_input', 'op')
      return write({...now, asked: {...now.asked, refused: true}})
    }
    if (op === 'allow') {
      if (!passed(confirmed, now.door)) return no('needs_person')
      const next = {...now, access: 'all', grantRevision: now.grantRevision + 1}
      // A request becomes a connection. One that stands keeps what holds it.
      if (now.base === 'pending' && now.asked) {
        const {asked, ...rest} = next
        return write({...rest, base: 'active', holds: [], approved: record.approved, confirmedBy: record.confirmedBy})
      }
      return write({...next, approved: record.approved})
    }
    if (op === 'pause' || op === 'suspend' || op === 'restore') {
      const kind = {pause: 'pause', suspend: 'suspension', restore: 'restore'}[op]
      return HOLD_BY[kind].includes(by) ? write(held(now, kind, by)) : no('invalid_input', 'by')
    }
    if (op === 'resume') {
      if (!Object.hasOwn(LIFTS, by)) return no('needs_person')
      // No press resumes a restored connection: only the hold of a sign-out is lifted before the grant steps.
      if (by !== 'sign-out' && now.holds.some(hold => hold.kind === 'restore')) return no('restored')
      // The owner's press needs presence. Signing in again is itself a fresh Passport step.
      if (by === 'sign-out' ? confirmed?.passport !== true : by !== 'connection' && confirmed?.owner !== true)
        return no('needs_person')
      // After the owner's press a full time without the portal begins, with the portal away too.
      const away = by === 'owner' || by === 'declines' ? sinceNow(now.away ?? null) : (now.away ?? null)
      return write({...now, away, holds: now.holds.filter(hold => !LIFTS[by].includes(hold.by))})
    }
    return no('invalid_input', 'op')
  }

  const settings = view => Object.fromEntries(SETTINGS.map(name => [name, view.setting(name) === true]))

  // Turning a setting on takes the owner's confirmation. Turning it off needs nothing.
  function set(view, {name, value, confirmed}) {
    if (!SETTINGS.includes(name) || typeof value !== 'boolean')
      return no('invalid_input', SETTINGS.includes(name) ? 'value' : 'name')
    if (value && !passed(confirmed)) return no('needs_person')
    return yes([{type: 'setting', name, value}])
  }

  // A device of the owner answers, and hub/engine-handoffs.js says which cards. A member answers a card of the own
  // account: the gate keeps every other account out before it asks here.
  function may(from, right) {
    if (!['raise', 'answer', 'configure', 'hand-to-person'].includes(right)) return false
    if (right === 'raise') return true
    if (from.origin !== 'none') return false
    const {standing} = from.account
    if (standing === 'member') return right === 'answer' && ['web', 'device'].includes(from.kind)
    const surface = ['coordinator', 'web'].includes(from.kind) || (from.kind === 'device' && right === 'answer')
    return surface && standing === 'owner'
  }

  return Object.freeze({
    stamp,
    settings,
    find,
    rights,
    union,
    stateOf,
    applying,
    change,
    set,
    may,
    wider,
    standing,
    always,
    people,
    models
  })
}
