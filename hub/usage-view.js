// Contract 5.10, THE VIEW: what Luma counted, read from the journal's usage rows and the imported block. It writes
// nothing and is pure over the view, but for the day that "today" is.
import {createHash} from 'node:crypto'
import {execution} from '../web/usage-report.js'
import {sessionSearch} from '../web/usage-search.js'

const day = 86400000
export const providers = {
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  xai: 'Grok',
  'ollama-custom': 'Ollama endpoint',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  llamacpp: 'llama.cpp',
  apple: 'Apple Intelligence',
  codex: 'Codex CLI',
  claude: 'Claude Code',
  'gemini-cli': 'Gemini CLI'
}
// Today's meter has one name of its own for a provider.
const todayNames = {'gemini-cli': 'geminiCLI'}
const newNames = {geminiCLI: 'gemini-cli'}
const actors = {provider: 'machine', child: 'delegated', learning: 'other'}
const counted = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']
const number = value => (typeof value === 'number' ? value : 0)
// A call is unknown only where it gave no number of tokens: the parts beside input and output are often not told.
const uncounted = use => typeof use.input !== 'number' || typeof use.output !== 'number'
const dayOf = ms => new Date(ms).toISOString().slice(0, 10)
const refuse = (code, status) => {
  throw Object.assign(Error(code), {code, status})
}

// ---------------------------------------------------------------- the counts of Contract 5.10
const none = () => ({
  calls: 0,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  cost: {USD: 0},
  reported: {calls: 0, USD: 0},
  unpriced: 0,
  unknown: 0,
  runs: 0
})
function plus(total, more) {
  for (const [key, value] of Object.entries(more))
    if (typeof value === 'number') total[key] += value
    else plus(total[key], value)
  return total
}
const totalOf = list => list.reduce(plus, none())
// What the total holds beyond the part, count by count and never below 0.
const beyond = (total, part) =>
  Object.fromEntries(
    Object.entries(total).map(([key, value]) => [
      key,
      typeof value === 'number' ? Math.max(0, value - part[key]) : beyond(value, part[key])
    ])
  )
function countsOf(row) {
  const price = row.price === 'unpriced' ? null : row.price
  const reported = price?.basis === 'reported'
  return {
    calls: 1,
    ...Object.fromEntries(counted.map(key => [key, number(row.use[key])])),
    cost: {USD: price?.amount ?? 0},
    reported: {calls: Number(reported), USD: reported ? price.amount : 0},
    unpriced: Number(!price),
    unknown: Number(uncounted(row.use)),
    runs: Number(row.first)
  }
}
// A bucket of today's usage, as the earlier version counted it.
const earlierCounts = old => ({
  calls: number(old.calls),
  input: number(old.input),
  cacheRead: number(old.cached),
  cacheWrite: number(old.cacheWrite),
  output: number(old.output),
  reasoning: 0,
  cost: {USD: Math.round(number(old.cost) * 1e6)},
  reported: {calls: number(old.reportedCosts), USD: Math.round(number(old.reportedUSD) * 1e6)},
  unpriced: number(old.unpriced),
  unknown: number(old.missingUsage),
  runs: number(old.requests)
})

