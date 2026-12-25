// @ts-check
// Contract 5.18, 1: what the engine runs, made from a drawing. Pure. The drawing is the truth:
// every other field is made from it at each save, and never the other way.
import {removedUse, workflowPlan, workflowStep} from '../web/workflow-plan.js'

const HUMAN_CHARS = 1000
const first = text => Array.from(text).slice(0, 80).join('')
// Every node has every field, each null where there is none.
const form = (id, kind, title, instructions, fields = {}) => ({
  id,
  kind,
  title,
  instructions,
  machine: null,
  provider: null,
  model: null,
  effort: null,
  mode: null,
  machineText: null,
  device: null,
  place: null,
  needs: [],
  ...fields
})

export function definitionOf({id, revision, name, mode, prompt, drawn}) {
  const body = fields => ({ok: true, body: {id, revision, ...fields, layout: {}, mode, was: null}})
  if (mode === 'instructions') {
    const nodes = [
      form('step', 'step', first(name), prompt, {machine: 'mac', place: 0}),
      form('result-end', 'result', '', '', {needs: ['step']})
    ]
    return body({nodes, arrows: [{from: 'step', to: 'result-end'}], lines: [], route: null, shared: null, drawn: null})
  }
  let plan
  try {
    plan = workflowPlan(drawn)
  } catch (error) {
    return refused(locate(drawn), error.message)
  }
  const nodes = []
  for (const s of plan.steps) {
    const human = s.kind === 'human'
    const instructions = [...s.labels, s.text].join('\n')
    if (human && instructions.length > HUMAN_CHARS)
      return refused([s.id], 'Keep a question for a person and its labels to 1,000 characters.')
    const own = drawn.nodes.find(n => n.id === s.id).text.trim()
    const {references} = plan.graph.nodes.find(n => n.id === s.id)
    nodes.push(
      form(s.id, human ? 'human' : 'step', human ? first(s.text) : own || first(s.text), instructions, {
        place: s.index,
        needs: nodes.length ? [nodes.at(-1).id] : [],
        ...(references && {references}),
        // A phone stays the machine here. The engine, which knows the devices, moves it to device.
        ...(human
          ? {}
          : {
              machine: s.machine || 'mac',
              provider: s.choice?.id || null,
              model: s.choice?.model || null,
              effort: s.choice?.effort || null,
              mode: s.choice?.permission || null,
              machineText: s.machineInstructions || null
            })
      })
    )
  }
  // A drawn node can have the ID that the end would take, so it moves on until no node has it.
  const drawnIds = new Set(drawn.nodes.map(n => n.id))
  let end = plan.route.at(-1).id + '-end'
  while (drawnIds.has(end)) end += '-end'
  const path = [...nodes.map(n => n.id), end]
  const taken = new Set(plan.steps.map(s => s.id))
  nodes.push(form(end, 'result', '', '', {needs: [path.at(-2)]}))
  for (const n of drawn.nodes) if (!taken.has(n.id)) nodes.push(form(n.id, 'shape', n.text, ''))
  return body({
    nodes,
    arrows: path.slice(1).map((to, i) => ({from: path[i], to})),
    lines: structuredClone(drawn.edges.filter(e => e.kind === 'line')),
    route: plan.route.map(({id, kind}) => ({id, kind})),
    shared: prompt || null,
    drawn: structuredClone(drawn)
  })
}

const refused = (at, say) => ({ok: false, code: 'invalid_input', at, say})

// -> null, or the steps of a definition that use what Luma no longer has, with the sentence a person reads. The
// definition stays as it is, so that it can be read, changed and backed up.
/** @param {{nodes: any[], shared?: string | null}} body */
export function removedSteps(body) {
  const used = body.nodes
    .map(node => ({node, say: removedUse(node.title + '\n' + (node.instructions ?? ''))}))
    .filter(found => found.say)
  if (used.length) return {say: '“' + used[0].node.title + '”: ' + used[0].say, at: used.map(found => found.node.id)}
  const say = removedUse(body.shared ?? '')
  return say ? {say, at: []} : null
}

