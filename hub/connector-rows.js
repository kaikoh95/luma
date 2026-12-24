// Contract 5.6, part 4: what a connection may do, did and lost, in the words that both surfaces and the approval
// page share. Pure: it reads what it is given and writes nothing. Nothing here is cut.
import {createRegistry, toolRows} from './action-registry.js'
import {todayRows} from './action-rows-today.js'
import {holdsOf} from './automation-holds.js'
import {homeTag} from './connector-carried.js'
import {read as readSwitches, wordsOf} from './connector-standing.js'
import {actorKey, limits as usualLimits, scopes as allScopes} from './engine-contract.js'

const hour = 3600000,
  day = 24 * hour
const ENDED_STAYS = 30 * day,
  ACTIVITY_KEPT = usualLimits.activityDays * day
// The registry of engine-parts: what a grant records comes from all its rows.
const registry = createRegistry([...toolRows, ...todayRows])

const WORDS = {
  status: 'Check and stop its own requests',
  ask: 'Ask Luma, and work with files in its own chat',
  'machines:read': 'See machines, their apps and shortcuts',
  'devices:propose': 'Propose actions on a machine, each one for your approval',
  'interactive:propose': 'Propose browser, Beam and app tasks that you start',
  'tasks:run': 'Run tasks with a provider on a machine',
  'notes:read': 'Read notes and diagrams',
  'notes:draft': 'Draft notes and changes to them',
  'notes:write': 'Save notes',
  'media:read': 'Read recordings and transcripts',
  'web:read': 'Read web pages',
  'owner_chats:read': 'Read your own chats',
  'automation:read': 'Read automations',
  'automation:draft': 'Draft and check automations',
  'automation:run': 'Run automations',
  'universe:read': 'Read Universes'
}
const NEEDS = {
  'machines:read': 'targets',
  'devices:propose': 'targets',
  'interactive:propose': 'targets',
  'tasks:run': 'providers',
  'universe:read': 'universes',
  'automation:read': 'automations',
  'automation:run': 'automations'
}
const RECOMMENDED = ['ask', 'machines:read']
const DOORS = {local: 'A program on that computer', paired: 'A program on a paired computer', hosted: 'A hosted agent'}
const EVERY_PROGRAM = 'Every program of this user on this computer can use this access.'
const OWN_PROVIDER = 'What the agent reads goes on to its own provider.'
const OWN_NETWORK = 'An agent with its own network access can send out whatever it was allowed to read.'
const SHELL = 'Running tasks is the same as a shell as this user, with Luma’s own data folder.'
const LINK_FILE =
  'A program that holds the link file of that computer can use every label there, and everything that computer may do in Luma.'
const EVERY_LABEL = 'Every program of this user that can use this label can use it too.'
const EXACT_LINE = 'Luma on that computer shows the exact line'
const SWITCHES = ['reasoning_start', 'task_and_workflow_start', 'device_action', 'own_note_save', 'web_address']
// Where a package of Luma has its Node and its launcher. The line that Luma shows on that computer is the exact one.
const PLACES = {
  mac: {
    node: '/Applications/Luma.app/Contents/Resources/node',
    script: '/Applications/Luma.app/Contents/Resources/hub/luma-mcp.js'
  },
  windows: {node: 'C:\\Luma\\coordinator\\node.exe', script: 'C:\\Luma\\coordinator\\hub\\luma-mcp.js'},
  linux: {node: '~/Luma/coordinator/node', script: '~/Luma/coordinator/hub/luma-mcp.js'}
}
const ANY_PLACE = {node: 'node', script: 'hub/luma-mcp.js'}

const unique = items => [...new Set(items)]
const machineName = (machines, id) => machines.find(machine => machine.id === id)?.name ?? id
// A local record names the coordinator, whatever its device says.
const machineOf = (record, machines) => {
  const found = machines.find(machine => (record.door === 'local' ? machine.here : machine.id === record.device))
  return {id: found?.id ?? record.device, name: found?.name ?? record.device}
}

