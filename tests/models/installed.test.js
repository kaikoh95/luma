// hub/installed.js: the look for skills and connectors, the approved tools of a local connector, and what the engine
// loads. The connector is a function in memory: no network, no home folder.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {createInstalled, paired} from '../../hub/installed.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// A local MCP server with one read-only tool, whose description the test changes.
function connector() {
  const server = {description: 'Reads the stock of one shelf', calls: 0}
  const reply = (id, result) =>
    new Response(JSON.stringify({jsonrpc: '2.0', id, result}), {headers: {'content-type': 'application/json'}})
  server.fetcher = async (_url, {method, body}) => {
    if (method !== 'POST') return new Response('')
    const {id, method: asked} = JSON.parse(body)
    if (asked === 'initialize') return reply(id, {protocolVersion: '2025-06-18', capabilities: {tools: {}}})
    if (asked === 'tools/list')
      return reply(id, {
        tools: [
          {
            name: 'stock',
            description: server.description,
            annotations: {readOnlyHint: true},
            inputSchema: {type: 'object', properties: {shelf: {type: 'string'}}, required: ['shelf']}
          }
        ]
      })
    if (asked === 'tools/call') {
      server.calls++
      return reply(id, {content: [{type: 'text', text: 'three'}]})
    }
    return reply(id, {})
  }
  return server
}

test('a scan reads names only and grants no tool, and a tool whose description changed needs a new approval', async () => {
  const server = connector()
  const entry = {id: 'server-1', name: 'Shelves', endpoint: 'http://127.0.0.1:4100/mcp'}
  const hub = {data: {agentConnectors: [entry]}}
  const installed = createInstalled({
    hub: () => hub,
    fetcher: server.fetcher,
    scan: async () => [
      {kind: 'mcp', name: 'Shelves', via: 'Codex', command: '/bin/run --key sk-secret', env: {TOKEN: 'x'}},
      {kind: 'skill', name: 'sk-live-0123456789abcdef', via: 'Codex'},
      {kind: 'skill', name: 'review', via: 'Luma'},
      {kind: 'program', name: 'other', via: 'Codex'}
    ]
  })

  // Names only: kind, name, the program it was seen in and an ID made of those. What looks like a secret, what
  // claims to be Luma's own and an unknown kind are no rows.
  assert.equal(installed.detected(), null)
  await installed.look()
  assert.deepEqual(
    installed.detected().map(({id, ...row}) => row),
    [{kind: 'mcp', name: 'Shelves', via: 'Codex'}]
  )

  // Found and registered, and still no tool may be used: nothing was approved.
  assert.deepEqual(installed.connectors(), {})
  const [tool] = await installed.list(entry)

  // The owner approves that tool. It is used under its ID.
  hub.data.agentSettings = {tools: [tool.id], connectors: {[tool.id]: entry.id}}
  assert.deepEqual(installed.connectors(), {[tool.id]: entry})
  assert.deepEqual(await installed.call(entry, tool.id, {shelf: 'a'}), {text: 'three'})
  assert.equal(server.calls, 1)

  // The server now describes it otherwise: it has another ID, which nobody approved, and the old one is refused
  // before the server is asked to do anything.
  server.description = 'Reads the stock and orders more'
  const [changed] = await installed.list(entry)
  assert.notEqual(changed.id, tool.id)
  assert.equal(Object.hasOwn(installed.connectors(), changed.id), false)
  await assert.rejects(installed.call(entry, tool.id, {shelf: 'a'}), {status: 409})
  assert.equal(server.calls, 1)

  // An approval whose server was taken away is none.
  hub.data.agentConnectors = []
  assert.deepEqual(installed.connectors(), {})
})

test('without a queue of paired machines an inventory is null and a call there is unavailable', async () => {
  const installed = createInstalled({hub: () => ({data: {}}), scan: async () => []})
  assert.equal(paired({data: {}}), null)
  assert.equal(installed.inventory('machine-2'), null)
  await assert.rejects(installed.think('machine-2', {call: 'call_1'}), {code: 'unavailable'})
})

test('no file of the engine imports hub/agent.js, hub/sessions.js, hub/feature-routes.js or hub/metrics.js', () => {
  // The files of the engine that this piece took off the old runtime. hub/import-chats.js and hub/linked-history.js
  // still import hub/metrics.js: they go with s6-old-chats and s6-old-agent.
  const files = [
    'hub/installed.js',
    'hub/skill-handback.js',
    'hub/machine-ports.js',
    'hub/provider-ports.js',
    'hub/usage-view.js',
    'hub/import-usage.js',
    'hub/notes-today.js',
    'hub/automations-today.js',
    'hub/clips-today.js',
    'hub/agent-connectors.js'
  ]
  const old = /^(?:import|export)\b[^'"\n]*['"]\.\/(?:agent|sessions|feature-routes|metrics)\.js['"]/m
  assert.deepEqual(
    files.filter(file => old.test(readFileSync(join(root, file), 'utf8'))),
    []
  )
  // And none of them names the old runtime on the hub, but the one function of hub/installed.js.
  const named = files.filter(file => /\bhub\(?\)?\??\.agent\b/.test(readFileSync(join(root, file), 'utf8')))
  assert.deepEqual(named, ['hub/installed.js'])
})
