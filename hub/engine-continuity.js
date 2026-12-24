// Contract 4D: what a restart, a move, a restore and a removal leave behind. Each function writes one flushed
// transaction in lane 'owner', and running it again writes nothing.
import {createAccess} from './connections.js'
import {chatApprovalsEnded} from './engine-contract.js'

const flushed = {flush: true, lane: 'owner'}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const nobody = () => ({ended: [], suspended: [], restored: []})
// stateOf with no pending revocation reads the record alone, so this needs no other port.
const recorded = createAccess({authority: {revocations: () => []}})

// The view with the entries of this transaction over it. access reads the record that the op before wrote, and an
// entry that changes nothing is left out.
function overlay(view) {
  const records = new Map(),
    settings = new Map(),
    entries = []
  const over = {
    entries,
    connection: id => records.get(id) ?? view.connection(id),
    connections: () => view.connections().map(record => records.get(record.id) ?? record),
    setting: name => (settings.has(name) ? settings.get(name) : view.setting(name)),
    // applying and change note where the activity stood when they met a revocation.
    activity: () => view.activity(),
    add(list) {
      for (const entry of list) {
        if (entry.type === 'connection') {
          if (same(entry.record, over.connection(entry.record.id))) continue
          records.set(entry.record.id, entry.record)
        } else {
          if (same(entry.value, over.setting(entry.name))) continue
          settings.set(entry.name, entry.value)
        }
        entries.push(entry)
      }
    }
  }
  return over
}

const headed = (head, entries) => entries.map(entry => ({...head, ...entry}))

function accept(over, answer) {
  if (!answer.ok) throw new Error('a change was refused: ' + answer.code)
  over.add(answer.entries)
}
const change = (access, over, op, id, by = null) =>
  access.change(over, {op, id, record: null, by, reason: null, confirmed: null})
const hold = (access, over, op, id, by) => {
  if (over.connection(id).base !== 'ended') accept(over, change(access, over, op, id, by))
}

function end(access, over, id) {
  if (over.connection(id).base === 'ended') return
  const answer = change(access, over, 'end', id)
  // The tombstone counts as a revocation already, so the change finds the connection ended: applying writes it.
  if (answer.code === 'ended') over.add(access.applying(over).entries)
  else accept(over, answer)
}

// What this call did to each connection.
function difference(before, over) {
  const done = nobody()
  for (const record of before) {
    const next = over.connection(record.id)
    const gained = kind =>
      next.holds.some(of => of.kind === kind && !record.holds.some(old => old.kind === kind && old.by === of.by))
    if (next.base === 'ended' && record.base !== 'ended') done.ended.push(record.id)
    if (gained('suspension')) done.suspended.push(record.id)
    if (gained('restore')) done.restored.push(record.id)
  }
  return done
}

const names = (record, machine) =>
  record.door === 'local' ||
  record.device === machine ||
  record.scopes.some(
    scope =>
      (Array.isArray(scope.targets) && scope.targets.includes(machine)) ||
      (Array.isArray(scope.providers) && scope.providers.some(of => of.machine === machine))
  )

function move(access, over, {tombstones, fence, from}) {
  const open = over.connections().filter(record => record.base !== 'ended')
  if (!fence) {
    const carried = open.filter(record => record.door !== 'local').map(record => record.id)
    tombstones?.add(carried)
    for (const id of carried) end(access, over, id)
  }
  for (const record of open) {
    if (fence ? names(record, from) : record.door === 'local') hold(access, over, 'suspend', record.id, 'machine')
    if (fence && record.door === 'hosted') hold(access, over, 'suspend', record.id, 'account-link')
  }
}

// The line of the backup and its highest n stand behind what was there, so that a device that is only behind is not
// asked about what this history held (Contract 4G).
function ancestry(view, prior, line) {
  const before = prior?.ancestry ?? []
  if (line === null) return before
  const until = view.rows('edits').reduce((most, row) => Math.max(most, row.n), 0)
  return [...before, {line: prior?.line ?? 'first', until}]
}

