// @ts-check
// Contract 5.6, part 3: the commands of the owner's two surfaces for connections. A change that needs proofs becomes a
// job of hub/connector-proof.js, which calls commit once every proof is there. A pause, a disconnect, a narrowing and
// turning Connections off need nothing. It writes through the host alone and logs nothing.
// Contracts 5.25 and 5.26: a standing grant is given singly by the grant steps and taken back at once, a connection
// may stop by itself after a time without the portal, and the hosted door is an argument that is null without it.
import {NO_ACCOUNT} from './connections.js'
import {createInstaller, INSTALLABLE} from './connector-install.js'
import {addLines, agentRows, allowWords, grantLines, programName, reportOf} from './connector-rows.js'
import {digestOf, lasting, read as readSwitches, wordsOf} from './connector-standing.js'
import {createWatch} from './connector-watch.js'
import {limits as usualLimits, scopes as allScopes} from './engine-contract.js'
import {canonical, newId, sha} from './engine-identity.js'

const day = 86400000,
  // A commit that hangs would keep one of the eight places of the job store, so every wait in one has this end.
  commitMs = 60000
const SURFACES = {coordinator: 'app', web: 'portal'}
const PRESS_SWITCHES = {
  version: 2,
  reasoning_start: 'press',
  task_and_workflow_start: 'press',
  device_action: 'press',
  own_note_save: 'press',
  web_address: 'press'
}
const GRANT_STEPS = ['idle', 'machine', 'account-link', 'backup']
const PLAIN_HOLDS = ['owner', 'declines', 'portal-away']
// The five press switches in the order of Contract 5.25, each with its words as an offer.
const STANDINGS = {
  reasoning_start: 'Ask a provider on one machine',
  task_and_workflow_start: 'Start one workflow or goal as it stands now',
  device_action: 'Timers, volume, windows and named apps on one machine, until a date',
  own_note_save: 'Save notes that it drafted itself',
  web_address: 'Read addresses on one host'
}
const NO_GATE = 'On this computer a press stops only an agent that stays inside its tools.'
const AWAY = {900000: '15 minutes', 3600000: '1 hour', 86400000: '24 hours'}
const HOSTED_LINES = [
  {label: 'Note', text: 'The operator of this door can read what passes through it and send as this connection.'},
  {label: 'Note', text: 'Sites this agent chooses will see this computer’s network address.'}
]
const FIELDS = ['targets', 'providers', 'universes', 'automations']
// Under these the targets of a grant may name single items.
const NAMES_ITEMS = ['notes:read', 'notes:draft', 'notes:write', 'media:read', 'owner_chats:read']
const STATUSES = {not_found: 404, invalid_input: 400, needs_person: 403}

// The switches without the grants that leave says to drop. The last one gone makes the value 'press'.
function withoutGrants(switches, leave) {
  const next = {...switches}
  for (const name of Object.keys(STANDINGS)) {
    const grants = switches[name]?.grants
    if (!Array.isArray(grants)) continue
    const kept = grants.filter(grant => !leave(grant))
    next[name] = kept.length ? {value: 'standing', grants: kept} : 'press'
  }
  return next
}

const yes = value => ({ok: true, value})
const no = code => ({ok: false, code})
/**
 * @param {string} code
 * @param {string|null} [at]
 * @returns {never}
 */
