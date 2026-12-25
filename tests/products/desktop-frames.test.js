// One picture that fails does not end the share: a new worker takes the next one.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {test} from 'node:test'
import {macFrames} from '../../hub/mac-frames.js'

const image = 'data:image/jpeg;base64,/9j/AAAA'

// Each worker answers with the next of `answers`; 'dies' ends it without a word.
function helper(answers) {
  let started = 0
  const launch = () => {
    started++
    const child = new EventEmitter()
    const stream = () => Object.assign(new EventEmitter(), {destroy() {}})
    child.stdout = stream()
    child.stdin = Object.assign(stream(), {
      write(line) {
        const frameSequence = Number(line.trim().split(' ')[1])
        const answer = answers.shift()
        queueMicrotask(() => {
          if (answer === 'dies') child.emit('exit', 1)
          else child.stdout.emit('data', Buffer.from(`${JSON.stringify({...answer, frameSequence})}\n`))
        })
        return true
      }
    })
    child.exitCode = 0
    child.kill = () => {}
    return child
  }
  return {launch, started: () => started}
}
const picture = (width = 1280, height = 800) => ({ok: true, image, width, height})
const frames = made => macFrames('/none', {launch: made.launch, wait: async () => {}})

test('a failed picture is taken again by a new worker', async () => {
  const made = helper([picture(), 'dies', picture()])
  const read = frames(made)
  const {signal} = new AbortController()
  assert.equal((await read(signal)).ok, true)
  assert.equal((await read(signal)).ok, true)
  assert.equal(made.started(), 2)
})

test('pictures that keep failing end after the last try', async () => {
  const made = helper(['dies', 'dies', 'dies', 'dies', picture()])
  const {signal} = new AbortController()
  assert.deepEqual(await frames(made)(signal), {ok: false, screenReason: 'capture'})
  assert.equal(made.started(), 4)
})

test('a new worker is held to the size of the last, and a lock is not tried again', async () => {
  const other = helper([picture(), 'dies', picture(1000, 800)])
  const read = frames(other)
  const {signal} = new AbortController()
  await read(signal)
  assert.deepEqual(await read(signal), {ok: false, screenReason: 'display'})
  const locked = helper([{ok: false, screenReason: 'locked'}, picture()])
  assert.deepEqual(await frames(locked)(new AbortController().signal), {ok: false, screenReason: 'locked'})
  assert.equal(locked.started(), 1)
})
