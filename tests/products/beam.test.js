import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {Beams} from '../../hub/beam.js'
import {clock} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const address = 'https://beam-fixture.test/results'
const chat = '11111111-1111-4111-8111-111111111111'
const profile = '22222222-2222-4222-8222-222222222222'
const second = '33333333-3333-4333-8333-333333333333'
const uuid = n => '44444444-4444-4444-8444-' + String(n).padStart(12, '0')
const click = {op: 'click', role: 'button', label: 'Show results'}

function frame(message) {
  const data = Buffer.from(JSON.stringify(message))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(data.length)
  return Buffer.concat([header, data])
}

/** The far end of one native connection: it answers each command from the made-up page. */
class Link extends EventEmitter {
  constructor(page) {
    super()
    this.page = page
    this.said = []
    this.destroyed = false
  }
  write(buffer) {
    const message = JSON.parse(buffer.toString('utf8', 4))
    this.said.push(message)
    if (message.type !== 'command') return
    this.page.packets.push(message)
    if (this.page.lose === message.op) return queueMicrotask(() => this.destroy())
    const value =
      message.op === 'open'
        ? {id: ++this.page.tabs, window: 1}
        : message.op === 'inspect'
          ? {
              revision: uuid(++this.page.revisions),
              url: address,
              title: 'Results',
              headings: this.page.headings,
              controls: this.page.controls
            }
          : true
    this.emit('data', frame({type: 'result', id: message.id, status: 'ok', value}))
  }
  end() {
    this.destroy()
  }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('close')
  }
}

function memoryFlows() {
  const rows = new Map()
  const writes = []
  return {
    rows,
    writes,
    list: () => [...rows.values()],
    get: id => rows.get(id),
    async save(row) {
      await null
      writes.push('save')
      rows.set(row.id, structuredClone(row))
    },
    async remove(id) {
      await null
      writes.push('remove')
      rows.delete(id)
    }
  }
}

function fixture(t, {paired = true} = {}) {
  const dir = tempFolder(t)
  const apps = join(dir, 'Applications')
  for (const app of ['Google Chrome.app', 'Comet.app']) mkdirSync(join(apps, app), {recursive: true})
  const file = join(dir, 'luma.json')
  const time = clock({at: 1_000_000})
  const launched = []
  const page = {
    packets: [],
    tabs: 0,
    revisions: 0,
    lose: null,
    headings: ['Ready'],
    controls: [
      {ref: 0, role: 'textbox', label: 'Search', op: 'fill'},
      {ref: 1, role: 'button', label: 'Show results', op: 'click'}
    ]
  }
  const hub = {
    data: {beamWorkflows: {old: {id: 'old', name: 'Old', revision: 1}}},
    beamFlows: memoryFlows(),
    identity: () => ({id: 'owner'}),
    device: () => ({name: 'Fixture Mac'}),
    save() {
      writeFileSync(file, JSON.stringify(this.data))
    }
  }
  hub.save()
  const beam = new Beams(hub, dir, {
    home: dir,
    location: apps,
    platform: 'darwin',
    now: time.now,
    launch: app => launched.push(app)
  })
  beam.route = join(dir, 'app.sock')
  const connect = (code, id = profile) => {
    const link = new Link(page)
    beam.accept(link)
    link.emit('data', frame({type: 'hello', profile: id, name: 'Fixture', code}))
    return link
  }
  const ask = data => beam.handle('mac', data, {local: true})
  t.after(() => {
    for (const {socket} of beam.links.values()) socket.destroy()
  })
  const f = {beam, hub, page, time, launched, connect, ask, file, link: null}
  if (paired) f.link = connect(beam.install('chrome').code)
  f.sent = op => page.packets.filter(packet => packet.op === op).length
  f.save = async (steps, more = {}) =>
    (await ask({op: 'saveWorkflow', name: 'Look up', url: address, steps, ...more})).workflow
  return f
}

