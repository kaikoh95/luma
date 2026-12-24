// @ts-check
// Contract 5.18, 10: today's saved workflows, goals and schedules become rows, one way. The todayOf functions make
// today's form of a row, for the phone and Windows apps (hub/automations-today.js). Nothing here writes a folder.
import {emptyMarks, marksChange} from './automation-rows.js'
import {consentSha} from './automation-holds.js'
import {occurrenceOf, slotAfter} from './schedule-times.js'
import {definitionOf} from './workflow-definition.js'
import {addItem, addRow, derived, isObject, titled, unread} from './workspace-import.js'

export const name = 'automations'
export const keys = ['goals', 'schedules', 'workflows']
export const folders = []
export const write = null
export const change = null

const cadences = ['once', 'interval', 'daily', 'weekdays', 'weekly']
// The closed list of the ceiling (Contract 5.18, 3): what each tool of today gives. Any other goes into left.
const same = [
  'files.list',
  'files.read',
  'files.search',
  'files.write',
  'files.edit',
  'files.verify',
  'math.calculate',
  'data.query',
  'apps.search',
  'shortcuts.list',
  'notes.search'
]
const device = [
  'timer',
  'launch',
  'volume',
  'window',
  'open_url',
  'browse',
  'maps',
  'clipboard',
  'reminder',
  'shortcut',
  'ask_ai'
].map(action => 'devices.run.' + action)
const gives = new Map([
  ...same.map(id => /** @type {[string, string[]]} */ ([id, [id]])),
  ['data.query', ['data.query', 'data.save']],
  ['machines.inspect', ['machines.inspect', 'machines.inspect.providers']],
  ['machines.act', [...device, 'notes.draft.new']]
])

// The status of a goal of today and back. One that waits for acceptance is still active.
const statusOf = state =>
  ({planned: 'planned', active: 'active', review: 'active', complete: 'accepted', cancelled: 'cancelled'})[state] ??
  'stopped'
const stateOf = status =>
  ({planned: 'planned', active: 'active', stopped: 'blocked', accepted: 'complete', cancelled: 'cancelled'})[status]

const time = value => (typeof value === 'string' ? Date.parse(value) : NaN)
// A run of today's history under the ID that it has in the marks. One that was started by hand keeps its own.
const historyKey = (schedule, entry) =>
  Number.isFinite(time(entry.scheduledAt)) ? occurrenceOf(schedule, entry.scheduledAt) : entry.id

// Whether the start of today would ask again (hub/agent-schedules.js), as far as the profile says.
function differs(data, snapshot) {
  if (!Array.isArray(snapshot?.tools) || snapshot.autoSteps !== true || (snapshot.modelLed ?? true) !== true)
    return true
  const settings = data.agentSettings
  if (settings && (settings.enabled === false || snapshot.name !== settings.name)) return true
  // With nothing saved, today's agent is on for a local model alone.
  if (!settings && !(['apple', 'ollama'].includes(data.profile?.aiProvider) && data.profile.intelligence)) return true
  const provider = settings?.provider ?? 'current'
  const external =
    provider === 'current'
      ? !['apple', 'ollama', undefined].includes(data.profile?.aiProvider)
      : provider !== 'apple' && !provider.startsWith('local:')
  if (snapshot.external !== external) return true
  const linked = Object.entries(settings?.connectors ?? {})
    .filter(
      ([id, server]) =>
        id.startsWith('mcp.') &&
        settings.tools?.includes(id) &&
        data.agentConnectors?.some(entry => entry.id === server)
    )
    .map(([id]) => id)
  const reviewed = snapshot.tools.filter(id => id.startsWith('mcp.'))
  return JSON.stringify(linked.sort()) !== JSON.stringify(reviewed.sort())
}

function ceilingOf(template) {
  const tools = Array.isArray(template.agent?.tools) ? template.agent.tools : []
  return {
    actions: [...new Set(tools.flatMap(id => gives.get(id) ?? []))],
    device: tools.includes('machines.act') ? template.target : null,
    task: template.nativeSchedule ? {provider: template.nativeSchedule} : null,
    left: tools.filter(id => !gives.has(id))
  }
}

