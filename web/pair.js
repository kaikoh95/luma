// @ts-check
// Pairing on this computer: the Pair sheet, asked of the hub here, and the rows of the devices of the account that
// are open and not paired.
import {foundRows, pairSheet} from './pair-sheet.js'

/**
 * @param {{
 *   api: (path: string, data: any) => Promise<any>, post: (path: string, data: any) => Promise<unknown>,
 *   state: () => any, more: () => {label: string, run: () => unknown}[],
 *   close: () => unknown, report: (message: string) => unknown, paired?: () => unknown, document?: Document
 * }} app
 */
export function macPairing(app) {
  const document = app.document ?? globalThis.document
  const ask = data => app.api('pairing', data)
  let seen = ''

  const sheet = pairSheet({
    where: 'mac',
    document,
    show: () => ask({op: 'show'}),
    type: async text => {
      const answer = await ask({op: 'type', code: text})
      return answer?.confirm ? {state: 'confirm', email: answer.confirm.email} : answer?.state ? answer : undefined
    },
    confirm: () => ask({op: 'confirm'}),
    status: async () => (await ask({op: 'status'})).open,
    cancel: () => ask({op: 'cancel'}).catch(() => {}),
    unpair: result => (result.deviceId ? app.post('unpair', {id: result.deviceId}) : app.post('linked/unpair', {})),
    more: app.more,
    paired: app.paired
  })

  return {
    open() {
      app.close()
      sheet.show()
    },
    // Drawn into the given place from what the hub found. A row that Not now was pressed on stays away.
    found(place) {
      const rows = app.state().cloud?.pairing?.found ?? []
      const key = JSON.stringify(rows)
      if (key === seen) return
      seen = key
      place.replaceChildren(
        ...foundRows(document, rows, {
          pair: () => sheet.show(),
          notNow: id =>
            ask({op: 'notNow', id}).then(
              () => {
                for (const row of rows) if (row.id === id) row.later = true
                seen = ''
                this.found(place)
              },
              error => app.report(error.message)
            )
        })
      )
    }
  }
}
