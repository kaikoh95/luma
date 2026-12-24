// A request with no AI that may answer is kept and asks for the owner's yes: the real engine, gate, cards, handoffs
// and journal, with a scripted catalogue and turn.
import test from 'node:test'
import assert from 'node:assert/strict'

import {engineWorld, settle} from '../support/engine.js'
import {channel} from '../support/gate.js'

const CONSENT = 'providers.consent.'

// One installed program that may answer once the owner has said yes, or none at all.
async function world({installed = true, connect = false} = {}) {
  const w = await engineWorld({connect})
  const [route] = w.routes
  const program = {...route, provider: 'claude', type: 'cli', holds: ['reasoning-only'], ready: 'yes', available: 'yes'}
  const consent = CONSENT + program.host + '.claude'
  const allowed = () => w.view.setting(consent) !== null
  w.catalogue.routes = () => (installed ? [{...program, allowed: allowed() ? 'yes' : 'no'}] : [])
  w.catalogue.bound = () => 'to_1'
  w.turns.first = () => (allowed() ? {ok: true, entries: [], call: {}} : {ok: false, code: 'unsupported'})
  w.consent = consent
  w.id = program.host + '/claude'
  w.press = (made, {requester = w.owner, via = 'app', ...input}) =>
    w.engine.answer({
      channel: channel(via),
      requester,
      input: {handoff: made.waiting.handoff, digest: w.view.handoff(made.waiting.handoff).digest, ...input}
    })
  w.shown = made => JSON.parse(w.view.text(w.view.handoff(made.waiting.handoff).card).text)
  return w
}

test('a chat message is kept, and the yes on its card gets it answered', async () => {
  const w = await world()
  let answered = 0
  w.script = async () => {
    answered++
    return {state: 'done', code: null, reply: null, entries: [], changes: []}
  }
  const made = await w.ask()
  assert.equal(made.state, 'waiting')
  assert.deepEqual(
    w.shown(made).ai.found.map(row => row.id),
    [w.id]
  )
  assert.equal(answered, 0)

  const pressed = w.press(made, {decision: 'approve', choice: w.id})
  await settle()
  await pressed
  assert.equal(w.view.setting(w.consent).to, 'to_1')
  assert.equal(answered, 1)
})

test('a connected program is told what is needed and cannot give the yes itself', async () => {
  const w = await world({connect: true})
  const asked = w.engine.start({
    channel: channel('local'),
    requester: w.agent,
    input: {action: 'luma.ask', input: {text: 'go'}, key: 'p'.repeat(22)}
  })
  await settle()
  await w.clock.advance(120_000)
  const made = await asked
  assert.equal(made.state, 'waiting')
  assert.match(made.next.say, /^Luma found Claude Code on .+ and needs the owner's yes/)

  const pressed = await w.press(made, {requester: w.agent, via: 'local', decision: 'approve', choice: w.id})
  assert.equal(pressed.problem, 'needs_person')
  assert.equal(w.view.setting(w.consent), null)
})

test('with no AI found the request says so', async () => {
  const w = await world({installed: false})
  const made = await w.ask()
  assert.equal(made.state, 'waiting')
  assert.match(made.next.say, /^Luma has found no AI on /)
})
