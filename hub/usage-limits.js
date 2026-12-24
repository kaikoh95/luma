// Contract 5.10, THE PROVIDER'S OWN READING. Nothing is read before the owner
// says yes: on stays false in the product.
import {createHmac, randomBytes} from 'node:crypto'
import {run} from './agent-cli.js'

const views = {
  codex: {label: 'Codex usage', url: 'https://chatgpt.com/codex/settings/usage'},
  claude: {label: 'Claude usage', url: 'https://claude.ai/settings/usage'}
}
const every = ['plan', 'limits', 'activity']
const ASK_AFTER = 60000,
  STALE_AFTER = 15 * 60000
// One salt for a start: digests of one account match until the next start.
const salt = randomBytes(32)

const text = value =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value)
    ? value
    : null
const number = value => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  return Number.isFinite(n) ? n : null
}
const time = seconds => {
  const date = new Date(number(seconds) === null ? NaN : number(seconds) * 1000)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}
const span = minutes =>
  !(minutes > 0)
    ? ''
    : minutes % 1440 === 0
      ? ' · ' + minutes / 1440 + ' d'
      : minutes % 60 === 0
        ? ' · ' + minutes / 60 + ' h'
        : ' · ' + minutes + ' min'

// Only the fields named here leave the provider's answer.
function limitsOf(result) {
  const byId = result.rateLimitsByLimitId
  const buckets =
    byId && Object.keys(byId).length
      ? Object.entries(byId)
      : result.rateLimits
        ? [[result.rateLimits.limitId, result.rateLimits]]
        : []
  let plan = text(result.rateLimits?.planType)
  const windows = []
  for (const [key, bucket] of buckets) {
    const limitId = text(bucket?.limitId) ?? text(key)
    if (!limitId) continue
    plan ??= text(bucket.planType)
    const name = text(bucket.limitName)
    // The main limit is the account's own. A further one that has a name is a model's.
    const model = limitId !== 'codex' ? name : null
    const add = (kind, label, values) =>
      windows.push({
        id: limitId + ':' + kind,
        label,
        scope: model ? 'model' : 'account',
        model,
        usedPercent: null,
        used: null,
        limit: null,
        unit: null,
        ...values
      })
    for (const kind of ['primary', 'secondary']) {
      const window = bucket[kind]
      if (number(window?.usedPercent) === null) continue
      add(kind, (name ?? limitId) + span(window.windowDurationMins), {
        usedPercent: number(window.usedPercent),
        resetsAt: time(window.resetsAt)
      })
    }
    const own = bucket.individualLimit
    if (own) {
      const left = number(own.remainingPercent)
      add('individual', name ?? limitId, {
        usedPercent: left === null ? null : 100 - left,
        used: number(own.used),
        limit: number(own.limit),
        unit: text(own.unit),
        resetsAt: time(own.resetsAt)
      })
    }
  }
  return {plan, windows}
}

const packet = (id, method, params) => JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n'
const asked = {2: 'account/rateLimits/read', 3: 'account/usage/read', 4: 'account/read'}

function lookup() {
  const decoder = new TextDecoder('utf-8', {fatal: true})
  const waiting = new Set([2, 3, 4])
  let tail = '',
    initialized = false
  const found = {plan: null, windows: [], activity: false, account: null, answered: false}
  return {
    found,
    input: packet(1, 'initialize', {clientInfo: {name: 'luma', version: '1'}}),
    read(chunk, stdin) {
      const lines = (tail + decoder.decode(chunk, {stream: true})).split('\n')
      tail = lines.pop()
      for (const line of lines) {
        if (!line.trim() || !waiting.size) continue
        const {id, method, result, error} = JSON.parse(line)
        if (method || id == null) continue
        if (!initialized) {
          if (id !== 1 || error || !result) throw Error()
          initialized = true
          stdin.write(
            packet(undefined, 'initialized', {}) +
              packet(2, asked[2]) +
              packet(3, asked[3]) +
              packet(4, asked[4], {refreshToken: false})
          )
          continue
        }
        // A refused method leaves its metric missing and the others as they are.
        if (!waiting.delete(id)) continue
        if (!error && result) {
          if (id === 2) {
            Object.assign(found, limitsOf(result))
            found.answered = true
          }
          if (id === 3) {
            found.activity = !!(result.summary || result.dailyUsageBuckets)
            found.answered = true
          }
          if (id === 4) {
            const account = text(result.workspaceRouting?.chatgptAccountId)
            if (account) found.account = createHmac('sha256', salt).update(account).digest('hex').slice(0, 24)
          }
        }
        if (!waiting.size) stdin.end()
      }
    }
  }
}

