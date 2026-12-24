import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {codexOptions} from '../../hub/agent-workers.js'
import {createRoutes} from '../../hub/engine-routes.js'
import {createProgram} from '../../hub/model-program.js'
import {tempFolder} from '../support/temp.js'

const jpeg = Buffer.from([255, 216, 255, 224, 1, 2, 255, 217])
const picture = {name: 'other', text: 'look', trusted: false, file: {type: 'image/jpeg'}, data: jpeg.toString('base64')}

test('one screen picture reaches the command as a file of that run, which goes with it. Two, a PNG or a stored file start nothing', async t => {
  const home = tempFolder(t)
  const help = [...codexOptions.filter(arg => arg.startsWith('--')), '--sandbox --output-schema --config --image'].join(
    ' '
  )
  const starts = []
  const program = createProgram('codex', {
    platform: 'darwin',
    find: async () => ({file: join(home, 'codex'), home, stamp: '1', signature: null, script: null}),
    probe: async () => ({help, signed: true}),
    start: (_file, args, options) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: Object.assign(new EventEmitter(), {destroy() {}}),
        stdin: Object.assign(new EventEmitter(), {
          write() {},
          destroy() {},
          end() {
            const file = join(options.cwd, args[args.indexOf('--image') + 1])
            starts.push({file, bytes: readFileSync(file)})
            setImmediate(() => {
              const events = [
                {type: 'item.completed', item: {type: 'agent_message', text: 'seen'}},
                {type: 'turn.completed'}
              ]
              child.stdout.emit('data', Buffer.from(events.map(event => JSON.stringify(event) + '\n').join('')))
              child.emit('close', 0)
            })
          }
        })
      })
      return child
    }
  })
  assert.equal((await program.state()).images, true)
  const ask = async parts => {
    const spec = {purpose: 'reasoning-only', route: {model: 'undisclosed'}, parts, tools: []}
    let last
    for await (const event of program.ask(spec)) last = event
    return last
  }

  assert.equal((await ask([picture])).text, 'seen')
  assert.deepEqual(starts[0].bytes, jpeg)
  assert.equal(existsSync(starts[0].file), false)

  for (const parts of [
    [picture, picture],
    [{...picture, file: {type: 'image/png'}}],
    [{...picture, file: {type: 'image/jpeg', id: 'media_1'}}]
  ])
    assert.equal((await ask(parts)).code, 'unsupported')
  assert.equal(starts.length, 1)
})

test('a picture that a person picked is never routed to a program, also where it takes a screen picture', () => {
  const choose = type =>
    createRoutes().choose({
      catalogue: [{id: 'r', type, holds: ['reasoning-only'], allowed: 'yes', takes: {images: true}, context: 1000}],
      purpose: 'reasoning-only',
      rights: {},
      size: {bytes: 1, images: 1, audio: 0},
      budget: {money: null}
    })
  assert.equal(choose('api').ok, true)
  assert.equal(choose('cli').reason, 'modality')
})
