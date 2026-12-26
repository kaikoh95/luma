// An invitation from end to end in one process: the portal's relay, the mail function, the coordinator with its engine
// and the code that the join page runs. Only the mail provider and the database behind the function are made up.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {CloudTasks, site} from '../../hub/cloud.js'
import {Hub} from '../../hub/core.js'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {createNotesDoors} from '../../hub/notes-door.js'
import {chatsKind} from '../../hub/products-chats.js'
import {allows, createPeople} from '../../hub/people.js'
import {MachinePool} from '../../hub/pool.js'
import {tasks} from '../../site/lib/tasks.js'
import {fileStorage} from '../../site/lib/workspace-record.js'
import * as vault from '../../web/workspace-crypto.js'
import {clock as scripted, random} from '../support/clock.js'
import {graphWorld, hour, iso} from '../support/graph-world.js'
import {tempFolder} from '../support/temp.js'

const NOW = 1_800_000_000_000
const secret = Buffer.alloc(32, 7).toString('base64url')
const supabase = {url: 'https://made-up.supabase.co', publishableKey: 'sb_publishable_made_up_key', email: true}
const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222'
const settle = () => new Promise(done => setImmediate(done))
// Loaded by URL, so that the type check of the JavaScript does not take in the function's TypeScript.
const {handle: mailFunction} = await import(
  new URL('../../supabase/functions/luma-invite/handler.ts', import.meta.url).href
)

// What the join page's module asks of a browser.
const page = {hash: '', pathname: '/workspace', origin: site}
const kept = new Map()
const storage = {
  getItem: name => kept.get(name) ?? null,
  setItem: (name, value) => kept.set(name, value),
  removeItem: name => kept.delete(name)
}
Object.assign(globalThis, {location: page, history: {replaceState: () => (page.hash = '')}})
for (const name of ['sessionStorage', 'localStorage'])
  Object.defineProperty(globalThis, name, {value: storage, configurable: true})
const pools = await import(new URL('../../site/public/workspace-pools.js', import.meta.url).href)

function portalIn(t, dir) {
  const mails = []
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const settings = {
      SUPABASE_URL: supabase.url,
      SUPABASE_SERVICE_ROLE_KEY: 'made-up-service-key',
      RESEND_API_KEY: 'made-up-mail-key',
      LUMA_INVITE_FROM: 'Luma <luma@example.com>',
      LUMA_PORTAL: site,
      LUMA_INVITE_KEY: 'made-up-invite-key'
    }
    return mailFunction(
      new Request(url, {method: 'POST', headers: options.headers, body: options.body}),
      name => settings[name],
      async (to, asked) => {
        if (String(to).endsWith('/invite_mail_take')) return Response.json('ok')
        mails.push(JSON.parse(asked.body))
        return Response.json({id: 'made-up'})
      }
    )
  })
  const inbox = tasks({
    secret,
    supabase,
    origin: site,
    dir,
    record: fileStorage(join(dir, 'workspaces.json')),
    inviteKey: 'made-up-invite-key',
    receiveMs: 100,
    sendMs: 1000
  })
  async function request(body, headers = {}) {
    const res = {
      statusCode: 0,
      setHeader() {},
      end(data) {
        this.writableEnded = true
        this.data = data
      },
      once() {},
      off() {}
    }
    const host = new URL(site).host
    await inbox({method: 'POST', body, headers: {host, 'content-type': 'application/json', ...headers}}, res)
    return {status: res.statusCode, body: JSON.parse(res.data)}
  }
  async function session(n) {
    const binding = String(n).repeat(43),
      now = NOW / 1000
    const cookie = await new EncryptJWT({
      sub: `supabase:made-up:${n}1111111-1111-4111-8111-111111111111`,
      provider: 'supabase',
      binding,
      email: `person-${n}@example.com`,
      name: 'Person ' + n
    })
      .setProtectedHeader({alg: 'dir', enc: 'A256GCM'})
      .setIssuer(site)
      .setAudience('__Host-luma')
      .setIssuedAt(now)
      .setExpirationTime(now + 30 * 86400)
      .encrypt(Buffer.from(secret, 'base64url'))
    return {origin: site, 'x-luma-binding': binding, cookie: '__Host-luma=' + cookie}
  }
  return {mails, request, session}
}

