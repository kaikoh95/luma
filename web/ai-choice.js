// @ts-check
// Which AI may Luma use: one row for each that was found, drawn on a request's card and on Home. The yes it takes
// is the one that Luma intelligence keeps.
import {linkStyle} from './request-card.js'

const SEEN = 'luma.aiFound'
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

// The one quiet line above the message box of Home. It is shown once, counted when a person could see it, and it
// opens the same choice as the card. stand(visible) says whether the message box is the page now.
export function aiHomeLine(shell, {document = globalThis.document, store = globalThis.localStorage} = {}) {
  const element = document.createElement('div')
  element.className = 'luma-ai-home'
  let drawn = false
  const seen = () => {
    if (drawn && !element.hidden) store.setItem(SEEN, '1')
  }

  /** @param {number[]} waits */
  async function load([wait, ...later]) {
    if (store.getItem(SEEN)) return
    const needed = toAllow(await shell.engine.call('providers.list', {}))
    if (!needed.found.length) {
      if (wait) setTimeout(() => load(later).catch(() => {}), wait)
      return
    }
    linkStyle(document)
    const names = listed([...new Set(needed.found.map(row => row.label))])
    const line = document.createElement('button')
    line.type = 'button'
    line.textContent = `Luma found ${names}. Choose which it may use.`
    line.addEventListener('click', () => {
      const {node} = aiChoice(document, needed, {
        allow: async row => {
          const name = `providers.consent.${row.machine}.${row.provider}`
          await shell.engine.call('providers.choose', {name, value: {name: row.label, to: row.to}})
          element.remove()
        },
        other: () => {
          const view = /** @type {any} */ (document.defaultView)
          view.dispatchEvent(new view.CustomEvent('lumaAgentSetup'))
        }
      })
      element.replaceChildren(node)
    })
    element.replaceChildren(line)
    drawn = true
    seen()
  }
  load(AGAIN_MS).catch(() => {})
  const stand = visible => {
    element.hidden = !visible
    seen()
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