// ---------------------------------------------------------------- the counters under today's names
const counters = [
  'requests',
  'calls',
  'input',
  'output',
  'cost',
  'failed',
  'ms',
  'measured',
  'cached',
  'cacheWrite',
  'external',
  'unpriced',
  'missingUsage',
  'unavailable',
  'reportedCosts',
  'reportedUSD'
]
// The counters alone, each a number that is not below 0: never another field of what was stored.
function runUsage(source) {
  const out = Object.fromEntries(counters.map(key => [key, 0]))
  for (const key of counters) if (Number.isFinite(source[key]) && source[key] >= 0) out[key] = source[key]
  return out
}
const earlierWork = source => (counters.some(key => source[key]) ? [{actor: 'earlier', ...runUsage(source)}] : [])
function todayCounts(row) {
  const {input, output, cacheRead, cacheWrite, source} = row.use
  const known = !uncounted(row.use)
  const price = row.price === 'unpriced' ? null : row.price
  const reported = price?.basis === 'reported'
  const read = number(cacheRead),
    write = number(cacheWrite),
    split = read + write <= number(input)
  return runUsage({
    requests: Number(row.first),
    calls: 1,
    input: number(input),
    output: number(output),
    cost: (price?.amount ?? 0) / 1e6,
    failed: Number(row.failed),
    ms: row.ms,
    measured: Number(known && source === 'provider'),
    cached: split ? read : 0,
    cacheWrite: split ? write : 0,
    external: Number(row.external || !price || reported),
    unpriced: Number(!price),
    missingUsage: Number(!known),
    reportedCosts: Number(reported),
    reportedUSD: reported ? price.amount / 1e6 : 0
  })
}
function increment(total, counts) {
  for (const [key, value] of Object.entries(counts)) total[key] = (total[key] || 0) + value
}
// The bounds and the folding of the usage that the phone and Windows apps read.
function byModel(owner, model, counts, limit) {
  const models = (owner.models ??= [])
  const index = models.findIndex(
    item => item.provider === model.provider && item.model === model.model && item.local === model.local
  )
  const bucket = index < 0 ? {...model} : models.splice(index, 1)[0]
  increment(bucket, counts)
  models.unshift(bucket)
  if (models.length > limit) {
    let earlier = models.at(-1)
    if (earlier.provider !== 'other') models.push((earlier = {provider: 'other', model: 'Earlier models', local: true}))
    while (models.length > limit) increment(earlier, runUsage(models.splice(-2, 1)[0]))
    earlier.local = !earlier.external
  }
  owner.model = model.model
}
function byWork(session, item, counts) {
  const work = (session.work ??= [])
  const same = other =>
    ['actor', 'kind', 'host', 'target', 'parentChatId', 'provider', 'model'].every(key => other[key] === item[key]) &&
    JSON.stringify(other.execution) === JSON.stringify(item.execution)
  const index = work.findIndex(other => !other.rolled && same(other))
  const found = index < 0 ? {...item} : work.splice(index, 1)[0]
  increment(found, counts)
  found.updatedAt = item.updatedAt
  work.unshift(found)
}
function foldWork(session) {
  const work = session.work
  if (!work || work.length <= 8) return
  const rest = work.splice(7)
  const parent = rest[0].parentChatId
  const older =
    parent && rest.every(item => item.parentChatId === parent)
      ? {actor: 'delegated', parentChatId: parent, rolled: true}
      : {actor: 'earlier'}
  for (const item of rest) increment(older, runUsage(item))
  work.push(older)
}
const modelLabel = row => (providers[row.provider] ?? row.provider) + (row.model ? ' · ' + row.model : '')
// One row of the journal into a session of today's form and, where given, into its account total.
function addTo(session, row, names, total) {
  const counts = todayCounts(row),
    updatedAt = new Date(row.at).toISOString()
  const settings = execution({model: row.model, effort: row.effort, permission: row.permission})
  const model = {provider: todayNames[row.provider] ?? row.provider, model: modelLabel(row), local: row.local}
  const host = names.machine(row.machine)
  increment(session, counts)
  byModel(session, model, counts, 4)
  if (total) {
    increment(total, counts)
    byModel(total, model, counts, 16)
  }
  if (settings) session.execution = settings
  else delete session.execution
  byWork(
    session,
    {
      actor: row.actor ?? (row.child && !row.connected ? 'delegated' : (actors[row.kind] ?? 'luma')),
      kind: row.runKind === 'schedule' ? 'schedule' : 'chat',
      host,
      target: host,
      ...(row.parent ? {parentChatId: row.parent} : {}),
      provider: providers[row.provider] ?? row.provider,
      model: model.model,
      execution: settings,
      updatedAt
    },
    counts
  )
  if (!(session.updatedAt > updatedAt)) session.updatedAt = updatedAt
}
const newSession = row => ({
  id: row.chat ?? row.run,
  category: row.chat ? 'Chat' : 'Model',
  ...runUsage({}),
  models: [],
  work: [],
  here: false
})

