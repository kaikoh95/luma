// @ts-check
// What stands under a turn, by value (Contract 5.15, part 5). Pure over the view: the same journal gives the same
// values and the same IDs. A turn is a run ID, or an OLD turn that an import wrote.
import {personTitle, goneWhole} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {noteName, parse} from '../web/references.js'
import {modelName} from './chat-marks.js'

const SESSIONS = [
  'tasks.run',
  'browser.act',
  'beam.act',
  'beam.replay',
  'beam.manage',
  'desktop.activate',
  'screens.control'
]
const ENDED = ['done', 'reported', 'denied', 'stopped', 'failed']
const COUNTS = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']
const CALL_STATES = {answered: 'done', refused: 'failed', invalid: 'failed', cancelled: 'stopped', lost: 'unknown'}
const ITEMS = [
  'note',
  'draft',
  'media',
  'universe',
  'universe-entry',
  'automation',
  'chat',
  'schedule',
  'goal',
  'diagram'
]
const CITED = {
  note: 'note',
  media: 'media',
  file: 'file',
  chat: 'chat',
  'universe-entry': 'universe-entry',
  address: 'web'
}
const TABLES = {
  note: 'notes',
  draft: 'drafts',
  media: 'media',
  universe: 'universes',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files',
  schedule: 'schedules',
  goal: 'goals'
}

const isOld = turn => typeof turn !== 'string'
const draftIdOf = operation => `draft_${operation.slice(3)}`
const idOf = (prefix, parts) => prefix + sha(parts).slice('sha256:'.length, 'sha256:'.length + 32)
const baseName = name => String(name).split(/[\\/]/).pop()
const cut = (text, most) => (text.length <= most ? text : text.slice(0, most).replace(/[\ud800-\udbff]$/, ''))
const firstLine = (text, most) =>
  cut(
    (text ?? '')
      .split('\n')
      .map(line => line.trim())
      .find(Boolean) ?? '',
    most
  )