const openTab = async f => {
  const tab = await f.beam.open({chat, url: address, controller: 'agent'})
  return {tab, view: await f.beam.action(tab, chat, {op: 'inspect'})}
}

test('gate list line 88: a fill of 181 characters, an old revision, a private tab and a held one are each refused with before not called and no packet. before that throws sends nothing. A packet whose answer is lost is told as uncertain', async t => {
  const f = fixture(t)
  const {tab, view} = await openTab(f)
  let calls = 0
  const before = () => calls++
  const fill = {op: 'fill', ref: 0, revision: view.revision, value: 'red', before}
  const packets = f.page.packets.length
  await assert.rejects(f.beam.action(tab, chat, {...fill, value: 'a '.repeat(90) + 'b'}), {status: 400})
  await assert.rejects(f.beam.action(tab, chat, {...fill, revision: uuid(999)}), {status: 409})
  tab.private = true
  await assert.rejects(f.beam.action(tab, chat, fill), {status: 409})
  tab.private = false
  tab.controller = 'human'
  await assert.rejects(f.beam.action(tab, chat, fill), {status: 409})
  tab.controller = 'agent'
  assert.equal(calls, 0)
  assert.equal(f.page.packets.length, packets)

  const stop = new Error('stopped by the caller')
  await assert.rejects(
    f.beam.action(tab, chat, {
      ...fill,
      before: () => {
        throw stop
      }
    }),
    error => error === stop
  )
  assert.equal(f.page.packets.length, packets)
  assert.equal(!!tab.uncertain, false)

  f.page.lose = 'act'
  await assert.rejects(f.beam.action(tab, chat, fill), {status: 409})
  assert.equal(calls, 1)
  assert.equal(f.sent('act'), 1)
  assert.equal(f.beam.publicTab(tab).uncertain, true)
})

test('without before every answer is that of today, check included', async t => {
  const f = fixture(t)
  const {tab, view} = await openTab(f)
  const refused = new Error('check said no')
  const act = {op: 'click', ref: 1, revision: view.revision}
  await assert.rejects(
    f.beam.action(tab, chat, {
      ...act,
      check: () => {
        throw refused
      }
    }),
    error => error === refused
  )
  assert.equal(f.sent('act'), 0)
  let checked = 0
  const after = await f.beam.action(tab, chat, {...act, check: () => checked++})
  assert.equal(checked, 1)
  assert.equal(after.title, 'Results')
  assert.equal(f.sent('act'), 1)
})

test('a made-up clock passes the expiry: the host refuses the old code, list says expired and not the code. refresh while it is valid is 409, and pressed twice at once after the expiry gives one new code, which pairs once', async t => {
  const f = fixture(t, {paired: false})
  const first = await f.ask({op: 'install', browser: 'chrome'})
  // The list alone says when the code runs out.
  await assert.rejects(f.ask({op: 'refresh', browser: 'chrome'}), error => {
    assert.deepEqual([error.status, error.code, error.expires], [409, 'code_valid', undefined])
    return true
  })
  await f.time.advance(300_000)
  assert.equal(f.connect(first.code).said.at(-1).type, 'error')
  const listed = await f.ask({op: 'list', chat})
  assert.deepEqual(listed.enrollment, {browser: 'chrome', state: 'expired', expires: first.expires})

  const [one, two] = await Promise.allSettled([
    f.ask({op: 'refresh', browser: 'chrome'}),
    f.ask({op: 'refresh', browser: 'chrome'})
  ])
  assert.equal(one.status, 'fulfilled')
  assert.equal(two.reason.code, 'code_valid')
  assert.equal(f.connect(one.value.code).said.at(-1).type, 'hello')
  assert.equal(f.connect(one.value.code, second).said.at(-1).type, 'error')
})

test('an enrolment that succeeded stays connected after the time has passed. Another browser than the chosen one is refused and the intended one is named', async t => {
  const f = fixture(t, {paired: false})
  const {code, expires} = await f.ask({op: 'install', browser: 'chrome'})
  for (const op of ['refresh', 'openBrowser'])
    await assert.rejects(f.ask({op, browser: 'comet'}), {status: 409, message: /Google Chrome/})
  assert.deepEqual(f.launched, [])
  f.connect(code)
  await f.time.advance(600_000)
  assert.deepEqual((await f.ask({op: 'list', chat})).enrollment, {browser: 'chrome', state: 'connected', expires})
})

