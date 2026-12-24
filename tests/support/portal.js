// The portal's record of Contract 4C, in memory: one conditional update lets one host through. With fence it signs a
// statement at each promotion, else a promotion carries none. missing says what a read answers before the first
// promotion: 'epoch 0' or 'record_missing'.
import {generateKeyPairSync} from 'node:crypto'
import {sign} from '../../hub/engine-fence.js'

const yes = () => ({ok: true})
const no = code => ({ok: false, code})
const same = (a, b) => a?.machine === b?.machine && a?.key === b?.key

export function portal({workspace, fence = false, clock = null, missing = 'epoch 0'}) {
  const state = {
    epoch: 0,
    host: null,
    statement: null,
    tombstones: [],
    pending: [],
    applied: [],
    live: [],
    route: null,
    transfers: new Map()
  }
  const keys = fence ? generateKeyPairSync('ed25519') : null
  const root = keys ? keys.publicKey.export({format: 'der', type: 'spki'}).toString('base64') : null
  const privateKey = keys?.privateKey.export({format: 'der', type: 'pkcs8'})
  let reached = true,
    rows = 0
  const call = (asked, answer) => {
    if (!reached) throw new Error('portal_offline')
    if (asked !== workspace) throw new Error('foreign_workspace')
    return answer()
  }
  // What only a record that was made can answer.
  const made = answer => () => (missing === 'record_missing' && !state.epoch ? no('record_missing') : answer())
  const bury = connection => {
    if (!state.tombstones.includes(connection)) state.tombstones.push(connection)
  }
  // What the owner does at the portal. An end has its tombstone at once.
  function disconnect(connection, {to = 'ended', reason = 'owner'} = {}) {
    const row = {id: 'row_' + ++rows, connection, to, reason, at: clock?.now() ?? 0}
    if (to === 'ended') bury(connection)
    state.pending.push(row)
    return structuredClone(row)
  }
  return {
    root,
    read: async ({workspace}) =>
      call(
        workspace,
        made(() =>
          structuredClone({
            epoch: state.epoch,
            host: state.host,
            statement: state.statement,
            tombstones: state.tombstones,
            pending: state.pending,
            root
          })
        )
      ),
    open: async ({workspace, transfer, kind, from, destination}) =>
      call(workspace, () => {
        const values = {kind, from, destination: {machine: destination.machine, key: destination.key}}
        const known = state.transfers.get(transfer)
        if (known?.values) return JSON.stringify(known.values) === JSON.stringify(values) ? yes() : no('transfer_used')
        state.transfers.set(transfer, {...known, values})
        return yes()
      }),
    promote: async ({workspace, transfer, from, to, destination}) =>
      call(workspace, () => {
        const known = state.transfers.get(transfer)
        if (!known) return no('transfer_unknown')
        if (known.aborted) return no('transfer_aborted')
        if (!same(known.values.destination, destination)) return no('transfer_used')
        if (known.taken) return known.taken.epoch === to ? known.taken : no('transfer_used')
        if (state.epoch !== from) return no('epoch_moved')
        if (known.values.from !== from) return no('transfer_used')
        const host = known.values.destination
        const statement = fence ? sign({workspace, epoch: to, machine: host.machine, key: host.key}, privateKey) : null
        // A promotion clears the hosted route, so that an old host is refused from that moment.
        Object.assign(state, {epoch: to, host, statement, route: null})
        known.taken = {ok: true, epoch: to, statement}
        return known.taken
      }),
    abort: async ({workspace, transfer}) =>
      call(workspace, () => {
        const known = state.transfers.get(transfer)
        if (known?.taken) return no('transfer_promoted')
        state.transfers.set(transfer, {...known, aborted: true})
        return yes()
      }),
    end: async ({workspace, connection}) =>
      call(
        workspace,
        made(() => {
          bury(connection)
          return yes()
        })
      ),
    applied: async ({workspace, ids = [], epoch = state.epoch}) =>
      call(
        workspace,
        made(() => {
          if (epoch < state.epoch) return no('epoch_moved')
          for (const row of state.pending.filter(row => ids.includes(row.id))) state.applied.push(row)
          state.pending = state.pending.filter(row => !ids.includes(row.id))
          return yes()
        })
      ),
    tell: async ({workspace, epoch, live, route}) =>
      call(
        workspace,
        made(() => {
          if (epoch !== state.epoch) return no('epoch_moved')
          Object.assign(state, {live: structuredClone(live), route})
          return yes()
        })
      ),
    disconnect,
    // Whether what the owner did to a connection there has reached the host.
    state: connection =>
      state.pending.some(row => row.connection === connection)
        ? 'not yet reached'
        : state.applied.some(row => row.connection === connection)
          ? 'applied'
          : 'none',
    // The account link ends: a hosted handle is ended, every other one suspended.
    unlink: () =>
      state.live.map(({connection, door}) =>
        disconnect(connection, {to: door === 'hosted' ? 'ended' : 'suspended', reason: 'account-link'})
      ),
    told: () => structuredClone({live: state.live, route: state.route}),
    cut() {
      reached = false
    },
    join() {
      reached = true
    }
  }
}