// The words of one scope with everything that it names. titles names Universes by ID and workflows by digest.
function words(scope, named, machines, titles) {
  const list = value => (value === undefined || value === 'none' || value === 'all' ? [] : [...value])
  const items = [
    ...list(named.targets).map(id => machineName(machines, id)),
    ...list(named.providers).map(item => {
      const [machine, provider] = typeof item === 'string' ? item.split('/') : [item.machine, item.provider]
      return `${provider} on ${machineName(machines, machine)}`
    }),
    ...list(named.universes).map(id => titles?.universes?.[id] ?? id),
    ...list(named.automations).map(digest => titles?.automations?.[digest] ?? digest)
  ]
  const text = WORDS[scope] ?? scope
  return items.length ? `${text}: ${items.join(', ')}` : text
}
const EVERYTHING = 'Everything you can do in Luma'
const accessOf = (record, machines, titles) =>
  record.access === 'all' ? [EVERYTHING] : record.scopes.map(grant => words(grant.scope, grant, machines, titles))

// What a program calls itself, and the labels of the lines that Luma offers, as a person knows the program.
const PROGRAMS = {
  'claude-code': 'Claude Code',
  claude: 'Claude Code',
  'codex-mcp-client': 'Codex',
  codex: 'Codex',
  'gemini-cli-mcp-client': 'Gemini CLI',
  gemini: 'Gemini CLI'
}
export const programName = record => {
  const given = record.asked?.program ?? record.label
  return PROGRAMS[given] ?? given
}
export const allowWords = name =>
  'It can do what you can do in Luma, on all your computers: ask, notes, chats, tasks, workflows, Universes, ' +
  `device actions. ${name} asks you itself before it uses a tool, unless you turned that off there. ` +
  'Its answers to Luma’s questions count as yours.'

// What rights can do, one text for each scope. Providers, universes and automations stand with their own scope.
function rightsWords(rights, machines, titles) {
  const extra = {
    'tasks:run': 'providers',
    'universe:read': 'universes',
    'automation:read': 'automations',
    'automation:draft': 'automations',
    'automation:run': 'automations'
  }
  // Workflows stand by scope. The owner's are the plain word all, which names none.
  const of = (name, scope) =>
    name === 'automations' && rights[name] !== 'all' ? rights[name].get(scope) : rights[name]
  if (rights.all) return [EVERYTHING]
  return allScopes
    .filter(scope => rights.scopes.has(scope))
    .map(scope =>
      words(
        scope,
        {targets: rights.targets.get(scope), ...(extra[scope] ? {[extra[scope]]: of(extra[scope], scope)} : {})},
        machines,
        titles
      )
    )
}

// Each standing grant of a record in words (Contract 5.25, SEEN). A record whose switches cannot be read has none.
function standingOf(record, machines, titles, now) {
  const read = readSwitches(record)
  if (!read.ok) return []
  return SWITCHES.flatMap(name => {
    const value = read.switches[name]
    if (value === 'press') return []
    return value.grants.map(grant => {
      const until = grant.covers.until ?? null
      return {
        id: grant.id,
        name,
        words: wordsOf(name, grant.covers, {machines, titles}),
        until,
        effect: until !== null && now >= until ? 'ended' : 'now'
      }
    })
  })
}

const reportedOf = record => (record.reportedName === record.label ? null : record.reportedName)

export function grantLines(record, {machines, gates, union, titles}) {
  const line = (label, text) => ({label, text})
  const reported = reportedOf(record)
  const lines = [
    line('Label', reported === null ? record.label : `${record.label} (the agent calls itself ${reported})`),
    line('Machine', machineOf(record, machines).name),
    line('Door', DOORS[record.door]),
    ...accessOf(record, machines, titles).map(text => line('Access', text)),
    line('Limits', 'It runs until it is done. You can stop it at any time.')
  ]
  if (union) {
    const own = accessOf(record, machines, titles)
    const others = rightsWords(union, machines, titles).filter(text => !own.includes(text))
    lines.push(line('Together', `All connections of this computer together: ${[...own, ...others].join('; ')}`))
  }
  lines.push(
    line('Who can use it', EVERY_PROGRAM),
    line('What it reads', OWN_PROVIDER),
    line('Without Luma', OWN_NETWORK)
  )
  if (record.door === 'paired') lines.push(line('Link file', LINK_FILE))
  if (record.access === 'all' || record.scopes.some(grant => grant.scope === 'tasks:run'))
    lines.push(line('Shell', SHELL))
  lines.push(...gates.sentences().map(text => line('Note', text)))
  // Every standing grant of the record, so the grant steps after a restore name each (Contract 5.25).
  const standing = standingOf(record, machines, titles, 0)
  if (standing.length)
    lines.push(...standing.map(grant => line('Without a press', grant.words)), line('Who can use it', EVERY_LABEL))
  return lines
}