test('install starts no process: the function that opens the browser is counted, and only openBrowser calls it', async t => {
  const f = fixture(t, {paired: false})
  const first = await f.ask({op: 'install', browser: 'chrome'})
  const again = await f.ask({op: 'install', browser: 'chrome'})
  assert.deepEqual([again.code, again.expires], [first.code, first.expires])
  await f.time.advance(300_000)
  await f.ask({op: 'refresh', browser: 'chrome'})
  assert.equal(f.launched.length, 0)
  await f.ask({op: 'openBrowser', browser: 'chrome'})
  assert.equal(f.launched.length, 1)
  assert.match(f.launched[0], /Google Chrome\.app$/)
  for (const op of ['install', 'refresh', 'openBrowser'])
    await assert.rejects(f.beam.handle('phone', {op, browser: 'chrome'}), {status: 403})
})

test('delete, a repeat of it, an older revision and a running replay. The other workflows and the default keep every byte', async t => {
  const f = fixture(t)
  await f.ask({op: 'default', beam: profile})
  const other = await f.save([click])
  let flow = await f.save([click])
  flow = await f.save([click], {id: flow.id, revision: flow.revision})
  const kept = JSON.stringify([f.hub.beamFlows.get(other.id), f.hub.data])
  await assert.rejects(f.ask({op: 'delete', id: flow.id, revision: 1}), {status: 409})

  const running = f.ask({op: 'replay', id: flow.id, chat})
  await assert.rejects(f.ask({op: 'delete', id: flow.id, revision: flow.revision}), {status: 409})
  assert.equal((await running).done, true)

  assert.deepEqual(await f.ask({op: 'delete', id: flow.id, revision: flow.revision}), {deleted: flow.id})
  assert.deepEqual(await f.ask({op: 'delete', id: flow.id, revision: flow.revision}), {deleted: flow.id})
  assert.equal(f.hub.beamFlows.get(flow.id), undefined)
  assert.equal(JSON.stringify([f.hub.beamFlows.get(other.id), f.hub.data]), kept)
})

test('replay with from, again and verified: a step that was made is never made twice. A click whose answer is lost gives uncertain, again true is 409 also after a new look, and the page counts one click. before that throws comes up out of replay, and nothing is paused', async t => {
  const f = fixture(t)
  const flow = await f.save([click, click, {op: 'check', label: 'Done'}])
  const run = data => f.beam.replay({id: flow.id, chat, ...data})
  const resume = async paused => {
    const tab = f.beam.tabs.get(paused.tab.key)
    await f.beam.control(tab, 'handback')
    return tab
  }

  // from: the first step is not made. The check holds, and again tries only the check.
  let paused = await run({from: 1})
  assert.deepEqual([paused.paused, paused.index, f.sent('act')], [true, 2, 1])
  let tab = await resume(paused)
  const refused = await run({key: tab.key, verified: true})
  assert.deepEqual([refused.paused, refused.index], [true, 2])
  tab = await resume(refused)
  await assert.rejects(run({key: tab.key, verified: true, again: true}), {status: 400})
  f.page.headings = ['Done']
  assert.equal((await run({key: tab.key, again: true})).done, true)
  assert.equal(f.sent('act'), 1)
  await assert.rejects(run({from: 3}), {status: 400})

  // A lost answer.
  f.page.lose = 'act'
  paused = await run({})
  assert.deepEqual([paused.paused, paused.uncertain, paused.index], [true, true, 0])
  f.page.lose = null
  f.connect()
  tab = await resume(paused)
  await f.beam.action(tab, tab.chat, {op: 'inspect'})
  await assert.rejects(run({key: tab.key, again: true}), {status: 409})
  assert.equal(f.sent('act'), 2)
  assert.equal((await run({key: tab.key, verified: true})).done, true)
  assert.equal(f.sent('act'), 3)

  const stop = new Error('the run was stopped')
  const before = () => {
    throw stop
  }
  await assert.rejects(run({before}), error => error === stop)
  const last = [...f.beam.tabs.values()].at(-1)
  assert.equal(last.controller, 'agent')
  assert.equal(last.active, false)
  assert.equal(last.replay.waiting, undefined)
  assert.equal(f.sent('act'), 3)
})

