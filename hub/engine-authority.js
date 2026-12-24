// @ts-check
// Contract 4C, AUTHORITY: what the portal's record says, kept so that it holds while the portal cannot be reached.
// It is the port authority of the gate and of hub/connections.js.
import {realClock} from './engine-clock.js'

export function createAuthority({portal, record, tombstones, workspace, clock = realClock()}) {
  let read = !portal

  const buried = connection => ({id: 'tombstone.' + connection, connection, to: 'ended', reason: 'owner', at: null})

  // Another host was promoted in this one's place.
  const retire = () => record.update({phase: 'retired'})

  // Every answer of the portal is a contact, a refusal too. That it could not be reached is none.
  const met = change => record.update({...change, portalRead: clock.now()})

  async function refresh() {
    if (!portal) return {ok: true}
    let there
    try {
      there = await portal.read({workspace})
    } catch {
      return {ok: false, code: 'portal_offline'}
    }
    if (there.ok === false || there.epoch === 0) {
      met({})
      // Another refusal than a missing record changes nothing and is tried again at the next beat.
      if (there.ok === false && there.code !== 'record_missing') return {ok: false, code: 'portal_offline'}
      // No record: the own rows stay, and the host joins again, which makes it.
      read = true
      return {ok: true, missing: true}
    }
    if (there.epoch > record.epoch) {
      retire()
      return {ok: false, code: 'coordinator_offline'}
    }
    // The tombstones first: a process that ends between the two writes still ends these at its next start.
    tombstones.add([...there.tombstones, ...there.pending.filter(row => row.to === 'ended').map(row => row.connection)])
    met({pending: there.pending})
    read = true
    const named = new Set(there.tombstones)
    for (const connection of tombstones.list().filter(connection => !named.has(connection))) {
      // An end that the portal did not hear is one it does not name, so the next refresh sends it again.
      try {
        await portal.end({workspace, connection})
      } catch {}
    }
    return {ok: true}
  }

  async function confirm(view) {
    // A replaced host clears nothing at the portal: the newest one has still to read those rows.
    if (!portal || record.phase === 'retired') return
    const ids = record.pending
      .filter(row => view.setting('revocation.' + row.id) != null || !view.connection(row.connection))
      .map(row => row.id)
    if (!ids.length) return
    // A failure leaves the rows for the next time.
    let answer
    try {
      answer = await portal.applied({workspace, ids, epoch: record.epoch})
    } catch {
      return
    }
    // Only epoch_moved says that this host was replaced. Every other refusal, one that this host does not know among
    // them, leaves the rows for the next time.
    if (answer.code === 'epoch_moved') return retire()
    if (!answer.ok) return met({})
    // Read again: a refresh may have changed the rows meanwhile.
    met({pending: record.pending.filter(row => !ids.includes(row.id))})
  }

  return Object.freeze({
    epoch: () => record.epoch,
    revocations: () => [...tombstones.list().map(buried), ...record.pending],
    refresh,
    confirm,
    known: () => read
  })
}
