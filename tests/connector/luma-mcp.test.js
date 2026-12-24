import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pair, serve} from '../../hub/connector-channel.js'
import {dataFolder} from '../../hub/connector-route.js'
import * as shipped from '../../hub/connector-tools.js'
import {refusal} from '../../hub/engine-contract.js'
import {realPorts, run} from '../../hub/luma-mcp.js'
import {clock} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const ARGV = ['--as', 'claude']
const every = shipped.tools.map(tool => tool.name)
// The shipped list is compared by its hash alone.
const hashOf = tools =>
  createHash('sha256')
    .update(
      JSON.stringify(
        tools.map(({name, title, description, inputSchema, annotations}) => ({
          name,
          title,
          description,
          inputSchema,
          annotations
        }))
      )
    )
    .digest('hex')
const namesOf = reply => reply.result.tools.map(tool => tool.name)

const closed = async () => {
  throw new Error('luma_not_running')
}

// A hub in memory: serve() on the far end of a pair, over a contract that answers every call alike.
function hub() {
  const answer = refusal('not_found')
  const parts = {
    contract: {
      describe: async () => ({problem: null, data: [{kind: 'tools', value: [{name: 'luma_status'}]}]})
    },
    stamp: () => ({ok: true, requester: {}}),
    toolCall: async () => answer
  }
  const connect = async () => {
    const [near, far] = pair({peerA: null, peerB: null})
    serve(parts, {channel: {via: 'local', machine: 'hub'}, stream: far, clock: clock({at: 0})})
    return near
  }
  return {connect, answer}
}

