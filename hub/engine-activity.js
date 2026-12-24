// @ts-check
// Contract L: the activity log. A row holds enumerated words, numbers and opaque IDs, never content.
import {limits, refusal, states} from './engine-contract.js'

const day = 86400000,
  minute = 60000
const rowFields = 'connection action target state receipt route count address'.split(' ')
const addressFields = 'domain digest length'.split(' ')
const usageFields = 'requester run call kind input cacheRead cacheWrite output reasoning source price'.split(' ')
const routes = ['direct', 'relay', 'hosted', 'bridge', 'none']
const usageKinds = ['turn', 'retry', 'child', 'learning', 'provider']
// The codes of a limit, which a refused row of a connection keeps.
const limitCodes = ['limit_reached', 'budget_reached', 'unpriced_route']
// The route of a row, from the via of the admission.
const routeOf = {
  app: 'direct',
  local: 'direct',
  portal: 'relay',
  device: 'relay',
  paired: 'relay',
  hosted: 'hosted',
  bridge: 'bridge',
  schedule: 'none'
}
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)
// The last two labels of a host at most, which is never more than the registrable domain, or an IP literal whole.
const domain = value =>
  typeof value === 'string' &&
  (/^[A-Za-z0-9_-]{1,63}(\.[A-Za-z0-9_-]{1,63})?$/.test(value) ||
    /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(value) ||
    (/^\[[0-9A-Fa-f.]*:[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*\]$/.test(value) && value.length <= 47))
// A host may end with the dot of the root, which a row does not keep.
const rootless = row =>
  typeof row?.address?.domain === 'string' && row.address.domain.endsWith('.')
    ? {...row, address: {...row.address, domain: row.address.domain.slice(0, -1)}}
    : row
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// The path of the first field that is unknown or missing, else null.
const closed = (value, fields, at) => {
  if (!isObject(value)) return at
  const extra = Object.keys(value).find(name => !fields.includes(name))
  const missing = fields.find(name => value[name] === undefined)
  return (extra ?? missing) ? at + '.' + (extra ?? missing) : null
}
const first = (at, checks) => {
  const failed = Object.entries(checks).find(([, ok]) => !ok)
  return failed ? at + '.' + failed[0] : null
}

function wrongRow(row) {
  const shape = closed(row, rowFields, 'row')
  if (shape) return shape
  const bad = first('row', {
    connection: opaque(row.connection),
    action: opaque(row.action),
    target: opaque(row.target),
    state: states.includes(row.state),
    receipt: opaque(row.receipt),
    route: routes.includes(row.route),
    count: Number.isInteger(row.count) && row.count >= 1
  })
  if (bad || row.address === null) return bad
  return (
    closed(row.address, addressFields, 'row.address') ??
    first('row.address', {
      domain: domain(row.address.domain),
      digest: opaque(row.address.digest),
      length: Number.isInteger(row.address.length) && row.address.length >= 0
    })
  )
}

const wrongUsage = row => closed(row, usageFields, 'row') ?? first('row', {kind: usageKinds.includes(row.kind)})

const written = (kind, row) => ({entries: [{type: 'activity', kind, row}]})
const checked = (kind, row, wrong) => {
  const at = wrong(row)
  return at ? {ok: false, code: 'invalid_input', at, entries: []} : written(kind, row)
}

const ownerSurface = requester =>
  ['coordinator', 'web'].includes(requester.kind) &&
  requester.account.standing === 'owner' &&
  requester.origin === 'none'

// What makes stored entries one row of the log: reads by connection, action and minute, and traffic with no
// connection by day. Every other entry is a row of its own.
const rowOf = ({seq, at, kind, row}) => {
  if (kind === 'read') return [kind, row.connection, row.action, Math.floor(at / minute)].join(' ')
  if (kind === 'refused' && row.connection === 'none') return [kind, Math.floor(at / day)].join(' ')
  return seq
}

export function createActivity({clock, secret}) {
  return Object.freeze({
    effect(row) {
      return checked('effect', rootless(row), wrongRow)
    },
    read(row) {
      return checked('read', rootless(row), wrongRow)
    },
    usage(row) {
      return checked('usage', row, wrongUsage)
    },
    refused(view, {code, connection, door, count = 1}) {
      return written('refused', {
        connection,
        action: 'none',
        target: 'none',
        state: refusal(code).state,
        receipt: 'none',
        route: routeOf[door],
        count,
        address: null,
        ...(connection !== 'none' && limitCodes.includes(code) ? {code} : {})
      })
    },
    // A rolled row shows the newest of its entries, with their counts summed.
    list(view, requester) {
      if (!ownerSurface(requester)) return []
      const since = clock.now() - limits.activityDays * day
      const rows = new Map()
      for (const entry of view.activity()) {
        if (entry.kind === 'usage' || entry.at < since) continue
        const name = rowOf(entry),
          count = (rows.get(name)?.count ?? 0) + entry.row.count
        rows.set(name, {seq: entry.seq, at: entry.at, ...entry.row, count})
      }
      return [...rows.values()].sort((a, b) => a.seq - b.seq)
    },
    log(code, ids) {
      console.error(['luma', opaque(code) ? code : 'unknown', ...ids.filter(opaque)].join(' '))
    }
  })
}
