// @ts-check
// Contract F: a saved workflow as one straight run. compile reads the drawn graph and never writes it. next reads
// the steps that were sealed when the run was opened, and the journal's steps, receipts and states.
import {asks, childOf, limits, requesterOf, whole} from './engine-contract.js'
import {canonical, sha} from './engine-identity.js'
import {removedSteps} from './workflow-definition.js'

const kinds = new Set(['step', 'human', 'result', 'shape'])
// A step starts only when every required one stands at one of these.
const settled = new Set(['done', 'reported'])
const written = text => typeof text === 'string' && text.trim() !== ''
// Lines, coordinates and drawn shapes without instructions are a drawing and never a step.
const isStep = node => node.kind === 'step' || node.kind === 'human' || written(node.instructions)

function compile(definition) {
  const refused = (reason, at) => ({refused: reason, at})
  const nodes = new Map(),
    unsupported = []
  for (const node of definition.nodes) {
    if (!kinds.has(node.kind) || nodes.has(node.id)) unsupported.push(node.id)
    nodes.set(node.id, node)
  }
  if (unsupported.length) return refused('unsupported-step', unsupported)
  const removed = removedSteps(definition)
  if (removed) return refused('unsupported-step', removed.at)

  const onRoute = id => nodes.has(id) && (nodes.get(id).kind === 'result' || isStep(nodes.get(id)))
  const out = new Map(),
    into = new Map(),
    forks = new Set(),
    joins = new Set()
  for (const {from, to} of definition.arrows) {
    if (!onRoute(from) || !onRoute(to)) continue
    if (out.has(from)) forks.add(from)
    if (into.has(to)) joins.add(to)
    out.set(from, to)
    into.set(to, from)
  }
  if (forks.size) return refused('fork', [...forks])
  if (joins.size) return refused('join', [...joins])

  // With one arrow out of each node at most, a walk that comes back to its own start is a loop.
  const looped = [...nodes.keys()].filter(start => {
    const seen = new Set()
    for (let id = out.get(start); id !== undefined && !seen.has(id); id = out.get(id)) seen.add(id)
    return seen.has(start)
  })
  if (looped.length) return refused('loop', looped)

  const results = [...nodes.values()].filter(node => node.kind === 'result').map(node => node.id)
  if (results.length !== 1 || out.has(results[0])) return refused('no-result', results)
  const path = []
  for (let id = results[0]; id !== undefined; id = into.get(id)) path.unshift(nodes.get(id))
  const route = path.filter(isStep)
  const all = [...nodes.values()].filter(isStep)
  if (!all.length) return refused('no-start', [])
  const detached = all.filter(node => !route.includes(node))
  if (detached.length)
    return refused(
      'detached',
      detached.map(node => node.id)
    )

  const earlier = new Set(),
    missing = []
  for (const node of route) {
    if (
      !written(node.instructions) ||
      (node.kind !== 'human' && !(node.machine && node.provider)) ||
      (node.needs ?? []).some(id => !earlier.has(id))
    )
      missing.push(node.id)
    earlier.add(node.id)
  }
  if (missing.length) return refused('missing-input', missing)

  // next reads the sealed steps alone. What a definition says once stands on the first one, and a field that the
  // definition does not give stands nowhere, so that a definition of step 2 compiles as before.
  const given = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null))
  const drawn = definition.route
  return {
    digest: sha(definition),
    revision: definition.revision,
    steps: route.map((node, index) => {
      const {kind, title, instructions, machine, provider, model, mode, effort, machineText, device, writer, full} =
        node
      // By kind and ID alone, so that each run reads what stands then.
      const references = node.references?.map(({kind, id}) => ({kind, id}))
      const whole = {
        ...(index === 0 && given({shared: definition.shared, skeleton: drawn?.map(other => other.kind)})),
        ...(drawn && {place: drawn.findIndex(other => other.id === node.id) + 1})
      }
      return kind === 'human'
        ? {kind, action: 'person.step', title, instructions, ...whole}
        : {
            kind,
            action: 'tasks.run',
            title,
            instructions,
            machine,
            provider,
            model,
            mode,
            ...given({effort, machineText, device, references, writer, full}),
            ...whole
          }
    })
  }
}

