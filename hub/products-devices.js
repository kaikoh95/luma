// @ts-check
// The owner's paired browsers, phones and computers behind the product port: a list, and the unpairing of them through
// the hub's own unpair, so that everything it does happens as from the Mac. It takes access away and gives none: no
// code, no control and no role is made here.
import {sha} from './engine-identity.js'

const kindOf = platform =>
  platform === 'web' ? 'browser' : ['ios', 'android'].includes(platform) ? 'phone' : 'computer'
const no = code => ({ok: false, code})
// How long after its answer the browser that asked is let go.
const AFTER = 2000

/**
 * @param {{hub: any, clock: {now(): number, sleep(ms: number): Promise<unknown>}, ended: (run: string) => boolean}}
 *   options ended: whether the run has its end, so that what asked has its answer.
 */
export function devicesKind({hub, clock, ended}) {
  // What each operation did, until the process ends. A second try of one finds nothing left to do.
  const done = new Map()

  const item = (value, requester) => ({
    kind: 'device',
    author: requester.author,
    at: clock.now(),
    value,
    source: {kind: 'device', id: 'devices', revision: null, sha: sha(value)},
    restrictedTo: 'none',
    partial: false,
    omitted: 0,
    sources: []
  })

  const told = device => ({
    id: device.id,
    name: device.name,
    kind: kindOf(device.platform),
    lastSeen: hub.seen.has(device.id) ? new Date(hub.seen.get(device.id)).toISOString() : null,
    fullControl: hub.assistance?.trusted(device.id) === true
  })

  const isOwner = requester => requester.account.standing === 'owner'

  function read(view, {input, requester}) {
    if (!isOwner(requester)) return no('not_found')
    const wanted = (input.text ?? '').toLowerCase()
    const found = hub.data.devices
      .filter(device => device.accountId === 'owner' && device.name.toLowerCase().includes(wanted))
      .map(told)
    return {
      ok: true,
      data: [item({devices: found}, requester)],
      omitted: 0,
      cursor: null,
      evidence: {kind: 'digest', ref: 'devices', sha: sha(found)}
    }
  }

  // The goals and schedules that were made from a device, which stop with it.
  const stops = (view, table, ids) =>
    view
      .rows(table)
      .filter(row => row.status !== 'deleted' && row.body.requester?.kind === 'device')
      .filter(row => ids.includes(row.body.requester.id))
      .map(row => row.title)

  async function afterAnswer(run, id) {
    for (let left = 240; left > 0 && !ended(run); left--) await clock.sleep(500)
    await clock.sleep(AFTER)
    await hub.unpair(id)
  }

  function change(view, {command: made, author}) {
    // The journalled requester: who it is by its ID, and its standing as it was admitted.
    const {input, requester} = made
    if (made.policy.standing !== 'owner') return no('not_found')
    // All is the owner's own pairings. Another account's device goes only where it is named.
    const ids = input.all
      ? hub.data.devices.filter(device => device.accountId === 'owner').map(device => device.id)
      : [...new Set(input.devices ?? [])]
    if (!ids.length && !input.all) return no('invalid_input')
    const found = ids.map(id => hub.data.devices.find(device => device.id === id))
    if (found.some(device => !device)) return no('not_found')
    // The browser that asks goes last, once it has its answer.
    const asking = requester.kind === 'web' && ids.includes(requester.id) ? requester.id : null
    const value = {
      removed: found.filter(device => device.id !== asking).map(device => device.name),
      ...(asking && {removedAfterThisAnswer: found.find(device => device.id === asking).name}),
      goalsStopped: stops(view, 'goals', ids),
      schedulesStopped: stops(view, 'schedules', ids)
    }
    const failed = error => console.error('Unpair: ' + (error.code || 'failed'))
    try {
      for (const id of ids) if (id !== asking) Promise.resolve(hub.unpair(id)).catch(failed)
    } catch {
      return no('unsupported')
    }
    if (asking) afterAnswer(made.run, asking).catch(failed)
    done.set(made.operation, {revision: null, sha: sha(value), digest: made.digest})
    return {ok: true, changes: [], revision: null, evidence: null, data: [item(value, {author})]}
  }

  const readBack = (view, {operation}) => done.get(operation) ?? null

  return Object.freeze({
    name: 'devices',
    kinds: [],
    actions: ['devices.list', 'devices.unpair'],
    item: () => null,
    at: () => null,
    precheck: (view, {requester}) => (isOwner(requester) ? {ok: true} : no('not_found')),
    read,
    change,
    readBack,
    find(view, operation) {
      const found = done.get(operation)
      return found ? {target: {kind: 'none', id: 'none', revision: null}, ...found} : null
    }
  })
}