// Both are handed in, with the guards of the caller's own lookup: this file
// finds no program and starts none by itself.
export function codexReader({find, start} = {}) {
  if (typeof find !== 'function' || typeof start !== 'function') throw TypeError('codexReader needs find and start')
  return async () => {
    const entry = await find('codex')
    if (!entry?.file) throw Error('codex is not installed')
    const exchange = lookup(),
      {found} = exchange
    // What was answered before the program stopped or ran out of time stands.
    // With neither method answered the reading failed, however the program ended.
    await run(
      start,
      entry.file,
      [
        'app-server',
        '--listen',
        'stdio://',
        '-c',
        'analytics.enabled=false',
        '--disable',
        'hooks',
        '--disable',
        'plugins'
      ],
      {home: entry.home, timeout: 4000, exchange}
    ).catch(() => {})
    if (!found.answered) throw Error('codex answered nothing')
    const missing = every.filter((metric, i) => ![found.plan, found.windows.length, found.activity][i])
    return {plan: found.plan, windows: found.windows, missing, account: found.account}
  }
}

export function createLimitsReader({readers = {}, clock, on = false}) {
  const pairs = new Map()
  const pair = (machine, provider) => {
    const key = JSON.stringify([machine, provider])
    if (!pairs.has(key)) pairs.set(key, {askedAt: null, pending: null, last: null})
    return pairs.get(key)
  }
  const reader = provider =>
    on && Object.hasOwn(views, provider) && Object.hasOwn(readers, provider) ? readers[provider] : null
  return {
    read(machine, provider) {
      const info = readers.machine?.(machine)
      if (!info?.own) return {ok: false, code: 'not_owner'}
      const unread = {
        machine,
        provider,
        at: null,
        state: 'unavailable',
        account: null,
        plan: null,
        windows: [],
        missing: [...every],
        view: views[provider] ? {...views[provider]} : null
      }
      // A paired machine has no reader of its own, and the host's account is not its.
      if (!info.host || !reader(provider)) return unread
      const {last} = pair(machine, provider)
      const state = !info.online
        ? 'offline'
        : !last
          ? 'unavailable'
          : clock.now() - Date.parse(last.at) > STALE_AFTER
            ? 'stale'
            : 'reported'
      return {...unread, ...structuredClone(last), state}
    },
    refresh(machine, provider) {
      const info = readers.machine?.(machine),
        ask = reader(provider)
      if (!ask || !info?.own || !info.host || !info.online) return Promise.resolve()
      const entry = pair(machine, provider)
      if (entry.pending) return entry.pending
      if (entry.askedAt !== null && clock.now() - entry.askedAt < ASK_AFTER) return Promise.resolve()
      entry.askedAt = clock.now()
      entry.pending = Promise.resolve()
        .then(() => ask(machine))
        .then(({plan, windows, missing, account}) => {
          entry.last = {at: new Date(clock.now()).toISOString(), account, plan, windows, missing}
          // A failed reading leaves the last one, which grows stale by its own time.
        })
        .catch(() => {})
        .finally(() => {
          entry.pending = null
        })
      return entry.pending
    }
  }
}
