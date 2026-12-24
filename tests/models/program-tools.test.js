// Luma's own tools in a run of a program (hub/program-run.js). The program is never started: the double reads what it
// was handed and answers a child that did not start, which ends the run.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {existsSync, readFileSync, statSync} from 'node:fs'
import {test} from 'node:test'
import {claude} from '../../hub/program-claude.js'
import {createPrograms} from '../../hub/program-run.js'
import {clock} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

test('a run with a capability is given Luma as a server, by a private file that goes with the run. One without is not', async t => {
  const seen = []
  const programs = createPrograms({
    machine: 'm-1',
    catalogue: {},
    find: async () => ({file: '/programs/claude', script: null, help: '--mcp-config'}),
    adapters: {claude},
    clock: clock({at: 0}),
    home: '/home/person',
    temp: tempFolder(t),
    launcher: {node: '/app/node', script: '/app/luma-mcp.js', data: '/data'},
    spawn: (_file, args) => {
      const at = args.indexOf('--mcp-config')
      const server = at < 0 ? null : Object.values(JSON.parse(args[at + 1]).mcpServers)[0]
      const file = server?.env.LUMA_RUN_FILE
      seen.push({
        strict: args.includes('--strict-mcp-config'),
        args: server?.args ?? null,
        file,
        kept: file ? readFileSync(file, 'utf8') : null,
        mode: file ? statSync(file).mode & 0o077 : null,
        told: args.join(' ').includes('made-up-capability')
      })
      return new EventEmitter()
    }
  })
  const launch = {provider: 'claude', mode: 'default', model: 'undisclosed', goal: 'goal', inputs: []}
  const ran = capability =>
    new Promise(resolve => programs.start(launch, {capability, emit: event => event.type === 'report' && resolve()}))

  await ran('made-up-capability')
  await ran(null)
  await programs.close()

  const [given, none] = seen
  assert.deepEqual(given.args, ['/app/luma-mcp.js', '--run'])
  assert.equal(given.kept, 'made-up-capability')
  if (process.platform !== 'win32') assert.equal(given.mode, 0)
  assert.equal(given.told, false)
  assert.equal(given.strict, false)
  assert.equal(existsSync(given.file), false)
  assert.equal(none.args, null)
})
