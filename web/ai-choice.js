// @ts-check
// Which AI may Luma use: one row for each that was found, drawn on a request's card and on Home. The yes it takes
// is the one that Luma intelligence keeps.
import ICONS from './icons.js'
import {linkStyle} from './request-card.js'

const DISMISSED = 'luma.aiLineDismissed'
// The hub can still be looking for programs at the first draw: a list with none to allow is read again, a few times.
const AGAIN_MS = [500, 1000, 2000, 4000, 8000]
const listed = names => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0])

// What providers.list says could answer after a yes: nothing where an AI can answer already.
export function toAllow({on, machines}) {
  const none = {machine: null, found: [], unable: []}
  const rows = machines.flatMap(machine => machine.providers.map(provider => ({machine, provider})))
  const could = ({provider}) =>
    provider.type !== 'phone' &&
    provider.holds.includes('reasoning-only') &&
    provider.state.ready !== 'no' &&
    provider.state.available !== 'no'
  if (!on || rows.some(row => could(row) && row.provider.state.allowed === 'yes')) return none
  const found = rows
    .filter(row => could(row) && row.provider.type !== 'local')
    .map(({machine, provider}) => ({
      id: `${machine.id}/${provider.provider}`,
      machine: machine.id,
      machineName: machine.name,
      provider: provider.provider,
      type: provider.type,
      label: provider.label,
      to: provider.to
    }))
  return {...none, found}
}

// The one quiet line above the message box of Home, with its cross. It asks to set up Luma intelligence, or says
// which AI was found and opens the same choice as the card. stand(visible) says whether the message box is the page.
export function aiHomeLine(shell, {document = globalThis.document, store = globalThis.localStorage} = {}) {
  const element = document.createElement('div')
  element.className = 'luma-ai-home'
  element.hidden = true
  let visible = false,
    filled = false
  const show = () => {
    element.hidden = !(visible && filled)
  }
  const press = (icons, words, run) => {
    const made = document.createElement('button')
    made.type = 'button'
    for (const [name, text] of [[icons[0]], [null, words], [icons[1]]]) {
      if (name) {
        const mark = document.createElement('span')
        mark.setAttribute('aria-hidden', 'true')
        mark.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`
        made.append(mark)
      } else if (text) made.append(text)
    }
    made.addEventListener('click', run)
    return made
  }
  const gone = () => {
    filled = false
    element.replaceChildren()
    show()
  }
  const setUp = () => {
    const view = /** @type {any} */ (document.defaultView)
    view.dispatchEvent(new view.CustomEvent('lumaAgentSetup'))
  }

  /** @param {number[]} waits */
  async function load([wait, ...later]) {
    if (store.getItem(DISMISSED)) return
    const listedNow = await shell.engine.call('providers.list', {})
    const needed = toAllow(listedNow)
    const answers = listedNow.machines.some(machine =>
      machine.providers.some(provider => provider.state.allowed === 'yes' && provider.state.ready !== 'no')
    )
    // A list that is still being read is read again.
    if (!needed.found.length && wait) setTimeout(() => load(later).catch(() => {}), wait)
    if (answers) return gone()
    linkStyle(document)
    const names = listed([...new Set(needed.found.map(row => row.label))])
    const words = needed.found.length ? `Luma found ${names}. Choose which it may use.` : 'Set up Luma intelligence'
    const open = () => {
      if (!needed.found.length) return setUp()
      const {node} = aiChoice(document, needed, {
        allow: async row => {
          const name = `providers.consent.${row.machine}.${row.provider}`
          await shell.engine.call('providers.choose', {name, value: {name: row.label, to: row.to}})
          gone()
        },
        other: setUp
      })
      element.replaceChildren(node)
    }
    const cross = press(['X'], '', () => {
      store.setItem(DISMISSED, '1')
      gone()
    })
    cross.setAttribute('aria-label', 'Dismiss Luma intelligence introduction')
    element.replaceChildren(press(['Sparkles', 'ChevronRight'], words, open), cross)
    filled = true
    show()
  }
  load(AGAIN_MS).catch(() => {})
  const stand = next => {
    visible = next
    show()
  }
  return {element, stand}
}

// Where the text goes once the owner says yes to this provider of the machine named from.
export function consentWhere(provider, from) {
  if (provider.type === 'api') return `Text that Luma sends goes from ${from} to ${provider.label}.`
  const where = `Text that Luma sends goes from ${from} to the provider of ${provider.label}, through that program under your own sign-in.`
  if (provider.type !== 'cli') return where
  return `${where} It works with its own tools and settings, as when you use it yourself.`
}

// The rows of what Luma found on the machine that is drawn for: {machine, found, unable}, as a card's ai has them.
// allow(row) gives the yes, other() opens Luma intelligence.
export function aiChoice(document, {machine, found, unable}, {allow, other}) {
  const make = (tag, text, name) => {
    const made = document.createElement(tag)
    if (text !== undefined) made.textContent = text
    if (name) made.className = name
    return made
  }
  const button = (word, run) => {
    const made = make('button', word)
    made.type = 'button'
    made.addEventListener('click', run)
    return made
  }
  const box = make('div', undefined, 'luma-ai-choice')
  box.setAttribute('role', 'group')
  box.setAttribute('aria-label', 'Which AI may Luma use?')
  const buttons = []
  if (!found.length && !unable.length)
    box.append(
      make(
        'p',
        `Luma has found no AI on ${machine}. Install one, start a local model, or add a connection in Luma intelligence.`
      )
    )
  else box.append(make('h3', 'Which AI may Luma use?'))
  for (const row of found) {
    const made = button('Allow', () => allow(row))
    made.setAttribute('aria-label', `Allow ${row.label} on ${row.machineName}`)
    buttons.push(made)
    const line = make('div', undefined, 'luma-ai-row')
    line.append(
      make('strong', `${row.label} on ${row.machineName}`),
      make('p', consentWhere(row, row.machineName)),
      made
    )
    box.append(line)
  }
  for (const row of unable) {
    const line = make('div', undefined, 'luma-ai-row')
    line.append(
      make('strong', `${row.label} on ${row.machineName}`),
      make('p', `${row.reason ?? 'It cannot answer now.'} Set it right on ${row.machineName}, then ask again.`)
    )
    box.append(line)
  }
  box.append(button(found.length || unable.length ? 'Other AI' : 'Open Luma intelligence', other))
  return {node: box, buttons}
}
