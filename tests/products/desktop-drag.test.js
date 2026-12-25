// The messages of a live drag (hub/screen-pointer.js), and its button where the viewer looks elsewhere
// (hub/assist.js). All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {screenPointer} from '../../hub/screen-pointer.js'
import {Assistance} from '../../hub/assist.js'

test('a drag message is its name and one place inside the picture, and nothing else', () => {
  for (const op of ['dragStart', 'dragMove', 'dragEnd']) {
    assert.deepEqual(screenPointer({op, x: 0, y: 1}), {op, x: 0, y: 1})
    for (const bad of [
      {op, x: 1.01, y: 0},
      {op, x: 0},
      {op, x: Number.NaN, y: 0},
      {op, x: 0, y: 0, own: true}
    ])
      assert.equal(screenPointer(bad), undefined)
  }
  assert.equal(screenPointer({op: 'release'}), undefined)
})

test('a button that may be down is let go once when what it was pressed on is no longer looked at', async () => {
  const made = []
  const hub = {data: {controlRule: 2, assistAccounts: []}, hostPlatform: 'macos'}
  const assist = new Assistance(hub, async command => (made.push(command.op), {ok: true}))
  assist.ownSession = () => true
  const s = {active: true, cancel: new AbortController()}
  assist.session = s
  await assist.dispatch(s, {op: 'dragStart', x: 0, y: 0})
  assist.look(s, {display: 2})
  assist.viewClosed(s)
  assert.deepEqual(made, ['dragStart', 'release'])
  await assist.dispatch(s, {op: 'dragStart', x: 0, y: 0})
  await assist.dispatch(s, {op: 'dragEnd', x: 0, y: 0})
  assist.look(s, undefined)
  assert.deepEqual(made.slice(2), ['dragStart', 'dragEnd'])
})

// A session of the owner's own viewer on this Mac, and what reaches the helper.
function owned() {
  const made = []
  const hub = {data: {controlRule: 2, assistAccounts: []}, hostPlatform: 'macos', save() {}}
  const assist = new Assistance(
    hub,
    async command => (made.push(command), {ok: true}),
    () => 1000
  )
  assist.ownSession = () => true
  assist.expire = () => {}
  const s = {id: 's', sender: 'web-1', active: true, agent: true, frameAt: 1000, cancel: new AbortController()}
  assist.session = s
  return {assist, hub, s, made}
}

test('a plan, a task or a model never says own, and what a person types is in no reply or record', async () => {
  const {assist, hub, s, made} = owned()
  const text = 'sample-typed-words'
  // As a task sends, and a plan that runs.
  await assist.dispatch(s, {op: 'type', text: 'planned'})
  s.plan = {id: 'p', commands: [{op: 'type', text: 'planned'}], expires: 10000, chatId: undefined}
  await assist.handle('web-1', {op: 'run', id: 's', plan: 'p'})
  assert.ok(made.every(command => !('own' in command)))
  made.length = 0
  const reply = await assist.handle('web-1', {op: 'input', id: 's', input: {op: 'type', text}})
  assert.deepEqual(made, [{op: 'type', text, own: true}])
  assert.equal(JSON.stringify([reply, hub.data, s]).includes(text), false)
})

test('a drag through the relay says so, and a main computer marks what a person did', async () => {
  const {assist, s, made} = owned()
  const input = {op: 'dragStart', x: 0, y: 0}
  await assist.handle('web-1', {op: 'input', id: 's', input})
  await assist.handle('web-1', {op: 'input', id: 's', input}, undefined, true)
  assert.deepEqual(
    made.map(command => command.relayed),
    [undefined, true]
  )
  made.length = 0
  // The other side of the link: what it forwards without the mark is nobody's own.
  assist.link = {current: s}
  await assist.receive(s, {op: 'type', text: 'planned'})
  await assist.receive(s, {...input, person: true})
  assert.deepEqual(made, [
    {op: 'type', text: 'planned'},
    {...input, own: true, relayed: true}
  ])
})

test('a plan that runs ends the share where it turns manual, with no more of its keys', async () => {
  const {assist, s, made} = owned()
  assist.adapter = async command => {
    made.push(command)
    assist.manualOnly(s)
    return {ok: true}
  }
  const commands = [
    {op: 'key', key: 'tab'},
    {op: 'key', key: 'escape'}
  ]
  s.plan = {id: 'p', commands, expires: 10000, chatId: undefined}
  await assert.rejects(assist.handle('web-1', {op: 'run', id: 's', plan: 'p'}))
  assert.deepEqual(made, [commands[0]])
  assert.equal(assist.session, null)
})
