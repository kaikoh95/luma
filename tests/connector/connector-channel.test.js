// Contract X with change 23 of part 5i: what serve does with a name that has a tag.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {homeTag} from '../../hub/connector-carried.js'
import {connect, pair, serve} from '../../hub/connector-channel.js'
import {refusal} from '../../hub/engine-contract.js'
import {clock} from '../support/clock.js'

const HERE = 'constellation_here'

// A hub in memory whose stamp knows the label 'claude' alone.
function hub(t, carry) {
  const stamped = []
  const parts = {
    contract: {describe: async () => ({problem: null, data: [{kind: 'tools', value: [{name: 'luma_status'}]}]})},
    stamp: channel => {
      stamped.push(channel.label)
      return channel.label === 'claude' ? {ok: true, requester: {}} : {ok: false, code: 'not_connected'}
    },
    toolCall: async () => refusal('not_found'),
    ...(carry && {carry})
  }
  const open = () => {
    const time = clock({at: 0})
    const [near, far] = pair({peerA: null, peerB: null})
    serve(parts, {
      channel: {via: 'local', machine: 'hub', constellation: HERE, insideRun: null},
      stream: far,
      clock: time
    })
    const launcher = connect({stream: near, clock: time})
    t.after(() => launcher.close())
    return launcher
  }
  return {open, stamped}
}

test('a name with the tag of this hub is a local one: it is stamped under its label and no way is asked', async t => {
  const asked = []
  const here = hub(t, tag => {
    asked.push(tag)
    return null
  })
  const launcher = here.open()
  assert.equal((await launcher.hello({label: 'claude.' + homeTag(HERE), served: null})).ok, true)
  assert.deepEqual(here.stamped, ['claude'])
  assert.deepEqual(asked, [])
})

test('a name with another tag and no way, with the option and without it: not_connected', async t => {
  const asked = []
  const withOption = hub(t, tag => {
    asked.push(tag)
    return null
  })
  const launcher = withOption.open()
  assert.deepEqual(await launcher.hello({label: 'claude.abcd1234', served: null}), {code: 'not_connected'})
  assert.deepEqual(asked, ['abcd1234'])
  // It never falls back to the local connection of the same label.
  assert.ok(!withOption.stamped.includes('claude'))
  assert.deepEqual(await launcher.call('luma_status', {}), refusal('not_connected'))

  const without = hub(t, null)
  assert.deepEqual(await without.open().hello({label: 'claude.abcd1234', served: null}), {code: 'not_connected'})
  assert.ok(!without.stamped.includes('claude'))
})

test('a way hands on hello, list, call and the end of a wait, with what the door saw of the caller, and passes a code on', async t => {
  const seen = []
  let signalOf = null
  const way = {
    hello: async (...given) => {
      seen.push(['hello', ...given])
      return given[0] === 'claude'
        ? {v: 1, re: 'x', ok: true, revision: 'r9', tools: ['far_tool']}
        : {code: 'coordinator_offline'}
    },
    list: async (...given) => {
      seen.push(['list', ...given])
      return {v: 1, re: 'x', ok: true, revision: 'r9', tools: ['far_tool']}
    },
    call: (label, served, inside, tool, input, signal) => {
      seen.push(['call', label, served, inside, tool, input])
      signalOf = signal
      return new Promise(resolve =>
        signal.addEventListener('abort', () => resolve({v: 1, re: 'x', code: 'update_needed'}), {once: true})
      )
    }
  }
  const here = hub(t, () => way)
  const launcher = here.open()
  const hello = await launcher.hello({label: 'claude.abcd1234', served: 'sha256:a'})
  assert.equal(hello.ok, true)
  assert.equal(hello.revision, 'r9')
  assert.deepEqual(await launcher.list('sha256:b'), {tools: ['far_tool'], revision: 'r9'})
  const ended = new AbortController()
  const call = launcher.call('far_tool', {a: 1}, ended.signal)
  ended.abort()
  assert.deepEqual(await call, refusal('update_needed'))
  assert.equal(signalOf.aborted, true)
  assert.deepEqual(seen, [
    ['hello', 'claude', 'sha256:a', null],
    ['list', 'claude', 'sha256:b', null],
    ['call', 'claude', 'sha256:b', null, 'far_tool', {a: 1}]
  ])
  assert.deepEqual(here.stamped, [])

  assert.deepEqual(await here.open().hello({label: 'codex.abcd1234', served: null}), {code: 'coordinator_offline'})
})

test('a local hello keeps its served digest under its connection, and a carried one keeps none on this hub', async t => {
  const way = {hello: async () => ({v: 1, re: 'x', ok: true, revision: 'r9', tools: []})}
  const parts = {
    contract: {describe: async () => ({problem: null, data: []})},
    stamp: () => ({ok: true, requester: {}}),
    toolCall: async () => refusal('not_found'),
    carry: () => way
  }
  const open = () => {
    const time = clock({at: 0})
    const [near, far] = pair({peerA: null, peerB: null})
    const handle = serve(parts, {
      channel: {via: 'local', machine: 'hub', constellation: HERE, insideRun: false},
      stream: far,
      clock: time
    })
    const launcher = connect({stream: near, clock: time})
    t.after(() => launcher.close())
    return {handle, launcher}
  }
  const local = open()
  await local.launcher.hello({label: 'claude', served: 'sha256:a'})
  assert.equal(local.handle.served(), 'sha256:a')
  const carried = open()
  assert.equal((await carried.launcher.hello({label: 'claude.abcd1234', served: 'sha256:b'})).ok, true)
  assert.equal(carried.handle.served(), null)
  assert.equal(local.handle.served(), 'sha256:a')
})

test('a hello with a capability is stamped for the bridge, and one with a label for the door it came in', async t => {
  const stamped = []
  const time = clock({at: 0})
  const [near, far] = pair({peerA: null, peerB: null})
  serve(
    {
      contract: {},
      stamp: channel => {
        stamped.push([channel.via, channel.capability])
        return {ok: false, code: 'not_connected'}
      },
      toolCall: async () => refusal('not_found')
    },
    {channel: {via: 'local', constellation: HERE, insideRun: null}, stream: far, clock: time}
  )
  const launcher = connect({stream: near, clock: time})
  t.after(() => launcher.close())
  await launcher.hello({capability: 'made-up-capability', served: null})
  assert.deepEqual(stamped, [['bridge', 'made-up-capability']])
})
