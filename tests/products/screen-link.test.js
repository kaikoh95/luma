// One refused input of a screen that is reached over the relay. Both ends are the real ones, the carrying is by hand.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {flush} from '../pages/dom.js'
import {desktop} from '../support/desktop.js'

const instance = '00000000-0000-4000-8000-000000000001'

async function relayed() {
  // The coordinator, which the page talks to.
  const near = desktop(Assistance, {trusted: false})
  const laptop = {id: 'laptop', accountId: 'owner', platform: 'macos', name: 'Laptop'}
  near.hub.data.devices.push(laptop)
  // The computer at the other end, whose share the person there has approved.
  const far = desktop(Assistance)
  const contact = far.time.now() + 3_600_000
  const share = {upstream: 'linked', active: true, host: contact, viewer: contact, cancel: new AbortController()}
  far.assist.session = share
  far.assist.link = {current: share, end() {}}
  const announce = data => near.assist.handle('laptop', {op: 'host', instance, enabled: true, ...data})
  await announce({})
  await near.assist.handle('web-1', {op: 'request', target: 'laptop'})
  const id = near.assist.session.id
  const alive = data => announce({id, active: true, until: near.time.now() + 60_000, ...data})
  let waiting = alive({})
  await flush()
  // One command of the page, carried to the other computer and its answer carried back.
  async function send(data, answered = result => result) {
    await near.time.advance(200)
    await far.time.advance(200)
    const asked = near.assist.handle('web-1', {id, target: 'laptop', ...data})
    asked.catch(() => {})
    const {task} = await waiting
    const result = await far.assist.receive(share, task.command)
    waiting = alive({reply: answered({key: task.key, result})})
    await flush()
    return asked
  }
  return {near, far, send}
}
const picture = {op: 'frame'}
const inputs = [
  [{op: 'click', x: 0.5, y: 0.5}, 'click'],
  [{op: 'key', key: 'return'}, 'key press'],
  [{op: 'scroll', x: 0.5, y: 0.5, dy: 100}, 'scroll']
]

test('over the relay one refused click, key and scroll each come back with their reason and the session goes on with the next input. A failed picture, a wrong key of a reply and a locked screen still end it', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {near, far, send} = await relayed()
  await send(picture)
  for (const [input, name] of inputs) {
    for (const [refusal, reason] of [
      [{ok: false, error: 'Not there.'}, 'That computer did not accept it.'],
      [{ok: false, screenReason: 'secure-input'}, 'Secure Input is on for that computer.']
    ]) {
      far.refuse = refusal
      await assert.rejects(send({op: 'input', input}), {message: `The ${name} was not sent. ${reason}`})
      far.refuse = null
      await send(picture)
      assert.deepEqual(await send({op: 'input', input}), {ok: true})
    }
  }
  assert.equal(far.sent.filter(command => command.op === 'click').length, 4)
  assert.equal(near.assist.session.active, true)

  const wrong = await relayed()
  await wrong.send(picture)
  wrong.far.refuse = {ok: false}
  await assert.rejects(wrong.send({op: 'input', input: inputs[0][0]}, reply => ({...reply, key: instance})))
  assert.equal(wrong.near.assist.session, null)

  const failed = await relayed()
  await assert.rejects(failed.send(picture, reply => ({...reply, result: {ok: false, code: 'refused'}})))
  assert.equal(failed.near.assist.session, null)

  const locked = await relayed()
  await locked.send(picture)
  locked.far.refuse = {ok: false, screenReason: 'locked'}
  await assert.rejects(locked.send({op: 'input', input: inputs[0][0]}))
  assert.equal(locked.far.assist.session, null)
})