// Keeps a credential out of what one step or card hands on. Best effort only.
export function looksLikeCredential(text) {
  const value = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  return (
    /\b(?:pass(?:word|wd|phrase|code)s?|pin|otp|one[- ]?time (?:code|password)|(?:verification|sign[- ]?in|security|recovery|backup|login) codes?|(?:api|private|secret)[ _-]?keys?|secret|(?:access|auth|refresh|session)[ _-]?token|bearer)\b/i.test(
      value
    ) ||
    /luma:\/\/pair\?|\b(?:[0-9A-HJKMNP-TV-Z]{24}|(?:[0-9A-HJKMNP-TV-Z]{4}[\s-]+){5}[0-9A-HJKMNP-TV-Z]{4})\b/i.test(
      value
    ) ||
    /^[0-9A-HJKMNP-TV-Z]{24}$/i.test(value.replace(/[\s-]/g, '')) ||
    /(?:\/#join=|https?:\/\/[^/\s]+:[^/\s]+@|(?:token|cookie|code)\s*[:=])/i.test(value) ||
    /\b(?:(?:sk-|xai-|gh[pousr]_|github_pat_|AIza)[\w-]{10,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,})/.test(value) ||
    /^(?:\d[ -]?){4,8}$/.test(value.trim()) ||
    value.split(/\s+/).some(part => /^[\w+/=-]{32,}$/.test(part) && /[a-z]/i.test(part) && /\d/.test(part))
  )
}

const data = ({author, text}) => ({author, text})

// What was typed when the run was started. It has its author and is never the human answer.
function runInput(view, run) {
  const row = view.text(view.operation(run.operation).input)
  const fields = JSON.parse(row.text).input ?? []
  return fields.length
    ? {author: row.author, text: fields.map(({name, value}) => name + ': ' + value).join('\n')}
    : null
}

// How the run ends, judged over every required step (Contract S): those behind the definition's own too, which a
// bridge call opens. A card that is open or a step that runs is waited for. stop is a reason not to hand over.
function ending(view, id, rows, /** @type {string | null} */ stop = null) {
  const all = [...rows.values()].filter(row => row.required)
  if (stop) all.push({required: true, state: 'blocked', reason: stop})
  const state = whole(all)
  if (state === 'running') return {wait: null}
  const deciding = all.find(row => row.state === state)
  if (state === 'waiting')
    return {wait: view.waiting({run: id}).find(handoff => handoff.step === deciding.index)?.id ?? null}
  return {end: {state, code: deciding?.reason ?? null}}
}

// What was named for the whole run, beside what a step names itself. Each stands once.
function runReferences(view, run, own = []) {
  const named = JSON.parse(view.text(view.operation(run.operation).input).text).references ?? []
  const all = [...own, ...named.map(({kind, id}) => ({kind, id}))]
  return [...new Map(all.map(one => [one.kind + ':' + one.id, one])).values()]
}

function next(view, id) {
  const run = view.run(id)
  const steps = JSON.parse(view.text(run.automation.steps).text)
  const rows = new Map(view.steps(id).map(row => [row.index, row]))
  // So an opened step is never offered a second time, and the run's state is the one whole(steps) gives.
  if ([...rows.values()].some(row => row.required && !settled.has(row.state))) return ending(view, id, rows)
  let /** @type {any} */ previous = null,
    /** @type {any} */ answer = null
  for (const [index, step] of steps.entries()) {
    const row = rows.get(index)
    if (row) {
      if (row.receipt?.evidence?.kind === 'report') previous = data(view.text(row.receipt.evidence.ref))
      if (step.action === 'person.step') {
        const given = run.handoffs
          .map(key => view.handoff(key))
          .findLast(handoff => handoff.step === index && handoff.state === 'answered' && handoff.text)
        if (given) answer = data(view.text(given.text))
      }
      continue
    }
    if (step.action === 'person.step')
      return {do: {index, action: step.action, input: {title: step.title, text: step.instructions}}}

    if (previous && (Buffer.byteLength(previous.text) > limits.reportBytes || looksLikeCredential(previous.text)))
      return ending(view, id, rows, 'invalid_input')
    const {machine, provider, model, effort, mode, instructions, machineText = null, device, references} = step
    const {shared = null, skeleton = steps.map(other => other.kind)} = steps[0]
    const goal = canonical({
      skeleton,
      position: {step: step.place ?? index + 1, of: skeleton.length},
      instructions,
      shared,
      machine: machineText,
      ...(device && {device}),
      input: runInput(view, run),
      answer,
      previous
    })
    const all = runReferences(view, run, references)
    const chosen = {
      ...(model && {model}),
      ...(effort && {effort}),
      ...(mode && {mode}),
      ...(all.length && {references: all})
    }
    return {do: {index, action: step.action, input: {machine, provider, goal, ...chosen}}}
  }
  return ending(view, id, rows)
}

// The bounds of a child. It opens no run.
function child(view, {run: id, rights, budget, expiry, scopes}) {
  const refused = code => ({ok: false, code, at: null, entries: []})
  const run = view.run(id)
  let depth = 0
  for (let above = run; above.kind === 'child'; above = view.run(above.parent)) depth++
  if (depth >= limits.childDepth) return refused('limit_reached')
  if (scopes.some(scope => !rights.scopes.has(scope))) return refused('scope_needed')
  const reserved = view.reservations(run.operation)
  const ask = Object.fromEntries(
    Object.keys(asks.command).map(field => {
      if (field === 'money') {
        const bounds = [budget.money, ...reserved.map(row => row.money)].filter(value => value !== null)
        return [field, bounds.length ? Math.min(...bounds) : null]
      }
      return [
        field,
        Math.min(
          budget[field],
          reserved.reduce((sum, row) => sum + row[field], 0)
        )
      ]
    })
  )
  const requester = childOf(requesterOf(run, view.operation(run.operation).admission))
  const deadlines = [run.deadline, expiry].filter(value => value !== null)
  return {ok: true, requester, scopes: [...scopes], ask, deadline: deadlines.length ? Math.min(...deadlines) : null}
}

export function linearScheduler() {
  return Object.freeze({
    next: (view, run) => next(view, run),
    compile: definition => compile(definition),
    child: (view, request) => child(view, request)
  })
}