// The first line of a text, shortened at a word.
const preview = (text, most = 160) => {
  const line = firstLine(text, Infinity)
  if (line.length <= most) return line
  const short = cut(line, most)
  const at = short.lastIndexOf(' ')
  return (at > 0 ? short.slice(0, at) : short).replace(/[\s,;:.]+$/, '') + '…'
}
// What a note says after its title, which the card shows above these lines.
const afterTitle = (text, title) => {
  const lines = (text ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  if (lines[0]?.startsWith(title)) lines[0] = lines[0].slice(title.length).trim()
  else if (lines.length && noteName(lines[0]) === title) lines.shift()
  return lines.filter(Boolean).join(' ')
}
const parsed = (view, textId) => {
  const text = textId ? view.text(textId)?.text : null
  return text ? JSON.parse(text) : null
}
const reference = (kind, workspace, id, revision, label) => ({
  v: 1,
  kind,
  workspace,
  id,
  universe: null,
  revision,
  sub: null,
  label: label === null ? null : cut(label, 200)
})

// ---------------------------------------------------------------- the runs of a turn
// A child has a chat of its own where that is another than its parent's. One without counts with its parent.
function withChildren(view, run) {
  const own = child => child.chat !== null && child.chat !== run.chat
  return [
    run,
    ...run.children
      .map(id => view.run(id))
      .filter(child => child && !own(child))
      .flatMap(child => withChildren(view, child))
  ]
}

// The run and the commands that a later Save of one of its drafts opened.
function withSaves(view, run) {
  const family = new Map([[run.id, run]])
  for (const key of run.handoffs) {
    const draft = view.handoff(key).pinned.find(pin => pin.kind === 'draft')?.id
    for (const save of draft ? view.saves(draft) : []) {
      if (family.has(save.run)) continue
      const command = view.run(save.run)
      if (command.parent === run.id) family.set(command.id, command)
    }
  }
  return [...family.values()]
}

// ---------------------------------------------------------------- activity
// The usage rows by call, made once for each state of the rows. A later row takes the place of the first.
const held = new WeakMap()
function usageRows(view) {
  const seq = view.activitySeq('usage')
  let found = held.get(view)
  if (!found || found.seq !== seq) {
    found = {
      seq,
      rows: new Map(
        view
          .activity()
          .filter(entry => entry.kind === 'usage')
          .map(entry => [entry.row.call, entry])
      )
    }
    held.set(view, found)
  }
  return found.rows
}

function usageOf(entry, settled) {
  // A figure that was settled after its row was written takes the place of the row.
  const row = entry && (!settled || entry.at >= settled.at) ? entry.row : null
  const counts = row ?? settled?.usage
  const usage = Object.fromEntries(
    COUNTS.map(name => [name, counts ? (counts[name] === undefined ? null : counts[name]) : 'unknown'])
  )
  const reported = settled?.usage?.cost
  const price = row ? row.price : reported ? {...reported, basis: 'reported'} : 'unpriced'
  usage.cost = price === 'unpriced' ? null : {amount: price.amount, currency: price.currency, basis: price.basis}
  return usage
}

// The sum of what is known. A count that no call has is 'unknown', or null where no provider has it. The drawing
// says 'at least' where a call of the list has 'unknown'.
function totalOf(usages) {
  const total = Object.fromEntries(
    COUNTS.map(name => {
      const known = usages.map(usage => usage[name]).filter(Number.isFinite)
      if (known.length) return [name, known.reduce((sum, n) => sum + n, 0)]
      return [name, usages.length && usages.every(usage => usage[name] === null) ? null : 'unknown']
    })
  )
  const costs = usages.map(usage => usage.cost).filter(Boolean)
  total.cost = costs.length
    ? {
        amount: costs.reduce((sum, cost) => sum + cost.amount, 0),
        currency: costs[0].currency,
        basis: costs.every(cost => cost.basis === 'reported') ? 'reported' : 'estimate'
      }
    : null
  return total
}

function callsOf(view, run, rows) {
  const machines = new Map(view.steps(run.id).map(step => [step.index, step.machine]))
  const calls = run.calls
    .map(key => view.call(key))
    .map(call => ({
      seq: call.seq,
      lost: !call.settled || call.settled.outcome === 'lost',
      value: {
        call: call.call,
        kind: 'model',
        phase: call.purpose,
        machine: machines.get(call.step) ?? null,
        provider: call.route.provider,
        model: modelName(call.settled?.usage?.model, call.route.model),
        effort: call.route.effort ?? null,
        permission: null,
        attempt: call.attempt,
        state: call.settled ? CALL_STATES[call.settled.outcome] : 'running',
        ms: call.settled ? call.settled.at - call.at : null,
        usage: usageOf(rows.get(call.call), call.settled)
      }
    }))
  // A withdrawn launch never ran and is no attempt.
  const launches = run.launches
    .map(key => [key, view.launch(key)])
    .filter(([, held]) => !held.withdrawn)
    .map(([key, {launch, seq, at, attempt, settled}]) => ({
      seq,
      lost: !settled || settled.receipt.outcome === 'unknown',
      value: {
        call: key,
        kind: 'provider',
        phase: 'provider',
        machine: launch.machine,
        provider: launch.provider,
        model: modelName(settled?.usage?.model, launch.model),
        effort: launch.effort ?? null,
        permission: launch.permission ?? null,
        attempt,
        state: settled ? settled.receipt.outcome : 'running',
        ms: settled ? settled.at - at : null,
        usage: usageOf(rows.get(key), settled)
      }
    }))
  return [...calls, ...launches]
}

// An OLD turn has what its row kept of today's counters, where a zero says nothing unless every call was measured.
function oldActivity(old) {
  const kept = old.usage,
    ran = old.execution
  const exact = kept && kept.measured > 0 && kept.measured >= kept.calls && !kept.missingUsage
  const count = (value, zero) => (value > 0 ? value : value === 0 && zero ? 0 : 'unknown')
  const dollars = kept && !kept.unpriced && (kept.cost > 0 || kept.reportedCosts > 0) ? kept.cost : null
  const usage = {
    input: count(kept?.input, exact),
    cacheRead: count(kept?.cached, false),
    cacheWrite: count(kept?.cacheWrite, false),
    output: count(kept?.output, exact),
    reasoning: 'unknown',
    cost:
      dollars === null
        ? null
        : {
            amount: Math.ceil(dollars * 1e6),
            currency: 'USD',
            basis: kept.reportedCosts > 0 && kept.reportedCosts >= kept.calls ? 'reported' : 'estimate'
          }
  }
  const calls =
    kept || ran
      ? [
          {
            call: `old:${old.turn}`,
            kind: 'model',
            phase: 'unknown',
            machine: old.machine ?? 'unknown',
            provider: ran?.provider ?? 'unknown',
            model: modelName(ran?.model) ?? 'unknown',
            effort: ran?.effort ?? 'unknown',
            permission: ran?.permission ?? 'unknown',
            attempt: 'unknown',
            state: 'unknown',
            ms: kept?.ms > 0 ? kept.ms : 'unknown',
            usage
          }
        ]
      : []
  return {revision: 0, partial: kept?.missingUsage > 0, calls, total: totalOf(calls.map(call => call.usage))}
}

export function activityOf(view, turn) {
  if (isOld(turn)) return oldActivity(turn)
  const root = view.run(turn)
  const family = root ? withChildren(view, root) : []
  const rows = family.length ? usageRows(view) : new Map()
  const found = new Map(family.flatMap(run => callsOf(view, run, rows)).map(call => [call.value.call, call]))
  const calls = [...found.values()].sort((a, b) => a.seq - b.seq)
  return {
    revision: Math.max(0, ...family.map(run => run.seq)),
    partial: calls.some(call => call.lost),
    calls: calls.map(call => call.value),
    total: totalOf(calls.map(call => call.value.usage))
  }
}

// ---------------------------------------------------------------- children
function partOf(text) {
  if (!text) return null
  const {id, author} = text
  return {
    id,
    author,
    text: text.text === null ? null : cut(text.text, 8000),
    length: text.text?.length ?? 0,
    references: text.text
      ? parse(text.text)
          .filter(found => found.form === 'v1')
          .map(found => found.reference)
      : []
  }
}

const unseen = (chat, turn, reason) => ({
  kind: 'child',
  chat,
  turn,
  title: null,
  machine: null,
  state: 'unavailable',
  reason,
  summary: null,
  left: []
})

function goneChat(view, chat) {
  const mark = parsed(view, 'chatmark_' + chat)
  return Boolean(mark?.deleted || mark?.gone)
}

function childCard(view, parent, id) {
  const child = view.run(id)
  if (!child) return unseen(parent.chat, id, 'not_found')
  const chat = child.chat ?? parent.chat,
    turn = child.turn ?? child.id
  if (goneChat(view, chat)) return unseen(chat, turn, 'not_found')
  const steps = view.steps(id)
  const input = parsed(view, view.operation(child.operation)?.input)
  const receipt = view
    .receipts(id)
    .findLast(r => r.evidence && (r.evidence.kind === 'report' || r.action === 'luma.ask'))
  const automation = child.automation && view.row('automations', child.automation.id)?.title
  // A workflow that a turn started says so, with all its steps from the start.
  const using = child.kind === 'workflow' && child.parent === parent.id && automation
  const planned = using ? JSON.parse(view.text(child.automation.steps).text) : []
  return {
    kind: 'child',
    chat,
    turn,
    ...(using && {
      using: true,
      steps: planned.map((one, at) => {
        const state = steps.find(step => step.index === (one.index ?? at))?.state
        return (one.title || 'Step') + (ENDED.includes(state) ? ' ✓' : '')
      })
    }),
    title: automation || firstLine(input?.goal ?? input?.text, 72) || steps[0]?.title || 'Delegated task',
    machine: steps.findLast(step => step.machine)?.machine ?? null,
    state: child.state,
    reason: child.reason,
    summary: partOf(receipt && view.text(receipt.evidence.ref)),
    left: steps
      .filter(step => step.required && step.action !== 'luma.ask' && !ENDED.includes(step.state))
      .map(step => (step.action === 'person.step' ? personTitle : step.title))
  }
}

// A delegate of an OLD turn is a turn of another chat: of its row, or of its runs.
function delegateCard(view, {chat, turn}) {
  if (goneChat(view, chat)) return unseen(chat, turn, 'not_found')
  const old = view.row('chats', chat)?.body.turns?.find(found => found.turn === turn)
  if (old)
    return {
      kind: 'child',
      chat,
      turn,
      title: firstLine(old.ask?.text, 72) || 'Delegated task',
      machine: old.machine ?? null,
      state: old.state,
      reason: null,
      summary: old.answer
        ? partOf({
            id: `old:${old.turn}:answer`,
            author: {kind: 'provider', id: old.execution?.provider ?? 'none', label: 'none'},
            text: old.answer.text
          })
        : null,
      left: []
    }
  const run = view
    .chat(chat)
    ?.runs.map(id => view.run(id))
    .find(found => (found.turn ?? found.id) === turn)
  return run ? childCard(view, {chat}, run.id) : unseen(chat, turn, 'not_found')
}

// ---------------------------------------------------------------- what a run made and read
const intended = (view, operation, type) => view.intents(operation).some(intent => intent.type === type)
const liveRow = (view, table, id) => {
  const row = table ? view.row(table, id) : null
  return row && row.status !== 'deleted' ? row : null
}

// A card of each file, and beside it what a reader of its bytes needs.
function artefactsOf(view, turn) {
  if (isOld(turn)) {
    const files = turn.was?.agent?.files ?? turn.was?.files ?? []
    return files.map(file => {
      const name = baseName(file.name)
      const digest = file.sha256 ? `sha256:${file.sha256}` : null
      const id = idOf('art_', [turn.turn, 'file', name, null])
      return {
        card: {
          kind: 'artefact',
          id,
          name,
          mime: null,
          bytes: file.size ?? null,
          sha: digest,
          machine: turn.machine ?? null,
          state: 'unverified',
          reason: 'no_receipt'
        },
        from: {
          kind: 'artefact',
          run: null,
          launch: null,
          file: null,
          name,
          sha: digest,
          machine: turn.machine ?? null
        }
      }
    })
  }
  const root = view.run(turn)
  if (!root) return []
  const found = new Map()
  for (const run of withSaves(view, root)) {
    for (const key of run.launches) {
      const {launch, settled} = view.launch(key)
      for (const file of settled?.files ?? []) {
        const id = idOf('art_', [run.id, key, file.name])
        // No machine hands out a file yet, so none of them can be read.
        found.set(id, {
          card: {
            kind: 'artefact',
            id,
            name: baseName(file.name),
            mime: null,
            bytes: file.bytes,
            sha: file.sha,
            machine: launch.machine,
            state: 'offline',
            reason: 'machine_offline'
          },
          from: {
            kind: 'artefact',
            run: run.id,
            launch: key,
            file: null,
            name: file.name,
            sha: file.sha,
            machine: launch.machine
          }
        })
      }
    }
    for (const receipt of view.receipts(run.id)) {
      if (
        receipt.target.kind !== 'file' ||
        receipt.outcome !== 'done' ||
        !intended(view, receipt.operation, 'effect.intended')
      )
        continue
      const key = receipt.evidence?.ref ?? receipt.target.id
      const row = view.row('files', key),
        live = row && row.status !== 'deleted'
      const state = !live ? 'revoked' : row.revision === receipt.revision ? 'ready' : 'changed'
      const id = idOf('art_', [root.turn ?? root.id, 'file', key, receipt.revision])
      const name = baseName(row?.body.name ?? row?.title ?? 'File')
      const digest = live ? row.body.sha : null,
        machine = receipt.executor.machine
      found.set(id, {
        card: {
          kind: 'artefact',
          id,
          name,
          mime: null,
          bytes: live ? Buffer.byteLength(row.body.text) : null,
          sha: digest,
          machine,
          state,
          reason: state === 'revoked' ? 'not_found' : state === 'changed' ? 'stale_revision' : null
        },
        from: {
          kind: 'artefact',
          run: run.id,
          launch: null,
          file: {id: key, revision: receipt.revision},
          name,
          sha: digest,
          machine
        }
      })
    }
  }
  return [...found.values()]
}

function itemCard(view, run, receipt) {
  if (receipt.outcome !== 'done' || !intended(view, receipt.operation, 'effect.intended')) return null
  // A draft stands while it is open. Its Save has a receipt of its own.
  const draft = view.draft(draftIdOf(receipt.operation))
  if (draft) {
    if (draft.closed !== null) return null
    const row = view.row('drafts', draft.draft)
    const note = draft.target.kind === 'note' ? view.row('notes', draft.target.id) : null
    const title = row?.title ?? row?.body.title ?? note?.title ?? (note ? noteName(note.body.text) : 'Draft')
    return {
      kind: 'item',
      reference: reference('draft', run.workspace, draft.draft, null, title),
      title,
      line: null,
      change: 'draft',
      undo: null
    }
  }
  if (receipt.revision === null) return null
  const kind = receipt.action.startsWith('notes.') ? 'note' : receipt.target.kind
  if (!ITEMS.includes(kind)) return null
  const id = receipt.evidence?.ref ?? receipt.target.id
  const row = liveRow(view, TABLES[kind], id)
  const title = !row ? 'This item is not available' : (row.title ?? (kind === 'note' ? noteName(row.body.text) : kind))
  const same = row?.revision === receipt.revision
  return {
    kind: 'item',
    reference: reference(kind, run.workspace, id, receipt.revision, title),
    title,
    line: same && kind === 'note' ? preview(afterTitle(row.body.text, title)) || null : null,
    change: receipt.action === 'notes.publish' ? 'published' : 'saved',
    undo: receipt.action === 'notes.save' && same && row.operation === receipt.operation ? receipt.operation : null
  }
}

function leftCard(view, run, step, waiting) {
  const open = waiting.find(handoff => handoff.step === step.index)
  const drafted = open?.target?.kind === 'draft' ? view.draft(open.target.id) : view.draft(draftIdOf(step.operation))
  const title = step.action === 'person.step' ? personTitle : step.title
  const control =
    step.state === 'blocked'
      ? 'continue'
      : step.state !== 'waiting' || !open
        ? null
        : ['question', 'ambiguity', 'provider-prompt'].includes(open.class)
          ? 'answer'
          : 'open'
  return {
    kind: 'left',
    step: step.index,
    title,
    reason: step.reason,
    operation: step.operation,
    draft: drafted?.closed === null ? reference('draft', run.workspace, drafted.draft, null, title) : null,
    control
  }
}

const stepOf = (view, run, receipt) => view.steps(run.id).find(step => step.receipt?.id === receipt.id)

// The items that a read kept. A read that kept none has no answer to show again.
const keptItems = (view, run, receipt) => parsed(view, stepOf(view, run, receipt)?.data) ?? []

function diagramBlock(view, run, receipt) {
  const items = keptItems(view, run, receipt).filter(item => item.kind === 'diagram')
  if (!items.length) return null
  const [{source, value}] = items
  const note = liveRow(view, 'notes', source.id)
  // Nothing of a note that is gone is shown again.
  const shown = note ? items : []
  const label = note ? value.diagram.title : null
  return {
    kind: 'block',
    name: 'diagram',
    id: receipt.id,
    title: label ?? 'This item is not available',
    value: {
      reference: reference('diagram', run.workspace, value.diagram.id, source.revision, label),
      revision: source.revision,
      items: shown.map(item => item.value),
      partial: shown.some(item => item.partial),
      omitted: shown.reduce((sum, item) => sum + item.omitted, 0),
      moved: note !== null && note.revision > source.revision
    }
  }
}

// A link to a page of Luma, from the item that a step luma.navigate kept. It opens nothing.
function openCard(view, run, receipt) {
  const value = receipt.outcome === 'done' && keptItems(view, run, receipt).find(item => item.kind === 'open')?.value
  return value ? {kind: 'open', page: value.page, title: value.title, ...(value.draft && {draft: value.draft})} : null
}

// The text for another program, from the item that a step skills.use kept. The owner takes it there.
function handoverCard(view, run, receipt) {
  const value = receipt.outcome === 'done' && keptItems(view, run, receipt).find(item => item.kind === 'skill')?.value
  return value?.handOver
    ? {kind: 'handover', id: receipt.id, name: value.name, via: value.via, text: value.handOver}
    : null
}

export function resultsOf(view, turn) {
  if (isOld(turn))
    return [
      ...(turn.delegates ?? []).map(found => delegateCard(view, found)),
      ...artefactsOf(view, turn).map(found => found.card)
    ]
  const root = view.run(turn)
  if (!root) return []
  const sessions = [],
    items = [],
    diagrams = [],
    opens = [],
    handovers = [],
    left = []
  for (const run of withSaves(view, root)) {
    const waiting = view.waiting({run: run.id})
    for (const step of view.steps(run.id)) {
      // The run that a message went whole to is the turn itself, and no card of it.
      const itself =
        step.action === 'tasks.run' && goneWhole(view, run) && view.operation(step.operation)?.origin !== 'bridge'
      if (itself) continue
      if (SESSIONS.includes(step.action) && ['running', 'waiting'].includes(step.state))
        sessions.push({
          kind: 'block',
          name: 'session',
          id: step.operation,
          title: step.title,
          value: {run: run.id, step: step.index, operation: step.operation, action: step.action}
        })
      if (step.required && step.action !== 'luma.ask' && !ENDED.includes(step.state))
        left.push(leftCard(view, run, step, waiting))
    }
    for (const receipt of view.receipts(run.id)) {
      if (receipt.action === 'diagrams.query') {
        const block = diagramBlock(view, run, receipt)
        if (block) diagrams.push(block)
      } else if (receipt.action === 'luma.navigate') {
        const card = openCard(view, run, receipt)
        const at = opens.findIndex(one => one.page === card?.page)
        // One link for each page. A later draft takes the place of what stood before.
        if (card && at < 0) opens.push(card)
        else if (card?.draft) opens[at] = card
      } else if (receipt.action === 'skills.use') {
        const card = handoverCard(view, run, receipt)
        if (card) handovers.push(card)
      } else if (receipt.target.kind !== 'file') {
        const card = itemCard(view, run, receipt)
        if (card) items.push(card)
      }
    }
  }
  return [
    ...sessions,
    ...root.children.map(id => childCard(view, root, id)),
    ...artefactsOf(view, turn).map(found => found.card),
    ...items,
    ...diagrams,
    ...opens,
    ...handovers,
    ...left
  ]
}

// ---------------------------------------------------------------- citations
// Where a read went: the range that its step kept, else its stored input. Numbers alone give a place, because `to`
// of a diagrams.query is a node.
function placeOf(view, run, receipt) {
  const range = stepOf(view, run, receipt)?.range ?? parsed(view, view.operation(receipt.operation)?.input)
  const from = Number.isFinite(range?.from) ? range.from : null
  const to = Number.isFinite(range?.to) ? range.to : null
  return from === null && to === null ? null : {range: [from ?? 0, to]}
}

// From the receipts of the reads alone, and from nothing in any text. An OLD turn kept no receipt.
function citationsOf(view, turn) {
  if (isOld(turn)) return []
  const root = view.run(turn)
  if (!root) return []
  const turnId = root.turn ?? root.id
  const found = new Map()
  for (const run of withSaves(view, root)) {
    for (const receipt of view.receipts(run.id)) {
      const kind = CITED[receipt.target.kind]
      if (
        !kind ||
        receipt.outcome !== 'done' ||
        receipt.action === 'luma.ask' ||
        intended(view, receipt.operation, 'effect.intended') ||
        intended(view, receipt.operation, 'launch.intended')
      )
        continue
      const {id: key} = receipt.target,
        revision = receipt.revision,
        at = placeOf(view, run, receipt)
      const kept = keptItems(view, run, receipt).find(item => item.source?.id === key)
      const title = kept?.value?.title ?? liveRow(view, TABLES[kind], key)?.title ?? null
      const id = idOf('cite_', [turnId, kind, key, revision, at])
      found.set(id, {
        citation: {
          id,
          kind,
          title,
          machine: receipt.executor.machine,
          revision,
          sha: receipt.evidence?.sha ?? null,
          at
        },
        from: {
          kind: 'citation',
          reference: kind === 'web' ? null : reference(kind, run.workspace, key, revision, title),
          at,
          receipt: receipt.id
        }
      })
    }
  }
  return [...found.values(), ...walkedOf(view, root, turnId)]
}

// What went along by itself, from what the runs of the turn keep of their walks. A read of the same row stands beside
// it: that one says what was read.
function walkedOf(view, root, turnId) {
  const found = new Map()
  for (const run of withSaves(view, root))
    for (const {kind, id: key, revision, how, out} of run.walk ?? []) {
      const row = out === 'locked' ? null : liveRow(view, TABLES[kind], key)
      const title = row ? row.title || noteName(row.body.text ?? '') : null
      const id = idOf('cite_', [turnId, 'walk', kind, key])
      found.set(id, {
        citation: {id, kind, title, machine: null, revision, sha: null, at: null, item: key, ...(out ? {out} : {how})},
        from: {
          kind: 'citation',
          reference: reference(kind, run.workspace, key, revision, title),
          at: null,
          receipt: null
        }
      })
    }
  return [...found.values()]
}

export const sourcesOf = (view, turn) => citationsOf(view, turn).map(found => found.citation)

// The one card or citation of that turn with this ID, made anew. history.origin asks sees first.
export function origin(view, {turn, id}) {
  const found =
    artefactsOf(view, turn).find(made => made.card.id === id) ??
    citationsOf(view, turn).find(made => made.citation.id === id)
  return found?.from ?? null
}
