// @ts-check
// Contract 5.4, IMPORT of the saved recordings of Beam. They come in and never go back. Profiles, the default Beam
// and the grants stay in luma.json.
import {flowOfInput, flowRow, flowStep} from './beam-flows.js'
import {addRow, isObject, unread} from './workspace-import.js'

export const name = 'beam'
export const keys = ['beamWorkflows']
export const folders = []
export const write = null
export const change = null

// What stands in the place of a step that today would not take: the replay stops there and shows this sentence. It is
// cut as workflowStep of hub/beam.js cuts a label. An address never goes into it.
function byHand(step) {
  const old = step?.op !== 'visit' && typeof step?.label === 'string' && !step.label.includes('://') ? step.label : ''
  const label = old ? ('Do this step yourself: ' + old).slice(0, 90).toWellFormed() : 'Do this step yourself.'
  return {op: 'manual', label}
}

export async function read({data, account}) {
  const rows = [],
    left = unread()
  const all = data.beamWorkflows ?? {}
  if (!isObject(all)) left.nameRow('texts', null, 'luma.json/beamWorkflows', 'invalid_input', all)
  for (const [key, row] of isObject(all) ? Object.entries(all) : []) {
    const place = 'luma.json/beamWorkflows/' + key
    // A step that today would not take is named as it was and becomes a manual one.
    const steps = (Array.isArray(row?.steps) ? row.steps : []).map((step, i) => {
      const taken = flowStep(step)
      if (taken) return taken
      left.nameRow('texts', row.id, place + '/steps/' + i, 'invalid_input', step)
      return byHand(step)
    })
    const flow = row?.id === key ? flowOfInput({...row, steps}) : undefined
    if (flow) addRow(rows, 'texts', flowRow(flow, {kind: 'owner', id: account, label: 'none'}))
    else left.nameRow('texts', row?.id, place, 'invalid_input', row)
  }
  return {rows, files: left.files, unresolved: left.unresolved}
}
