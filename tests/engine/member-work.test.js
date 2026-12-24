// Contract 6.5: a member's notes, goals, schedules and phone on the engine. Over a real host in a temporary folder,
// today's hub and the real gate. All of it is made up.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {automationDoors} from '../../hub/automations-door.js'
import {automationsToday} from '../../hub/automations-today.js'
import {baseId} from '../../hub/coordinator.js'
import {openEngine} from '../../hub/cutover.js'
import {limits} from '../../hub/engine-contract.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {createNotesDoors} from '../../hub/notes-door.js'
import {createKeeper} from '../../hub/schedule-keeper.js'
import * as vault from '../../web/workspace-crypto.js'
import {clock as scripted, random} from '../support/clock.js'
import {engineWorld, settle as settled} from '../support/engine.js'
import {channel, machine, other} from '../support/gate.js'
import {models} from '../support/models.js'
import {tempFolder} from '../support/temp.js'
import {notesToday} from '../../hub/notes-today.js'
import {account, allowModels, chatRow, old, settle, shapeOf, textRow, todayWorld, uuid} from '../support/today-chats.js'

const MEMBER = 'a11ce000-0000-4000-8000-0000000000b1'
const says = text => ({text})
const refused = code => error => error.code === code

test("the ask of a member's phone is answered in the owner's fields, and neither reaches the other's chat", async t => {
  const world = await todayWorld(t, {lines: [says('For the owner'), says('For the member')]})
  const {hub, pair, sessions, turn, view} = world
  const sam = hub.manage({op: 'create', name: 'Sam'}).account.id
  await allowModels(world)
  const phone = pair('ios'),
    theirs = pair('ios', sam)
  const ask = async (self, chat) => {
    const input = turn(uuid(chat), 'A question', {target: self, luma: true})
    await sessions.ask(self, {...input, target: baseId})
    await settle()
    return {input, answer: await sessions.handle(self, {op: 'status', chatId: input.chatId, turnId: input.turnId})}
  }
  const own = await ask(phone, 1),
    member = await ask(theirs, 2)
  assert.deepEqual(shapeOf(member.answer), shapeOf(own.answer))
  assert.equal(view.run(view.chat(uuid(2)).runs[0]).account, sam)
  assert.deepEqual(
    sessions.list(theirs).map(session => session.chatId),
    [uuid(2)]
  )
  assert.deepEqual(
    sessions.list(phone).map(session => session.chatId),
    [uuid(1)]
  )
  for (const [self, {input}] of [
    [theirs, own],
    [phone, member]
  ])
    await assert.rejects(sessions.handle(self, {op: 'status', chatId: input.chatId, turnId: input.turnId}), {
      status: 404
    })
})

test('the ask of a phone with a retired turn ID is refused after the expiry of its pair too', async t => {
  const world = await todayWorld(t, {lines: [says('Never')]})
  const {pair, sessions, turn, put} = world
  const phone = pair('ios')
  const input = turn(uuid(1), 'Again', {target: baseId, luma: true})
  const proof = createHash('sha256')
    .update('luma.turn.v1:' + phone + ':' + input.turnId)
    .digest('base64url')
  await put(textRow('chatretired', JSON.stringify({pairs: [[proof, 1]]})))
  await assert.rejects(sessions.ask(phone, input), {status: 409})
})