// The graph of today in one column, for the steps of automations.draft. Every step is put in whole:
// one that is over the bounds of a drawing is refused by workflowPlan, and nothing is cut.
export function drawnFrom(steps) {
  const nodes = []
  const add = (id, kind, text, fields) => nodes.push({id, kind, x: 0, y: nodes.length * 160, text, ...fields})
  add('start', 'human', '')
  add('luma', 'luma', '')
  let at = 'mac'
  steps.forEach(({title, instructions, machine, provider}, i) => {
    if (machine !== at) {
      at = machine
      // A draft names no machine by its name, so the drawn machine shows its ID. 'mac' is Luma.
      if (at === 'mac') add('to' + i, 'luma', '')
      else add('to' + i, 'machine', at, {machineId: at})
    }
    // A shape keeps its title out of the instructions. One without instructions needs its title as them.
    const written = !!instructions.trim()
    add('step' + i, written ? 'rectangle' : 'phase', title, {
      ...(written ? {instructions} : {}),
      choice: {id: provider}
    })
  })
  add('end', 'result', '')
  return {nodes, edges: nodes.slice(1).map((n, i) => ({id: 'e' + i, from: nodes[i].id, to: n.id, label: ''}))}
}

// The nodes of a refusal. workflowPlan gives the sentence and no node, so this follows its order of checks.
function locate(drawn) {
  const {nodes, edges} = drawn || {}
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return []
  // Whether one item is valid is workflowPlan's to say: a bad item gives its own sentence whatever follows it,
  // and after a good one the two different bad items that follow give two different sentences.
  const sentence = graph => {
    try {
      workflowPlan(graph)
    } catch (error) {
      return error.message
    }
  }
  const bad = {id: 'probe', kind: 'phase', x: 0, y: 0, text: 'x', instructions: 1}
  const seen = new Set()
  for (const n of nodes) {
    if (seen.has(n?.id) || sentence({nodes: [n, {}], edges: []}) === sentence({nodes: [n, bad], edges: []}))
      return typeof n?.id === 'string' ? [n.id] : []
    seen.add(n.id)
  }
  const items = new Map(nodes.map(n => [n.id, n])),
    next = new Map(),
    previous = new Map()
  for (const e of edges) {
    const ends = [e?.from, e?.to].filter(end => items.has(end))
    const other = nodes.length > 1 && {id: 'probe', from: nodes[0].id, to: nodes[1].id, label: '', instructions: 1}
    if (!other || seen.has(e?.id) || sentence({nodes, edges: [e, {}]}) === sentence({nodes, edges: [e, other]}))
      return ends
    seen.add(e.id)
    if (e.kind === 'line' || !workflowStep(items.get(e.from)) || !workflowStep(items.get(e.to))) continue
    if (next.has(e.from)) return [e.from, next.get(e.from), e.to]
    if (previous.has(e.to)) return [previous.get(e.to), e.from, e.to]
    next.set(e.from, e.to)
    previous.set(e.to, e.from)
  }
  const flow = nodes.filter(workflowStep)
  const loose = flow.find(
    n => !['human', 'luma', 'machine', 'phase', 'result'].includes(n.kind) && !(previous.has(n.id) && next.has(n.id))
  )
  if (loose) return [loose.id]
  const starts = flow.filter(n => !previous.has(n.id))
  if (starts.length !== 1 || starts[0].kind !== 'human') {
    const person = starts.find(n => n.kind === 'human')
    return (starts.length ? starts.filter(n => n !== person) : flow).map(n => n.id)
  }
  const route = []
  for (let n = starts[0]; n; n = items.get(next.get(n.id))) route.push(n)
  if (route.length !== flow.length) return flow.filter(n => !route.includes(n)).map(n => n.id)
  if (route[1]?.kind !== 'luma') return [(route[1] || route[0]).id]
  const results = route.filter(n => n.kind === 'result')
  if (route.at(-1).kind !== 'result' || results.length !== 1)
    return results.length > 1 ? results.map(n => n.id) : [route.at(-1).id]
  // A machine needs a phase before the next one, and a person's step needs words.
  let waiting = false,
    last
  for (const [i, n] of route.entries()) {
    const words = [
      ['human', 'luma', 'machine', 'phase', 'result'].includes(n.kind) ? n.text.trim() : '',
      n.instructions?.trim()
    ].some(Boolean)
    if (!i && !words) continue
    if (['machine', 'luma', 'result'].includes(n.kind)) {
      if (waiting) return [n.id]
      if (n.machineId) waiting = true
    }
    if (n.kind === 'machine' || (['luma', 'result'].includes(n.kind) && !words)) continue
    if (n.kind === 'human' && !words) return [n.id]
    if (!['human', 'luma', 'result'].includes(n.kind)) waiting = false
    last = n
  }
  // What is left: the path has no phase, or it ends with a person.
  return [(last?.kind === 'human' ? last : route.at(-1)).id]
}
