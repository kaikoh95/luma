import assert from 'node:assert/strict'
import test from 'node:test'
import {checkFile, createTools} from '../../hub/ai-tools.js'
import {acp} from '../../hub/program-acp.js'
import {createCatalogue} from '../../hub/provider-catalogue.js'
import {clock} from '../support/clock.js'

const HOME = '/home/someone'

test('a tool of the list that is found is a provider that has no yes', async () => {
  const tools = createTools({
    platform: 'linux',
    home: HOME,
    findFile: async name => (name === 'opencode' ? {file: HOME + '/bin/opencode', stamp: '1', home: HOME} : null)
  })
  const catalogue = createCatalogue({
    clock: clock({at: 1_800_000_000_000}),
    scan: async () => ({programs: await tools.states()}),
    today: {devices: () => [], actions: () => [], inventory: () => null}
  })
  catalogue.attach({
    own: 'mac',
    account: 'owner',
    name: 'Mac',
    view: {setting: () => null},
    append: async () => {},
    connections: []
  })
  await catalogue.refresh('mac')
  const routes = catalogue.routes('mac')
  catalogue.close()
  assert.deepEqual(
    routes.map(route => [route.provider, route.holds, route.allowed]),
    [['opencode', ['reasoning-only', 'machine-run'], 'no']]
  )
})

test('what the tool asks leave for waits for the person, and a no is passed on', () => {
  const launch = {goal: 'Tidy the folder', inputs: [], mode: 'default'}
  const talk = acp({id: 'made-up', args: ['acp']}).open({launch, home: HOME, mcp: null})
  const say = body => talk.line(JSON.stringify({jsonrpc: '2.0', ...body}))
  say({id: 1, result: {protocolVersion: 1}})
  say({id: 2, result: {sessionId: 's1'}})
  const asked = say({
    id: 9,
    method: 'session/request_permission',
    params: {
      sessionId: 's1',
      toolCall: {toolCallId: 't1', title: 'rm notes.txt', kind: 'execute'},
      options: [
        {optionId: 'yes', name: 'Allow', kind: 'allow_once'},
        {optionId: 'no', name: 'Reject', kind: 'reject_once'}
      ]
    }
  })
  assert.deepEqual(asked.write, [])
  const [{type, prompt}] = asked.events
  assert.equal(type, 'prompt')
  const [sent] = talk.answer({prompt, decision: 'deny'})
  assert.deepEqual(JSON.parse(sent), {
    jsonrpc: '2.0',
    id: 9,
    result: {outcome: {outcome: 'selected', optionId: 'no'}}
  })
})

test('a file that another account can change is found with its note', async () => {
  const entry = (mode, file) => ({uid: 501, gid: 20, mode, isFile: () => file})
  const system = open => ({
    platform: 'linux',
    uid: 501,
    gid: 20,
    home: HOME,
    fs: {
      realpath: async path => path,
      access: async () => {},
      stat: async path => (path === '/tools/mine' ? entry(0o755, true) : entry(path === '/tools' ? open : 0o755, false))
    }
  })
  assert.equal((await checkFile('/tools/mine', system(0o755))).note, null)
  assert.equal((await checkFile('/tools/mine', system(0o777))).note, 'changeable')
})
