// The portal's record of Contract 4C, in memory: one conditional update lets one host through. No fence, so a
// promotion carries no statement.
const yes = () => ({ok: true})
const no = code => ({ok: false, code})
const same = (a, b) => a?.machine === b?.machine && a?.key === b?.key

export function portal({workspace}) {
  const state = {epoch: 0, host: null, statement: null, tombstones: [], pending: [], transfers: new Map()}
  const call = (asked, answer) => {
    if (asked !== workspace) throw new Error('foreign_workspace')
    return answer()
  }
  return {
    read: async ({workspace}) =>
      call(workspace, () =>
        structuredClone({
          epoch: state.epoch,
          host: state.host,
          statement: state.statement,
          tombstones: state.tombstones,
          pending: state.pending
        })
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
        Object.assign(state, {epoch: to, host: known.values.destination})
        known.taken = {ok: true, epoch: to, statement: null}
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
      call(workspace, () => {
        if (!state.tombstones.includes(connection)) state.tombstones.push(connection)
        return yes()
      }),
    applied: async ({workspace}) => call(workspace, yes)
  }
}
