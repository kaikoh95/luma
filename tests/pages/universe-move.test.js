// Move to… and Copy to…: what a menu says, where a thing can go, who is offered nothing, and that the last choice of
// the dialog makes a Universe.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'
import {moveItem, openTransfer, places, words} from '../../web/universe-move.js'

const one = (id, name, more = {}) => ({id, name, ...more})
const PERSONAL = one('11111111-aaaa', null, {first: true})

function shellOf(all, {role = 'owner', answer = {ok: true}} = {}) {
  const calls = [],
    toasts = []
  const shell = {
    universe: {id: () => all[0]?.id ?? null, all: () => all, refresh: async () => {}},
    engine: {call: async (entry, input) => (calls.push([entry, input]), answer)},
    state: () => ({engine: {role}}),
    toast: (text, warn) => toasts.push([text, warn])
  }
  return {shell, calls, toasts}
}

test('the menu names New Universe where there is no other, and a member is offered nothing', () => {
  const alone = shellOf([PERSONAL]).shell
  assert.deepEqual(words(alone), {move: 'Move to New Universe…', copy: 'Copy to New Universe…'})
  const two = shellOf([PERSONAL, one('22222222-bbbb', 'Work')]).shell
  assert.deepEqual(words(two), {move: 'Move to…', copy: 'Copy to…'})
  assert.equal(words(shellOf([PERSONAL], {role: 'member'}).shell), null)
  const twins = [PERSONAL, one('22222222-bbbb', 'Work'), one('33333333-cccc', 'Work')]
  assert.deepEqual(
    places(shellOf(twins).shell, '22222222-bbbb').map(place => place.name),
    ['Personal', 'Work · 33333333']
  )
})

test('the dialog offers New Universe last, tells what goes along and says why a move did not work', async () => {
  const document = fakeDocument()
  globalThis.window = {}
  loadModal(document, globalThis.window)
  const {shell, calls, toasts} = shellOf([PERSONAL, one('22222222-bbbb', 'Work')], {
    answer: {ok: false, code: 'busy'}
  })
  const asked = openTransfer({
    shell,
    verb: 'Move',
    name: 'Plants',
    lines: ['Used by schedule “Water”.'],
    take: 'Take it along',
    document,
    run: to => moveItem(shell, 'automation', 'auto_1', 1, to)
  })
  assert.equal(asked.dialog.querySelector('h2').textContent, 'Move “Plants”')
  assert.match(asked.dialog.textContent, /Used by schedule “Water”\./)
  assert.deepEqual(
    asked.body.querySelector('select').childNodes.map(option => option.textContent),
    ['Work', 'New Universe…']
  )
  asked.form.dispatch('submit')
  await flush()
  assert.deepEqual(calls, [['knowledge.move', {kind: 'automation', id: 'auto_1', base: 1, universe: '22222222-bbbb'}]])
  assert.match(asked.issue.textContent, /Something is running/)
  assert.deepEqual(toasts, [])
})

test('New Universe is made first and then takes what was to move', async () => {
  const document = fakeDocument()
  globalThis.window = {}
  loadModal(document, globalThis.window)
  const all = [PERSONAL]
  const {shell, toasts} = shellOf(all)
  const moved = [],
    done = []
  const asked = openTransfer({
    shell,
    verb: 'Move',
    name: 'Plants',
    document,
    openNew: async ({made}) => {
      all.push(one('44444444-dddd', 'My Second Workspace'))
      await made('44444444-dddd')
    },
    run: async to => void moved.push(to),
    done: to => done.push(to)
  })
  asked.form.dispatch('submit')
  await flush()
  assert.deepEqual([moved, done], [['44444444-dddd'], ['44444444-dddd']])
  assert.deepEqual(toasts, [['Moved to My Second Workspace.', undefined]])
})
