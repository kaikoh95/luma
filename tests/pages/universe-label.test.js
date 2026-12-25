// The label stands with one Universe too, says what runs where, and a tap goes to what is new or chooses.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {universeLabel, universeLabelName, universeStatus} from '../../web/universe-label.js'
import {createUniverseNow} from '../../web/universe-now.js'
import {fakeDocument, flush} from './dom.js'

const one = (id, more = {}) => ({id, name: id, colour: 'sea', first: false, default: false, state: 'open', ...more})

test('the name of the one Universe stands under the circle, and its place is empty before that', async () => {
  const document = fakeDocument({markup: true})
  let items = [one('a', {name: 'Personal', first: true, default: true})]
  const went = []
  const now = createUniverseNow({
    call: async () => ({items, cursor: null}),
    ready: () => true,
    member: () => false,
    key: () => 'one',
    clock: {now: () => 0, sleep: () => new Promise(() => {})},
    document: {hidden: false},
    session: null,
    local: null,
    kept: {read: async () => null, write: async () => {}}
  })
  const button = document.createElement('button')
  universeLabel(button, {now, shell: {go: (...to) => went.push(to)}, document})
  assert.equal(button.textContent, '')
  await flush()
  const text = () => button.childNodes.map(node => node.textContent).join('')
  assert.equal(text(), 'Personal')
  // Before the first Universe is written everything is in it: it has its name, and no ID that a page could send.
  items = []
  await now.api.refresh()
  assert.equal(text(), 'Personal')
  assert.deepEqual([now.api.id(), now.api.all()], [null, []])
  items = [one('a', {name: 'Personal', first: true, default: true})]
  await now.api.refresh()
  now.api.used('3 notes')
  assert.equal(text(), 'Personal· 3 notes')
  items = [one('a'), one('b', {now: {running: 2}})]
  await now.api.refresh()
  now.api.show('b')
  assert.equal(text(), 'b· 3 notes')
  now.api.show('gone')
  assert.equal(text(), 'Universe not available· 3 notes')
})

test('the words of a row', () => {
  assert.equal(
    universeStatus(one('a', {now: {running: 2, waiting: 1, unseen: 1}})),
    'Waits for you · 2 running · Finished'
  )
  assert.equal(universeStatus(one('a')), '')
  assert.equal(universeLabelName(one('a', {name: null, first: true})), 'Personal')
  assert.equal(universeLabelName(one('a', {name: null, state: 'locked'})), 'Locked Universe')
})

test('a row with something new goes to its chat, and another one is chosen', async () => {
  const document = fakeDocument({markup: true})
  const items = [one('a', {default: true}), one('b', {now: {waiting: 1, chat: 'chat1'}}), one('c')]
  const went = [],
    chosen = []
  const state = {member: false, items, chosen: 'a', shown: null, used: null}
  const now = {
    state: () => state,
    start: async () => {},
    api: {on: () => () => {}, refresh: async () => {}, choose: id => chosen.push(id)}
  }
  let body
  const modal = {
    open: ({closed}) => {
      const sheet = {dialog: document.createElement('dialog'), body: document.createElement('div')}
      body = sheet.body
      return Object.assign(sheet, {footer: document.createElement('footer'), close: closed})
    }
  }
  const button = document.createElement('button')
  universeLabel(button, {now, shell: {go: (...to) => went.push(to)}, document, modal})
  for (const id of ['b', 'c']) {
    button.onclick()
    const rows = body.querySelectorAll('.la-universe-row')
    rows.find(row => row.dataset.id === id).dispatchEvent({type: 'click'})
  }
  assert.deepEqual(went, [['chat', 'chat1']])
  assert.deepEqual(chosen, ['b', 'c'])
})
