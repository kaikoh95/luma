// @ts-check
// Contract 5.27, part 1: the portal's own record of a workspace. It keeps which host is the coordinator and which
// agent connections were ended, so that an end made at the portal stands while the computer, the portal or both are off.
// Kept: IDs, an epoch, a host key, a statement, transfers and handles. No label, name, address, token, right or content.
//
// RECORDS, what createRecords answers. Every function is a Promise and one transaction. It rejects with an Error whose
// status is 503 where the storage could not be read. owner is the opaque account ID and computer the opaque hash of the
// computer's key: the caller has proved both before it calls.
//   read({owner, workspace})                                                      PORTAL PORT of Contract 4C, with ok and root
//   open({owner, computer, workspace, transfer, kind, from, destination})
//   promote({owner, computer, workspace, transfer, from, to, destination})
//   abort({owner, workspace, transfer})      end({owner, workspace, connection})
//   applied({owner, workspace, ids, epoch})  tell({owner, workspace, epoch, live, route})
//   state({owner, workspace|null}) -> {workspaces}     at of an applied row is the time it was applied
//   disconnect({owner, workspace, connection}) -> {ok:true, id, computer}     computer is whose waiting receive ends
//   pend({workspace, connection, to, reason}) -> {ok:true, id, computer}
//   unlink({owner, computer, link|null}) -> {ok:true, rows}     an account link that ends. A link ID counts once
//   current({route, epoch, handle|null}) -> {ok}                the question of the hosted door (Contract 5.26, 3)
import {createHmac, createPrivateKey, createPublicKey} from 'node:crypto'
import {closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync} from 'node:fs'
import {canonical} from '../../hub/engine-identity.js'

const purpose = 'luma.workspace.record.v1'
const pkcs8 = Buffer.from('302e020100300506032b657004220420', 'hex')
const day = 24 * 60 * 60000
const workspacesOfOneOwner = 8,
  handlesOfOneRecord = 5000,
  liveAtOnce = 200

const tables = {
  record: {
    columns: ['workspace', 'owner', 'computer', 'unlinked', 'epoch', 'machine', 'host_key', 'statement', 'route'],
    key: ['workspace']
  },
  record_transfer: {
    columns: ['workspace', 'id', 'kind', 'start', 'machine', 'host_key', 'aborted', 'promoted'],
    key: ['workspace', 'id']
  },
  record_tombstone: {columns: ['workspace', 'connection'], key: ['workspace', 'connection']},
  record_pending: {
    columns: ['workspace', 'id', 'connection', 'state', 'reason', 'at', 'applied'],
    key: ['workspace', 'id']
  },
  record_live: {columns: ['workspace', 'connection', 'door'], key: ['workspace', 'connection']}
}
const names = /** @type {(keyof typeof tables)[]} */ (Object.keys(tables))

// SIGNING. The key comes from the portal's secret under a purpose of its own, so no cookie and no other proof shares it.
export function signer({secret}) {
  const der = Buffer.concat([pkcs8, createHmac('sha256', secret).update(purpose).digest()])
  const root = createPublicKey(createPrivateKey({key: der, format: 'der', type: 'pkcs8'}))
    .export({format: 'der', type: 'spki'})
    .toString('base64')
  let imported
  return {
    root,
    async sign({workspace, epoch, machine, key}) {
      imported ??= crypto.subtle.importKey('pkcs8', der, 'Ed25519', false, ['sign'])
      const form = Buffer.from(canonical(['luma.host.v1', workspace, epoch, machine, key]))
      const signature = Buffer.from(await crypto.subtle.sign('Ed25519', await imported, form)).toString('base64')
      return {v: 1, workspace, epoch, machine, key, signature}
    }
  }
}

// A storage is {ok, transaction(fn)}. fn gets all(table, match) -> rows, put(table, row), which takes the place of the
// row with the same key, and drop(table, match). It is synchronous, and all of it is kept or none.
const where = match =>
  Object.keys(match)
    .map(column => column + '=?')
    .join(' AND ')