export async function leftBehind({journal, access, tombstones, head, as, fence, from, backupAt, epoch, line, keys}) {
  const held = view => as === 'restore' && line !== null && view.setting('restored')?.line === line
  if (held(journal.view)) return nobody()
  // Asked before the replicas are removed: a device that was removed after the backup must not come back with it.
  if (as === 'restore') await keys?.next()
  return journal.transact(view => {
    if (held(view)) return {entries: [], value: nobody()}
    const over = overlay(view),
      changes = []
    if (as !== 'upgrade') over.add(access.applying(over).entries)
    if (as !== 'move') accept(over, access.set(over, {name: 'connections', value: false, confirmed: null}))
    if (as === 'move') {
      move(access, over, {tombstones, fence, from})
      // A move ends every 'Approve for this chat'.
      over.add(chatApprovalsEnded(view))
    }
    if (as === 'restore') {
      for (const record of over.connections()) hold(access, over, 'restore', record.id, 'backup')
      over.add([
        {
          type: 'setting',
          name: 'restored',
          value: {backupAt, epoch, line, ancestry: ancestry(view, view.setting('restored'), line)}
        }
      ])
      changes.push(
        ...view
          .rows('replicas')
          .filter(row => row.state !== 'removed')
          .map(row => ({table: 'replicas', id: row.id, value: {...row, state: 'removed'}}))
      )
    }
    return {entries: headed(head, over.entries), changes, value: difference(view.connections(), over)}
  }, flushed)
}

// The tombstones, then the journal, then the portal. pick reads inside the transaction, so that a connection whose
// make waits in the queue is in the list. applying is the engine's: it writes what access.applying says, where a
// tombstone counts, and closes the cards, runs and bridges in that append. A portal that does not hear of an end is
// told by the next refresh.
// mark gives entries that stand before the ends: in the same append, or with applying, which adds nothing of its own,
// in an append before it.
async function finish({journal, access, tombstones, portal, workspace, head, applying}, pick, mark = null) {
  const first = view => {
    const ids = pick(view)
    tombstones.add(ids)
    return ids
  }
  if (applying && mark) await journal.transact(view => ({entries: headed(head, mark(view))}), flushed)
  const ids = applying
    ? await applying(first)
    : await journal.transact(view => {
        const marks = mark?.(view) ?? [],
          ids = first(view),
          over = overlay(view)
        for (const id of ids) end(access, over, id)
        return {entries: headed(head, [...marks, ...over.entries]), value: ids}
      }, flushed)
  for (const connection of ids) {
    try {
      await portal?.end({workspace, connection})
    } catch {}
  }
  return ids
}

export async function endConnection({id, ...ports}) {
  let known = true
  await finish(ports, view => {
    const record = view.connection(id)
    known = Boolean(record)
    return record && record.base !== 'ended' ? [id] : []
  })
  return known ? {ok: true} : {ok: false, code: 'not_connected'}
}

// Goals and schedules that name a removed machine are held by the setting machine_removed.<machine> (Contract 5.18).
// A removal sent twice leaves the mark, so that it does not undo a review. One that ends a connection writes it anew.
export async function removeMachine({machine, clock = Date, ...ports}) {
  const connected = view =>
    view
      .connections()
      .filter(record => record.device === machine && record.base !== 'ended')
      .map(record => record.id)
  const name = 'machine_removed.' + machine
  const mark = view =>
    view.setting(name) != null && !connected(view).length ? [] : [{type: 'setting', name, value: {at: clock.now()}}]
  return {ended: await finish(ports, connected, mark)}
}

// A tombstone may not be known yet on a host that was restored and has not read the record.
export function regrantAllowed({view, authority}) {
  const restored = view.setting('restored')
  return restored && restored.epoch === authority.epoch() && !authority.known()
    ? {ok: false, code: 'coordinator_offline'}
    : {ok: true}
}

// The setting that applying the row left holds its time and the newest activity entry of that moment. A row that
// is not applied yet has no end, and a row without a time (an ending made at this host) has nothing in between.
export function between(view, connection, row) {
  const {at, seq} = view.setting('revocation.' + row.id) ?? {at: row.at, seq: Infinity}
  if (at === null || at === undefined) return []
  return view
    .activity()
    .filter(entry => entry.row.connection === connection && entry.at >= at && entry.seq <= seq)
    .map(({seq, at, row: of}) => ({seq, at, ...of}))
}

export function shown(view, connection) {
  const record = view.connection(connection)
  const restored = record?.holds.some(of => of.kind === 'restore')
  return {
    state: recorded.stateOf(view, connection).state,
    backupAt: restored ? (view.setting('restored')?.backupAt ?? null) : null,
    reached: view.activity().some(entry => entry.row.connection === connection)
  }
}