// Notes alone, which is what joining needs.
async function notesEngine(t, dir, hub) {
  const clock = scripted({at: NOW})
  const engine = await openEngine({
    dir,
    made: {hub},
    engine: {
      classes: {notes: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {products: createProducts({kinds: []}), clock, random: random('invite-whole')},
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors: {
        ...createNotesDoors({now: clock.now}),
        // It answers who it was asked as.
        'providers.list': {
          read: true,
          through: null,
          lane: () => null,
          long: false,
          run: async ({requester}) => ({account: requester.account.id, standing: requester.account.standing})
        }
      }
    }
  })
  assert.equal(engine.fault, null)
  return engine
}

// The coordinator over one folder: started again, it reads what it left.
async function coordinatorIn(t, dir, portal, registration, engineOver = notesEngine) {
  const hub = new Hub(dir, {hostPlatform: 'macos', execute: async () => ({ok: true})})
  hub.data.assistAccounts ??= []
  hub.adapters = {
    notes: {drop: async () => {}, localWork: async () => {}, notebook: () => []},
    clipboard: {state: () => ({clips: [], revision: 0, days: 90})}
  }
  hub.pool = new MachinePool(hub, {sample: async () => ({})})
  if (registration) {
    hub.data.cloud = registration
    hub.save()
  }
  const send = async payload => {
    const {status, body} = await portal.request(payload)
    if (status !== 200) throw Object.assign(new Error(body.error), {status, relayStatus: status})
    return body
  }
  const assistance = {unpaired: () => {}, status: () => null}
  const cloud = new CloudTasks(hub, {goals: {}, schedules: {}, assistance}, send)
  const people = createPeople({hub, cloud, assistance, site})
  cloud.people = people
  const engine = await engineOver(t, dir, hub)
  cloud.engine = {door: engine.door, state: () => engine.door.info()}
  let open = true
  const close = async () => {
    if (!open) return
    open = false
    cloud.close()
    await engine.close()
  }
  t.after(close)
  return {hub, cloud, people, engine, close}
}

// A signed-in browser: each request goes to the portal, and the coordinator takes its work until it is answered.
function browserOf(portal, headers, coordinator) {
  return async body => {
    let answer = null
    const sending = portal.request(body, headers).then(done => (answer = done))
    while (!answer) {
      await settle()
      if (answer) break
      const {key} = coordinator().hub.data.cloud
      const {body: received} = await portal.request({op: 'receive', key})
      for (const task of received.tasks ?? []) await coordinator().cloud.process(task, key)
    }
    await sending
    if (answer.status !== 200) throw Object.assign(new Error(answer.body.error), {status: answer.status})
    return answer.body
  }
}

// The owner's computer signs in to the portal, and the coordinator starts with what that gave.
async function signedIn(t, dir, portal, engineOver) {
  // The owner's computer signs in to the portal.
  const owner = await portal.session(1),
    verifier = 'v'.repeat(43)
  const challenge = (await import('node:crypto')).createHash('sha256').update(verifier).digest('hex')
  await portal.request({op: 'startDevice', challenge, label: 'macos'})
  await portal.request({op: 'claimDevice', challenge}, owner)
  const {body: signed} = await portal.request({op: 'finishDevice', verifier})
  return coordinatorIn(
    t,
    dir,
    portal,
    {
      key: signed.key,
      proof: signed.proof,
      email: 'person-1@example.com',
      machineId: 'a'.repeat(32),
      expires: 253_402_214_400_000
    },
    engineOver
  )
}

test('a person is invited by email, joins with that address alone and holds what was given', async t => {
  t.mock.timers.enable({apis: ['Date'], now: NOW})
  const dir = tempFolder(t)
  const portal = portalIn(t, tempFolder(t))

  let coordinator = await signedIn(t, dir, portal)
  // A second computer of the owner's, which is not ticked.
  coordinator.hub.data.devices.push({
    id: 'other_mac',
    name: 'Other',
    platform: 'macos',
    accountId: 'owner',
    capabilities: []
  })
  coordinator.hub.save()

  const appKeys = await vault.deviceKeys()
  const inApp = async (entry, input) =>
    (await coordinator.engine.door.handle({surface: 'app', body: {entry, input}})).value
  await inApp('notes.enrol', {device: 'app-1', publicKey: appKeys.publicKey})
  const note = {operation: 'op_1', kind: 'note', id: 'note_1', base: null, on: null, line: 'first'}
  const change = {op: 'create', fields: {text: 'Buy bread'}}
  assert.equal((await inApp('notes.submit', {device: 'app-1', edit: {...note, change}, parts: null})).ok, true)

  const invited = await coordinator.people.handle({
    op: 'invite',
    email: 'person-2@example.com',
    machines: ['mac'],
    level: 'view',
    screen: false
  })
  assert.equal(invited.sent, true)
  const [mail] = portal.mails
  const machine = coordinator.hub.devices().find(one => one.id === 'mac').name
  assert.equal(mail.to, 'person-2@example.com')
  assert.ok(mail.text.includes('Person 1 (person-1@example.com) invited you to use: ' + machine + '.'))

  // The link of the mail, as the page takes it from its address.
  const link = new URL(/https:\S+#join=\S+/.exec(mail.text)[0])
  assert.equal(link.origin + link.pathname, site + '/workspace')
  page.hash = link.hash
  const {join: code} = pools.takeComputerRequest()
  assert.equal(page.hash, '')

  await coordinator.close()
  coordinator = await coordinatorIn(t, dir, portal)

  const key = await pools.accountKey('A'.repeat(43))
  const joins = async headers =>
    pools.linkPool(
      key,
      await pools.pairingCode(code),
      browserOf(portal, headers, () => coordinator),
      {
        privateLink: false,
        name: 'Browser',
        id: 'b'.repeat(43)
      }
    )
  await assert.rejects(joins(await portal.session(3)), {code: 'wrong_account'})
  assert.ok(coordinator.hub.data.accounts.find(one => one.email === 'person-2@example.com').invite)

  const theirs = await portal.session(2)
  const {pool, state} = await joins(theirs)
  assert.deepEqual(state.account.access, {level: 'view'})
  assert.equal(state.account.owner, coordinator.hub.account('owner').name)
  // Their own browser, and of the owner's computers the ticked one alone.
  assert.deepEqual(
    state.devices.map(one => one.id),
    ['mac', state.self]
  )
  await assert.rejects(joins(theirs))
  assert.equal(coordinator.hub.data.devices.filter(one => one.platform === 'web').length, 1)

  const send = browserOf(portal, theirs, () => coordinator)
  const ask = async (op, data) => (await pools.exchange(pool, op, data, undefined, send)).data
  // Linked, the page reads its state again and learns the door that is its own.
  assert.equal((await ask('state', {})).engine?.role, 'member')
  // As the Notes page asks: it names the device that its state names.
  const borrow = (entry, input) => ask('engine', {entry, input: {device: state.self, ...input}, of: 'owner'})
  const theirKeys = await vault.deviceKeys()
  assert.equal((await borrow('notes.enrol', {publicKey: theirKeys.publicKey})).value.ok, true)
  const heads = (await borrow('notes.heads', {})).value
  assert.deepEqual(
    heads.items.map(one => one.line),
    ['Buy bread']
  )
  // The machine picker beside the owner's things is answered as the person, not as the owner.
  const picker = (await ask('engine', {entry: 'providers.list', input: {}, of: 'owner'})).value
  assert.deepEqual(picker, {account: state.account.id, standing: 'member'})

  const {id} = coordinator.hub.data.accounts.find(one => one.email === 'person-2@example.com')
  await coordinator.people.handle({op: 'access', id, level: 'off'})
  await assert.rejects(borrow('notes.heads', {}), {status: 403, code: 'not_owner'})
  await coordinator.people.handle({op: 'access', id, on: false})
  for (const call of [
    () => ask('state', {}),
    () => borrow('notes.heads', {}),
    () => ask('engine', {entry: 'describe', input: {}})
  ])
    await assert.rejects(call(), {status: 403, code: 'access_off'})
  // On again, the same link of the browser works: no new invitation.
  await coordinator.people.handle({op: 'access', id, on: true})
  assert.equal((await ask('state', {})).account.id, id)
})

test('with edit a person changes workflows, schedules, goals and notes and starts none; with view only reads', async t => {
  t.mock.timers.enable({apis: ['Date'], now: NOW})
  kept.clear()
  const dir = tempFolder(t)
  const portal = portalIn(t, tempFolder(t))
  let world = null
  const coordinator = await signedIn(t, dir, portal, async (t, dir, hub) => {
    // A goal is made with a chat of its own.
    world = await graphWorld(t, {dir, hub, at: NOW, kinds: clock => [chatsKind({clock, history: {}})]})
    return {door: world.door, close: world.close}
  })
  await coordinator.people.handle({
    op: 'invite',
    email: 'person-2@example.com',
    machines: ['mac'],
    level: 'edit',
    screen: false
  })
  page.hash = new URL(/https:\S+#join=\S+/.exec(portal.mails[0].text)[0]).hash
  const theirs = await portal.session(2)
  const send = browserOf(portal, theirs, () => coordinator)
  const {pool, state} = await pools.linkPool(
    await pools.accountKey('A'.repeat(43)),
    await pools.pairingCode(pools.takeComputerRequest().join),
    send,
    {privateLink: false, name: 'Browser', id: 'b'.repeat(43)}
  )
  const borrow = async (entry, input) => {
    const {data} = await pools.exchange(pool, 'engine', {entry, input, of: 'owner'}, undefined, send)
    return data.value ?? data.result
  }
  // As workflow-page.js and plan-page.js send a start.
  let made = 0
  const key = () => '5a000000-0000-4000-8000-' + String(++made).padStart(12, '0')
  const workflow = (input, more) => borrow('start', {action: 'workflows.save', input, key: key(), ...more})
  const plan = (action, input, base) =>
    borrow('start', {action, input, key: key(), wait: 20, review: false, ...(base != null && {base})})

  const prompt = 'Read the list and say what is missing.'
  const own = await world.start('workflows.save', {name: 'Shopping', prompt}, {base: null})
  assert.equal(own.problem ?? null, null)
  const appKeys = await vault.deviceKeys()
  const inApp = async (entry, input) => (await world.door.handle({surface: 'app', body: {entry, input}})).value
  await inApp('notes.enrol', {device: 'app-1', publicKey: appKeys.publicKey})
  const note = {operation: 'op_1', kind: 'note', id: 'note_1', base: null, on: null, line: 'first'}
  const written = {op: 'create', fields: {text: 'Buy bread'}}
  assert.equal((await inApp('notes.submit', {device: 'app-1', edit: {...note, change: written}, parts: null})).ok, true)

  const workflows = async () => (await borrow('workflows.list', {limit: 50})).items
  const schedules = async () => (await borrow('workflows.schedules', {limit: 50, kept: true})).items
  const goals = async () => (await borrow('workflows.goals', {limit: 50, kept: true})).items
  const done = async answer => {
    const {state, problem} = await answer
    assert.deepEqual({state, problem}, {state: 'done', problem: null})
  }

  const [item] = await workflows()
  const read = () => borrow('workflows.read', {automation: item.id})
  const {row} = await read()
  const saving = {automation: item.id, name: 'Shopping', prompt: prompt + ' Be short.'}
  await done(workflow(saving, {base: row.revision}))
  assert.equal((await read()).row.body.nodes[0].instructions, saving.prompt)
  assert.equal(world.host.view.row('automations', item.id).stepMarks.step.writer, 'unproven')

  const firstAt = iso(NOW + hour)
  const scheduled = {
    name: 'Plants',
    timing: {cadence: 'once', firstAt, timeZone: 'UTC'},
    template: {action: 'luma.ask', input: {text: 'Water the plants', references: [], machine: world.host.machine}},
    missed: 'latest'
  }
  await done(plan('schedules.change', {op: 'create', ...scheduled}))
  let [schedule] = await schedules()
  await done(
    plan('schedules.change', {schedule: schedule.id, op: 'edit', ...scheduled, name: 'Ferns'}, schedule.revision)
  )
  const goal = {brief: 'Tidy the list', evidence: '', budget: {}, automation: '', machine: world.host.machine}
  await done(plan('goals.change', {op: 'create', ...goal}))
  let [aim] = await goals()
  await done(plan('goals.change', {goal: aim.id, op: 'edit', ...goal, brief: 'Sort the list'}, aim.revision))
  await world.advance(2 * hour)
  ;[schedule] = await schedules()
  assert.deepEqual(
    [schedule.title, schedule.body.status, schedule.body.consent, schedule.marks.history],
    ['Ferns', 'paused', null, []]
  )
  ;[aim] = await goals()
  assert.deepEqual([aim.title, aim.body.status], ['Sort the list', 'planned'])

  await borrow('notes.enrol', {device: state.self, publicKey: (await vault.deviceKeys()).publicKey})
  const rewrite = (operation, base, before, text) =>
    borrow('notes.submit', {
      device: state.self,
      edit: {...note, operation, base, on: {text: before}, change: {op: 'edit', fields: {text}}},
      parts: null
    })
  const lines = async () => (await inApp('notes.heads', {device: 'app-1'})).items.map(one => one.line)
  assert.equal((await rewrite('op_2', 1, 'Buy bread', 'Buy oat bread')).ok, true)
  assert.deepEqual(await lines(), ['Buy oat bread'])

  // What runs something stays the owner's, at either level.
  const refused = {status: 403, code: 'not_owner'}
  await assert.rejects(plan('workflows.activate', {schedule: schedule.id, on: true}, schedule.revision), refused)
  const {id} = coordinator.hub.data.accounts.find(one => one.email === 'person-2@example.com')
  // The machine picker of the two forms. This world has no door for it, so the table answers here.
  assert.equal(allows(coordinator.hub, id, 'providers.list', {}), true)

  await coordinator.people.handle({op: 'access', id, level: 'view'})
  for (const call of [
    () => workflow(saving, {base: row.revision + 1}),
    () => workflow({automation: item.id, remove: true}, {base: row.revision + 1}),
    () => plan('schedules.change', {op: 'create', ...scheduled}),
    () => plan('schedules.change', {schedule: schedule.id, op: 'edit', ...scheduled}, schedule.revision),
    () => plan('schedules.change', {schedule: schedule.id, op: 'remove'}, schedule.revision),
    () => plan('goals.change', {op: 'create', ...goal}),
    () => plan('goals.change', {goal: aim.id, op: 'edit', ...goal}, aim.revision),
    () => plan('goals.change', {goal: aim.id, op: 'stop'}, aim.revision),
    () => rewrite('op_3', 2, 'Buy oat bread', 'Buy rye bread')
  ])
    await assert.rejects(call(), refused)
  assert.equal((await read()).row.revision, row.revision + 1)
  assert.deepEqual([(await workflows()).length, (await schedules()).length, (await goals()).length], [1, 1, 1])
  assert.deepEqual(
    (await borrow('notes.heads', {device: state.self})).items.map(one => one.line),
    ['Buy oat bread']
  )
})
