// @ts-check
// The pairing sheet says only what the coordinator confirms about full control.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {offerControl} from '../../web/pair-control.js'
import {fakeDocument, flush} from './dom.js'

/** @param {{sets: boolean, clears?: boolean}} mac */
function sheet({sets, clears = true}) {
  const document = fakeDocument()
  const at = /** @type {any} */ (document.createElement('div'))
  const code = /** @type {any} */ (document.createElement('p'))
  at.append(code)
  const state = {control: false, held: false, withdrawn: false}
  const offered = offerControl(document, {
    at,
    post: () => {
      state.control = sets
    },
    ask: async ({off}) => {
      if (off && clears) state.control = false
      return {control: state.control}
    },
    withdraw: async () => {
      state.withdrawn = true
    },
    current: () => true,
    ready: async () => {},
    held: on => {
      state.held = on
    },
    wait: async () => {}
  })
  const [, choice] = at.children
  const [sentence, label, said] = choice.children
  return {code, state, offered, sentence, box: label.children[0], said}
}

test('the code is shown once the tick is confirmed, and a code that did not get it says so', async () => {
  const set = sheet({sets: true})
  assert.equal(set.code.hidden, true)
  assert.equal(set.state.held, true)
  await set.offered
  assert.deepEqual([set.code.hidden, set.state.held, set.said.textContent], [false, false, ''])

  const unset = sheet({sets: false})
  await unset.offered
  assert.equal(unset.code.hidden, false)
  assert.equal(unset.sentence.hidden, true)
  assert.equal(unset.said.textContent, 'This code gives no full control.')
})

test('a cleared tick is confirmed too, and else the code is withdrawn', async () => {
  for (const clears of [true, false]) {
    const view = sheet({sets: true, clears})
    await view.offered
    view.box.checked = false
    view.box.onchange()
    await flush()
    assert.equal(view.state.withdrawn, !clears)
    assert.equal(view.code.hidden, !clears)
  }
})
