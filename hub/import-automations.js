// @ts-check
// Contract 5.4, IMPORT of today's schedules and goals. Workflows and the way back come with part 5f.
import {addItem, isObject, renamed, titled, unread} from './workspace-import.js'

export const name = 'automations'
export const keys = ['schedules', 'goals']
export const folders = []
export const write = null
export const change = null

export async function read({data, machine, account, workspace}) {
  const rows = [],
    left = unread()
  const accountOfDevice = id => {
    const of = id === undefined || id === 'mac' ? undefined : data.devices?.find(d => d.id === id)?.accountId
    return of === undefined || of === 'owner' ? account : of
  }
  for (const [table, kind, list, title] of [
    ['schedules', 'schedule', 'scheduleIds', 'name'],
    ['goals', 'goal', 'goalIds', 'brief']
  ]) {
    const taken = new Set()
    for (const [i, row] of (data[table] ?? []).entries()) {
      const place = `luma.json/${table}/${i}`
      if (!isObject(row) || typeof row.id !== 'string' || !row.id) {
        left.nameRow(table, row?.id, place, 'invalid_input', row)
        continue
      }
      if (taken.has(row.id)) {
        left.nameRow(table, row.id, place, 'key_reused', row)
        continue
      }
      taken.add(row.id)
      addItem(
        rows,
        {workspace, account},
        table,
        kind,
        row.id,
        titled(row[title]),
        accountOfDevice(row.owner),
        renamed(row, machine),
        {withheld: !!data.cloud?.localWork?.[list]?.includes(row.id)}
      )
    }
  }
  return {rows, files: left.files, unresolved: left.unresolved}
}
