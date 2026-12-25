// The Usage page of the new shell (Contract 5.10, THE PAGE). The same file runs in the app and in the portal.
import icons from './icons.js'
import {currentUsage, conversationUsage} from './metrics.js'
import {loadingRows, loadingShell} from './loading-shell.js'
import {searchField} from './search-field.js'
import {usageChart} from './usage-chart.js'
import {
  sessionWork,
  hasWorkDetails,
  runReceipt,
  delegatedUsage,
  actorTotals,
  renderUsageInfo,
  money,
  tokens,
  countLabel,
  counts,
  detail,
  reported,
  missing
} from './usage-report.js'

const UNSHARED = "This provider doesn't share usage/limits"
const metricNames = {plan: 'Plan', limits: 'Limits', activity: 'Activity'}

const escape = value =>
  String(value ?? '').replace(
    /[&<>"']/g,
    char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[char]
  )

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

export function mount(host, shell, seed) {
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
  const rows = new Map()
  let field = null,
    ui = null,
    ready = false,
    drawn = '',
    // The chat that was looked at last, where the shell tells it.
    chat = seed?.chat ?? null
  const icon = (key, className) => {
    const holder = node('span')
    holder.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      icons[key] +
      '</svg>'
    const svg = holder.firstElementChild
    if (className) svg.classList.add(className)
    return svg
  }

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
    const body = node('div', 'usage-detail')
    const traced = hasWorkDetails(found)
    const notes = [
      (!traced || found.work.length > 1) && detail(found),
      counts(found),
      reported(found),
      found.unpriced && missing(found)
    ].filter(Boolean)
    for (const text of notes) body.append(...(body.firstChild ? [node('br')] : []), text)
    if (item.chat) {
      const open = button('Open chat ', () => shell.go('chat', item.chat), 'usage-open')
      open.append(icon('ArrowRight'))
      body.append(open)
    }
    for (const old of details.querySelectorAll('.usage-detail, .usage-work')) old.remove()
    details.append(body)
    sessionWork(details, found)
  }
  async function drill(details, item) {
    if (drills.has(item.id)) return drawDrill(details, item, drills.get(item.id))
    const wait = loadingRows(document, 'Loading session', 'compact')
    wait.className += ' usage-detail'
    details.querySelector('.usage-detail')?.remove()
    details.append(wait)
    try {
      const found = await ask('providers.session', {id: item.id}, closing.signal)
      if (disposed) return
      drills.set(item.id, found)
      if (details.open) drawDrill(details, item, found)
    } catch (error) {
      if (disposed) return
      if (error.code === 'not_found') return forget(item.id)
      wait.className = 'usage-detail'
      wait.textContent = 'This session did not load. '
      wait.append(button('Try again', () => drill(details, item), 'usage-open'))
    }
  }
  function forget(id) {
    held = held.filter(item => item.id !== id)
    total = Math.max(0, total - 1)
    opened.delete(id)
    drills.delete(id)
    drawRows()
  }

  function row(item) {
    const details = node('details', 'usage-row')
    const summary = node('summary')
    const sub = [
      names.machine(item.machine),
      names.provider(item.provider),
      item.model,
      when(item.updatedAt),
      chat && item.chat === chat && 'Current chat',
      countLabel(item.total.runs, 'request'),
      item.earlier && 'Counted by the earlier version'
    ]
      .filter(Boolean)
      .join(' · ')
    const title = node('span', 'cut', titleOf(item))
    title.append(node('small', null, sub))
    const used = todayOf(item.total)
    const amount = node('span', null, tokens(used))
    amount.append(node('small', null, 'tokens · ' + money(used)))
    summary.append(title, amount, icon('ChevronDown'))
    details.append(summary)
    details.open = opened.has(item.id)
    if (details.open) drill(details, item)
    details.addEventListener('toggle', () => {
      // A row that left the list toggles for nobody.
      if (!details.isConnected) return
      if (!details.open) return opened.delete(item.id)
      if (opened.has(item.id) && details.querySelector('.usage-detail')) return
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

  // A row whose session did not change stays where it is, with what it holds open and focused.
  function drawRows() {
    const gone = new Set(rows.keys())
    held.forEach((item, i) => {
      gone.delete(item.id)
      let made = rows.get(item.id)
      const current = !!chat && item.chat === chat
      if (made?.item !== item || made.current !== current) {
        const focused = made?.element.contains(document.activeElement)
        const element = row(item)
        made?.element.replaceWith(element)
        rows.set(item.id, (made = {item, current, element}))
        if (focused) element.querySelector('summary').focus()
      }
      if (ui.log.children[i] !== made.element) ui.log.insertBefore(made.element, ui.log.children[i] ?? null)
    })
    for (const id of gone) {
      rows.get(id).element.remove()
      rows.delete(id)
    }
    drawStatus()
  }

  // ------------------------------------------------------------ recent sessions
  const sessions = (input, signal) =>
    ask(
      'providers.sessions',
      {query: input.query || null, cursor: input.cursor ?? null, machine: null, provider: null},
      signal
    )

  function drawStatus() {
    ui.status.textContent = held.length.toLocaleString() + ' of ' + countLabel(total, 'session')
    ui.log.hidden = !held.length
    ui.empty.hidden = !!held.length
    ui.empty.textContent = query ? 'No sessions match this search.' : 'Send a message to see your first session here.'
    ui.more.hidden = !cursor
  }
  function take(found, asked) {
    turn++
    query = asked
    held = found.items
    cursor = found.next
    total = found.total
    drills.clear()
    opened.clear()
    rows.clear()
    ui.log.replaceChildren()
    drawRows()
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
      // The button goes with the last page, and where it had the focus the last row takes it.
      const focused = document.activeElement === ui.more
      drawRows()
      if (!cursor && focused) ui.log.lastElementChild?.querySelector('summary').focus()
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
    held = [...next.values()].sort(newestFirst)
    total = found.total
    if (!joins) {
      // A Load more that is still out goes on from the old cursor, so its answer is dropped.
      turn++
      cursor = at
    }
    drawRows()
  }

  // ------------------------------------------------------------ totals and the chart
  // What that chat used, above the figures. A box that was opened stays open while its numbers move.
  let shown = ''
  function drawCurrent() {
    const state = shell.state(),
      metrics = state?.metrics
    const row = currentUsage(metrics, chat)
    const turn = row && state.chatSessions?.find(s => s.chatId === chat)
    const html = chat && metrics ? conversationUsage(row, turn, escape, delegatedUsage(row, metrics.sessions)) : ''
    if (html === shown) return
    shown = html
    const was = ui.current.querySelector('details')
    ui.current.innerHTML = html
    const box = ui.current.querySelector('details')
    if (box && was) box.open = was.open
  }

  // The three figures in the words of the earlier version, and its AI work under the chart.
  function drawOverview() {
    const all = todayOf(overview.total)
    const stat = (value, label) => {
      const cell = node('div', 'stat')
      cell.append(node('strong', null, value), label)
      return cell
    }
    ui.totals.replaceChildren(
      stat(tokens(all), 'AI tokens'),
      stat(all.calls.toLocaleString(), 'Model calls'),
      stat(money(all), 'API cost · USD')
    )
    drawWork(all)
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

  // Who did the work and with which models, as the state tells it. By machine stands among these, before the way
  // usage is counted.
  function drawWork(all) {
    const {total = all, actors} = shell.state()?.metrics ?? {}
    const next = JSON.stringify([total, actors])
    if (next === drawn) return
    drawn = next
    const focused = ui.machines.contains(document.activeElement) ? document.activeElement : null
    renderUsageInfo(ui.info, total)
    if (actors?.length) ui.info.prepend(actorTotals(actors))
    const section = ui.info.querySelector('.usage-info')
    section.insertBefore(ui.machines, section.querySelector('[data-key="usage-method"]'))
    focused?.focus()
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
    ui = {
      current: node('div'),
      totals: node('div', 'stats usage-summary'),
      chart: node('div', 'up-chart'),
      info: node('div', 'up-info'),
      earlier: node('p', 'meta'),
      log: node('section', 'usage-log'),
      empty: node('p', 'luma-empty'),
      status: node('span'),
      more: button('Load more', more, 'usage-open up-more'),
      machines: node('details', 'up-machines'),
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
    ui.machines.dataset.key = 'usage-machines'
    ui.machines.append(node('summary', null, 'By machine'), ui.machineStrip, ui.providerStrip, ui.panel)
    ui.log.id = 'usage-results'
    ui.log.setAttribute('aria-label', 'Recent sessions')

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
      }
    })
    const box = field.element.querySelector('input')
    box.placeholder = 'Search chats, machines or models'
    const clear = button('Clear', () => {
      field.clear()
      clear.disabled = true
    })
    clear.disabled = true
    field.element.addEventListener('input', () => (clear.disabled = !field.value()))
    field.element.addEventListener('keyup', () => (clear.disabled = !field.value()))
    const find = node('div', 'usage-find usage-search')
    find.append(field.element, clear)
    const heading = node('div', 'usage-heading heading')
    heading.append(node('h3', null, 'Recent sessions'), ui.status)
    ui.status.setAttribute('aria-atomic', 'true')
    const recent = node('div', 'usage-sessions')
    recent.append(heading, find, ui.log, ui.empty, ui.more, ui.earlier)

    const head = node('div', 'library-head')
    head.append(node('h1', null, 'Usage'))
    const title = node('div', 'list-title')
    title.append(node('h2', null, 'Usage'), node('span', 'meta', 'This account · All time'))
    // The portal says it in one line under its head, where "Usage" stands once.
    const totals = shell.surface === 'portal' ? node('h2', 'account-total', 'Account totals · All time') : title
    root.replaceChildren(head, ui.current, totals, ui.totals, ui.chart, ui.info, recent)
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
    const loading = loadingShell(host, {label: 'Loading Usage', kind: 'figures', document})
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
    ready = true
    drawCurrent()
    drawOverview()
    take(first, '')
    drawTabs()
  }

  // One refresh at a time: a burst of live changes asks once more after the one that runs.
  let running = false,
    again = false
  async function refresh() {
    if (!ready) return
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
    update(state, seed) {
      if (disposed) return
      if (seed) chat = seed.chat
      if (ready) {
        drawCurrent()
        drawRows()
      }
      const signal = signalOf(state),
        back = parked,
        changed = signal !== seen
      parked = false
      seen = signal
      if (back || changed) refresh()
    },
    park() {
      parked = true
    },
    dispose() {
      if (disposed) return
      disposed = true
      closing.abort()
      field?.dispose()
      root.remove()
    }
  }
}