test('flows: with hub.beamFlows set, whose save gives a promise, the ops save, delete, list and replay go through it and luma.json keeps its bytes.', async t => {
  const f = fixture(t)
  const bytes = readFileSync(f.file, 'utf8')
  const flow = await f.save([click])
  assert.deepEqual(f.hub.beamFlows.writes, ['save'])
  assert.deepEqual((await f.ask({op: 'list', chat})).workflows, [{id: flow.id, name: 'Look up', revision: 1}])
  assert.equal(f.beam.summary('mac').beamWorkflowCount, 1)
  assert.equal((await f.ask({op: 'replay', id: flow.id, chat})).done, true)
  await f.ask({op: 'delete', id: flow.id, revision: 1})
  assert.deepEqual(f.hub.beamFlows.writes, ['save', 'remove'])
  assert.equal(readFileSync(f.file, 'utf8'), bytes)
})

test('without hub.beamFlows list gives setup and tabs with workflowsOffline true, every op on a recording is refused with coordinator_offline and 503, and with it the field is not there', async t => {
  const f = fixture(t)
  await openTab(f)
  const present = await f.ask({op: 'list', chat})
  assert.ok(!('workflowsOffline' in present))
  delete f.hub.beamFlows
  const bytes = readFileSync(f.file, 'utf8')
  const sent = f.page.packets.length
  const offline = {status: 503, code: 'coordinator_offline'}
  await assert.rejects(f.save([click]), offline)
  for (const op of ['workflow', 'replay', 'delete']) await assert.rejects(f.ask({op, id: 'old', revision: 1}), offline)
  // Everything else of the list stands as before: the setup and the open tab.
  assert.deepEqual(await f.ask({op: 'list', chat}), {...present, workflows: [], workflowsOffline: true})
  assert.equal(f.beam.summary('mac').beamWorkflowCount, 0)
  assert.equal(f.page.packets.length, sent)
  assert.equal(readFileSync(f.file, 'utf8'), bytes)
})

test('Continue with verified true alone takes a manual or private step as made and goes on', async t => {
  const f = fixture(t)
  const flow = await f.save([{op: 'manual', label: 'Sign in'}, click])
  const run = data => f.beam.replay({id: flow.id, chat, ...data})
  let paused = await run({})
  assert.deepEqual([paused.paused, paused.index], [true, 0])
  let tab = f.beam.tabs.get(paused.tab.key)
  await f.beam.control(tab, 'handback')
  assert.equal((await run({key: tab.key, verified: true})).done, true)
  assert.equal(f.sent('act'), 1)

  const two = await f.save([click])
  // A replay stopped by before leaves its tab open and unpaused, to be made private while it runs again.
  const before = () => {
    throw new Error('held')
  }
  await assert.rejects(f.beam.replay({id: two.id, chat, before}))
  tab = [...f.beam.tabs.values()].at(-1)
  await f.beam.control(tab, 'private')
  await assert.rejects(f.beam.replay({id: two.id, key: tab.key}), {status: 409})
  await f.beam.control(tab, 'handback')
  const running = f.beam.replay({id: two.id, key: tab.key})
  await f.beam.control(tab, 'private')
  paused = await running
  assert.deepEqual([paused.paused, paused.index], [true, 0])
  await f.beam.control(tab, 'handback')
  assert.equal((await f.beam.replay({id: two.id, key: tab.key, verified: true})).done, true)
  assert.equal(f.sent('act'), 1)
})