test("a member's notebook reads and changes that member's notes and recordings alone", async t => {
  const dir = tempFolder(t),
    clock = scripted({at: 1_800_000_000_000})
  const opened = await openEngine({
    dir,
    engine: {
      classes: {notes: 'v1'},
      account,
      workspace: 'ws_1',
      program: 'test',
      ports: {
        products: createProducts({kinds: []}),
        clock,
        random: random('member-notes'),
        models: models([], {clock})
      },
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors: createNotesDoors({now: clock.now})
    }
  })
  t.after(() => opened.close())
  assert.equal(opened.fault, null)
  const as = peer => async (entry, input) =>
    (await opened.door.handle({surface: 'portal', peer, body: {entry, input}})).value
  const owner = as({id: 'web_owner'}),
    member = as({id: 'web_member', account: MEMBER})
  const enrol = async (ask, device) => {
    const keys = await vault.deviceKeys({extractable: true})
    assert.equal((await ask('notes.enrol', {device, publicKey: keys.publicKey})).ok, true)
  }
  await enrol(owner, 'web_owner')
  await enrol(member, 'web_member')
  let count = 0
  const create = (ask, device, id, text) =>
    ask('notes.submit', {
      device,
      parts: null,
      edit: {
        operation: 'op_' + ++count,
        kind: 'note',
        id,
        base: null,
        change: {op: 'create', fields: {text}},
        on: null,
        line: 'first'
      }
    })
  assert.equal((await create(owner, 'web_owner', 'note_owner', 'Mine')).ok, true)
  assert.equal((await create(member, 'web_member', 'note_member', 'Theirs')).ok, true)

  const ids = async ask => (await ask('notes.heads', {})).items.map(item => item.id)
  assert.deepEqual(await ids(member), ['note_member'])
  assert.deepEqual(await ids(owner), ['note_owner'])
  await assert.rejects(member('notes.open', {note: 'note_owner'}), refused('not_found'))
  await assert.rejects(owner('notes.open', {note: 'note_member'}), refused('not_found'))
  const edit = {operation: 'op_x', kind: 'note', id: 'note_owner', base: 1, on: null, line: 'first'}
  const answer = await member('notes.submit', {
    device: 'web_member',
    parts: null,
    edit: {...edit, change: {op: 'edit', fields: {text: 'Changed'}}}
  })
  assert.deepEqual(answer, {ok: false, code: 'not_found'})

  // A recording of the member goes to the member's own note and to no note of the owner.
  const bytes = Buffer.from('take')
  const raw = await vault.raw(bytes)
  const begin = note =>
    member('notes.begin', {
      device: 'web_member',
      upload: 'up_' + ++count,
      file: 'file_' + count,
      note,
      name: 'take.wav',
      mime: 'audio/wav',
      size: bytes.length,
      raw,
      pieces: 1,
      anchor: null,
      sound: null,
      duration: null,
      block: null
    })
  assert.notEqual((await begin('note_owner')).state, 'open')
  assert.equal((await begin('note_member')).state, 'open')
})

test('a member reads the own goals and schedules, and the owner does not read them', async () => {
  const row = (id, of) => ({
    id,
    kind: 'goal',
    title: id,
    account: of,
    author: {kind: of === account ? 'owner' : 'member', id: of},
    draftedBy: null,
    revision: 1,
    withheld: false,
    status: 'known',
    body: {timing: null, consent: null, status: 'paused', requester: {origin: 'none'}}
  })
  const view = {
    rows: () => [row('mine', account), row('theirs', MEMBER)],
    text: () => null,
    setting: () => null,
    runsAbout: () => [],
    run: () => null
  }
  const host = {
    machine,
    parts: {
      isolation: {mayRead: (_, by, item) => item.account === by.account.id},
      registry: {actions: []}
    }
  }
  const read = (entry, of, standing) =>
    automationDoors[entry].run({
      view,
      host,
      channel: {via: 'portal'},
      requester: {kind: 'web', account: {id: of, standing}},
      input: {}
    })
  const listed = await read('workflows.schedules', MEMBER, 'member')
  assert.deepEqual(
    listed.items.map(item => item.id),
    ['theirs']
  )
  assert.deepEqual(
    (await read('workflows.schedules', account, 'owner')).items.map(item => item.id),
    ['mine']
  )
  await assert.rejects(read('workflows.list', MEMBER, 'member'), refused('not_owner'))
})