// ---------------------------------------------------------------- reading the journal
function routeOf(view, row) {
  if (row.kind === 'provider') {
    const found = view.launch(row.call)
    const {machine, provider, model, effort, permission} = found?.launch ?? {}
    return {
      machine,
      provider,
      model,
      effort,
      permission,
      type: 'cli',
      failed: found?.settled?.receipt.outcome === 'failed',
      ms: found?.settled ? found.settled.at - found.at : 0
    }
  }
  const found = view.call(row.call)
  const {host: machine, provider, model, effort, type} = found?.route ?? {}
  return {
    machine,
    provider,
    model,
    effort,
    type,
    failed: !!found?.settled && !['answered', 'cancelled'].includes(found.settled.outcome),
    ms: found?.settled ? found.settled.at - found.at : 0
  }
}
function derive(view, entries) {
  // A call counts once: the newest row of it, at the place of the first.
  const byCall = new Map()
  for (const entry of entries) byCall.set(entry.row.call, entry)
  const runs = new Map(),
    seen = new Set()
  const runOf = id => {
    if (!runs.has(id)) {
      const run = view.run(id)
      runs.set(id, {
        chat: run?.chat ?? null,
        kind: run?.kind,
        child: !!run?.parent,
        parent: run?.parent ? (view.run(run.parent)?.chat ?? null) : null,
        standing: run ? view.operation(run.operation)?.admission?.standing : undefined
      })
    }
    return runs.get(id)
  }
  return [...byCall.values()].map(({at, row}) => {
    const {requester, price} = row
    const run = runOf(row.run),
      route = routeOf(view, row)
    const connection = requester.kind === 'connection' ? requester.id : requester.origin?.connection
    const first = !seen.has(row.run)
    seen.add(row.run)
    return {
      at,
      use: row,
      price,
      first,
      requester,
      connected: !!connection,
      child: run.child,
      account: requester.account,
      owner: run.standing === 'owner',
      actor: connection ? (view.connection(connection)?.label ?? null) : null,
      kind: row.kind,
      run: row.run,
      chat: run.chat,
      runKind: run.kind,
      parent: run.parent,
      machine: route.machine ?? 'unknown',
      provider: route.provider ?? 'unknown',
      model: route.model && route.model !== 'undisclosed' ? route.model : null,
      effort: route.effort,
      permission: route.permission,
      local: route.type === 'local',
      external: route.type !== 'local',
      failed: route.failed,
      ms: Math.max(0, Math.round(route.ms))
    }
  })
}