function refuse(code, at = null) {
  throw Object.assign(new Error(code), {code, at, status: STATUSES[code] ?? 409})
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value !== ''
const unique = list => [...new Map(list.map(item => [canonical(item), item])).values()]
const identityKey = who => canonical([who.signedIn, who.account, who.registration])

// Exactly these fields, no more and none missing.
/** @param {any} input @param {string[]} names @param {string|null} [at] */
function exactly(input, names, at = null) {
  if (!isObject(input)) refuse('invalid_input', at)
  const extra = Object.keys(input).find(name => !names.includes(name))
  if (extra !== undefined) refuse('invalid_input', extra)
  const missing = names.find(name => !Object.hasOwn(input, name))
  if (missing !== undefined) refuse('invalid_input', missing)
}

// The caps of Contract N, by name: any part of them, each a number or a group of numbers.
function limitsOf(given) {
  if (given === null) return null
  const within = (value, usual) =>
    isObject(value) &&
    Object.entries(value).every(([name, part]) =>
      !Object.hasOwn(usual, name)
        ? false
        : typeof usual[name] === 'number'
          ? Number.isFinite(part) && part >= 0
          : within(part, usual[name])
    )
  if (!within(given, usualLimits)) refuse('invalid_input', 'limits')
  return structuredClone(given)
}

// One field of a GRANT as it was sent. needed means that the person has to fill it.
function fieldOf(grant, name, needed, allowed) {
  const value = grant[name]
  if (value === 'none' && !needed) return value
  const item =
    name === 'providers'
      ? one => isObject(one) && Object.keys(one).length === 2 && isText(one.machine) && isText(one.provider)
      : isText
  if (!allowed || !Array.isArray(value) || !value.length || !value.every(item)) refuse('invalid_input', name)
  return unique(value)
}

export function createSetup({
  host,
  proofs,
  identity,
  door,
  gates,
  press,
  machines,
  launcher,
  clock,
  random,
  tells = true,
  hosted = null,
  installer = createInstaller()
}) {
  // Titles of workflows that were named here, so that a revision that is gone from the rows still has its own.
  const named = new Map()
  let closed = false,
    tail = Promise.resolve()

  async function bounded(work) {
    const over = new AbortController()
    try {
      return await Promise.race([
        work,
        clock.sleep(commitMs, over.signal).then(() => {
          if (!over.signal.aborted) throw new Error('timed_out')
        })
      ])
    } finally {
      over.abort()
    }
  }
  // One change of a grant at a time, so that what a commit judged still stands when it writes.
  function serial(work) {
    const run = tail.then(() => bounded(work()))
    tail = run.catch(() => {})
    return run
  }
  // The record is written by then. A door that does not answer changes nothing of that.
  const sync = () => bounded(door.sync()).catch(() => {})

  function titles(view) {
    const universes = {},
      automations = Object.fromEntries(named)
    for (const row of view.rows('universes')) universes[row.id] = row.title
    for (const row of view.rows('automations')) automations[sha(row.body)] = row.title
    // A title that two of them share carries the start of each one's own.
    const told = map => {
      const times = new Map()
      for (const title of Object.values(map)) times.set(title, (times.get(title) ?? 0) + 1)
      return Object.fromEntries(
        Object.entries(map).map(([key, title]) => [
          key,
          times.get(title) > 1 ? `${title} (${key.replace('sha256:', '').slice(0, 8)})` : title
        ])
      )
    }
    return {universes: told(universes), automations: told(automations)}
  }

  // AGENTS of Contract 5.6, with what the door knows of each connection.
  function agents(view) {
    const served = {},
      seen = {},
      live = {}
    for (const {id} of view.connections()) {
      served[id] = door.served(id)
      seen[id] = door.seen(id)
      live[id] = door.live(id)
    }
    const standings = Object.entries(STANDINGS).map(([name, words]) => ({name, words}))
    // The check of the system closes nothing: what it found stands as words beside the switches.
    const check = gates.result('press-needs-presence') === 'passed' ? null : NO_GATE
    // contact and tells are for the rows of part 5i: the time without the portal, and whether the portal is told.
    /** @type {any} */
    const facts = {
      view,
      access: host.parts.access,
      now: clock.now(),
      machines: machines(),
      served,
      seen,
      live,
      launcher,
      gates,
      signedIn: identity().signedIn,
      titles: titles(view),
      contact: host.contact(),
      tells
    }
    return {
      ...agentRows(facts),
      add: addLines(launcher()),
      standings,
      check,
      portal: host.contact() !== null,
      hosted: hosted ? {on: view.setting('hosted') === true} : null
    }
  }

  // The lines of a job, with what the other active connections of this computer can do beside it.
  function linesOf(view, record) {
    const {access} = host.parts
    const other = view
      .connections()
      .find(
        one =>
          one.id !== record.id &&
          one.door === record.door &&
          (one.door !== 'paired' || one.device === record.device) &&
          access.stateOf(view, one.id).state === 'active'
      )
    const union = other ? access.union(view, other.id) : null
    return grantLines(record, {machines: machines(), gates, union, titles: titles(view)})
  }

  // The digests that a grant names workflows by. An ID stands for the present body of its item.
  function workflows(view, products, values, before) {
    const kept = Array.isArray(before?.automations) ? before.automations : []
    return unique(
      values.map(value => {
        if (kept.includes(value)) return value
        const item = products?.item(view, {kind: 'automation', id: value})
        if (!item) return refuse('invalid_input', 'automations')
        const digest = sha(item.body)
        named.set(digest, item.title)
        return digest
      })
    )
  }

  // The recorded scopes of the GRANTs of an input. stored holds those of the connection that is changed.
  function scopesOf(view, products, grants, stored) {
    const {registry} = host.parts
    const {offers} = agents(view)
    if (!Array.isArray(grants)) refuse('invalid_input', 'scopes')
    const under = scope =>
      registry.actions.filter(row => row.scope === scope || row.second === scope).map(row => row.id)
    const before = scope => stored.find(grant => grant.scope === scope)
    const seen = new Set()
    const taken = new Set()
    const scopes = grants.map(grant => {
      if (!isObject(grant)) refuse('invalid_input', 'scopes')
      const {accept = false, ...rest} = grant
      exactly(rest, ['scope', ...FIELDS], 'scopes')
      const {scope} = rest
      if (typeof accept !== 'boolean') refuse('invalid_input', 'accept')
      if (!allScopes.includes(scope) || scope === 'owner' || seen.has(scope)) refuse('invalid_input', 'scopes')
      seen.add(scope)
      const needs = offers.find(offer => offer.scope === scope)?.needs ?? null
      const field = (name, allowed) => fieldOf(rest, name, needs === name, needs === name || allowed)
      const providers = field('providers', false)
      // tasks:run asks for both, so the hub names the machines of its providers.
      const targets =
        scope === 'tasks:run' && providers !== 'none'
          ? unique(providers.map(item => item.machine))
          : field('targets', NAMES_ITEMS.includes(scope))
      const universes = field('universes', false)
      let automations = field('automations', scope === 'automation:draft')
      if (automations !== 'none') automations = workflows(view, products, automations, before(scope))
      const held = before(scope)
      const actions = held ? held.actions.filter(id => registry.action(id)) : under(scope)
      if (held && accept)
        for (const id of under(scope))
          if (!actions.includes(id)) {
            actions.push(id)
            taken.add(id)
          }
      return {scope, targets, providers, universes, automations, actions}
    })
    // Status is always held.
    if (!seen.has('status')) {
      const held = before('status')
      scopes.push({
        scope: 'status',
        targets: 'none',
        providers: 'none',
        universes: 'none',
        automations: 'none',
        actions: held ? held.actions.filter(id => registry.action(id)) : under('status')
      })
    }
    return {scopes, taken}
  }

  // One line for each new action that an accept takes in: the words of its scope and the title of its row.
  function newLines(view, record, lines, taken) {
    if (!taken.size) return []
    const {rows, offers} = agents(view)
    const access = lines.filter(line => line.label === 'Access')
    return rows
      .find(row => row.connection === record.id)
      .newActions.filter(action => taken.has(action.id))
      .map(({scope, words}) => {
        // status is no offer, so its words are those of its own line.
        const of =
          offers.find(offer => offer.scope === scope)?.words ??
          access[record.scopes.findIndex(grant => grant.scope === scope)].text
        return {label: 'New', text: `${of}: ${words}`}
      })
  }

  // For a program on this computer the owner's press in the app is the whole proof: no account, no internet and no
  // portal. Everywhere else the fresh sign-in stays.
  const pressAlone = (surface, door) => surface === 'app' && door === 'local'
  const needOf = (surface, door, grantSteps) =>
    surface === 'portal' ? ['challenge'] : grantSteps && door !== 'local' ? ['os', 'challenge'] : ['os']
  const open = (spec, surface) => proofs.open(spec, surface)
  const confirmed = ({passport, owner}) => ({passport, owner})
  const approvedBy = (requester, {surface}) => ({by: requester.account.id, at: clock.now(), surface})
  const signedIn = () => (identity().signedIn ? identity() : refuse('signed_out'))
  const accountFor = (surface, door) => {
    if (!pressAlone(surface, door)) signedIn()
  }
  const standing = id => {
    const record = host.view.connection(id)
    return record ?? refuse('not_found')
  }
  const live = () => host.view.connections().filter(record => record.base !== 'ended')

  // What one change did, seen from before it.
  const beforeOf = (view, id) => ({
    operations: view.recent('connection:' + id, null),
    waiting: view.waiting({connection: id})
  })
  async function reported(id, change) {
    const before = beforeOf(host.view, id)
    const answer = await change()
    if (answer && !answer.ok) refuse(answer.code, answer.at)
    return reportOf({before, after: host.view, connection: id, answer})
  }
  const changeOf = (requester, change, setting) => host.change({requester, change, setting})
  const pause = (requester, id) =>
    reported(id, () => changeOf(requester, {op: 'pause', id, record: null, by: 'owner', confirmed: null}))

  async function connect({view, products, requester, input}) {
    exactly(input, ['machine', 'label', 'scopes', 'limits'])
    const machine = machines().find(one => one.id === input.machine)
    if (!machine) refuse('invalid_input', 'machine')
    const surface = SURFACES[requester.kind]
    const door = machine.here ? 'local' : 'paired'
    accountFor(surface, door)
    const who = identity()
    if (typeof input.label !== 'string') refuse('invalid_input', 'label')
    const {scopes} = scopesOf(view, products, input.scopes, [])
    // Choose… on the request of a program: its record becomes the connection.
    const waiting = view
      .connections()
      .find(
        one => machine.here && one.door === 'local' && one.label === input.label && one.base === 'pending' && one.asked
      )
    const id = waiting?.id ?? newId('conn_', random)
    const record = {
      v: 1,
      id,
      account: requester.account.id,
      confirmedBy: who.signedIn ? (who.account ?? 'registration:' + who.registration) : NO_ACCOUNT,
      constellation: requester.constellation,
      door,
      device: machine.here ? 'none' : machine.id,
      label: input.label,
      reportedName: waiting?.reportedName ?? input.label,
      scopes,
      registryRevision: host.parts.registry.revision,
      grantRevision: 1,
      limits: limitsOf(input.limits) ?? structuredClone(usualLimits),
      switches: {...PRESS_SWITCHES},
      approved: null,
      lastUse: null,
      base: 'active',
      holds: [],
      away: null
    }
    // A label or a number of connections that access refuses is told now, before anyone is asked to confirm.
    const trial = host.parts.access.change(view, {
      op: 'make',
      id,
      record,
      confirmed: {passport: true, owner: true}
    })
    if (!trial.ok) refuse(trial.code, trial.at)
    const {approved, lastUse, ...bound} = record
    return open(
      {
        kind: 'grant',
        title: 'Connect an agent',
        label: record.label,
        yes: 'Allow',
        lines: linesOf(view, record),
        digest: sha({setting: true, record: bound}),
        connection: id,
        revision: 1,
        need: needOf(surface, door, true),
        commit: proved =>
          serial(async () => {
            if (closed) return no('busy')
            const now = identity()
            if (!now.signedIn && !pressAlone(surface, door)) return no('signed_out')
            if (identityKey(now) !== identityKey(who)) return no('card_changed')
            const made = await changeOf(
              requester,
              {
                op: 'make',
                id,
                record: {...record, approved: approvedBy(requester, proved)},
                by: null,
                confirmed: confirmed(proved)
              },
              true
            )
            if (!made.ok) return no(made.code)
            // A pass of the watch that read the connections before this append did not see the new one.
            if (identityKey(identity()) !== identityKey(now)) await createWatch({host, identity, clock}).watch()
            await sync()
            return yes(host.view.connection(id))
          })
      },
      surface
    )
  }

  async function change({view, products, requester, input}) {
    exactly(input, ['connection', 'revision', 'scopes', 'limits'])
    const {connection: id, revision} = input
    const stored = standing(id)
    if (stored.base === 'ended') refuse('ended')
    if (revision !== stored.grantRevision) refuse('stale_revision')
    const {scopes, taken} = scopesOf(view, products, input.scopes, stored.scopes)
    const limits = limitsOf(input.limits) ?? stored.limits
    // A choice of ticks ends the Allow of all.
    const chosen = stored.access === 'all' ? {access: 'chosen'} : {}
    const record = {...stored, ...chosen, scopes, limits}
    const wider = host.parts.access.wider(view, {id, record}) || canonical(limits) !== canonical(stored.limits)
    // The revision is looked at again where the change is written.
    const moved = () => {
      const now = host.view.connection(id)
      return now.base === 'ended' ? 'ended' : now.grantRevision !== revision ? 'stale_revision' : null
    }
    const written = (op, extra, proved = null) =>
      changeOf(requester, {
        op,
        id,
        record: {...host.view.connection(id), ...chosen, scopes, limits, ...extra},
        by: null,
        confirmed: proved && confirmed(proved)
      })
    if (!wider) {
      const report = await reported(id, () =>
        serial(async () => {
          const code = moved()
          return code ? no(code) : written('narrow', {})
        })
      )
      await sync()
      return {report}
    }
    const surface = SURFACES[requester.kind]
    accountFor(surface, stored.door)
    const lines = linesOf(view, record)
    return open(
      {
        kind: 'change',
        title: 'Change access',
        label: stored.label,
        yes: 'Allow',
        lines: [...lines, ...newLines(view, record, lines, taken)],
        digest: sha({connection: id, revision, scopes, limits}),
        connection: id,
        revision,
        need: needOf(surface, stored.door, true),
        commit: proved =>
          serial(async () => {
            const code = closed ? 'busy' : moved()
            if (code) return no(code)
            const done = await written('widen', {approved: approvedBy(requester, proved)}, proved)
            if (!done.ok) return no(done.code)
            await sync()
            return yes(host.view.connection(id))
          })
      },
      surface
    )
  }

  // ALLOW, for the request of a program and for a connection that has its ticks: all that the owner has.
  async function allow({requester, input}) {
    exactly(input, ['connection'])
    const id = input.connection
    const stored = standing(id)
    if (stored.base === 'ended') refuse('ended')
    const surface = SURFACES[requester.kind]
    const waiting = stored.base === 'pending' && !!stored.asked
    // The request of a program is answered in the app, on the computer that it runs on.
    if (waiting && surface !== 'app') refuse('needs_person')
    accountFor(surface, stored.door)
    const who = identity()
    const name = programName(stored)
    const revision = stored.grantRevision
    return open(
      {
        kind: waiting ? 'grant' : 'change',
        title: `Allow ${name} to use Luma?`,
        label: stored.label,
        yes: 'Allow',
        lines: [
          {label: 'Access', text: allowWords(name)},
          ...(stored.asked?.path ? [{label: 'Program', text: stored.asked.path}] : [])
        ],
        digest: sha({connection: id, revision, access: 'all'}),
        connection: id,
        revision,
        need: needOf(surface, stored.door, true),
        commit: proved =>
          serial(async () => {
            if (closed) return no('busy')
            const now = host.view.connection(id)
            if (now.base === 'ended' || now.grantRevision !== revision) return no('card_changed')
            if (identityKey(identity()) !== identityKey(who)) return no('card_changed')
            const done = await changeOf(
              requester,
              {
                op: 'allow',
                id,
                record: {
                  approved: approvedBy(requester, proved),
                  confirmedBy: who.signedIn ? (who.account ?? 'registration:' + who.registration) : NO_ACCOUNT
                },
                by: null,
                confirmed: confirmed(proved)
              },
              // The first program that the owner allows turns Connections on.
              waiting ? true : null
            )
            if (!done.ok) return no(done.code)
            await sync()
            return yes(host.view.connection(id))
          })
      },
      surface
    )
  }

  // NO to the request of a program. It is kept, so that the program is not asked about again.
  async function refuseEntry({requester, input}) {
    exactly(input, ['connection'])
    const {id} = standing(input.connection)
    const done = await changeOf(requester, {op: 'no', id, record: null, by: null, confirmed: null})
    if (!done.ok) refuse(done.code, done.at)
    await sync()
    return {report: reportOf({before: beforeOf(host.view, id), after: host.view, connection: id, answer: null})}
  }

  async function resume({view, requester, input}) {
    exactly(input, ['connection'])
    const id = input.connection
    const stored = standing(id)
    if (stored.base === 'ended') refuse('ended')
    const surface = SURFACES[requester.kind]
    const signedOut = stored.holds.some(hold => hold.by === 'sign-out')
    if (signedOut && !pressAlone(surface, stored.door)) refuse('signed_out')
    accountFor(surface, stored.door)
    // The press takes the account off: the connection then hangs on no sign-in.
    const grantSteps = signedOut || stored.holds.some(hold => GRANT_STEPS.includes(hold.by))
    if (!grantSteps && !stored.holds.some(hold => PLAIN_HOLDS.includes(hold.by))) refuse('invalid_input', 'connection')
    const boundTo = record =>
      sha({
        resume: true,
        connection: id,
        revision: record.grantRevision,
        holds: record.holds,
        scopes: record.scopes,
        limits: record.limits
      })
    const digest = boundTo(stored)
    // The grant steps leave out a grant that is past its date, so the lines name those that count again.
    const current = record => ({
      ...record,
      ...(signedOut && {confirmedBy: NO_ACCOUNT}),
      switches: withoutGrants(record.switches, grant => grant.covers?.until <= clock.now())
    })
    const lines = linesOf(view, grantSteps ? current(stored) : stored)
    const backup = stored.holds.some(hold => hold.kind === 'restore') ? view.setting('restored')?.backupAt : null
    if (backup) lines.push({label: 'Backup of', text: new Date(backup).toISOString()})
    return open(
      {
        kind: 'resume',
        title: 'Resume a connection',
        label: stored.label,
        yes: 'Resume',
        lines,
        digest,
        connection: id,
        revision: stored.grantRevision,
        need: needOf(surface, stored.door, grantSteps),
        commit: proved =>
          serial(async () => {
            if (closed) return no('busy')
            const now = host.view.connection(id)
            if (now.base === 'ended' || boundTo(now) !== digest) return no('card_changed')
            const done = grantSteps
              ? await host.regrant({
                  id,
                  record: {...current(now), approved: approvedBy(requester, proved)},
                  confirmed: confirmed(proved)
                })
              : await changeOf(requester, {
                  op: 'resume',
                  id,
                  record: null,
                  by: 'owner',
                  confirmed: confirmed(proved)
                })
            if (!done.ok) return no(done.code)
            // A restore turns Connections off. The first program that the owner resumes turns it on again.
            if (stored.door === 'local' && stored.holds.some(hold => hold.kind === 'restore')) {
              const on = await changeOf(requester, null, true)
              if (!on.ok) return no(on.code)
            }
            await sync()
            return yes(host.view.connection(id))
          })
      },
      surface
    )
  }

  async function pauseEntry({requester, input}) {
    exactly(input, ['connection'])
    if (input.connection === 'all') {
      const reports = []
      for (const {id} of live()) reports.push(await pause(requester, id))
      await sync()
      return {reports}
    }
    const {id} = standing(input.connection)
    const report = await pause(requester, id)
    await sync()
    return {report}
  }

  async function disconnect({input}) {
    exactly(input, ['connection'])
    const {id} = standing(input.connection)
    const report = await reported(id, () => host.end(id))
    await sync()
    return {report}
  }

  // ONE CLICK, from the Mac app alone: the program gets its entry through its own command and then all that the owner
  // has. Nothing runs before the press, and only the app's own pipe can give it.
  async function install({requester, input}) {
    exactly(input, ['program'])
    const name = input.program
    if (!INSTALLABLE.includes(name)) refuse('invalid_input', 'program')
    if (SURFACES[requester.kind] !== 'app') refuse('needs_person')
    const program = (await installer.find(name)) ?? refuse('not_found')
    const shown = programName({label: name})
    const who = identity()
    const own = () =>
      live().find(record => record.door === 'local' && !record.asked?.refused && programName(record) === shown)
    return open(
      {
        kind: 'grant',
        title: `Add Luma to ${shown}?`,
        label: name,
        yes: 'Allow',
        lines: [
          {label: 'Access', text: allowWords(shown)},
          {label: 'Program', text: program.file}
        ],
        digest: sha({install: name, file: program.file}),
        connection: 'install-' + name,
        revision: 1,
        need: ['os'],
        commit: async proved => {
          if (closed) return no('busy')
          if (identityKey(identity()) !== identityKey(who)) return no('card_changed')
          if (!(await installer.add(name, program, launcher()))) return no('program_failed')
          return serial(async () => {
            if (closed) return no('busy')
            const held = own()
            if (held?.access === 'all') return yes(held)
            const approved = approvedBy(requester, proved)
            const confirmedBy = who.signedIn ? (who.account ?? 'registration:' + who.registration) : NO_ACCOUNT
            const id = held?.id ?? newId('conn_', random)
            const record = held
              ? {approved, confirmedBy}
              : {
                  v: 1,
                  id,
                  account: requester.account.id,
                  confirmedBy,
                  constellation: requester.constellation,
                  door: 'local',
                  device: 'none',
                  label: name,
                  reportedName: name,
                  access: 'all',
                  scopes: [],
                  registryRevision: host.parts.registry.revision,
                  grantRevision: 1,
                  limits: structuredClone(usualLimits),
                  switches: {...PRESS_SWITCHES},
                  approved,
                  lastUse: null,
                  base: 'active',
                  holds: [],
                  away: null
                }
            const change = {op: held ? 'allow' : 'make', id, record, by: null, confirmed: confirmed(proved)}
            const done = await changeOf(requester, change, true)
            if (!done.ok) return no(done.code)
            await sync()
            return yes(host.view.connection(id))
          })
        }
      },
      'app'
    )
  }

  async function setting({view, requester, input}) {
    exactly(input, ['on'])
    if (typeof input.on !== 'boolean') refuse('invalid_input', 'on')
    if (!input.on) {
      const before = live().map(({id}) => [id, beforeOf(host.view, id)])
      const off = await changeOf(requester, null, false)
      if (!off.ok) refuse(off.code)
      await sync()
      return {
        reports: before.map(([id, was]) => reportOf({before: was, after: host.view, connection: id, answer: null}))
      }
    }
    const surface = SURFACES[requester.kind]
    const connections = live()
    if (!connections.length) refuse('invalid_input', 'on')
    if (surface !== 'app') signedIn()
    return open(
      {
        kind: 'resume',
        title: 'Turn Connections on',
        label: 'Connections',
        yes: 'Resume',
        lines: connections.map(record => ({label: 'Connection', text: record.label})),
        digest: sha({setting: true}),
        connection: 'connections',
        revision: 1,
        need: needOf(surface, 'local', false),
        commit: () =>
          serial(async () => {
            if (closed) return no('busy')
            if (!live().length) return no('card_changed')
            const done = await changeOf(requester, null, true)
            if (!done.ok) return no(done.code)
            await sync()
            return yes({setting: true})
          })
      },
      surface
    )
  }

  // The stored record of a change that names its revision, and what says that it moved since.
  function atRevision(id, revision) {
    const stored = standing(id)
    if (stored.base === 'ended') refuse('ended')
    if (revision !== stored.grantRevision) refuse('stale_revision')
    const moved = () => {
      const now = host.view.connection(id)
      return now.base === 'ended' ? 'ended' : now.grantRevision !== revision ? 'stale_revision' : null
    }
    return {stored, moved}
  }
  // A change of the stored record alone. It takes away: at once, with no proof.
  async function atOnce(requester, id, moved, extra) {
    const report = await reported(id, () =>
      serial(async () => {
        const code = moved()
        if (code) return no(code)
        return changeOf(requester, {
          op: 'narrow',
          id,
          record: {...host.view.connection(id), ...extra},
          by: null,
          confirmed: null
        })
      })
    )
    await sync()
    return {report}
  }
  // The same change where it gives: a job of kind change by the grant steps.
  function byGrantSteps({requester, stored, moved, extra, title, lines, digest}) {
    const surface = SURFACES[requester.kind]
    accountFor(surface, stored.door)
    const {id} = stored
    return open(
      {
        kind: 'change',
        title,
        label: stored.label,
        yes: 'Allow',
        lines,
        digest,
        connection: id,
        revision: stored.grantRevision,
        need: needOf(surface, stored.door, true),
        commit: proved =>
          serial(async () => {
            const code = closed ? 'busy' : moved()
            if (code) return no(code)
            const done = await changeOf(requester, {
              op: 'widen',
              id,
              record: {...host.view.connection(id), ...extra, approved: approvedBy(requester, proved)},
              by: null,
              confirmed: confirmed(proved)
            })
            if (!done.ok) return no(done.code)
            await sync()
            return yes(host.view.connection(id))
          })
      },
      surface
    )
  }

  // The switches of a record with one more grant, which the hub alone makes.
  function granted(requester, stored, name, covers) {
    const {id} = stored
    const held = readSwitches(stored)
    if (!held.ok) refuse('scope_needed')
    const given = {by: requester.account.id, at: clock.now(), surface: SURFACES[requester.kind]}
    // 16 bytes are the 22 characters of its form.
    const grantId = 'stand_' + random(16).toString('base64url')
    const grant = {id: grantId, connection: id, covers, given, digest: digestOf(grantId, id, name, covers, given)}
    const switches = {
      ...held.switches,
      [name]: {value: 'standing', grants: [...(held.switches[name].grants ?? []), grant]}
    }
    // The closed form of what a grant may cover is judged in hub/connector-standing.js alone.
    const {approved, lastUse, ...bound} = {...stored, switches}
    if (!readSwitches(bound).ok) refuse('invalid_input', 'covers')
    return {switches, bound}
  }

  // Contract 5.25, GIVING: one grant.
  async function stand({view, products, requester, input}) {
    exactly(input, ['connection', 'revision', 'name', 'covers'])
    const {connection: id, revision, name} = input
    let {covers} = input
    const {stored, moved} = atRevision(id, revision)
    if (!Object.hasOwn(STANDINGS, name)) refuse('invalid_input', 'name')
    if (stored.door === 'hosted') refuse('unsupported')
    // A workflow or a goal is named by its revision, and the hub fills in the digest of that one as it stands.
    if (name === 'task_and_workflow_start' && isObject(covers)) {
      const kind = covers.kind === 'goal' ? 'goal' : 'automation'
      const item = products?.item(view, {kind, id: covers.id})
      if (!item || item.revision !== covers.revision) refuse('stale_revision')
      const definition = sha(item.body)
      named.set(definition, item.title)
      covers = {...covers, definition}
    }
    const {switches, bound} = granted(requester, stored, name, covers)
    return byGrantSteps({
      requester,
      stored,
      moved,
      extra: {switches},
      title: 'Allow without a press',
      // grantLines alone names the grants, this one among them, each once.
      lines: linesOf(view, {...stored, switches}),
      digest: sha({connection: id, revision, record: bound})
    })
  }

  // TAKING BACK.
  async function unstand({requester, input}) {
    exactly(input, ['connection', 'revision', 'grant'])
    const {connection: id, revision, grant} = input
    const {stored, moved} = atRevision(id, revision)
    const switches = withoutGrants(stored.switches, one => one.id === grant)
    if (canonical(switches) === canonical(withoutGrants(stored.switches, () => false))) refuse('invalid_input', 'grant')
    return atOnce(requester, id, moved, {switches})
  }

  // WITHOUT THE PORTAL: a shorter time only takes away, a longer one and none are given by the grant steps.
  async function awayEntry({view, requester, input}) {
    exactly(input, ['connection', 'revision', 'after'])
    const {connection: id, revision, after} = input
    if (after !== null && !(typeof after === 'number' && Object.hasOwn(AWAY, after))) refuse('invalid_input', 'after')
    if (host.contact() === null) refuse('unsupported')
    const {stored, moved} = atRevision(id, revision)
    const away = after === null ? null : {after, since: clock.now()}
    if (!host.parts.access.wider(view, {id, record: {...stored, away}})) return atOnce(requester, id, moved, {away})
    const text = after === null ? 'It does not stop by itself.' : `It stops after ${AWAY[after]} without the portal.`
    return byGrantSteps({
      requester,
      stored,
      moved,
      extra: {away},
      title: 'Change when it stops without the portal',
      lines: [...linesOf(view, stored), {label: 'Without the portal', text}],
      digest: sha({connection: id, revision, away: after})
    })
  }

  // Contract 5.26, COMMANDS. Without the hosted side each of the three answers unsupported.
  /** @returns {any} */
  const hostedSide = () => hosted ?? refuse('unsupported')
  async function hostedEntry({requester, input}) {
    exactly(input, ['on'])
    if (typeof input.on !== 'boolean') refuse('invalid_input', 'on')
    hostedSide()
    const set = value => changeOf(requester, null, {name: 'hosted', value})
    if (!input.on) {
      const before = live()
        .filter(record => record.door === 'hosted')
        .map(({id}) => [id, beforeOf(host.view, id)])
      const off = await set(false)
      if (!off.ok) refuse(off.code)
      await sync()
      return {
        reports: before.map(([id, was]) => reportOf({before: was, after: host.view, connection: id, answer: null}))
      }
    }
    signedIn()
    const surface = SURFACES[requester.kind]
    return open(
      {
        kind: 'grant',
        title: 'Turn the hosted door on',
        label: 'Hosted door',
        yes: 'Allow',
        lines: HOSTED_LINES,
        digest: sha({hosted: true}),
        connection: 'hosted',
        revision: 1,
        need: needOf(surface, 'hosted', true),
        commit: () =>
          serial(async () => {
            if (closed) return no('busy')
            const done = await set(true)
            if (!done.ok) return no(done.code)
            await sync()
            return yes({hosted: true})
          })
      },
      surface
    )
  }

  // One address for one use. The consent of the agent's side is the grant, so this has the need of a plain resume.
  async function hostedOpen({requester, input}) {
    exactly(input, ['label'])
    const {label} = input
    if (typeof label !== 'string') refuse('invalid_input', 'label')
    const side = hostedSide()
    signedIn()
    const surface = SURFACES[requester.kind]
    return open(
      {
        kind: 'grant',
        title: 'Open the hosted door for one agent',
        label,
        yes: 'Allow',
        lines: [{label: 'Label', text: label}, ...HOSTED_LINES],
        digest: sha({hosted: 'open', label}),
        connection: 'hosted',
        revision: 1,
        need: needOf(surface, 'hosted', false),
        commit: proved =>
          serial(async () => {
            if (closed) return no('busy')
            try {
              const made = await side.open({label, requester, confirmed: confirmed(proved)})
              await sync()
              return yes(made)
            } catch (error) {
              return no(typeof error?.code === 'string' ? error.code : 'busy')
            }
          })
      },
      surface
    )
  }

  async function hostedEnd({input}) {
    exactly(input, [])
    const {reports} = await hostedSide().endAll()
    await sync()
    return {reports}
  }

  async function answerCard({view, requester, channel, input, signal}) {
    exactly(input, ['handoff', 'digest', 'decision', 'choice', 'text', 'shown'])
    const {handoff, digest, decision, choice, text, shown} = input
    const optional = value => value === null || typeof value === 'string'
    const fits =
      isText(handoff) &&
      isText(digest) &&
      isText(decision) &&
      optional(choice) &&
      optional(text) &&
      Array.isArray(shown) &&
      shown.every(isText)
    if (!fits) refuse('invalid_input')
    const surface = SURFACES[requester.kind]
    const always = choice === 'always'
    const job = await press({channel, input: always ? {...input, choice: null} : input, signal})
    // What the job reports is handed on as it is. Its commit has an end like the others.
    const pressed = proved => bounded(job.commit(proved))
    if (!always) return open({...job, commit: pressed}, surface)
    if (!job.always || !['approve', 'save'].includes(decision)) refuse('invalid_input', 'choice')
    // Always allow: the same press, and with it the standing yes for what the card shows. It gives, so it takes
    // the proofs of a grant: at the local door that is the one press.
    const {connection: id, name} = job.always
    const stored = standing(id)
    if (stored.base === 'ended') refuse('ended')
    const {moved} = atRevision(id, stored.grantRevision)
    accountFor(surface, stored.door)
    const covers = lasting(name, job.always.covers, clock.now())
    return open(
      {
        ...job,
        yes: 'Always allow',
        lines: [
          ...job.lines,
          {label: 'Without a press', text: wordsOf(name, covers, {machines: machines(), titles: titles(view)})},
          {label: 'Take it back', text: 'On the Connected agents page.'}
        ],
        need: needOf(surface, stored.door, true),
        commit: async proved => {
          const code = closed ? 'busy' : moved()
          if (code) return no(code)
          const answered = await pressed(proved)
          if (!answered.ok) return answered
          const given = await serial(async () => {
            const changed = closed ? 'busy' : moved()
            if (changed) return no(changed)
            const {switches} = granted(requester, host.view.connection(id), name, covers)
            const done = await changeOf(requester, {
              op: 'widen',
              id,
              record: {...host.view.connection(id), switches, approved: approvedBy(requester, proved)},
              by: null,
              confirmed: confirmed(proved)
            })
            if (!done.ok) return no(done.code)
            await sync()
            return yes(null)
          })
          return given.ok ? answered : given
        }
      },
      surface
    )
  }

  const found = state => state ?? refuse('not_found')
  const oneInput = input => {
    exactly(input, ['id'])
    return input.id
  }

  // Only the owner, on a surface of the owner, with no connection behind the call.
  function ownerOnly(requester) {
    const ok =
      Object.hasOwn(SURFACES, requester.kind) && requester.account.standing === 'owner' && requester.origin === 'none'
    if (!ok) refuse('needs_person')
  }
  /** @param {(given: any) => any} run @param {{read?: boolean, lane?: string|null}} [how] */
  const entry = (run, {read = false, lane = 'agents'} = {}) =>
    Object.freeze({
      read,
      long: false,
      through: read ? null : 'change',
      lane: () => (read ? null : lane),
      run: async given => {
        ownerOnly(given.requester)
        return run(given)
      }
    })

  const entries = Object.freeze({
    'agents.list': entry(
      async ({view, requester, input}) => {
        exactly(input, [])
        const installed = SURFACES[requester.kind] === 'app' ? await installer.installed() : []
        return {...agents(view), installed}
      },
      {read: true}
    ),
    'agents.install': entry(install),
    'agents.guard': entry(({input}) => (exactly(input, []), {sentences: gates.sentences()}), {read: true}),
    'agents.state': entry(({input}) => found(proofs.state(oneInput(input))), {read: true}),
    'agents.connect': entry(connect),
    'agents.change': entry(change),
    'agents.allow': entry(allow),
    'agents.refuse': entry(refuseEntry),
    'agents.resume': entry(resume),
    'agents.pause': entry(pauseEntry),
    'agents.disconnect': entry(disconnect),
    'agents.setting': entry(setting),
    'agents.press': entry(answerCard, {lane: null}),
    'agents.cancel': entry(({input}) => found(proofs.cancel(oneInput(input))), {lane: null}),
    'agents.stand': entry(stand),
    'agents.unstand': entry(unstand),
    'agents.away': entry(awayEntry),
    'agents.hosted': entry(hostedEntry),
    'agents.hosted.open': entry(hostedOpen),
    'agents.hosted.end': entry(hostedEnd)
  })

  // Read from the records at each call, so that a restart loses none.
  function news() {
    return live()
      .filter(record => record.approved && clock.now() - record.approved.at < day)
      .map(({id, label, grantRevision, approved}) => ({
        connection: id,
        label,
        what: grantRevision === 1 ? 'new' : 'changed',
        at: approved.at
      }))
  }

  // The requests that wait for the owner's answer.
  const asking = () =>
    host.view
      .connections()
      .filter(record => record.base === 'pending' && record.asked?.refused === false)
      .map(record => ({connection: record.id, name: programName(record)}))

  return Object.freeze({
    entries,
    news,
    asking,
    close() {
      closed = true
    }
  })
}
