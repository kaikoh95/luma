import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fakeDocument} from './dom.js'

// The page imports its icons by the path the server serves them from.
registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier === '/icons.js' ? new URL('../../web/icons.js', import.meta.url).href : specifier, context)
})

const order = ['chats', 'browsers', 'notes', 'goals', 'schedules', 'workflows', 'clipboard', 'universes', 'pool']
const portalNames = {notes: 'organizer', clipboard: 'clips', pool: 'machines'}

const matches = (node, selector) =>
  selector.split(',').some(one => {
    const last = one.trim().split(/\s+/).at(-1)
    if (last.startsWith('#')) return node.id === last.slice(1)
    const attributes = [...last.matchAll(/\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)]
    return (
      attributes.length > 0 &&
      attributes.every(
        ([, name, value]) => name in node.attributes && (value === undefined || node.attributes[name] === value)
      )
    )
  })

function element(id, attributes = {}) {
  const node = {
    id,
    attributes,
    dataset: {},
    hints: [],
    clicks: 0,
    disabled: false,
    hidden: false,
    setAttribute: (name, value) => (node.attributes[name] = value),
    append: hint => node.hints.push(hint),
    closest: () => null,
    click: () => node.clicks++
  }
  return node
}

// The portal opens pages when its desk shows and its sign-in does not.
const portalParts = {'#desk': {hidden: false}, '#connect': {hidden: true}}

let loads = 0
async function surface(t, portal) {
  const names = [...order, 'usage', 'settings', 'advanced']
  const buttons = Object.fromEntries(
    names.map(key => [key, element('', portal ? {'data-nav': portalNames[key] ?? key} : {'data-do': key})])
  )
  buttons.home = portal ? element('workspace-home') : element('', {'data-do': 'overview'})
  buttons.fresh = portal ? element('new-chat') : element('', {'data-do': 'new'})
  const all = Object.values(buttons)
  const find = selector => all.find(node => matches(node, selector)) ?? null
  const rail = {
    id: portal ? 'rail' : '',
    querySelector: selector => (selector === '[data-sidebar]' ? null : find(selector)),
    querySelectorAll: selector => all.filter(node => matches(node, selector)),
    closest: () => null,
    contains: () => false
  }
  const listeners = {}
  const listen = (type, run) => (listeners[type] ??= []).push(run)
  const globals = {
    navigator: {platform: 'MacIntel'},
    window: {addEventListener: listen},
    document: {
      documentElement: {dataset: {}, hasAttribute: () => false, removeAttribute() {}},
      querySelector: selector => (selector.startsWith('#rail') ? rail : (portalParts[selector] ?? null)),
      getElementById: id => all.find(node => node.id === id) ?? null,
      createElement: () => element('', {}),
      addEventListener: listen
    }
  }
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]))
  }
  await import(`../../web/sidebar.js?load=${++loads}`)
  const press = (code, modifiers = {metaKey: true}, target = {}) => {
    const event = {
      code,
      key: code.replace(/^(Digit|Numpad|Key)/, '').toLowerCase(),
      altKey: false,
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      ...modifiers,
      target,
      prevented: false,
      getModifierState: () => false,
      preventDefault: () => (event.prevented = true),
      stopPropagation() {}
    }
    for (const run of listeners.keydown) run(event)
    return event
  }
  const menu = detail => {
    for (const run of listeners.lumaSidebar) run({detail})
  }
  return {buttons, press, menu}
}

