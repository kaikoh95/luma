import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {fakeDocument} from './dom.js'

const stub = source => `data:text/javascript,${encodeURIComponent(source)}`
const served = {
  '/icons.js': new URL('../../web/icons.js', import.meta.url).href,
  '/chat-remotes.js': new URL('../../web/chat-remotes.js', import.meta.url).href,
  '/sidebar.js': stub('export const remoteDesktops=()=>()=>{}')
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
const {chatRemotes} = await import('../../web/chat-remotes.js')

// The markup of the dialog as it stands, with "Back to chat" as the close control.
function page(t) {
  const document = fakeDocument()
  const make = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props)
    node.append(...children)
    return node
  }
  const heading = make('h2', {id: 'chat-remote-title'})
  const back = make('button', {className: 'cr-back', textContent: 'Back to chat'})
  const desktops = make(
    'section',
    {id: 'chat-desktops', hidden: true},
    make('div', {className: 'cr-screen'}),
    make('div', {className: 'cr-machines'})
  )
  const body = make('div', {className: 'cr-body'}, desktops)
  const dialog = make(
    'dialog',
    {id: 'chat-remote-dialog', open: false},
    make('div', {className: 'cr-header'}, heading, back),
    body
  )
  const tool = name => make('button', {textContent: name, dataset: {chatRemote: name}})
  const tools = make('div', {id: 'chat-remote-tools'}, tool('desktops'))
  document.body.append(dialog, tools)
  document.querySelector = selector =>
    selector === 'dialog[open]' ? (document.body.querySelectorAll('dialog').find(node => node.open) ?? null) : null
  const set = {
    document,
    window: {confirm: () => true},
    Option: function (label, value) {
      return Object.assign(document.createElement('option'), {textContent: label, value})
    },
    MutationObserver: class {
      observe() {}
    }
  }
  for (const [name, value] of Object.entries(set)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]))
  }
  return {document, dialog, heading, back, body, desktops, tools}
}

test('Desktop opens in its dialog: a title, a close icon for a close button, and Escape closes it', t => {
  const p = page(t)
  const chat = chatRemotes({
    context: () => 'chat-1',
    desktopCards: () => [],
    desktopTarget: () => null,
    screen: () => null,
    go() {}
  })
  t.after(() => chat.close())
  assert.equal(p.back.getAttribute('aria-label'), 'Close')
  assert.doesNotMatch(p.back.textContent, /Back to chat/)
  chat.open('desktops')
  assert.equal(p.dialog.open, true)
  assert.ok(chat.showing('desktops'))
  p.body.scrollTop = 50
  p.back.click()
  assert.equal(p.dialog.open, false)
  assert.equal(p.desktops.hidden, true)
  chat.open('desktops')
  p.dialog.dispatch('cancel')
  assert.equal(p.dialog.open, false)
})
