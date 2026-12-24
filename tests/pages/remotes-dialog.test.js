import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {fakeDocument, flush} from './dom.js'

const stub = source => `data:text/javascript,${encodeURIComponent(source)}`
const served = {
  '/icons.js': new URL('../../web/icons.js', import.meta.url).href,
  '/chat-remotes.js': new URL('../../web/chat-remotes.js', import.meta.url).href,
  '/beam-view.js': new URL('../../web/beam-view.js', import.meta.url).href,
  '/sidebar.js': stub(
    'export const remoteHeader=()=>document.createElement("header"),libraryHeader=remoteHeader,libraryBlank=remoteHeader,remoteDesktops=()=>()=>{}'
  ),
  '/browser-review.js': stub('export const mountBrowsers=()=>({update(){},dispose(){}}),publicStart=()=>false')
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
// Loaded ahead, so that a press on Use Beams only has to open it.
await import('../../web/beam-view.js')
const {chatBeams, chatRemotes} = await import('../../web/chat-remotes.js')

// The markup of the two pages as it stands, with "Back to chat" as the close control.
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
  const browsers = make(
    'section',
    {id: 'chat-browsers', hidden: true},
    make('div', {className: 'cr-current'}),
    make('div', {className: 'cr-tabs'})
  )
  const body = make('div', {className: 'cr-body'}, desktops, browsers)
  const dialog = make(
    'dialog',
    {id: 'chat-remote-dialog', open: false},
    make('div', {className: 'cr-header'}, heading, back),
    body
  )
  const tool = name => make('button', {textContent: name, dataset: {chatRemote: name}})
  const beams = make('button', {id: 'use-beams', textContent: 'Use Beams'})
  const tools = make('div', {id: 'chat-remote-tools'}, tool('desktops'), tool('browsers'), beams)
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
  return {document, dialog, heading, back, body, desktops, browsers, tools, beams}
}

const remotes = (more = {}) =>
  chatRemotes({
    context: () => 'chat-1',
    desktopCards: () => [],
    desktopTarget: () => null,
    screen: () => null,
    go() {},
    browserData: () => ({rows: [], chatId: 'c1'}),
    browserActions: () => ({}),
    ...more
  })

test('Desktops, Browsers and Beams open in one dialog of the old markup: a title, a close icon for a close button, and Escape closes it', async t => {
  const p = page(t)
  const chat = remotes()
  const beams = chatBeams({
    send: async () => ({beams: [], tabs: [], workflows: [], browsers: []}),
    go() {},
    context: () => ({enabled: true, chat: 'c1', scope: 's', target: 'mac'})
  })
  t.after(() => chat.close())
  assert.equal(p.back.getAttribute('aria-label'), 'Close')
  assert.doesNotMatch(p.back.textContent, /Back to chat/)
  assert.equal(p.beams.getAttribute('aria-controls'), 'chat-remote-dialog')
  for (const name of ['desktops', 'browsers']) {
    chat.open(name)
    assert.equal(p.dialog.open, true, name)
    assert.ok(chat.showing(name))
    p.body.scrollTop = 50
    p.back.click()
    assert.equal(p.dialog.open, false, name)
    assert.equal(p.desktops.hidden && p.browsers.hidden, true)
  }
  p.body.scrollTop = 50
  p.beams.click()
  await flush()
  assert.equal(p.dialog.open, true)
  assert.equal(p.body.scrollTop, 0)
  assert.match(p.heading.innerHTML, /Beams$/)
  assert.equal(p.desktops.hidden && p.browsers.hidden, true)
  assert.equal(p.document.body.querySelectorAll('dialog').length, 1)
  const shown = p.body.querySelector('#chat-beams')
  assert.equal(shown.hidden, false)
  assert.ok(shown.childNodes.length)
  p.dialog.dispatch('cancel')
  assert.equal(p.dialog.open, false)
  assert.equal(shown.hidden, true)
  assert.equal(shown.childNodes.length, 0)
  beams.sync()
})

test('Open a page for Luma: one address, one call of openPage, its answer or its reason in words. Without openPage the control is not there', async t => {
  const p = page(t)
  remotes()
  assert.equal(p.browsers.querySelector('.cr-open-page'), null)

  const q = page(t)
  const calls = []
  let fail = false
  let answer
  const chat = remotes({
    openPage: address => {
      calls.push(address)
      if (fail) return Promise.reject(Error('That address is not allowed.'))
      return new Promise(resolve => (answer = resolve))
    }
  })
  t.after(() => chat.close())
  chat.open('browsers')
  const form = q.browsers.querySelector('.cr-open-page')
  const field = form.querySelector('input')
  const submit = () => form.onsubmit({preventDefault() {}})
  field.value = 'https://example.org/'
  submit()
  submit()
  assert.deepEqual(calls, ['https://example.org/'])
  answer({tab: 't1', revision: 1, address: 'https://example.org/'})
  await flush()
  assert.match(form.textContent, /Open\. Ask Luma in the chat to use it\./)
  fail = true
  submit()
  await flush()
  assert.match(form.textContent, /That address is not allowed\./)
  assert.doesNotMatch(form.textContent, /Ask Luma/)
  chat.close()
  chat.open('browsers')
  assert.doesNotMatch(form.textContent, /not allowed/)
  assert.equal(field.value, '')
})
