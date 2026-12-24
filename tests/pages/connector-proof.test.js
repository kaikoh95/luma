import {test} from 'node:test'
import assert from 'node:assert/strict'
import {proofFlow} from '../../web/connector-proof.js'
import {clock} from '../support/clock.js'
import {flush} from './dom.js'

const approve = {code: 'ABCD1234', url: 'https://portal.invalid/approve#x.y'}
const job = more => ({id: 'press_1', state: 'open', waits: ['os'], approve: null, code: null, ...more})

// A hub that answers agents.state with the given states in turn.
function world({states = [], cancel = job({state: 'cancelled', waits: []}), surface = 'app', reply} = {}) {
  const calls = [],
    posted = []
  const time = clock({at: 0})
  const client = {
    async call(entry, input) {
      calls.push([entry, input])
      if (entry === 'agents.cancel') return cancel
      if (entry === 'agents.press') return job()
      const next = states.shift()
      if (next instanceof Error) throw next
      return next
    }
  }
  const native = reply && {
    async postMessage(body) {
      posted.push(body)
      return reply
    }
  }
  const flow = proofFlow({client, surface, native, clock: time})
  const count = entry => calls.filter(call => call[0] === entry).length
  return {flow, time, calls, posted, count}
}

test('app: the native message once, and then the state is asked for until it is not open', async () => {
  const w = world({reply: {outcome: 'sent'}, states: [job({waits: []}), job({state: 'done', waits: []})]})
  const ran = w.flow.run(job())
  await w.time.advance(999)
  assert.equal(w.count('agents.state'), 0)
  await w.time.advance(1)
  await w.time.advance(1000)
  assert.equal((await ran).state, 'done')
  assert.deepEqual(w.posted, [{press: 'press_1'}])
})

test('portal: the link and the code reach the caller, no native message, asked every 2,500 ms', async () => {
  const w = world({surface: 'portal', reply: {outcome: 'sent'}, states: [job({state: 'done', waits: []})]})
  const seen = []
  const ran = w.flow.run(job({waits: ['challenge'], approve}), {on: state => seen.push(state)})
  await w.time.advance(2499)
  assert.equal(w.count('agents.state'), 0)
  await w.time.advance(1)
  assert.equal((await ran).state, 'done')
  assert.deepEqual(seen[0].approve, approve)
  assert.deepEqual(w.posted, [])
})

test('an ordinary browser: the job is cancelled with code needs_person', async () => {
  const w = world()
  const end = await w.flow.run(job())
  assert.deepEqual([end.state, end.code, w.count('agents.cancel')], ['cancelled', 'needs_person', 1])
})

test('cancelled, interrupted, busy and unavailable from the native message each end the job and name the outcome', async () => {
  for (const outcome of ['cancelled', 'interrupted', 'busy', 'unavailable']) {
    const w = world({reply: {outcome}})
    const end = await w.flow.run(job())
    assert.deepEqual([end.state, end.outcome, w.count('agents.cancel')], ['cancelled', outcome, 1])
  }
})

test('done, refused and expired each leave one state', async () => {
  for (const state of ['done', 'refused', 'expired']) {
    const w = world({surface: 'portal', states: [job({state, waits: []})]})
    const ran = w.flow.run(job({waits: ['challenge'], approve}))
    await w.time.advance(2500)
    assert.equal((await ran).state, state)
  }
})

test('a lost hub ends the run with one error', async () => {
  const lost = Object.assign(new Error('unreachable'), {code: 'unreachable'})
  const w = world({surface: 'portal', states: [lost]})
  const ran = assert.rejects(w.flow.run(job({waits: ['challenge'], approve})), {code: 'unreachable'})
  await w.time.advance(2500)
  await ran
})

test('the signal calls agents.cancel', async () => {
  const w = world({surface: 'portal'})
  const stop = new AbortController()
  const ran = w.flow.run(job({waits: ['challenge'], approve}), {signal: stop.signal})
  await flush()
  stop.abort()
  assert.equal((await ran).state, 'cancelled')
  assert.equal(w.count('agents.cancel'), 1)
})

test('a cancel after the commit began waits for the end of the job', async () => {
  const w = world({surface: 'portal', cancel: job({waits: []}), states: [job({state: 'done', waits: []})]})
  const stop = new AbortController()
  const ran = w.flow.run(job({waits: ['challenge'], approve}), {signal: stop.signal})
  await flush()
  stop.abort()
  await flush()
  await w.time.advance(2500)
  assert.equal((await ran).state, 'done')
})

test('press sends the card, the decision and what was shown to agents.press', async () => {
  const w = world({reply: {outcome: 'cancelled'}})
  await w.flow.press({handoff: 'hand_1', digest: 'sha256:a'}, 'approve', {shown: ['sha256:b']})
  assert.deepEqual(w.calls[0], [
    'agents.press',
    {handoff: 'hand_1', digest: 'sha256:a', decision: 'approve', choice: null, text: null, shown: ['sha256:b']}
  ])
})