test("a schedule of a member is stamped with a member's standing, and one of the owner with the owner's", async t => {
  const stood = {}
  const row = (id, of) => ({
    id,
    account: of,
    status: 'known',
    body: {status: 'active', template: {action: 'luma.ask'}, timing: {}}
  })
  const host = {
    machine,
    inside: {account, workspace: 'ws_1'},
    view: {rows: () => [row('mine', account), row('theirs', MEMBER)], text: () => null, setting: () => null},
    parts: {registry: {actions: []}},
    stamp: given => {
      stood[given.handle] = given.account.standing
      return {ok: false, code: 'not_connected'}
    }
  }
  const keeper = createKeeper({host, clock: scripted({at: 1_800_000_000_000})})
  t.after(() => keeper.close())
  keeper.wake()
  await settled()
  assert.deepEqual(stood, {mine: 'owner', theirs: 'member'})
})

test('a member answers the own card and not one of another account, and reaches the lent device alone', async () => {
  const sent = []
  const w = await engineWorld({
    link: {
      send: async to => {
        sent.push(to)
        throw new Error('no_reply')
      }
    }
  })
  const via = channel('portal', {
    account: {id: MEMBER, standing: 'member'},
    handle: 'web_member',
    machine: 'none',
    deviceClass: 'web'
  })
  const member = w.access.stamp(w.view, via).requester
  w.access.people(of => (of === MEMBER ? [{device: machine, actions: ['devices.run.timer']}] : []))
  const start = async (action, on, key, requester = member, from = via) => {
    const made = w.engine.start({
      channel: from,
      requester,
      input: {action, input: {machine: on, action: action.slice('devices.run.'.length), seconds: 60}, key}
    })
    await settled()
    await w.clock.advance(limits.waitMs.usual)
    return made
  }
  const answer = async card => {
    const made = w.engine.answer({
      channel: via,
      requester: member,
      input: {handoff: card.id, digest: card.digest, decision: 'approve'}
    })
    await settled()
    return made
  }
  // Another device, and the card of the owner's own request.
  assert.equal((await start('devices.run.timer', other, 'k'.repeat(21))).problem, 'not_found')
  const owners = await start('devices.run.timer', machine, 'k'.repeat(22), w.owner, channel('app'))
  const [ownersCard] = w.cardsOf(owners.ids.run)
  assert.equal((await answer(ownersCard)).problem, 'not_found')

  const mine = await start('devices.run.timer', machine, 'k'.repeat(23))
  const [card] = w.cardsOf(mine.ids.run)
  await answer(card)
  await settled()
  assert.deepEqual([...new Set(sent)], [machine])
})

test("removing a member empties that member's chats, the hidden ones too, and removing a device empties none", async t => {
  const world = await todayWorld(t, {lines: [says('For the owner'), says('For Sam'), says('For Kim')]})
  const {hub, pair, sessions, turn, view, put, host, adapter} = world
  await allowModels(world)
  hub.adapters = {chat: adapter, notes: notesToday({host}), workflows: automationsToday({host})}
  const sam = hub.manage({op: 'create', name: 'Sam'}).account.id,
    kim = hub.manage({op: 'create', name: 'Kim'}).account.id
  const ask = async (self, chat) => {
    await sessions.ask(self, turn(uuid(chat), 'Words of ' + chat, {target: baseId, luma: true}))
    await settle()
  }
  const phone = pair('ios', sam)
  await ask(pair('ios'), 1)
  await ask(phone, 2)
  await ask(pair('ios', kim), 3)
  await put(chatRow(uuid(4), [old(uuid(40), {self: phone})], {account: sam}))
  const wordsOf = chat =>
    view.chat(uuid(chat)).runs.map(id => view.text(view.operation(view.run(id).operation).input)?.text ?? null)
  const others = () => JSON.stringify([wordsOf(1), wordsOf(3)])
  const before = others()

  // The removal of one device hides its chats and keeps their texts.
  await hub.unpair(phone)
  assert.match(String(wordsOf(2)[0]), /Words of 2/)

  await assert.rejects(adapter.forgetMember(hub, account), {status: 400})
  await hub.adapters.notes.forget(hub, sam)
  assert.deepEqual(wordsOf(2), [null])
  assert.deepEqual(view.row('chats', uuid(4)).body.turns, [])
  assert.equal(others(), before)
})