// The launcher under run(), with its client's lines in memory, after initialize.
async function launcher(t, {connect, tools = shipped, argv = ARGV}) {
  const lines = [],
    replies = new Map()
  let wake = () => {},
    ended = false,
    id = 0
  async function* stdin() {
    for (;;) {
      if (lines.length) yield lines.shift()
      else if (ended) return
      else
        await new Promise(resolve => {
          wake = resolve
        })
    }
  }
  const stdout = {
    write(line) {
      const message = JSON.parse(line)
      replies.get(message.id)?.(message)
    }
  }
  const ask = (method, params = {}) =>
    new Promise(resolve => {
      replies.set(++id, resolve)
      lines.push(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n')
      wake()
    })
  const none = () => {
    throw new Error('not used with a label')
  }
  const exit = run({
    argv,
    env: {},
    stdin: stdin(),
    stdout,
    readFile: none,
    readDescriptor: none,
    unlink: none,
    connect,
    clock: clock({at: 0}),
    tools
  })
  t.after(async () => {
    ended = true
    wake()
    await exit
  })
  await ask('initialize', {protocolVersion: '2025-11-25'})
  return {
    list: () => ask('tools/list'),
    call: async (name = 'luma_status') => (await ask('tools/call', {name, arguments: {}})).result.structuredContent
  }
}

// The real ports over what the two readers give. The files themselves are judged by hub/connector-route.js.
function ports(t) {
  const files = {route: null, names: null}
  return {files, ...realPorts(ARGV, tempFolder(t), {route: () => files.route, names: () => files.names})}
}

test('launcher-with-luma-closed: with no route each tool is listed and each call answers luma_not_running', async t => {
  const client = await launcher(t, realPorts(ARGV, tempFolder(t)))
  assert.deepEqual(namesOf(await client.list()), every)
  assert.deepEqual(await client.call('luma_status'), refusal('luma_not_running'))
  assert.deepEqual(await client.call('luma_check'), refusal('luma_not_running'))
})

test('cache-and-route-tampering: a changed names file only shortens the shipped list. The list without a cache is byte for byte the shipped one', async t => {
  const real = ports(t)
  const client = await launcher(t, real)
  assert.equal(hashOf((await client.list()).result.tools), hashOf(shipped.tools))
  real.files.names = ['made_up_tool', every[1], every[0]]
  assert.deepEqual(namesOf(await client.list()), every.slice(0, 2))
})

test('the route says off: no tool, and a call answers not_connected', async t => {
  const real = ports(t)
  real.files.route = {state: 'off'}
  const client = await launcher(t, real)
  assert.deepEqual(namesOf(await client.list()), [])
  assert.deepEqual(await client.call(), refusal('not_connected'))
})

test('a door turned off after the start is seen without a restart of the launcher', async t => {
  const real = ports(t)
  const client = await launcher(t, real)
  assert.deepEqual(namesOf(await client.list()), every)
  real.files.route = {state: 'off'}
  assert.deepEqual(namesOf(await client.list()), [])
})

test('the hub comes back between two calls: the second call works without a restart of the launcher', async t => {
  const there = hub()
  let back = false
  const client = await launcher(t, {connect: () => (back ? there.connect() : closed())})
  assert.deepEqual(await client.call(), refusal('luma_not_running'))
  back = true
  assert.deepEqual(await client.call(), there.answer)
})

test('the list is answered before the hub takes the connection', async t => {
  let take
  const dialled = new Promise(resolve => {
    take = resolve
  })
  const client = await launcher(t, {connect: () => dialled})
  assert.deepEqual(namesOf(await client.list()), every)
  take({send() {}, async *lines() {}, close() {}})
})

test('--as label.tag: the name goes to the hub whole, and the names file is read under it', async t => {
  const folder = tempFolder(t)
  writeFileSync(
    join(folder, 'connector-names.json'),
    JSON.stringify({v: 1, labels: {claude: [every[0]], 'claude.abcd1234': [every[1]]}}),
    {mode: 0o600}
  )
  const argv = ['--as', 'claude.abcd1234']
  const greeted = []
  const parts = {
    contract: {describe: async () => ({problem: null, data: []})},
    stamp: channel => {
      greeted.push(channel.label)
      return {ok: false, code: 'not_connected'}
    },
    toolCall: async () => refusal('not_found')
  }
  const connect = async () => {
    const [near, far] = pair({peerA: null, peerB: null})
    serve(parts, {channel: {via: 'local', machine: 'hub'}, stream: far, clock: clock({at: 0})})
    return near
  }
  // With Luma closed the list is that of the name with its tag, and never that of the bare label.
  const cold = await launcher(t, {...realPorts(argv, folder), connect: closed, argv})
  assert.deepEqual(namesOf(await cold.list()), [every[1]])
  const client = await launcher(t, {...realPorts(argv, folder), connect, argv})
  assert.deepEqual(await client.call('luma_check'), refusal('not_connected'))
  assert.ok(greeted.length > 0 && greeted.every(label => label === 'claude.abcd1234'))
})

test('a name of another form after --as ends the launcher with 2', async () => {
  const none = () => {
    throw new Error('not reached')
  }
  for (const name of ['claude.ABCD1234', 'claude.abcd123', 'claude.abcd1234.x', '.abcd1234'])
    assert.equal(
      await run({
        argv: ['--as', name],
        env: {},
        stdin: [],
        stdout: {write: none},
        connect: none,
        clock: clock({at: 0}),
        tools: shipped
      }),
      2,
      name
    )
})

test('the real file imports nothing that reaches hub/beam-host.js or a store, and writes no file', () => {
  const folder = new URL('../../hub/', import.meta.url)
  const reached = new Set()
  const walk = file => {
    if (reached.has(file)) return
    reached.add(file)
    const source = readFileSync(new URL(file, folder), 'utf8')
    for (const [, next] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]\.\/([^'"]+)['"]/g)) walk(next)
  }
  walk('luma-mcp.js')
  assert.ok(reached.has('connector-route.js'))
  const barred = readdirSync(folder).filter(file => file === 'beam-host.js' || /store|journal/.test(file))
  assert.deepEqual(
    barred.filter(file => reached.has(file)),
    []
  )
  const writes = /\b(writeFile|appendFile|createWriteStream|mkdir|mkdtemp|rename|writeSync|truncate)/
  assert.deepEqual(
    [...reached].filter(file => writes.test(readFileSync(new URL(file, folder), 'utf8'))),
    []
  )
})

test('dataFolder is LUMA_HOME, else the default folder of the platform', () => {
  const home = '/made/up'
  assert.equal(dataFolder({env: {LUMA_HOME: '/set'}, platform: 'darwin', home}), '/set')
  assert.equal(dataFolder({env: {}, platform: 'darwin', home}), '/made/up/Library/Application Support/Luma')
  assert.equal(dataFolder({env: {}, platform: 'linux', home}), '/made/up/.local/share/luma')
  assert.equal(dataFolder({env: {XDG_DATA_HOME: '/data'}, platform: 'linux', home}), '/data/luma')
  assert.equal(dataFolder({env: {LOCALAPPDATA: 'C:\\Local'}, platform: 'win32', home: 'C:\\U'}), 'C:\\Local\\Luma\\Hub')
})
