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

export async function read({data, account}) {
  const rows = [],
    left = unread()
  const all = data.beamWorkflows ?? {}
  if (!isObject(all)) left.nameRow('texts', null, 'luma.json/beamWorkflows', 'invalid_input', all)
  for (const [key, row] of isObject(all) ? Object.entries(all) : []) {
    const place = 'luma.json/beamWorkflows/' + key
    // A step that today would not take is named and left out, and the others move.
    const steps = []
    for (const [i, step] of (Array.isArray(row?.steps) ? row.steps : []).entries()) {
      const taken = flowStep(step)
      if (taken) steps.push(taken)
      else left.nameRow('texts', row.id, place + '/steps/' + i, 'invalid_input', step)
    }
    const flow = row?.id === key ? flowOfInput({...row, steps}) : undefined
    if (flow) addRow(rows, 'texts', flowRow(flow, {kind: 'owner', id: account, label: 'none'}))
    else left.nameRow('texts', row?.id, place, 'invalid_input', row)
  }
  return {rows, files: left.files, unresolved: left.unresolved}
}