function scheduleOf(data, row, {requester, reviewed, at, owned}) {
  const {template} = row
  const agent = template.mode === 'agent'
  // What a move and today's start pause (needsConsent, autoRun, a snapshot that the profile no longer holds).
  const asks = agent && !!(row.needsConsent || row.autoRun || !owned || differs(data, template.agent))
  const status = row.status === 'finished' ? 'done' : asks || row.status === 'paused' ? 'paused' : 'active'
  const body = {
    requester,
    automation: null,
    timing: {
      cadence: row.cadence,
      firstAt: row.firstAt,
      timeZone: row.timeZone,
      minutes: row.cadence === 'interval' ? row.minutes : null
    },
    missed: 'latest',
    overlap: 'skip',
    template: agent
      ? {
          action: 'luma.ask',
          input: {text: template.brief, references: template.references ?? [], machine: template.target},
          pin: null,
          budget: null
        }
      : {action: 'classic', today: template},
    status,
    reason: asks && status === 'paused' ? 'consent' : null,
    consent: /** @type {object | null} */ (null),
    reviewed,
    ceiling: agent ? ceilingOf(template) : null,
    exact:
      agent && template.useDevicePolicy === true && template.agent?.tools?.includes('machines.act')
        ? {device: template.target}
        : null,
    was: row,
    removed: null
  }
  // An imported row has no grant of its own: the first pass of the keeper writes it into the marks.
  if (agent && !asks)
    body.consent = {by: requester, at, sha: consentSha({body}), grant: null, today: template.agent ?? null}
  return body
}

function marksOf(row) {
  // Just before the next slot of today: what was handled stays handled, and what passed since still counts.
  const next = row.status === 'finished' ? NaN : time(row.nextAt)
  const handled = [time(row.lastAt), time(row.firstAt)].filter(Number.isFinite)
  const last = Number.isFinite(next) ? next - 1 : Math.max(...handled)
  return {
    ...emptyMarks(),
    last: Number.isFinite(last) ? new Date(last).toISOString() : null,
    cancelled: row.skippedSlot ? [row.skippedSlot] : [],
    history: (row.history ?? []).map(entry => ({
      occurrence: historyKey(row.id, entry),
      slot: entry.scheduledAt ?? entry.at,
      at: entry.at,
      operation: null,
      what: 'ran',
      code: null
    }))
  }
}

function goalOf(row, {requester, reviewed}) {
  const classic = row.mode !== 'agent'
  return {
    requester,
    automation: null,
    brief: row.brief,
    evidence: null,
    references: [],
    machine: row.target ?? 'mac',
    pin: null,
    budget: null,
    deadline: null,
    chat: row.chatId ?? derived('goal-chat', row.id),
    attempt: 1,
    status: statusOf(row.state),
    reason: null,
    reviewed,
    classic: classic ? row : null,
    was: classic ? null : row,
    removed: null
  }
}

function workflowOf(row) {
  const drawn = row.graph ?? null
  const mode = drawn ? 'drawn' : 'instructions'
  const prompt = row.prompt ?? ''
  const definition = definitionOf({id: row.id, revision: 1, name: row.name, mode, prompt, drawn})
  // A drawing that today's plan refuses comes over as it is: it opens, and it does not run.
  const body = definition.ok
    ? definition.body
    : {
        id: row.id,
        revision: 1,
        nodes: [],
        arrows: [],
        lines: [],
        layout: {},
        route: null,
        shared: prompt || null,
        mode,
        drawn
      }
  return {
    ...body,
    was: {createdAt: row.createdAt ?? null, updatedAt: row.updatedAt ?? null, version: row.version ?? null}
  }
}

const fits = {
  workflows: row => typeof row.name === 'string',
  goals: () => true,
  schedules: row =>
    isObject(row.template) &&
    typeof row.name === 'string' &&
    cadences.includes(row.cadence) &&
    Number.isFinite(time(row.firstAt))
}

export async function read({data, machine, account, workspace}) {
  const rows = [],
    left = unread()
  const at = Date.now()
  const accountOfDevice = id => {
    const of = id === undefined || id === 'mac' ? undefined : data.devices?.find(d => d.id === id)?.accountId
    return of === undefined || of === 'owner' ? account : of
  }
  for (const [table, kind, list] of [
    ['workflows', 'automation', 'workflowIds'],
    ['schedules', 'schedule', 'scheduleIds'],
    ['goals', 'goal', 'goalIds']
  ]) {
    const taken = new Set()
    for (const [i, row] of (data[table] ?? []).entries()) {
      const place = `luma.json/${table}/${i}`
      if (!isObject(row) || typeof row.id !== 'string' || !row.id || !fits[table](row)) {
        left.nameRow(table, row?.id, place, 'invalid_input', row)
        continue
      }
      if (taken.has(row.id)) {
        left.nameRow(table, row.id, place, 'key_reused', row)
        continue
      }
      taken.add(row.id)
      // Saved workflows are the owner's alone.
      const of = table === 'workflows' ? account : accountOfDevice(row.owner)
      const requester = {kind: 'coordinator', id: machine, account: of, machine, grant: 'none', origin: 'none'}
      // Holds empty names them all, so nothing from before the import holds a row (Contract 5.18, 3).
      const reviewed = {by: requester, at, line: 'first', holds: [], automation: null}
      const made = {requester, reviewed, at, owned: of === account}
      const [title, body] =
        table === 'workflows'
          ? [row.name, workflowOf(row)]
          : table === 'goals'
            ? [titled(row.brief), goalOf(row, made)]
            : [row.name, scheduleOf(data, row, made)]
      addItem(
        rows,
        {workspace, account},
        table === 'workflows' ? 'automations' : table,
        kind,
        row.id,
        title,
        of,
        body,
        {
          withheld: !!data.cloud?.localWork?.[list]?.includes(row.id)
        }
      )
      if (table !== 'schedules') continue
      const marks = marksChange({text: () => null}, {account: of, schedule: row.id, change: () => marksOf(row)})
      if (marks) addRow(rows, marks.table, marks.value)
    }
  }
  return {rows, files: left.files, unresolved: left.unresolved}
}

