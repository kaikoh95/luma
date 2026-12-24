// The Usage page of the new shell (Contract 5.10, THE PAGE). The same file runs in the app and in the portal.
import {createList} from './list-window.js'
import {loadingShell} from './loading-shell.js'
import {searchField} from './search-field.js'
import {usageChart} from './usage-chart.js'
import {
  sessionWork,
  hasWorkDetails,
  runReceipt,
  money,
  tokens,
  countLabel,
  counts,
  detail,
  reported,
  missing
} from './usage-report.js'

const ROW_HEIGHT = 72,
  LIST_HEIGHT = 480
const UNSHARED = "This provider doesn't share usage/limits"
const metricNames = {plan: 'Plan', limits: 'Limits', activity: 'Activity'}

export async function load() {
  return {mount}
}

function addStyle(document) {
  if (document.querySelector('link[href="/usage-page.css"]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/usage-page.css'
  document.head.append(link)
}

// COUNTS of the view under the names of today's usage, so that today's formatters draw them. A cost is an estimate
// only where it holds more than the provider reported.
function todayOf(total) {
  const usd = total.cost.USD,
    said = total.reported.USD
  return {
    calls: total.calls,
    input: total.input,
    output: total.output,
    cached: total.cacheRead,
    cacheWrite: total.cacheWrite,
    cost: usd / 1e6,
    unpriced: total.unpriced,
    missingUsage: total.unknown,
    measured: Math.max(0, total.calls - total.unknown),
    reportedCosts: total.reported.calls,
    reportedUSD: said / 1e6,
    external: total.reported.calls + total.unpriced + (usd > said ? 1 : 0),
    unavailable: 0,
    failed: 0,
    ms: 0,
    requests: total.runs
  }
}
const receipt = total => runReceipt({usage: todayOf(total)})

const stamp = new Intl.DateTimeFormat([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})
function when(iso) {
  const at = Date.parse(iso)
  return Number.isFinite(at) ? stamp.format(at) : 'Unknown time'
}
function age(iso) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000)
  if (minutes < 1) return 'less than a minute ago'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h ago'
  return Math.floor(minutes / 1440) + ' d ago'
}
const newestFirst = (a, b) =>
  a.updatedAt === b.updatedAt ? a.id.localeCompare(b.id) : a.updatedAt < b.updatedAt ? 1 : -1
const signalOf = state =>
  JSON.stringify([state?.metrics?.total ?? null, state?.devices?.map(d => [d.id, d.online]) ?? null])