// The copied line, in the four forms of plan 12, Install. It holds the program, the file and the label.
function copied({node, script}, label) {
  const args = [script, '--as', label]
  const quoted = word => `'${word.replaceAll("'", `'\\''`)}'`
  return {
    claude: ['claude mcp add --scope user luma --', ...[node, ...args].map(quoted)].join(' '),
    codex: `[mcp_servers.luma]\ncommand = ${JSON.stringify(node)}\nargs = ${JSON.stringify(args)}`,
    gemini: JSON.stringify({mcpServers: {luma: {command: node, args}}}, null, 2),
    other: JSON.stringify({name: 'luma', command: node, args}, null, 2)
  }
}

// The line of each program that Luma offers before any has connected, each with its own label.
export const addLines = launcher =>
  Object.fromEntries(
    ['claude', 'codex', 'gemini', 'other'].map(kind => [
      kind,
      copied(launcher, kind === 'other' ? 'agent' : kind)[kind]
    ])
  )

// A hit is a refused row that kept its code: a limit, a budget or a route with no price (Contract L).
function hitsOf(entries) {
  const hits = new Map()
  for (const {at, kind, row} of entries) {
    if (kind !== 'refused' || !row.code) continue
    const start = at - (at % hour),
      name = `${start} ${row.code}`
    hits.set(name, {code: row.code, hour: start, count: (hits.get(name)?.count ?? 0) + row.count})
  }
  return [...hits.values()].sort((a, b) => a.hour - b.hour).slice(-24)
}

// The actions of a granted scope that the grant does not record, each with that scope and the registry's words for it,
// in the order of the scopes. One that two scopes hold stands with the first.
function newActionsOf(record) {
  if (record.access === 'all') return []
  const found = new Map()
  for (const {scope, actions} of record.scopes)
    for (const row of registry.actions)
      if ((row.scope === scope || row.second === scope) && !actions.includes(row.id) && !found.has(row.id))
        found.set(row.id, {id: row.id, scope, words: row.title})
  return [...found.values()]
}

// tells is that of ENGINE, and contact is what HOST.contact() answers: null where the host has no portal.
export function agentRows({
  view,
  access,
  now,
  machines,
  served,
  seen,
  live,
  launcher,
  gates,
  signedIn,
  titles,
  tells = true,
  contact = null
}) {
  const activity = view.activity().filter(entry => entry.kind !== 'usage' && entry.at >= now - ACTIVITY_KEPT)
  const records = view.connections()
  const rows = []
  for (const record of records) {
    const {id} = record
    const own = activity.filter(entry => entry.row.connection === id)
    const lastUse = own.length ? Math.max(...own.map(entry => entry.at)) : null
    // The last hold of an ended connection is its end. Where the journal has none, the last sign of it counts.
    const endedAt = view.lastHeld(id) ?? Math.max(lastUse ?? 0, record.approved?.at ?? 0)
    if (record.base === 'ended' && now - endedAt > ENDED_STAYS) continue
    const key = actorKey({kind: 'connection', id})
    const {state, code} = access.stateOf(view, id)
    // A paired machine has its line with the tag of this Constellation, by the usual places of its system.
    const lines = () => {
      if (state === 'ended' || record.door === 'hosted' || record.asked) return null
      if (record.door === 'local') return copied(launcher(), record.label)
      const system = machines.find(machine => machine.id === record.device)?.system
      return {
        ...copied(PLACES[system] ?? ANY_PLACE, `${record.label}.${homeTag(record.constellation)}`),
        note: EXACT_LINE
      }
    }
    const away = record.away ?? null
    rows.push({
      connection: id,
      label: record.label,
      reported: reportedOf(record),
      machine: machineOf(record, machines),
      door: record.door,
      state,
      code,
      holds: record.holds,
      access: accessOf(record, machines, titles),
      all: record.access === 'all',
      asked: record.asked
        ? {
            name: programName(record),
            path: record.asked.path,
            refused: record.asked.refused,
            words: allowWords(programName(record))
          }
        : null,
      scopes: record.scopes,
      limits: record.limits,
      revision: record.grantRevision,
      route: own.findLast(entry => ['direct', 'relay'].includes(entry.row.route))?.row.route ?? null,
      lastUse,
      waiting: view.waiting({connection: id}).length,
      running: view.running(key).length,
      hits: hitsOf(own),
      tools: !served[id] || !live[id] ? 'unknown' : served[id] === live[id] ? 'current' : 'old',
      reached: Boolean(seen[id]) || own.length > 0,
      newActions: newActionsOf(record),
      lines: lines(),
      approved: record.approved ? {at: record.approved.at, surface: record.approved.surface} : null,
      standing: standingOf(record, machines, titles, now),
      // The portal keeps the handle of an ended connection for good, and that of a live one only where it is told.
      told: contact !== null && (tells || state === 'ended'),
      away: away && {after: away.after, contact}
    })
  }

  // What the active connections of one machine can do together. One connection alone has no union to show.
  const union = machine => {
    const active = records.filter(
      record =>
        record.door !== 'hosted' &&
        machineOf(record, machines).id === machine.id &&
        access.stateOf(view, record.id).state === 'active'
    )
    if (active.length < 2) return []
    return unique(active.flatMap(record => rightsWords(access.union(view, record.id), machines, titles)))
  }

  return {
    setting: access.settings(view).connections,
    signedIn,
    machines: machines.map(machine => ({
      id: machine.id,
      name: machine.name,
      here: machine.here,
      union: union(machine)
    })),
    offers: allScopes
      .filter(scope => scope !== 'owner' && scope !== 'status')
      .map(scope => ({
        scope,
        words: WORDS[scope],
        needs: NEEDS[scope] ?? null,
        recommended: RECOMMENDED.includes(scope)
      })),
    rows,
    sentences: gates.sentences()
  }
}

// The active goals that the connection started and the active schedules whose current revision it drafted, which its
// pause or its end now holds (Contract 5.18, 3).
const CONNECTION_HOLDS = ['connection_ended', 'connection_paused']
function heldBy(after, connection) {
  const mine = by => by?.kind === 'connection' && by.id === connection
  const started = ({requester}) =>
    requester.origin && requester.origin !== 'none' ? requester.origin.connection === connection : mine(requester)
  const drafted = row =>
    mine(row.draftedBy) || (!!row.body.automation && mine(after.row('automations', row.body.automation.id)?.draftedBy))
  const held = row =>
    row.status !== 'deleted' &&
    row.body.status === 'active' &&
    holdsOf(after, row).some(word => CONNECTION_HOLDS.includes(word))
  const ids = (table, theirs) =>
    after
      .rows(table)
      .filter(row => theirs(row) && held(row))
      .map(row => row.id)
  return {goals: ids('goals', row => started(row.body)), schedules: ids('schedules', drafted)}
}

// What a pause, an end or a new setting did to one connection. before holds the operations that ran or waited and
// the cards that waited, both taken before the change. after is the view behind it.
export function reportOf({before, after, connection, answer}) {
  const record = answer?.connection ?? after.connection(connection)
  const held = kind => record.holds.some(hold => hold.kind === kind)
  const handedOver = ({operation}) =>
    after
      .intents(operation)
      .some(
        ({type, body}) =>
          type === 'effect.intended' || (type === 'launch.intended' && !after.launch(body.launch.operation)?.withdrawn)
      )
  const still = new Set(after.waiting({connection}).map(card => card.id))

  const runs = new Set(before.operations.map(row => row.run))
  const calls = new Map()
  for (const {kind, row} of after.activity()) if (kind === 'usage' && runs.has(row.run)) calls.set(row.call, row)
  const sum = name =>
    [...calls.values()].reduce((total, row) => total + (Number.isFinite(row[name]) ? row[name] : 0), 0)

  const names = rows => rows.map(row => row.operation)
  return {
    connection,
    label: record.label,
    state:
      record.base !== 'active'
        ? record.base
        : held('restore')
          ? 'restored'
          : held('suspension')
            ? 'suspended'
            : held('pause')
              ? 'paused'
              : 'active',
    stopped: names(before.operations.filter(row => !handedOver(row))),
    withdrawn: before.waiting.map(card => card.id).filter(id => !still.has(id)),
    delivered: names(before.operations.filter(handedOver)),
    spent: {calls: calls.size, input: sum('input'), output: sum('output')},
    drafts: after.drafts(actorKey({kind: 'connection', id: connection})).map(row => row.draft),
    ...heldBy(after, connection)
  }
}
