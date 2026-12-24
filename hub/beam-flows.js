// @ts-check
// Contract 5.20, FLOW: the saved recordings of Beam as rows of the table texts. Pure.
import {beamAddress} from '../beam/rules.js'
import {canonical, sha} from './engine-identity.js'

const prefix = 'text_flow_'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const roles = ['link', 'button', 'checkbox', 'radio']
const filled = value => typeof value === 'string' && value !== ''
const refused = code => ({ok: false, code})
const done = (changes, value) => ({ok: true, entries: [], changes, value})

// The step as workflowStep of hub/beam.js makes it, or nothing where today would not take it. Its words were cleaned
// when it was saved and stay as they are.
export function flowStep(step) {
  if (step?.op === 'visit') return beamAddress(step.url) ? {op: 'visit', url: step.url} : undefined
  if (!filled(step?.label)) return
  if (step.op === 'manual' || step.op === 'check') return {op: step.op, label: step.label}
  if (step.op === 'click' && roles.includes(step.role)) return {op: 'click', label: step.label, role: step.role}
}

// The FLOW that a row holds, or nothing where its name, address or one of its steps would not be taken.
export function flowOfInput(input) {
  const {id, name, url, revision} = input ?? {}
  if (typeof id !== 'string' || !uuid.test(id) || !filled(name) || !beamAddress(url)) return
  if (!Number.isInteger(revision) || revision < 1) return
  if (!Array.isArray(input.steps) || !input.steps.length) return
  const steps = input.steps.map(flowStep)
  if (steps.every(Boolean)) return {id, name, url, steps, revision}
}

export function flowRow(flow, author) {
  const text = canonical(flow),
    bytes = Buffer.from(text)
  return {id: prefix + flow.id, author, text, bytes: bytes.length, sha: sha(bytes)}
}

export const flowsOf = view =>
  view
    .rows('texts')
    .filter(row => row.id.startsWith(prefix) && row.text)
    .map(row => JSON.parse(row.text))

export function flowOf(view, id) {
  const row = view.row('texts', prefix + id)
  return row?.text ? JSON.parse(row.text) : null
}

// input is the FLOW under its new revision, with the account that saves it where the caller knows it.
export function saveFlow(view, input) {
  const flow = flowOfInput(input)
  if (!flow || flow.steps.length > 36) return refused('invalid_input')
  const prior = flowOf(view, flow.id)
  if (flow.revision !== (prior?.revision ?? 0) + 1) return refused('stale_revision')
  if (!prior && flowsOf(view).length >= 100) return refused('limit_reached')
  const author = input.account
    ? {kind: 'owner', id: input.account, label: 'none'}
    : (view.row('texts', prefix + flow.id)?.author ?? {kind: 'luma', id: 'none', label: 'none'})
  return done([{table: 'texts', id: prefix + flow.id, value: flowRow(flow, author)}], flow)
}

export function removeFlow(view, {id, revision}) {
  const prior = flowOf(view, id)
  if (prior && prior.revision !== revision) return refused('stale_revision')
  return done(prior ? [{table: 'texts', id: prefix + id, value: null}] : [], {deleted: id})
}