export function sqliteStorage(sql, transactionSync) {
  for (const name of names) {
    const {columns, key} = tables[name]
    sql.exec(`CREATE TABLE IF NOT EXISTS ${name}(${columns.join(',')},PRIMARY KEY(${key.join(',')}))`)
  }
  const table = {
    all: (name, match) => [...sql.exec(`SELECT * FROM ${name} WHERE ${where(match)}`, ...Object.values(match))],
    put(name, row) {
      const {columns} = tables[name]
      sql.exec(
        `INSERT OR REPLACE INTO ${name}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
        ...columns.map(column => row[column])
      )
    },
    drop: (name, match) => void sql.exec(`DELETE FROM ${name} WHERE ${where(match)}`, ...Object.values(match))
  }
  return {ok: true, transaction: fn => transactionSync(() => fn(table))}
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// The Node portal: one file, mode 0600, read once here. One that cannot be read is left as it is and never replaced.
export function fileStorage(path) {
  /** @type {any} */
  let state = null
  try {
    const read = JSON.parse(readFileSync(path, 'utf8'))
    if (read?.v === 1 && names.every(name => Array.isArray(read[name]) && read[name].every(plain))) state = read
  } catch (error) {
    if (error.code === 'ENOENT') state = {v: 1, ...Object.fromEntries(names.map(name => [name, []]))}
  }
  const fits = (row, match) => Object.entries(match).every(([column, value]) => row[column] === value)
  return {
    ok: state !== null,
    transaction(fn) {
      const next = structuredClone(state)
      let changed = false
      fn({
        all: (name, match) => next[name].filter(row => fits(row, match)),
        put(name, row) {
          const {columns, key} = tables[name]
          const kept = Object.fromEntries(columns.map(column => [column, row[column]]))
          const at = next[name].findIndex(one => key.every(column => one[column] === row[column]))
          if (at < 0) next[name].push(kept)
          else next[name][at] = kept
          changed = true
        },
        drop(name, match) {
          next[name] = next[name].filter(row => !fits(row, match))
          changed = true
        }
      })
      if (!changed) return
      const fresh = path + '.new'
      const file = openSync(fresh, 'w', 0o600)
      try {
        writeSync(file, JSON.stringify(next))
        fsyncSync(file)
      } finally {
        closeSync(file)
      }
      renameSync(fresh, path)
      state = next
    }
  }
}

const yes = {ok: true}
const no = code => ({ok: false, code})
const id = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value)
const whole = value => Number.isSafeInteger(value) && value >= 0
const only = (value, fields) => plain(value) && Object.keys(value).length === fields.length
const hostOf = value =>
  only(value, ['machine', 'key']) &&
  id(value.machine) &&
  typeof value.key === 'string' &&
  /^[A-Za-z0-9+/=]{1,200}$/.test(value.key)
const kinds = ['first', 'move', 'restore']
const doors = ['local', 'paired', 'hosted']
const states = ['ended', 'suspended', 'paused']
const routeOf = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

export function createRecords({storage, sign: {root, sign}, clock, random}) {
  // The answer of fn, after its transaction is kept.
  function run(fn) {
    if (!storage.ok) throw Object.assign(new Error('record_unreadable'), {status: 503})
    let answer
    storage.transaction(table => {
      answer = fn(table)
    })
    return answer
  }
  // Another owner's record and one that is not there are one and the same to the caller.
  const owned = (table, owner, workspace) => {
    const [record] = table.all('record', {workspace})
    return record?.owner === owner ? record : null
  }
  const waiting = (table, workspace) => table.all('record_pending', {workspace}).filter(row => row.applied === null)
  const handles = (table, workspace) =>
    ['record_tombstone', 'record_live', 'record_pending'].reduce(
      (count, name) => count + table.all(name, {workspace}).length,
      0
    )
  const buried = (table, workspace, connection) => table.all('record_tombstone', {workspace, connection}).length > 0

  // The one place that adds a pending row, with its tombstone for ended. The same end twice is one row.
  function pending(table, {workspace}, connection, to, reason) {
    const same = waiting(table, workspace).find(row => row.connection === connection && row.state === to)
    if (same) return same.id
    const row = {
      workspace,
      id: random(16).toString('base64url'),
      connection,
      state: to,
      reason,
      at: clock.now(),
      applied: null
    }
    table.put('record_pending', row)
    if (to === 'ended') {
      table.put('record_tombstone', {workspace, connection})
      table.drop('record_live', {workspace, connection})
    }
    return row.id
  }
  const pended = (table, record, connection, to, reason) =>
    handles(table, record.workspace) >= handlesOfOneRecord
      ? no('record_full')
      : {ok: true, id: pending(table, record, connection, to, reason), computer: record.computer}

  const invalid = no('invalid_input'),
    missing = no('record_missing')

  return {
    async read({owner, workspace}) {
      if (!id(workspace)) return invalid
      const answer = run(table => {
        const record = owned(table, owner, workspace)
        if (!record) return missing
        return {
          ok: true,
          epoch: record.epoch,
          host: record.machine === null ? null : {machine: record.machine, key: record.host_key},
          statement: record.statement === null ? null : JSON.parse(record.statement),
          tombstones: table.all('record_tombstone', {workspace}).map(row => row.connection),
          pending: waiting(table, workspace)
            .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
            .map(row => ({id: row.id, connection: row.connection, to: row.state, reason: row.reason, at: row.at})),
          root
        }
      })
      if (!answer.statement) return answer
      // A changed secret made another root: the same fields are signed anew. A signature of Ed25519 has one value.
      const fresh = await sign({workspace, epoch: answer.epoch, ...answer.host})
      if (fresh.signature === answer.statement.signature) return answer
      run(table => {
        const record = owned(table, owner, workspace)
        if (record?.epoch === answer.epoch) table.put('record', {...record, statement: JSON.stringify(fresh)})
      })
      return {...answer, statement: fresh}
    },

    async open({owner, computer, workspace, transfer, kind, from, destination}) {
      if (!(id(workspace) && id(transfer) && kinds.includes(kind) && whole(from) && hostOf(destination))) return invalid
      return run(table => {
        let [record] = table.all('record', {workspace})
        if (record ? record.owner !== owner : kind !== 'first') return missing
        if (!record && table.all('record', {owner}).length >= workspacesOfOneOwner) return no('record_full')
        const [known] = table.all('record_transfer', {workspace, id: transfer})
        if (known?.kind) {
          const same =
            known.kind === kind &&
            known.start === from &&
            known.machine === destination.machine &&
            known.host_key === destination.key
          if (!same) return no('transfer_used')
        }
        record ??= {
          workspace,
          owner,
          computer,
          unlinked: null,
          epoch: 0,
          machine: null,
          host_key: null,
          statement: null,
          route: null
        }
        if (kind === 'first') table.put('record', {...record, computer})
        if (!known?.kind)
          table.put('record_transfer', {
            workspace,
            id: transfer,
            kind,
            start: from,
            machine: destination.machine,
            host_key: destination.key,
            aborted: known?.aborted ?? 0,
            promoted: null
          })
        return yes
      })
    },

    async promote({owner, computer, workspace, transfer, from, to, destination}) {
      if (!(id(workspace) && id(transfer) && whole(from) && whole(to) && hostOf(destination))) return invalid
      const {machine, key} = destination
      const statement = await sign({workspace, epoch: to, machine, key})
      return run(table => {
        const record = owned(table, owner, workspace)
        if (!record) return missing
        const [known] = table.all('record_transfer', {workspace, id: transfer})
        if (!known) return no('transfer_unknown')
        if (known.aborted) return no('transfer_aborted')
        if (known.machine !== machine || known.host_key !== key) return no('transfer_used')
        if (known.promoted !== null)
          return known.start === from && known.promoted === to ? {ok: true, epoch: to, statement} : no('transfer_used')
        if (record.epoch !== from) return no('epoch_moved')
        if (known.start !== from) return no('transfer_used')
        if (to <= from) return no('epoch_moved')
        // The route of the hosted door goes with the old host: the new one tells its own.
        table.put('record', {
          ...record,
          computer,
          epoch: to,
          machine,
          host_key: key,
          statement: JSON.stringify(statement),
          route: null
        })
        table.put('record_transfer', {...known, promoted: to})
        return {ok: true, epoch: to, statement}
      })
    },

    async abort({owner, workspace, transfer}) {
      if (!(id(workspace) && id(transfer))) return invalid
      return run(table => {
        if (!owned(table, owner, workspace)) return missing
        const [known] = table.all('record_transfer', {workspace, id: transfer})
        if (known && known.promoted !== null) return no('transfer_promoted')
        // An abort that comes before its open is kept, and the open then stays aborted.
        const blank = {workspace, id: transfer, kind: null, start: null, machine: null, host_key: null, promoted: null}
        table.put('record_transfer', {...(known ?? blank), aborted: 1})
        return yes
      })
    },

    async end({owner, workspace, connection}) {
      if (!(id(workspace) && id(connection))) return invalid
      return run(table => {
        if (!owned(table, owner, workspace)) return missing
        if (buried(table, workspace, connection)) return yes
        if (handles(table, workspace) >= handlesOfOneRecord) return no('record_full')
        table.put('record_tombstone', {workspace, connection})
        table.drop('record_live', {workspace, connection})
        return yes
      })
    },

    async applied({owner, workspace, ids, epoch}) {
      if (!(id(workspace) && Array.isArray(ids) && ids.length <= handlesOfOneRecord && ids.every(id) && whole(epoch)))
        return invalid
      return run(table => {
        const record = owned(table, owner, workspace)
        if (!record) return missing
        if (epoch < record.epoch) return no('epoch_moved')
        const now = clock.now()
        for (const row of table.all('record_pending', {workspace})) {
          if (row.applied === null) {
            if (ids.includes(row.id)) table.put('record_pending', {...row, applied: now})
          } else if (row.applied <= now - day) table.drop('record_pending', {workspace, id: row.id})
        }
        return yes
      })
    },

    async tell({owner, workspace, epoch, live, route}) {
      const rows =
        Array.isArray(live) &&
        live.length <= liveAtOnce &&
        live.every(row => only(row, ['connection', 'door']) && id(row.connection) && doors.includes(row.door))
      if (!(id(workspace) && whole(epoch) && rows && (route === null || routeOf(route)))) return invalid
      return run(table => {
        const record = owned(table, owner, workspace)
        if (!record) return missing
        if (epoch !== record.epoch) return no('epoch_moved')
        const kept = handles(table, workspace) - table.all('record_live', {workspace}).length
        if (kept + live.length > handlesOfOneRecord) return no('record_full')
        table.drop('record_live', {workspace})
        for (const {connection, door} of live)
          if (!buried(table, workspace, connection)) table.put('record_live', {workspace, connection, door})
        table.put('record', {...record, route})
        return yes
      })
    },

    async state({owner, workspace = null}) {
      if (workspace !== null && !id(workspace)) return invalid
      return run(table => {
        const since = clock.now() - day
        const records = table
          .all('record', {owner})
          .filter(record => workspace === null || record.workspace === workspace)
        return {
          workspaces: records.map(record => {
            const all = table.all('record_pending', {workspace: record.workspace})
            return {
              workspace: record.workspace,
              epoch: record.epoch,
              live: table
                .all('record_live', {workspace: record.workspace})
                .map(({connection, door}) => ({connection, door})),
              pending: all
                .filter(row => row.applied === null)
                .map(row => ({id: row.id, connection: row.connection, to: row.state, at: row.at})),
              applied: all
                .filter(row => row.applied !== null && row.applied > since)
                .map(row => ({id: row.id, connection: row.connection, at: row.applied}))
            }
          })
        }
      })
    },

    async disconnect({owner, workspace, connection}) {
      if (!(id(workspace) && id(connection))) return invalid
      return run(table => {
        const record = owned(table, owner, workspace)
        return record ? pended(table, record, connection, 'ended', 'owner') : missing
      })
    },

    async pend({workspace, connection, to, reason}) {
      if (!(id(workspace) && id(connection) && states.includes(to) && id(reason))) return invalid
      return run(table => {
        const [record] = table.all('record', {workspace})
        return record ? pended(table, record, connection, to, reason) : missing
      })
    },

    // Each live handle of each record of that owner and that computer: ended for the hosted door, suspended for the
    // others. No record is deleted. unlinked keeps the ID of the link, so the same link is not counted twice.
    async unlink({owner, computer, link = null}) {
      return run(table => {
        let rows = 0
        for (const record of table.all('record', {owner})) {
          if (record.computer !== computer || (link !== null && record.unlinked === link)) continue
          for (const {connection, door} of table.all('record_live', {workspace: record.workspace})) {
            pending(table, record, connection, door === 'hosted' ? 'ended' : 'suspended', 'account-link')
            rows++
          }
          if (link !== null) table.put('record', {...record, unlinked: link})
        }
        return {ok: true, rows}
      })
    },

    async current({route, epoch, handle = null}) {
      if (!routeOf(route)) return {ok: false}
      return run(table => {
        const [record] = table.all('record', {route})
        const open =
          record?.epoch === epoch &&
          (handle === null ||
            (!buried(table, record.workspace, handle) &&
              !waiting(table, record.workspace).some(row => row.connection === handle)))
        return {ok: Boolean(open)}
      })
    }
  }
}