export function createUsageView({names, own = () => null}) {
  const kept = new WeakMap()
  // The rows are worked out again only when the newest usage entry has moved, or an imported block has come. A view
  // without activitySeq can say that only by its whole activity list.
  function read(view) {
    const usage = () => view.activity().filter(entry => entry.kind === 'usage')
    let entries
    const seq = view.activitySeq?.('usage') ?? (entries = usage()).at(-1)?.seq ?? 0
    const block = view.row('texts', 'text_usage')
    const key = seq + ' ' + (block?.sha ?? '')
    let data = kept.get(view)
    if (data?.key !== key) {
      data = {key, rows: derive(view, entries ?? usage()), accounts: block?.text ? JSON.parse(block.text).accounts : {}}
      kept.set(view, data)
    }
    return data
  }
  // The block calls the owner 'owner', whatever ID the engine has for that account. No member reads that one.
  function accountOf(data, {account, standing}) {
    const name = standing === 'owner' ? 'owner' : account === 'owner' ? null : account
    return {
      rows: data.rows.filter(row => row.account === account),
      old: name !== null && Object.hasOwn(data.accounts, name) ? data.accounts[name] : null
    }
  }
  // Today calls the coordinator 'mac', and the engine knows it by the ID of the host.
  const machineOf = stored => (stored === 'mac' ? (own() ?? stored) : stored)

  function engineSessions(rows) {
    const groups = new Map()
    for (const row of rows) {
      const id = (row.chat ?? row.run) + ':' + row.machine + ':' + row.provider
      let group = groups.get(id)
      if (!group) groups.set(id, (group = {id, rows: []}))
      group.rows.push(row)
    }
    return [...groups.values()].map(({id, rows}) => {
      const newest = rows.reduce((a, b) => (b.at >= a.at ? b : a))
      return {
        id,
        chat: newest.chat,
        machine: newest.machine,
        provider: newest.provider,
        model: newest.model,
        at: new Date(newest.at).toISOString(),
        earlier: false,
        rows
      }
    })
  }
  // Today's sessions have their own IDs end in ':earlier', because the same chat may go on under the engine.
  function earlierSessions(old) {
    const used = new Map()
    return (old?.sessions ?? []).map(row => {
      const stored = row.work?.[0]?.host ?? row.sender ?? 'unknown'
      const listed = row.models?.[0]
      const provider = newNames[listed?.provider] ?? listed?.provider ?? 'unknown'
      const model = row.execution?.model ?? listed?.model?.split(' · ')[1] ?? null
      const base = row.id + ':' + stored + ':' + provider + ':earlier',
        nth = (used.get(base) ?? 0) + 1
      used.set(base, nth)
      return {
        id: nth > 1 ? base + nth : base,
        chat: row.category === 'Chat' ? row.id : null,
        machine: machineOf(stored),
        provider,
        model,
        at: row.updatedAt ?? '',
        earlier: true,
        source: row
      }
    })
  }
  const sessionsOf = ({rows, old}) => [...engineSessions(rows), ...earlierSessions(old)]
  const titleOf = session => (session.chat ? (names.chat(session.chat) ?? null) : null)

  // Every model of a session and every chat that handed work to it, not the newest alone.
  function wordsOf(session) {
    const {earlier, source, rows} = session
    const models = earlier
      ? [session.model, source.execution?.model, ...(source.models ?? []).map(item => item.model)]
      : rows.map(row => row.model)
    const parents = earlier ? (source.work ?? []).map(item => item.parentChatId) : rows.map(row => row.parent)
    const titles = [...new Set(parents)].map(id => (id ? names.chat(id) : null))
    return [titleOf(session), ...titles, providers[session.provider], ...new Set(models)]
  }

  function matching(list, query) {
    if (!query) return list
    // The folding and the word rule are those of today's search.
    const entries = sessionSearch(
      list.map(session => ({
        id: session.id,
        category: session.earlier ? session.source.category : session.chat ? 'Chat' : 'Model',
        model: names.machine(session.machine),
        execution: {model: session.provider},
        models: wordsOf(session).map(model => ({model: model ?? ''}))
      }))
    )
    return list.filter((session, i) => entries[i].match(query))
  }

  function sessions(view, {account, standing, cursor = null, query = '', machine = null, provider = null, limit = 5}) {
    if (
      [cursor, query, machine, provider].some(value => value != null && typeof value !== 'string') ||
      !Number.isInteger(limit) ||
      limit < 1
    )
      refuse('invalid_input', 400)
    const filter = createHash('sha256')
      .update(JSON.stringify([account, query || '', machine || '', provider || '']))
      .digest('hex')
      .slice(0, 24)
    let after = null
    if (cursor != null) {
      try {
        after = JSON.parse(Buffer.from(cursor, 'base64url').toString())
      } catch {
        after = null
      }
      if (!Array.isArray(after) || after[0] !== filter || typeof after[1] !== 'string' || typeof after[2] !== 'string')
        refuse('invalid_input', 400)
    }
    const order = (a, b) => (a.at === b.at ? a.id.localeCompare(b.id) : a.at < b.at ? 1 : -1)
    const list = matching(
      sessionsOf(accountOf(read(view), {account, standing})).filter(
        session => (!machine || session.machine === machine) && (!provider || session.provider === provider)
      ),
      query
    ).sort(order)
    const rest = after ? list.filter(session => order(session, {at: after[1], id: after[2]}) > 0) : list
    const page = rest.slice(0, Math.min(limit, 25)),
      last = page.at(-1)
    return {
      total: list.length,
      next:
        rest.length > page.length
          ? Buffer.from(JSON.stringify([filter, last.at, last.id])).toString('base64url')
          : null,
      items: page.map(session => ({
        id: session.id,
        chat: session.chat,
        title: titleOf(session),
        machine: session.machine,
        provider: session.provider,
        model: session.model,
        updatedAt: session.at,
        earlier: session.earlier,
        total: session.earlier ? earlierCounts(session.source) : totalOf(session.rows.map(countsOf))
      }))
    }
  }

  function overview(view, who) {
    const {rows, old} = accountOf(read(view), who)
    const earlier = old?.total ? earlierCounts(old.total) : null
    const oldDays = new Map((old?.timeline?.days ?? []).map(row => [row.date, row]))
    const now = Date.now()
    const days = Array.from({length: 30}, (_, i) => {
      const date = dayOf(now - (29 - i) * day)
      const before = oldDays.has(date) ? earlierCounts(oldDays.get(date)) : null
      const total = totalOf(rows.filter(row => dayOf(row.at) === date).map(countsOf))
      return {day: date, total: before ? plus(total, before) : total, earlier: before}
    })
    const machines = new Map()
    for (const row of rows) {
      if (!machines.has(row.machine)) machines.set(row.machine, new Map())
      const found = machines.get(row.machine)
      if (!found.has(row.provider)) found.set(row.provider, none())
      plus(found.get(row.provider), countsOf(row))
    }
    const total = totalOf(rows.map(countsOf))
    // 'Earlier usage' is this part alone: the imported sessions are listed by sessions, which is paged.
    const unlisted = earlier && beyond(earlier, totalOf((old.sessions ?? []).map(earlierCounts)))
    return {
      total: earlier ? plus(total, earlier) : total,
      earlier,
      unlisted,
      days,
      machines: [...machines]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, found]) => ({
          id,
          name: names.machine(id),
          providers: [...found].sort(([a], [b]) => a.localeCompare(b)).map(([provider, total]) => ({provider, total}))
        }))
    }
  }

  function session(view, {account, standing, id}) {
    const found = sessionsOf(accountOf(read(view), {account, standing})).find(item => item.id === id)
    if (!found) refuse('not_found', 404)
    if (found.earlier) {
      const {sender, ...row} = structuredClone(found.source)
      const named = value => names.machine(machineOf(value))
      return {
        ...row,
        here: false,
        work: (row.work ?? []).map(({host, target, ...item}) => ({
          ...item,
          ...(host === undefined ? {} : {host: named(host)}),
          ...(target === undefined ? {} : {target: named(target)})
        }))
      }
    }
    const out = newSession(found.rows[0])
    for (const row of found.rows) addTo(out, row, names)
    return out
  }

  // What the earlier version counted for one account, in the form that the phone and Windows apps read. A machine
  // is named only where it is known, and only the device that sent a session sees which chat it came from.
  function earlierAnswer(old, self) {
    const named = stored => {
      const id = machineOf(stored),
        name = names.machine(id)
      return name === id ? null : name
    }
    const total = runUsage(old?.total ?? {})
    const last = dayOf(Date.now()),
      from = dayOf(Date.now() - 29 * day)
    const log = old?.timeline
    return {
      total: {...structuredClone(old?.total ?? {}), ...total},
      actors: structuredClone(old?.actors ?? earlierWork(total)),
      sessions: (old?.sessions ?? []).map(({sender, ...row}) => {
        const here = sender === self
        return {
          ...structuredClone(row),
          here,
          work: (row.work ?? earlierWork(row)).map(({host, target, parentChatId, ...item}) => ({
            ...item,
            ...(named(host) ? {host: named(host)} : {}),
            ...(named(target) ? {target: named(target)} : {}),
            ...(here && parentChatId ? {parentChatId} : {})
          }))
        }
      }),
      ...(log && !(log.since > last)
        ? {
            timeline: {
              today: last,
              since: log.since,
              days: (log.days ?? [])
                .filter(row => row.date >= from && row.date <= last)
                .map(row => ({date: row.date, ...runUsage(row)}))
            }
          }
        : {})
    }
  }

  // THE USAGE ANSWER of the phone and Windows apps, made of the view alone: what the earlier version counted for
  // this account, once, and each row of the engine on top of it. self is the device that asks, under today's ID,
  // and provider the name of the model that answers it now.
  function answer(view, {account, standing, self, provider}) {
    const data = read(view)
    const {rows: mine, old} = accountOf(data, {account, standing})
    // The owner's are the rows whose operation was admitted with standing owner, whoever the requester was.
    const rows = standing === 'owner' ? data.rows.filter(row => row.owner) : mine
    const here = requester =>
      requester.kind === 'coordinator' ? self === 'mac' : requester.kind === 'device' && requester.id === self
    const out = earlierAnswer(old, self)
    const last = dayOf(Date.now()),
      from = dayOf(Date.now() - 29 * day)
    const touched = new Set(),
      added = new Set()
    for (const row of rows) {
      const id = row.chat ?? row.run
      let found = out.sessions.find(item => item.id === id)
      if (!found) {
        out.sessions.push((found = newSession(row)))
        added.add(found)
      }
      // A session of the earlier version keeps its own word on where it is.
      if (added.has(found) && here(row.requester)) found.here = true
      touched.add(found)
      const actor = row.child ? 'delegated' : row.connected ? 'other' : (actors[row.kind] ?? 'luma')
      let overall = out.actors.find(item => item.actor === actor)
      if (!overall) out.actors.push((overall = {actor, ...runUsage({})}))
      increment(overall, todayCounts(row))
      addTo(found, row, names, out.total)
      const date = dayOf(row.at)
      if (date < from || date > last) continue
      const log = (out.timeline ??= {today: last, since: date, days: []})
      if (date < log.since) log.since = date
      let bucket = log.days.find(item => item.date === date)
      if (!bucket) log.days.push((bucket = {date, ...runUsage({})}))
      increment(bucket, todayCounts(row))
    }
    for (const item of touched) foldWork(item)
    // Only a session that is here names a parent. A later row can make one here, so this comes last.
    for (const item of out.sessions) if (!item.here) for (const work of item.work ?? []) delete work.parentChatId
    out.timeline?.days.sort((a, b) => a.date.localeCompare(b.date))
    out.sessions = out.sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 250)
    return {...out, estimated: (out.total.measured || 0) < out.total.calls, currency: 'USD', provider}
  }

  return Object.freeze({overview, sessions, session, answer})
}
