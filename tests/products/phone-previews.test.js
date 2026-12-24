// The preview of a phone task under a turn of v1: a real host and a real hub, each in a temporary folder.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {baseId} from '../../hub/coordinator.js'
import {todayWorld, uuid} from '../support/today-chats.js'

// The smallest frame that the hub takes: a JPEG of 16 by 16 pixels.
const image = Buffer.from([255, 216, 255, 192, 0, 8, 8, 0, 16, 0, 16, 1, 255, 217]).toString('base64')
const gone = {status: 404}

// A turn that `self` asked, with a timer that its step sent to the phone and that the phone took up.
async function running(world, self, phone, chat) {
  const {hub, asked, turn, runsOf} = world
  const input = turn(uuid(chat))
  await asked(self, input)
  const {job} = hub.enqueue(baseId, hub.device(phone, baseId), 'Start a timer', {
    action: 'timer',
    value: '60',
    summary: '1 minute'
  })
  job.operation = runsOf(input.chatId)[0].operation
  const taken = await hub.resolve(phone, job.id, {status: 'running'})
  assert.equal(taken.job.previewAllowed, true)
  await world.sessions.handle(phone, {op: 'phoneFrame', jobId: job.id, image})
  return {chatId: input.chatId, turnId: input.turnId, jobId: job.id}
}

test('who asked in chat sees the frame of that job, another viewer, chat or turn does not, and the image is kept nowhere', async t => {
  const world = await todayWorld(t, {lines: [{text: 'Sent'}, {text: 'Sent'}]})
  const {hub, sessions, pair, link} = world
  const phone = pair('ios'),
    web = link()
  const ofApp = await running(world, baseId, phone, 1)
  const ofWeb = await running(world, web, phone, 2)
  const read = (self, ref) => sessions.handle(self, {op: 'phonePreview', ...ref})

  assert.equal((await read(baseId, ofApp)).preview.image, image)
  assert.equal((await read(web, ofWeb)).preview.image, image)
  const tasks = self => sessions.list(self).flatMap(row => (row.phoneTasks ?? []).map(one => one.jobId))
  assert.deepEqual(tasks(baseId), [ofApp.jobId])
  assert.deepEqual(tasks(web), [ofWeb.jobId])

  await assert.rejects(read(web, ofApp), gone)
  await assert.rejects(read(baseId, ofWeb), gone)
  await assert.rejects(read(phone, ofApp), gone)
  await assert.rejects(read(pair('web'), ofWeb), gone)
  await assert.rejects(read(baseId, {...ofApp, chatId: ofWeb.chatId}), gone)
  await assert.rejects(read(baseId, {...ofApp, turnId: ofWeb.turnId}), gone)
  await assert.rejects(read(baseId, {...ofApp, jobId: ofWeb.jobId}), gone)

  hub.save()
  assert.ok(!readFileSync(hub.file, 'utf8').includes(image))
  assert.ok(!JSON.stringify(sessions.list(baseId)).includes(image))
})

test('a deleted chat has no preview any more', async t => {
  const world = await todayWorld(t, {lines: [{text: 'Sent'}]})
  const phone = world.pair('ios')
  const ref = await running(world, baseId, phone, 1)
  await world.sessions.handle(baseId, {op: 'forget', chatId: ref.chatId})
  await assert.rejects(world.sessions.handle(baseId, {op: 'phonePreview', ...ref}), gone)
  await assert.rejects(world.sessions.handle(phone, {op: 'phoneFrame', jobId: ref.jobId, image}), {status: 409})
})