export function mount(host, shell) {
  const document = host.ownerDocument,
    view = document.defaultView
  addStyle(document)

  const node = (tag, className, text) => {
    const made = document.createElement(tag)
    if (className) made.className = className
    if (text != null) made.textContent = text
    return made
  }
  const button = (text, press, className) => {
    const made = node('button', className, text)
    made.type = 'button'
    made.addEventListener('click', press)
    return made
  }
  function ask(entry, input, signal) {
    const client = shell.engine
    if (!client) return Promise.reject(Error('closed'))
    return client.call(entry, input, {signal})
  }

  const root = node('div', 'usage-page')
  const closing = new view.AbortController()
  let disposed = false,
    parked = false,
    place = null,
    seen = signalOf(shell.state())
  let overview = null,
    providers = null
  // The sessions held for the query, newest first. The list reads these and asks the door for nothing by itself,
  // so that a further page comes with Load more alone.
  let held = [],
    cursor = null,
    total = 0,
    query = '',
    turn = 0
  const opened = new Set(),
    drills = new Map()
  let list = null,
    field = null,
    sizes = null,
    ui = null

  // ------------------------------------------------------------ one session and its drill-down
  const names = {
    machine: id =>
      providers?.machines.find(m => m.id === id)?.name ?? overview?.machines.find(m => m.id === id)?.name ?? id,
    provider: id => {
      for (const machine of providers?.machines ?? []) {
        const found = machine.providers.find(p => p.provider === id)
        if (found) return found.label
      }
      return id
    }
  }
  const titleOf = item => item.title || (item.chat ? 'Chat' : 'Session') + ' · ' + item.id.slice(0, 6)

  function drawDrill(details, item, found) {
    const body = node('div', 'up-drill')
    const traced = hasWorkDetails(found)
    const notes = [
      (!traced || found.work.length > 1) && detail(found),
      counts(found),
      reported(found),
      found.unpriced && missing(found)
    ].filter(Boolean)
    for (const text of notes) body.append(node('p', null, text))
    if (item.chat) body.append(button('Open chat', () => shell.go('chat', item.chat), 'up-open'))
    details.querySelector('.up-drill')?.remove()
    details.querySelector('.usage-work')?.remove()
    details.append(body)
    sessionWork(details, found)
  }
  async function drill(details, item) {
    if (drills.has(item.id)) return drawDrill(details, item, drills.get(item.id))
    const wait = node('p', 'up-drill', 'Loading…')
    wait.setAttribute('role', 'status')
    details.querySelector('.up-drill')?.remove()
    details.append(wait)
    try {
      const found = await ask('providers.session', {id: item.id}, closing.signal)
      if (disposed) return
      drills.set(item.id, found)
      if (details.open) drawDrill(details, item, found)
    } catch (error) {
      if (disposed) return
      if (error.code === 'not_found') return forget(item.id)
      wait.textContent = 'This session did not load. '
      wait.append(button('Try again', () => drill(details, item)))
    }
  }
  function forget(id) {
    held = held.filter(item => item.id !== id)
    total = Math.max(0, total - 1)
    opened.delete(id)
    drills.delete(id)
    list.remove(id)
    drawStatus()
  }

  function row(item) {
    const details = node('details', 'up-session')
    const summary = node('summary')
    const sub = [
      names.machine(item.machine),
      names.provider(item.provider),
      item.model,
      when(item.updatedAt),
      item.earlier && 'Counted by the earlier version'
    ]
      .filter(Boolean)
      .join(' · ')
    summary.append(
      node('strong', null, titleOf(item)),
      node('span', 'up-sub', sub),
      node('span', 'up-amount', receipt(item.total))
    )
    details.append(summary)
    details.open = opened.has(item.id)
    if (details.open) drill(details, item)
    details.addEventListener('toggle', () => {
      // A row that left the list toggles for nobody.
      if (!details.isConnected) return
      if (!details.open) return opened.delete(item.id)
      if (opened.has(item.id) && details.querySelector('.up-drill')) return
      opened.add(item.id)
      drill(details, item)
    })
    details.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !details.open) return
      event.preventDefault()
      event.stopPropagation()
      details.open = false
      summary.focus()
    })
    return details
  }

  // ------------------------------------------------------------ recent sessions
  const sessions = (input, signal) =>
    ask(
      'providers.sessions',
      {query: input.query || null, cursor: input.cursor ?? null, machine: null, provider: null},
      signal
    )

  function drawStatus() {
    ui.status.textContent = !held.length
      ? query
        ? 'No session matches.'
        : 'No sessions yet.'
      : 'Showing ' + held.length + ' of ' + countLabel(total, 'session')
    ui.more.hidden = !cursor
  }
  function sizeList() {
    const rows = ui.recent.querySelector('.luma-rows')
    const tall = parseFloat(rows?.style.height) || held.length * ROW_HEIGHT
    ui.recent.style.height = Math.min(LIST_HEIGHT, held.length ? tall : 0) + 'px'
  }
  function take(found, asked) {
    turn++
    query = asked
    held = found.items
    cursor = found.next
    total = found.total
    drills.clear()
    opened.clear()
    drawStatus()
    sizeList()
  }
  async function more() {
    if (!cursor || ui.more.getAttribute('aria-disabled') === 'true') return
    const mine = turn
    ui.more.setAttribute('aria-disabled', 'true')
    try {
      const found = await sessions({query, cursor}, closing.signal)
      if (disposed || mine !== turn) return
      const known = new Set(held.map(item => item.id))
      held = held.concat(found.items.filter(item => !known.has(item.id)))
      cursor = found.next
      total = found.total
      sizeList()
      await list.refresh()
      // The button goes with the last page, and where it had the focus the last row takes it.
      const focused = document.activeElement === ui.more
      drawStatus()
      if (!cursor && focused) list.focus(held.at(-1).id)
    } catch {
      if (!disposed && mine === turn) ui.status.textContent = 'Load more did not work. Press it again.'
    } finally {
      ui.more.removeAttribute('aria-disabled')
    }
  }
  // New and changed sessions come in from the top, as far as the first row that stands unchanged. The rows held are
  // always one run from the newest down to cursor, with nothing left out.
  async function freshen() {
    const mine = turn,
      asked = query,
      before = new Map(held.map(item => [item.id, item.updatedAt]))
    const came = []
    let at = null,
      found,
      met = false
    do {
      found = await sessions({query: asked, cursor: at}, closing.signal)
      if (disposed || mine !== turn) return
      came.push(...found.items)
      at = found.next
      met = found.items.some(item => before.get(item.id) === item.updatedAt)
    } while (at && !met && came.length <= held.length)
    // Read now, not before the requests: Load more may have added rows meanwhile, and a session may be gone. What
    // came joins them where it reaches a row that stood. Else, and where it is the whole list, it takes their place.
    const joins = met && at
    const standing = new Map(held.map(item => [item.id, item]))
    const next = new Map(joins ? standing : [])
    for (const item of came) {
      const old = standing.get(item.id)
      const same = old && old.updatedAt === item.updatedAt && old.title === item.title
      if (!same) drills.delete(item.id)
      next.set(item.id, same ? old : item)
    }
    const rows = [...next.values()].sort(newestFirst)
    const changed = rows.length !== held.length || rows.some((item, i) => item !== held[i])
    total = found.total
    if (!joins) {
      // A Load more that is still out goes on from the old cursor, so its answer is dropped.
      turn++
      cursor = at
    }
    if (changed) {
      held = rows
      sizeList()
      await list.refresh()
    }
    drawStatus()
  }

  // ------------------------------------------------------------ totals and the chart
  function drawOverview() {
    const all = todayOf(overview.total)
    const stat = (label, value) => {
      const cell = node('div', 'up-stat')
      cell.append(node('strong', null, value), node('span', null, label))
      return cell
    }
    ui.totals.replaceChildren(
      stat('AI calls', all.calls.toLocaleString()),
      stat('Tokens', tokens(all)),
      stat('Cost', money(all))
    )
    const said = reported(all)
    ui.reported.textContent = said
    ui.reported.hidden = !said
    const days = overview.days
    usageChart(ui.chart, {
      today: days.at(-1).day,
      since: days[0].day,
      days: days.map(({day, total}) => {
        const {reportedUSD, requests, ...fields} = todayOf(total)
        return {date: day, requests, ...fields}
      })
    })
    // What the total holds and no session does. The imported sessions stand in the list by themselves.
    ui.earlier.hidden = !overview.unlisted
    if (overview.unlisted) ui.earlier.textContent = 'Earlier usage · ' + receipt(overview.unlisted)
  }

  // ------------------------------------------------------------ a tab for each machine and provider
  let machine = null,
    provider = null,
    readingTurn = 0

  // The listed machines, and any other that Luma counted something for.
  function machineTabs() {
    const listed = providers.machines.map(m => ({id: m.id, name: m.name, online: m.online}))
    for (const counted of overview.machines)
      if (!listed.some(m => m.id === counted.id)) listed.push({id: counted.id, name: counted.name, online: null})
    return listed.filter(m => providerTabs(m.id).length)
  }
  function providerTabs(id) {
    const found = new Map()
    for (const p of providers.machines.find(m => m.id === id)?.providers ?? [])
      if (p.state.found === 'yes') found.set(p.provider, p.label)
    for (const p of overview.machines.find(m => m.id === id)?.providers ?? [])
      if (!found.has(p.provider)) found.set(p.provider, names.provider(p.provider))
    return [...found].map(([id, name]) => ({id, name}))
  }

  function tablist(strip, items, selected, choose) {
    const focused = strip.contains(document.activeElement) ? document.activeElement.dataset.id : null
    strip.replaceChildren(
      ...items.map(item => {
        const tab = button(item.name, () => choose(item.id), 'up-tab')
        tab.setAttribute('role', 'tab')
        tab.id = 'up-' + strip.dataset.level + '-' + item.id
        tab.dataset.id = item.id
        tab.setAttribute('aria-selected', String(item.id === selected))
        tab.setAttribute('aria-controls', 'up-panel')
        tab.tabIndex = item.id === selected ? 0 : -1
        return tab
      })
    )
    strip.onkeydown = event => {
      const i = items.findIndex(item => item.id === event.target.dataset.id)
      const to = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: items.length - 1}[event.key]
      if (i < 0 || to === undefined) return
      event.preventDefault()
      const next = items[(to + items.length) % items.length]
      choose(next.id)
      strip.querySelector('[aria-selected="true"]')?.focus()
    }
    if (focused !== null) [...strip.children].find(tab => tab.dataset.id === focused)?.focus()
  }

  function drawTabs() {
    if (!providers) {
      ui.machines.hidden = true
      return
    }
    const machines = machineTabs()
    ui.machines.hidden = !machines.length
    if (!machines.length) return
    if (!machines.some(m => m.id === machine)) machine = (machines.find(m => m.id === providers.own) ?? machines[0]).id
    const offered = providerTabs(machine)
    if (!offered.some(p => p.id === provider)) provider = offered[0].id
    tablist(
      ui.machineStrip,
      machines.map(m => ({id: m.id, name: m.online === false ? m.name + ' · offline' : m.name})),
      machine,
      id => {
        machine = id
        drawTabs()
      }
    )
    tablist(ui.providerStrip, offered, provider, id => {
      provider = id
      drawTabs()
    })
    ui.panel.setAttribute('aria-labelledby', 'up-provider-' + provider)
    drawPanel()
  }

  function drawPanel() {
    const pair = machine + '\n' + provider
    const mine = ++readingTurn
    const current = () => !disposed && mine === readingTurn
    // The reading that stands stays while the same pair is read again.
    if (ui.panel.dataset.pair !== pair) {
      ui.panel.dataset.pair = pair
      const wait = node('p', null, 'Reading…')
      wait.setAttribute('role', 'status')
      ui.reading.replaceChildren(wait)
    }
    const counted = overview.machines.find(m => m.id === machine)?.providers.find(p => p.provider === provider)
    ui.counted.replaceChildren(node('h3', null, 'Counted by Luma'))
    if (counted) {
      const said = reported(todayOf(counted.total))
      ui.counted.append(
        node('p', 'up-amount', receipt(counted.total)),
        node('p', 'up-sub', [countLabel(counted.total.runs, 'run'), said].filter(Boolean).join(' · '))
      )
    } else ui.counted.append(node('p', 'up-sub', 'Nothing counted yet.'))

    const input = {machine, provider}
    const name = names.machine(machine)
    const fail = error => {
      if (!current()) return
      if (error.code === 'not_owner') {
        ui.reading.replaceChildren(
          node('p', 'up-sub', 'No provider account reading is available to you for this machine.')
        )
        return
      }
      const line = node('p', null, 'This reading did not load. ')
      line.setAttribute('role', 'alert')
      line.append(button('Try again', drawPanel))
      ui.reading.replaceChildren(line)
    }
    // What is held shows at once, and the reading that may be asked for follows.
    ask('providers.limits', {...input, refresh: false}, closing.signal)
      .then(found => {
        if (!current()) return
        drawReading(found, name)
        return ask('providers.limits', {...input, refresh: true}, closing.signal).then(next => {
          if (current()) drawReading(next, name)
        })
      })
      .catch(fail)
  }

  function drawReading(found, name) {
    const out = [node('p', 'up-sub', 'From ' + name)]
    const last = found.at ? 'Last reading ' + age(found.at) : 'No reading yet'
    if (found.state === 'offline') out.push(node('p', 'up-state', name + ' is offline. ' + last + '.'))
    else if (found.state === 'stale') out.push(node('p', 'up-state', 'Stale reading. ' + last + '.'))
    else if (found.state === 'reported') out.push(node('p', 'up-state', 'Read ' + age(found.at)))
    else out.push(node('p', 'up-state', 'Unavailable'))
    if (found.plan) out.push(node('p', 'up-plan', 'Plan: ' + found.plan))
    // An account that the provider did not tell is never taken for another one.
    if (found.account && found.windows.some(w => w.scope === 'account'))
      out.push(node('p', 'up-sub', "Shared across this account's machines"))
    if (found.windows.length) {
      const windows = node('ul', 'up-windows')
      for (const window of found.windows) {
        const item = node('li')
        const scope = window.scope === 'model' ? 'Model: ' + (window.model ?? 'not named') : 'Account-wide'
        const used =
          window.usedPercent != null
            ? window.usedPercent + '% used'
            : window.used != null
              ? [
                  window.used.toLocaleString(),
                  window.limit != null && 'of ' + window.limit.toLocaleString(),
                  window.unit,
                  'used'
                ]
                  .filter(Boolean)
                  .join(' ')
              : 'Use not reported'
        item.append(node('strong', null, window.label), node('span', 'up-sub', scope), node('span', 'up-amount', used))
        if (window.usedPercent != null) {
          const bar = node('progress')
          bar.max = 100
          bar.value = Math.max(0, Math.min(100, window.usedPercent))
          bar.setAttribute('aria-label', window.label + ' · ' + used)
          item.append(bar)
        }
        item.append(
          node('span', 'up-sub', window.resetsAt ? 'Resets ' + when(window.resetsAt) : 'Reset time not reported')
        )
        windows.append(item)
      }
      out.push(windows)
    }
    for (const metric of found.missing)
      out.push(node('p', 'up-missing', (metricNames[metric] ?? metric) + ': ' + UNSHARED))
    if (found.view?.url.startsWith('https://')) {
      const link = node('a', 'up-view', found.view.label)
      link.href = found.view.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      out.push(link)
    }
    ui.reading.replaceChildren(...out)
  }

  // ------------------------------------------------------------ the page
  function build() {
    const section = (title, className) => {
      const made = node('section', className)
      made.setAttribute('aria-label', title)
      made.append(node('h2', null, title))
      return made
    }
    ui = {
      totals: node('div', 'up-totals'),
      reported: node('p', 'up-sub'),
      chart: node('div', 'up-chart'),
      earlier: node('p', 'up-sub'),
      recent: node('div', 'up-recent'),
      status: node('p', 'up-sub'),
      more: button('Load more', more, 'up-more'),
      machines: section('By machine', 'up-machines'),
      machineStrip: node('div', 'up-tabs'),
      providerStrip: node('div', 'up-tabs'),
      panel: node('div', 'up-panel'),
      reading: node('div', 'up-reading'),
      counted: node('div', 'up-counted')
    }
    ui.status.setAttribute('role', 'status')
    for (const [strip, level, label] of [
      [ui.machineStrip, 'machine', 'Machine'],
      [ui.providerStrip, 'provider', 'Provider']
    ]) {
      strip.setAttribute('role', 'tablist')
      strip.setAttribute('aria-label', label)
      strip.dataset.level = level
    }
    ui.panel.id = 'up-panel'
    ui.panel.setAttribute('role', 'tabpanel')
    ui.panel.append(ui.reading, ui.counted)
    ui.machines.append(ui.machineStrip, ui.providerStrip, ui.panel)

    field = searchField({
      label: 'Search sessions',
      document,
      async search(asked, signal) {
        try {
          return await sessions({query: asked}, signal)
        } catch (error) {
          if (!signal.aborted && !disposed)
            ui.status.textContent = 'Search did not work. Change the search to try again.'
          throw error
        }
      },
      show(found, asked) {
        if (disposed) return
        take(found, asked)
        list.search(asked)
      }
    })
    const recent = section('Recent sessions', 'up-sessions')
    recent.append(field.element, ui.status, ui.recent, ui.more, ui.earlier)

    ui.recent.addEventListener('keydown', event => {
      if (!event.target.classList.contains('luma-row') || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      const details = event.target.querySelector('details')
      details.open = !details.open
    })
    const head = node('div', 'library-head')
    head.append(node('h1', null, 'Usage'))
    root.replaceChildren(head, ui.totals, ui.reported, ui.chart, recent, ui.machines)
  }

  async function read(signal) {
    return Promise.all([
      ask('providers.usage', {}, signal),
      // A member has counts of their own and no provider account.
      ask('providers.list', {}, signal).catch(error => {
        if (error.code === 'not_owner') return null
        throw error
      })
    ])
  }

  async function start() {
    const loading = loadingShell(host, {label: 'Loading Usage', rows: 5, document})
    let first
    try {
      const [both, page] = await Promise.all([read(closing.signal), sessions({query: ''}, closing.signal)])
      ;[overview, providers] = both
      first = page
    } catch {
      if (!disposed) loading.fail('Usage did not load.', start)
      return
    }
    if (disposed) return
    build()
    loading.ready(root)
    drawOverview()
    take(first, '')
    list = createList(ui.recent, {
      label: 'Recent sessions',
      document,
      height: ROW_HEIGHT,
      page: async () => ({items: held, next: null}),
      key: item => item.id,
      row
    })
    // The box follows its rows up to its bound, so that five rows leave no hole and many scroll inside it.
    sizes = new view.MutationObserver(sizeList)
    sizes.observe(ui.recent.querySelector('.luma-rows'), {attributes: true, attributeFilter: ['style']})
    drawTabs()
  }

  // One refresh at a time: a burst of live changes asks once more after the one that runs.
  let running = false,
    again = false
  async function refresh() {
    if (!list) return
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        const [next] = await Promise.all([read(closing.signal), freshen()])
        if (disposed) return
        ;[overview, providers] = next
        drawOverview()
        if (!parked) drawTabs()
      } while (again)
    } catch (error) {
      // What stands stays, and the next change tries again.
      if (!disposed) console.error(error)
    } finally {
      running = false
    }
  }

  start()

  return {
    update(state) {
      if (disposed) return
      const signal = signalOf(state),
        back = parked,
        changed = signal !== seen
      parked = false
      seen = signal
      if (back && list && place) list.restore(place).catch(() => {})
      if (back || changed) refresh()
    },
    park() {
      parked = true
      place = list?.place() ?? null
    },
    dispose() {
      if (disposed) return
      disposed = true
      closing.abort()
      sizes?.disconnect()
      list?.dispose()
      field?.dispose()
      root.remove()
    }
  }
}