for (const portal of [false, true]) {
  const where = portal ? 'in the portal' : 'on the page'

  test(`1 to 7 as today, 8 Universes, 9 Constellation with ⌘ or Ctrl and with Alt+Shift, ${where}. A letter for Constellation stays as today`, async t => {
    const {buttons, press} = await surface(t, portal)
    order.forEach((key, i) => {
      for (const modifiers of [{metaKey: true}, {ctrlKey: true}, {altKey: true, shiftKey: true}]) {
        const before = buttons[key].clicks
        assert.equal(press(`Digit${i + 1}`, modifiers).prevented, true)
        assert.equal(buttons[key].clicks, before + 1, `${i + 1} opens ${key}`)
      }
    })
    const before = buttons.pool.clicks
    press('KeyC', {metaKey: true, shiftKey: true})
    press('KeyC', {altKey: true, shiftKey: true})
    assert.equal(buttons.pool.clicks, before + 2)
  })

  test(`Advanced and Usage are visible with no badge and no aria-keyshortcuts. ⌘0 reaches the browser: the event is not prevented, ${where}`, async t => {
    const {buttons, press} = await surface(t, portal)
    for (const key of ['advanced', 'usage']) {
      assert.deepEqual(buttons[key].hints, [])
      assert.equal(buttons[key].attributes['aria-keyshortcuts'], undefined)
    }
    assert.equal(press('Digit0').prevented, false)
    assert.equal(buttons.usage.clicks, 0)
  })

  test(`the Mac menu opens Advanced and Usage by their names, and they get no badge, ${where}`, async t => {
    const {buttons, menu} = await surface(t, portal)
    menu('advanced')
    menu('usage')
    menu('account')
    for (const [name, node] of Object.entries(buttons)) {
      assert.equal(node.clicks, name === 'advanced' || name === 'usage' ? 1 : 0, name)
    }
    for (const key of ['advanced', 'usage']) {
      assert.deepEqual(buttons[key].hints, [])
      assert.equal(buttons[key].attributes['aria-keyshortcuts'], undefined)
    }
  })

  test(`each badge equals its binding, and no binding names two places, ${where}`, async t => {
    const {buttons} = await surface(t, portal)
    const places = new Map()
    for (const [name, node] of Object.entries(buttons)) {
      for (const binding of node.attributes['aria-keyshortcuts']?.split(' ') ?? []) {
        assert.equal(places.get(binding), undefined, binding)
        places.set(binding, name)
      }
    }
    order.forEach((key, i) => {
      assert.equal(buttons[key].hints.length, 1)
      assert.equal(buttons[key].hints[0].dataset.hotkey, `⌘${i + 1}`)
      assert.equal(places.get(`Meta+${i + 1}`), key)
    })
  })
}

test('in a text field and in the terminal a key does what it did before', async t => {
  const {buttons, press} = await surface(t, false)
  const terminal = {closest: selector => (selector === '.session-view' ? {} : null)}
  assert.equal(press('Digit8', {metaKey: true}, terminal).prevented, false)
  assert.equal(press('Digit8', {}, {}).prevented, false)
  assert.equal(buttons.universes.clicks, 0)
})

test('the Windows list has the numbers of the sidebar, and none for Companion, Usage and Settings', () => {
  const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  const web = /shortcutPages\s*=\s*\[([^\]]*)\]/.exec(read('web/sidebar.js'))?.[1]
  assert.deepEqual(web?.match(/\w+/g), order)
  const windows = /Numbered = \[([^\]]*)\]/.exec(read('windows/ScreenLinks.cs'))?.[1]
  const pages = windows?.split(',').map(entry => entry.trim().replace('ScreenPage.', ''))
  assert.deepEqual(pages, ['Chats', 'null', 'Notes', 'Goals', 'Schedules', 'null', 'Clipboard', 'null', 'Accounts'])
})

test('one row menu is open at a time, and Escape shuts it and gives the focus back to its button', async () => {
  const document = fakeDocument()
  const {rowMenu} = await import('../../web/sidebar.js?menus')
  const heard = []
  const [first, second] = ['One', 'Two'].map(name => {
    const menu = rowMenu(
      {name, items: [document.createElement('button')], toggle: open => heard.push(name, open)},
      document
    )
    document.body.append(menu.details)
    return menu
  })
  const press = menu => {
    menu.details.open = true
    menu.details.dispatch('toggle')
  }
  press(first)
  press(second)
  assert.equal(first.details.open, false)
  assert.equal(second.details.open, true)
  assert.deepEqual(heard, ['One', true, 'One', false, 'Two', true])
  second.details.dispatch('keydown', {key: 'Escape'})
  assert.equal(second.details.open, false)
  assert.equal(document.activeElement, second.summary)
})
