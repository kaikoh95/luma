// The portal's side of THE RELAY (Contract 5.2): exchange() of workspace-pools.js, driven without a browser. The relay
// here opens each sealed request, answers it sealed and keeps the relay op and the size of the box.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createClient} from '../web/engine-client.js'
import {clock} from './support/clock.js'

// The file reads the page's address when it is loaded.
const before = globalThis.location
globalThis.location = {origin: 'https://portal.invalid'}
const {exchange} = await import('../site/public/workspace-pools.js')
globalThis.location = before

const PIN = 'a'.repeat(64)
const target = {pin: PIN, token: 't'.repeat(43)}
const text = new TextEncoder()
const key = await crypto.subtle.importKey(
  'raw',
  await crypto.subtle.digest('SHA-256', text.encode(target.token)),
  'AES-GCM',
  false,
  ['encrypt', 'decrypt']
)
const aad = way => text.encode('luma.task.v1:' + way + ':' + PIN)

async function open(box) {
  const packet = Buffer.from(box, 'base64url')
  const plain = await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv: packet.subarray(0, 12), additionalData: aad('request')},
    key,
    packet.subarray(12)
  )
  return {value: JSON.parse(Buffer.from(plain)), size: plain.byteLength}
}

async function close(value) {
  const iv = new Uint8Array(12)
  const sealed = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv, additionalData: aad('response')},
    key,
    text.encode(JSON.stringify(value))
  )
  return Buffer.concat([iv, Buffer.from(sealed)]).toString('base64url')
}

function relay(answer = () => ({status: 200, data: {}})) {
  const sent = []
  const send = async payload => {
    const {value, size} = await open(payload.box)
    sent.push({op: payload.op, box: payload.box.length, size, value})
    return {box: await close({request: value.request, ...answer(value)})}
  }
  return {sent, send}
}

const tooLarge = {status: 413, code: 'too_large'}
const ask = text => ({entry: 'start', input: {action: 'luma.ask', text}})

// The number of bytes that a request holds beside its text, so that a test can hit a size of the box exactly.
async function around(data) {
  const {sent, send} = relay()
  await exchange(target, 'engine', data(''), undefined, send, {long: false})
  return sent[0].size
}
// A box is a 12 byte vector, the text and a 16 byte tag, as base64url without padding.
const boxOf = bytes => Math.ceil(((bytes + 28) * 4) / 3)
const textFor = async (data, box) => 'x'.repeat(Math.floor((box * 3) / 4) - 28 - (await around(data)))

test('exchange without a browser: a long luma.ask goes as chatMessage up to the limit of an ask, a body that is not long goes as send up to 32,768 characters of its box, and one above its limit is too_large and sends nothing. code of a refusal reaches the Error and one of a wrong form does not. Op ask, state and organizer choose the relay op that they chose before', async () => {
  const goes = async (data, long, box) => {
    const {sent, send} = relay()
    await exchange(target, 'engine', data(await textFor(data, box)), undefined, send, {long})
    assert.equal(sent.length, 1)
    assert.equal(sent[0].box, boxOf(sent[0].size))
    assert.ok(sent[0].box <= box && sent[0].box > box - 3)
    assert.equal(sent[0].value.op, 'engine')
    return sent[0].op
  }
  const refused = async (data, long, box) => {
    const {sent, send} = relay()
    const body = data(await textFor(data, box))
    await assert.rejects(exchange(target, 'engine', body, undefined, send, {long}), tooLarge)
    assert.equal(sent.length, 0)
  }
  assert.equal(await goes(ask, false, 32768), 'send')
  assert.equal(await goes(ask, true, 32768), 'send')
  assert.equal(await goes(ask, true, 32772), 'chatMessage')
  assert.equal(await goes(ask, true, 96 * 1024), 'chatMessage')
  await refused(ask, false, 32772)
  await refused(ask, true, 96 * 1024 + 4)

  for (const [code, reaches] of [
    ['no_key', 'no_key'],
    ['Not Here', undefined],
    [7, undefined],
    ['a'.repeat(41), undefined]
  ]) {
    const {send} = relay(() => ({status: 409, data: {error: 'No.', code}}))
    await assert.rejects(exchange(target, 'engine', ask('hi'), undefined, send, {long: true}), error => {
      assert.equal(error.status, 409)
      assert.equal(error.code, reaches)
      return true
    })
  }

  const chosen = async (op, data) => {
    const {sent, send} = relay()
    await exchange(target, op, data, undefined, send)
    return sent[0].op
  }
  assert.equal(await chosen('ask', {text: 'x'}), 'send')
  assert.equal(await chosen('ask', {text: 'x'.repeat(40000)}), 'chatMessage')
  assert.equal(await chosen('state', {}), 'send')
  assert.equal(await chosen('organizer', {kind: 'notes', op: 'create', text: 'x'}), 'send')
  assert.equal(await chosen('organizer', {kind: 'notes', op: 'create', text: 'x'.repeat(60000)}), 'noteFile')
})

test("exchange with long 'file': a larger body goes as noteFile up to 760,000 characters of its box, a small one goes as send, and one above the limit is 413 too_large and sends nothing", async () => {
  const put = text => ({entry: 'takes.put', input: {text}})
  for (const [box, op] of [
    [1000, 'send'],
    [32768, 'send'],
    [32772, 'noteFile'],
    [760000, 'noteFile']
  ]) {
    const {sent, send} = relay()
    await exchange(target, 'engine', put(await textFor(put, box)), undefined, send, {long: 'file'})
    assert.deepEqual(
      sent.map(item => item.op),
      [op]
    )
  }
  const {sent, send} = relay()
  const body = put(await textFor(put, 760004))
  await assert.rejects(exchange(target, 'engine', body, undefined, send, {long: 'file'}), tooLarge)
  assert.equal(sent.length, 0)
})

test('one minute of a followed run makes at most 100 relay requests', async t => {
  const scripted = clock({at: 0})
  let slept = () => {}
  const wait = () => new Promise(resolve => (slept = resolve))
  const port = {
    now: scripted.now,
    sleep(ms, signal) {
      const sleeping = scripted.sleep(ms, signal)
      slept()
      return sleeping
    }
  }
  // Every read finds one new event and a run that goes on: the most a run can ask for.
  let seq = 0
  const {sent, send} = relay(() => {
    seq++
    const item = {kind: 'event', value: {seq, type: 'delta', value: 'x'}}
    return {status: 200, data: {result: {state: 'running', data: [item], ids: {cursor: 'c' + seq}}}}
  })
  const client = createClient({
    surface: 'portal',
    clock: port,
    send: async (entry, input, {long}) =>
      (await exchange(target, 'engine', {entry, input}, undefined, send, {long})).data
  })
  t.after(() => client.close())
  let next = wait()
  const followed = client.follow('op_1').catch(error => error.code)
  for (;;) {
    await next
    next = wait()
    if (scripted.now() >= 59400) break
    await scripted.advance(600)
  }
  assert.ok(sent.length <= 100, sent.length + ' requests')
  assert.ok(sent.length > 90, 'the run was followed for the whole minute')
  client.close()
  assert.equal(await followed, 'closed')
})