// ---------------------------------------------------------------- today's form of a row
// was gives what a row has no field for. The row itself wins wherever it has one.

export function todayOfWorkflow(row) {
  const {body} = row
  const was = body.was
  return {
    id: row.id,
    name: row.title,
    prompt: body.mode === 'instructions' ? body.nodes[0].instructions : (body.shared ?? ''),
    version: row.revision === 1 && was?.version ? was.version : derived('workflow-version', row.id, row.revision),
    ...(was?.createdAt ? {createdAt: was.createdAt} : {}),
    ...(was?.updatedAt ? {updatedAt: was.updatedAt} : {}),
    ...(body.drawn ? {graph: body.drawn} : {})
  }
}

// marks is the content of the text row timing_<schedule ID>, or null. lastAt and history come from it alone.
/** @param {any} row @param {any} marks @param {{owner?: string}} [options] */
export function todayOfSchedule(row, marks, {owner} = {}) {
  const {body} = row
  const was = body.was ?? {}
  const {last, from, pending, cancelled, history: runs} = marks ?? emptyMarks()
  const {timing, template} = body

  const before = new Map((was.history ?? []).map(entry => [historyKey(row.id, entry), entry]))
  const history = runs
    .filter(run => run.what === 'ran' || run.what === 'refused')
    .map(
      run =>
        before.get(run.occurrence) ?? {
          id: run.operation ?? run.occurrence,
          at: run.at,
          result: run.what === 'ran' ? 'Started' : 'Needs attention',
          scheduledAt: run.slot
        }
    )

  // A pending slot counts as run, so that no client of today starts it a second time.
  const handled = [last, from, pending?.slot].map(time).filter(Number.isFinite)
  const skipped = new Set(cancelled.map(time))
  let next = body.status === 'done' ? null : slotAfter(timing, Math.max(time(timing.firstAt) - 1, ...handled))
  while (next && skipped.has(time(next))) next = slotAfter(timing, time(next))

  const classic = template.action === 'classic'
  let today = template.today
  if (!classic) {
    const snapshot = body.consent?.today ?? was.template?.agent
    today = {
      ...(was.template ?? {steps: []}),
      mode: 'agent',
      brief: template.input.text ?? template.input.input ?? '',
      target: template.input.machine ?? 'mac',
      ...(snapshot ? {agent: snapshot} : {})
    }
    // Today's version runs one command without a press only where the owner had that before.
    if (body.exact) today.useDevicePolicy = true
    else delete today.useDevicePolicy
  }

  const result = {
    ...was,
    id: row.id,
    owner: owner ?? was.owner ?? 'mac',
    name: row.title,
    firstAt: timing.firstAt,
    cadence: timing.cadence,
    timeZone: timing.timeZone,
    minutes: timing.minutes ?? 0,
    autoRun: was.autoRun ?? false,
    status: body.status === 'done' ? 'finished' : body.status,
    nextAt: next ?? '',
    lastAt: history[0]?.at ?? '',
    lastResult: history[0]?.result ?? '',
    lastGoalId: history[0]?.id ?? '',
    history,
    template: today,
    needsConsent: classic ? (was.needsConsent ?? false) : body.consent === null
  }
  if (cancelled.length) result.skippedSlot = cancelled.at(-1)
  else delete result.skippedSlot
  return result
}

/** @param {any} row @param {{owner?: string}} [options] */
export function todayOfGoal(row, {owner} = {}) {
  const {body} = row
  const old = body.classic ?? body.was
  const state = old && statusOf(old.state) === body.status ? old.state : stateOf(body.status)
  if (body.classic) return {...body.classic, state}
  const made = old ?? {
    owner: owner ?? 'mac',
    mode: 'agent',
    requestId: derived('goal-request', row.id),
    turnId: derived('goal-request', row.id),
    index: 0,
    steps: [{kind: 'agent', title: 'Agent', state: 'queued', detail: ''}]
  }
  return {...made, id: row.id, brief: body.brief, target: body.machine, chatId: body.chat, state}
}
