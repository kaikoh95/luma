// @ts-check
// The recordings of Beam as rows of the table texts, so that they come across, are backed up and can be read. Pure.
import {canonical, sha} from './engine-identity.js'

const prefix = 'text_flow_'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const roles = ['link', 'button', 'checkbox', 'radio']
const filled = value => typeof value === 'string' && value !== ''
const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
const privateField =
  /token|password|passcode|secret|credential|(?:^|[_-])key|auth|session|otp|ticket|^code$|^state$|config|signin|signature/i
const privateValue = /(?:^|[=/?#&])(?:sk-|github_pat_|gh[pousr]_|eyJ)[\w.-]+|^\d{5,8}$|^[\w+/=-]{24,}$/i
function beamAddress(raw) {
  try {
    if (typeof raw !== 'string' || raw.length > 1500 || /[\\\s\p{C}]/u.test(raw)) return
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !hostname.test(url.hostname) ||
      /\.(?:local|internal|localhost|lan|home|arpa|onion)$/i.test(url.hostname)
    )
      return
    const parts = decodeURIComponent(url.pathname).split('/').filter(Boolean)
    const fields = [...url.searchParams, ...new URLSearchParams(url.hash.slice(1))]
    if (
      fields.some(([key, value]) => privateField.test(key) || privateValue.test(value)) ||
      parts.some(part => privateField.test(part) || privateValue.test(part)) ||
      (url.hash && privateValue.test(decodeURIComponent(url.hash.slice(1))))
    )
      return
    return url
  } catch {}
}

// A saved step, or nothing where it was never one. Its words were cleaned when it was saved and stay as they are.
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
