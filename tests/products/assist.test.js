// Secure Input, refused input and genuine blocks of a desktop session (hub/assist.js, web/assist.js). All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {assistancePanel} from '../../web/assist.js'
import {fakeDocument, flush} from '../pages/dom.js'
import {desktop} from '../support/desktop.js'

const picture = 'data:image/jpeg;base64,/9j/AAAA'

async function shared(options) {
  const world = desktop(Assistance, options)
  await world.connect()
  return world
}
const frame = world => world.assist.handle('web-1', {op: 'frame', id: world.assist.session.id})
const click = world =>
  world.assist.handle('web-1', {op: 'input', id: world.assist.session.id, input: {op: 'click', x: 0.5, y: 0.5}})

test('the flag on, off and on again fifty times: the session, the picture and every other control stay, and no block is kept', async () => {
  const world = await shared()
  const id = world.assist.session.id
  for (let turn = 0; turn < 50; turn++) {
    world.assist.observeDesktop('secure-input')
    assert.equal(world.assist.session?.id, id)
    assert.equal(world.assist.desktopIssue(), undefined)
    assert.equal('blocked' in world.assist.status('web-1').targets[0], false)
    await world.time.advance(200)
    // The indicator of the app is still there, as it says every few seconds.
    await world.assist.confirmIndicator(id)
    assert.equal((await frame(world)).image, picture)
    assert.deepEqual(await click(world), {ok: true})
    world.assist.observeDesktop('ready')
  }
  assert.equal(world.assist.session.active, true)
})

test('one input that the system refused is named with its reason and is not sent again', async () => {
  const world = await shared()
  await frame(world)
  world.refuse = {ok: false, screenReason: 'secure-input', error: 'Secure Input is on.'}
  await assert.rejects(click(world), error => {
    assert.equal(error.message, 'The click was not sent. Secure Input is on.')
    return error.status === 409
  })
  assert.equal(world.sent.filter(command => command.op === 'click').length, 1)
  assert.equal(world.assist.session.active, true)
  world.refuse = null
  await world.time.advance(200)
  assert.equal((await frame(world)).image, picture)
  assert.deepEqual(await click(world), {ok: true})
})

test('an input whose answer is lost still ends the session, because it may have arrived', async () => {
  const world = await shared()
  await frame(world)
  world.refuse = () => Promise.reject(new Error('gone'))
  await assert.rejects(click(world))
  assert.equal(world.assist.session, null)
})

test('locked, asleep, another console and a revoked grant each end or block as today. After a revocation no queued input arrives', async t => {
  for (const reason of ['locked', 'asleep', 'console']) {
    const world = await shared()
    world.assist.observeDesktop(reason)
    assert.equal(world.assist.session, null)
    assert.equal(world.assist.desktopIssue().screenReason, reason)
    await assert.rejects(world.assist.handle('web-1', {op: 'request', target: 'mac'}), {screenReason: reason})
  }
  t.mock.timers.enable({apis: ['setTimeout']})
  const world = await shared()
  await frame(world)
  const id = world.assist.session.id
  const plan = await world.assist.handle('web-1', {op: 'plan', id, text: 'press return then press tab'})
  // The grant is taken away while the first key is on its way.
  world.during = () => world.revoke()
  await assert.rejects(world.assist.handle('web-1', {op: 'run', id, plan: plan.plan}))
  t.mock.timers.tick(1000)
  assert.deepEqual(
    world.sent.filter(command => command.op === 'key').map(command => command.key),
    ['return']
  )
  assert.equal(world.assist.session, null)
  await assert.rejects(world.assist.handle('web-1', {op: 'request', target: 'mac'}), {status: 403})
})

test('a block of 20 s goes at the first fresh report, and Check again asks for one', async t => {
  const world = await shared()
  for (const fresh of ['ready', 'secure-input']) {
    world.assist.observeDesktop('locked')
    assert.equal(world.assist.desktopIssue().screenReason, 'locked')
    world.assist.observeDesktop(fresh)
    assert.equal(world.assist.desktopIssue(), undefined, fresh)
  }

  const document = fakeDocument()
  document.addEventListener = () => {}
  const before = {document: globalThis.document, window: globalThis.window}
  Object.assign(globalThis, {document, window: {addEventListener() {}}})
  t.after(() => Object.assign(globalThis, before))
  const page = document.createElement('main')
  let blocked = 'locked'
  let checked = 0
  const panel = assistancePanel({
    state: () => ({
      self: 'web-1',
      assistance: {targets: [{id: 'mac', platform: 'macos', canRequest: true, ...(blocked ? {blocked} : {})}]}
    }),
    api: async () => ({}),
    refresh: async force => {
      assert.equal(force, true)
      checked++
      blocked = undefined
      panel.status()
    },
    $: selector => (selector === 'main' ? {querySelector: () => ({after: node => page.append(node)})} : null)
  })
  panel.status()
  const again = page.querySelectorAll('button').find(button => button.textContent === 'Check again')
  assert.ok(again)
  assert.match(page.textContent, /locked/i)
  again.onclick()
  await flush()
  assert.equal(checked, 1)
  assert.equal(page.querySelectorAll('button').length, 0)
})

test('a page told of the flag by a host of before shows no block', async () => {
  const {desktopBlocked} = await import('../../web/assist.js')
  assert.equal(desktopBlocked('secure-input'), '')
  assert.notEqual(desktopBlocked('locked'), '')
})
