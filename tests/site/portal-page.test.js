// What the portal draws (Contract 6.9). Failures give counts and names, and print no source.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {computerNotice, MEMBER_HIDDEN} from '../../site/public/workspace-chats.js'

const script = readFileSync(new URL('../../site/public/workspace.js', import.meta.url), 'utf8')
const count = (text, part) => text.split(part).length - 1
// One function of the page, from its first line to the next line that starts a statement of the module.
const body = head => {
  const from = script.indexOf('\n' + head)
  assert.ok(from >= 0, head)
  return script.slice(from, script.indexOf('\n}\n', from))
}
const engine = {contract: 1, classes: {}}

test('a computer without an engine, one that prepares and one whose engine did not open each get their sentence', () => {
  const release = 'v1.0.0'
  assert.deepEqual(computerNotice({state: {}, release}), {text: 'Update Luma on your computer', download: true})
  assert.equal(
    computerNotice({state: null, error: {code: 'preparing'}, release}).text,
    'Luma is getting ready on your computer.'
  )
  assert.equal(
    computerNotice({state: {engine: {...engine, fault: 'x'}}, release, kept: true}).text,
    'Luma on your computer needs you. Open it there. Chats that only this browser holds are kept.'
  )
  assert.equal(computerNotice({state: {engine}, release}), null)
  assert.equal(computerNotice({state: null, error: {code: 'other'}, release}), null)
})

test('while the newest release is older than 1.0.0 the page offers no download and says that the new version is on its way', () => {
  assert.deepEqual(computerNotice({state: {}, release: 'v0.9.9'}), {
    text: 'The new version for your computer is on its way. Your data is safe on your computer.',
    download: false
  })
})

test('with a computer without an engine the page writes, clears and hands over nothing in the browser', () => {
  const render = body('function render(state){')
  const gate = render.indexOf('showNotice(said)')
  assert.ok(gate > 0)
  for (const later of ['accountView.render(', 'loadEngine()', 'syncProduct()', 'syncMove()'])
    assert.ok(render.indexOf(later) > gate, later)
  assert.ok(body('function handOver(){').includes('computerNotice({state:latest,release:releaseTag})) return'))
})

test('a member gets the pages of a member and no entry of the owner', () => {
  for (const page of ['universes', 'storage', 'workflows', 'desktops', 'advanced'])
    assert.ok(MEMBER_HIDDEN.includes(page), page)
  for (const page of ['chat', 'usage', 'machines']) assert.ok(!MEMBER_HIDDEN.includes(page), page)
  assert.equal(count(script, "syncMember(state.engine.role==='member')"), 1)
})

test('the hand-over of a locked chat starts only after a clear yes', () => {
  // askHandover of web/came-over.js runs what it is given only after a yes; its own test holds that.
  assert.equal(count(script, 'handover.run()'), 1)
  assert.equal(count(script, 'run:async()=>version===generation?handover.run():null'), 1)
  assert.equal(count(script, 'await askHandover('), 1)
})
