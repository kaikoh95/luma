// What the portal's shell does for the chats of v1: site/public/workspace-chats.js, and where site/public/workspace.js
// calls it. Failures give counts and names, and print no source.
import assert from 'node:assert/strict'
import {webcrypto} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {assets} from '../../site/server.js'
import {
  boxHandover,
  boxName,
  CANNOT_OPEN,
  chatPages,
  clearDevice,
  openBox,
  placeOf,
  portalChats,
  unsentNote
} from '../../site/public/workspace-chats.js'
import {productPages} from '../../site/public/workspace-products.js'
import {createOutbox, indexedStore} from '../../web/chat-outbox.js'
import {BOX, boxRows, chatsHost, imported, POOL, PORTAL, profileFolder} from '../support/chats-profile.js'
import {clock as scripted, random} from '../support/clock.js'
import {fakeIndexedDB} from '../support/indexed-db.js'
import {fakeDocument, flush} from './dom.js'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const script = read('site/public/workspace.js')
const count = (text, part) => text.split(part).length - 1

const tabStorage = () => {
  const held = new Map()
  return {held, getItem: name => held.get(name) ?? null, setItem: (name, value) => void held.set(name, value)}
}

// One browser tab on a portal: the engine's shell as the class chat stands, the link that is open, and the store of
// web/chat-page.js as far as the shell asks it. page() is one load of the page.
function tab({chat = 'v1'} = {}) {
  const storage = tabStorage()
  const world = {
    storage,
    link: /** @type {any} */ ({pool: 'a'.repeat(32), pools: ['a'.repeat(32), 'b'.repeat(32)]}),
    loads: 0,
    made: 0,
    drafts: new Map(),
    stores: [],
    popups: [],
    page() {
      const sessions = new Map()
      const shell = {surface: 'portal'}
      const engine = {shell, on: name => name === 'chat' && chat === 'v1'}
      const load = async () => {
        world.loads++
        return {
          chatSession(given, outbox) {
            assert.equal(given, shell)
            if (!sessions.has(outbox.scope)) {
              const listeners = new Set()
              const chats = new Map()
              const store = {
                listeners,
                chats,
                on: listener => (listeners.add(listener), () => listeners.delete(listener)),
                chat: id => chats.get(id) ?? {head: null, turns: [], sending: []},
                draft: async id => world.drafts.get(outbox.scope + ':' + id) ?? null
              }
              world.stores.push(store)
              const session = {
                scope: outbox.scope,
                outbox,
                store,
                uses: 0,
                newChat: () => 'new-' + ++world.made,
                retain: () => (session.uses++, session),
                release: () => void session.uses--
              }
              sessions.set(outbox.scope, session)
            }
            return sessions.get(outbox.scope)
          }
        }
      }
      const popupOf = async () => ({
        chatPopup: (host, given) => {
          const drawn = {host, ...given, disposed: false, dispose: () => void (drawn.disposed = true)}
          world.popups.push(drawn)
          return drawn
        }
      })
      return {sessions, shell, chats: portalChats({engine, link: () => world.link, storage, load, popupOf})}
    }
  }
  return world
}

test('at v1 the pages chat and chats are of class chat and load the chat page. A chat opens by its ID and its turn, and with no ID a new chat stands, whose composer is that of the welcome page', async () => {
  const loaded = []
  const pages = chatPages(async () => ({load: () => (loaded.push('page'), {mount() {}})}))
  assert.deepEqual(Object.keys(pages), ['chat', 'chats'])
  for (const page of Object.values(pages)) assert.equal(page.class, 'chat')
  assert.equal(loaded.length, 0)
  await pages.chat.load()
  assert.deepEqual(loaded, ['page'])

  assert.deepEqual(placeOf('chat_1'), {chat: 'chat_1', turn: null})
  assert.deepEqual(placeOf('chat_1/turn-2'), {chat: 'chat_1', turn: 'turn-2'})
  for (const wrong of ['', 'a/b/c', 'a b', 'a/', '../x']) assert.equal(placeOf(wrong), null, wrong)

  const world = tab()
  const {chats, sessions} = world.page()
  assert.equal(chats.open(), null)
  assert.equal(await chats.show('chat_1/turn-2'), true)
  const outbox = {scope: world.link.pool, scopes: world.link.pools}
  assert.deepEqual(chats.seed('chat'), {chat: 'chat_1', turn: 'turn-2', draft: null, outbox})
  // The list never takes the chat of the other page, and no other page gets a seed.
  assert.deepEqual(chats.seed('chats'), {chat: null, turn: null, draft: null, outbox})
  assert.equal(chats.seed('usage'), null)
  assert.equal(await chats.show('not/a/place'), false)
  assert.equal(chats.open().chat, 'chat_1')

  assert.equal(await chats.show(), true)
  assert.deepEqual(chats.seed('chat'), {chat: 'new-1', turn: null, draft: null, outbox})
  const session = sessions.get(world.link.pool)
  assert.equal(session.uses, 1)
  chats.dispose()
  assert.equal(session.uses, 0)
  assert.equal(session.store.listeners.size, 0)
})

test("the popup of the conductor draws the chat of the page from the same store in its frame, hides today's parts of the panel but those that are kept, and release gives them back", async () => {
  const world = tab()
  const {chats, sessions, shell} = world.page()
  const part = () => ({hidden: false})
  const [head, log, compose, frame, shut] = [part(), part(), part(), part(), {hidden: true}]
  const panel = {children: [head, log, compose, frame, shut]}
  // Nothing is open yet: today's popup stands.
  assert.equal(chats.popup({panel, frame, keep: [head], open: true}), false)
  assert.equal(frame.hidden, true)
  await chats.show('chat_1')
  assert.equal(chats.popup({panel, frame, keep: [head], open: true}), true)
  await flush()
  assert.deepEqual([head.hidden, log.hidden, compose.hidden, frame.hidden], [false, true, true, false])
  assert.equal(world.popups.length, 1)
  const [drawn] = world.popups
  assert.equal(drawn.host, frame)
  assert.equal(drawn.chat, 'chat_1')
  assert.equal(drawn.shell, shell)
  assert.equal(drawn.store, sessions.get(world.link.pool).store)
  // The same chat in the same frame is drawn once.
  assert.equal(chats.popup({panel, frame, keep: [head], open: true}), true)
  await flush()
  assert.equal(world.popups.length, 1)
  // Another chat of the page takes its place.
  await chats.show('chat_2')
  chats.popup({panel, frame, keep: [head], open: true})
  await flush()
  assert.equal(drawn.disposed, true)
  assert.equal(world.popups[1].chat, 'chat_2')
  // Closed: the frame goes and its view with it. What was hidden before stays hidden after release.
  assert.equal(chats.popup({panel, frame, keep: [head], open: false}), true)
  assert.deepEqual([frame.hidden, world.popups[1].disposed], [true, true])
  chats.release()
  assert.deepEqual([log.hidden, compose.hidden, shut.hidden], [false, false, true])
  // The shell hands the conductor the frame only while the class stands at v1.
  assert.equal(count(script, 'chatFrame:()=>newChats?.on()?newChats:null'), 1)
})

test('no outbox is named before the list of links has come and one is open, and the links that are offline or locked stand among its scopes', async () => {
  const world = tab()
  world.link = null
  const {chats} = world.page()
  assert.deepEqual(chats.seed('chats'), {chat: null, turn: null, draft: null})
  assert.equal(await chats.show('chat_1'), false)
  await chats.restore()
  assert.equal(chats.open(), null)
  assert.equal(world.loads, 0)
  // The shell hands in every link of the list, whatever its state.
  assert.equal(count(script, 'pools:pools.map(p=>p.pool)'), 1)
  assert.equal(count(script, 'pools.some(p=>p.pool===peer.pool)'), 1)
})

test("no engine field in the state: today's chat, and none of these files is asked for. A linked computer: today's chat", async () => {
  const world = tab({chat: 'today'})
  const {chats} = world.page()
  assert.equal(chats.on(), false)
  await chats.restore()
  assert.equal(chats.open(), null)
  const frame = {hidden: false}
  assert.equal(chats.popup({panel: {children: [frame]}, frame, keep: [], open: true}), false)
  assert.equal(frame.hidden, true)
  assert.equal(world.loads, 0)
  assert.equal(world.popups.length, 0)
  // The shell asks the class before it leaves today's chat, and mounts the page chat only with a chat of v1.
  assert.equal(count(script, 'if(newChats?.on()){'), 1)
  assert.equal(count(script, "(page!=='chat' || !!newChats?.open())"), 1)
  // Every file of the chat page is named by an import() of the new file alone: the shell's own text names none.
  for (const name of ['chat-page', 'chat-popup', 'chat-handover', 'chat-outbox', 'note-link', 'turn-stream'])
    assert.equal(count(script, '/' + name + '.js'), 0, name)
  const own = read('site/public/workspace-chats.js')
  assert.equal(count(own, "from '"), 0)
  for (const name of ['chat-page', 'chat-popup', 'chat-handover', 'chat-outbox', 'note-link'])
    assert.equal(count(own, "import('/" + name + ".js')"), 1, name)
  // A linked computer gets a state without the field, so it is the same path.
  assert.equal(count(script, 'if(state.engine) engineLoading??=loadEngine()'), 1)
})

test('a refresh opens the chat that stood in this Constellation. A new chat of which nothing was sent comes back only with its draft, and once something of it stands it is a chat as any other', async () => {
  const world = tab()
  const first = world.page()
  await first.chats.show('chat_1/turn-2')
  // The turn is not kept: the page keeps its own place.
  assert.deepEqual(JSON.parse(world.storage.held.get('luma-portal-chat')), {[world.link.pool]: {chat: 'chat_1'}})
  const again = world.page()
  await again.chats.restore()
  assert.deepEqual(again.chats.open(), {chat: 'chat_1', turn: null})

  // A new chat with nothing in it: the next load starts another one.
  await again.chats.show()
  assert.equal(again.chats.open().chat, 'new-1')
  const third = world.page()
  await third.chats.restore()
  assert.equal(third.chats.open().chat, 'new-2')
  // With a draft it is the same chat.
  world.drafts.set(world.link.pool + ':new-2', {text: 'Half a question'})
  const fourth = world.page()
  await fourth.chats.restore()
  assert.equal(fourth.chats.open().chat, 'new-2')
  // Its first send makes it a chat that stands.
  world.drafts.clear()
  const store = world.stores.at(-1)
  store.chats.set('new-2', {head: null, turns: [], sending: [{key: 'k'}]})
  for (const listener of store.listeners) listener('other')
  assert.equal(JSON.parse(world.storage.held.get('luma-portal-chat'))[world.link.pool].fresh, true)
  for (const listener of store.listeners) listener('new-2')
  assert.deepEqual(JSON.parse(world.storage.held.get('luma-portal-chat'))[world.link.pool], {chat: 'new-2'})
  const fifth = world.page()
  await fifth.chats.restore()
  assert.equal(fifth.chats.open().chat, 'new-2')
  // With nothing kept the page chat is a new chat.
  const empty = tab()
  const fresh = empty.page()
  await fresh.chats.restore()
  assert.deepEqual(fresh.chats.open(), {chat: 'new-1', turn: null, fresh: true})
})

test('the change from one Constellation to another and back brings the unsent draft of each', async () => {
  const world = tab()
  const [one, two] = world.link.pools
  const factory = fakeIndexedDB()
  const bytes = random('portal-chat')
  const copy = async (algorithm, key, data) => new Uint8Array(data).slice().buffer
  const crypto = {
    getRandomValues: array => (array.set(bytes(array.length)), array),
    subtle: {generateKey: async () => ({}), encrypt: copy, decrypt: copy}
  }
  let drawn = 0
  const uuid = () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, '0')}`
  const time = scripted({at: 1000})
  // The outbox of a page, made from the seed that the shell hands it.
  const outboxOf = chats =>
    createOutbox({...chats.seed('chat').outbox, store: indexedStore(factory), crypto, clock: time, uuid})
  const draft = text => ({text, references: [], files: [], machine: null, answer_only: false, local_only: false})

  // A change of the link drops the engine's shell, so each is a page of its own over the same browser.
  const first = world.page()
  await first.chats.show('chat_1')
  await outboxOf(first.chats).draft(first.chats.open().chat, draft('Unsent in one'))
  first.chats.dispose()

  world.link = {pool: two, pools: [one, two]}
  const second = world.page()
  await second.chats.restore()
  assert.equal(second.chats.open().chat, 'new-1')
  assert.equal(await outboxOf(second.chats).draft('chat_1'), null)
  await second.chats.show('chat_2')
  await outboxOf(second.chats).draft('chat_2', draft('Unsent in two'))
  second.chats.dispose()

  world.link = {pool: one, pools: [one, two]}
  const third = world.page()
  await third.chats.restore()
  assert.equal(third.chats.open().chat, 'chat_1')
  assert.equal((await outboxOf(third.chats).draft('chat_1')).text, 'Unsent in one')
  third.chats.dispose()

  world.link = {pool: two, pools: [one, two]}
  const fourth = world.page()
  await fourth.chats.restore()
  assert.equal(fourth.chats.open().chat, 'chat_2')
  assert.equal((await outboxOf(fourth.chats).draft('chat_2')).text, 'Unsent in two')
})

test('the box is opened with its key, handed over and left as it was. Without the key the page says that this browser cannot open it', async t => {
  const profile = await profileFolder(t),
    w = await chatsHost(t)
  await w.fill((await imported(profile.dir)).rows)
  const bytes = await readFile(profile.box)
  const key = raw => webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const {revision, box} = JSON.parse(String(bytes))
  assert.equal(await boxName(PORTAL), BOX)
  assert.deepEqual(await openBox({pool: POOL, key: await key(profile.key), revision, box}), boxRows)
  assert.deepEqual(await openBox({pool: POOL, key: null, revision: 0, box: null}), [])

  // The page reads the box as the portal holds it and keeps its mark apart.
  let reads = 0
  const storage = tabStorage()
  const page = w.page('portal')
  const made = async secret =>
    boxHandover({
      client: page.client,
      self: PORTAL,
      pool: POOL,
      key: await key(secret),
      load: async () => (reads++, {revision, box}),
      storage,
      clock: w.clock,
      file: () => import('../../web/chat-handover.js')
    })

  // Another key, another Constellation and no key open nothing, and nothing of the box is sent.
  const other = Buffer.from(profile.key).map(byte => byte ^ 1)
  assert.equal(await openBox({pool: POOL, key: await key(other), revision, box}), null)
  assert.equal(await openBox({pool: 'd'.repeat(32), key: await key(profile.key), revision, box}), null)
  assert.equal(await openBox({pool: POOL, key: null, revision, box}), null)
  const waiting = await (await made(other)).run()
  assert.equal(waiting.waiting, true)
  assert.equal(page.calls.length, 0)
  assert.equal(storage.held.size, 0)
  assert.deepEqual((await page.client.call('chats.list', {})).boxes, [{box: BOX, state: 'waiting'}])
  // The shell says so in words, once the hand-over has answered.
  assert.equal(count(script, 'if(version===generation && report?.waiting) status(CANNOT_OPEN,true)'), 1)
  assert.ok(CANNOT_OPEN.includes('cannot open'))

  const calls = page.calls.length
  const report = await (await made(profile.key)).run()
  assert.equal(report.done, true)
  assert.equal(report.waiting, false)
  assert.ok(report.added + report.joined > 0)
  for (const {entry, input} of page.calls.slice(calls)) {
    assert.equal(entry, 'chats.handover')
    assert.equal(input.source, 'portal')
    assert.equal(input.box, BOX)
  }
  assert.deepEqual(
    (await page.client.call('chats.list', {})).boxes.map(({box, state}) => [box, state]),
    [[BOX, 'done']]
  )
  assert.deepEqual(await readFile(profile.box), bytes)
  // The mark stands in a place of its own, by the Constellation, and a second run sends nothing.
  assert.deepEqual([...storage.held.keys()], ['luma-chat-handover:' + POOL])
  const sent = page.calls.length
  assert.equal((await (await made(profile.key)).run()).done, true)
  assert.equal(page.calls.length, sent)
  assert.equal(reads, 3)
  // The shell starts it with the key and the box of the link that is open.
  assert.equal(count(script, "load:()=>send({op:'transcript',id:link.pool})"), 1)
  assert.equal(count(script, 'self:link.id,pool:link.pool,key:poolAPI.privateChatKey?.(link)||key'), 1)
})

// What a sign-out reaches: the two clears of the shared files, and a browser that says which databases it has.
function device({
  names = ['luma.notes', 'luma-chat-outbox'],
  notes = async () => ({left: 0}),
  outbox = async () => {}
}) {
  const calls = [],
    log = []
  let asked = 0
  return {
    calls,
    log,
    files: () => asked,
    parts: {
      indexedDB: {databases: async () => names.map(name => ({name}))},
      log: code => log.push(code),
      clock: scripted({at: 0}),
      files: {
        notes: async () => (asked++, {clearNotes: given => (calls.push(['notes', given]), notes(given))}),
        outbox: async () => (asked++, {clearOutbox: given => (calls.push(['outbox', given]), outbox(given))})
      }
    }
  }
}

test('a sign-out clears the notes and the outbox of every scope, and a link that is removed its scope alone. A clear that fails or does not end does not stop the sign-out, and a browser that holds nothing is asked for no file', async () => {
  const all = device({})
  await clearDevice(null, all.parts)
  assert.deepEqual(all.calls, [
    ['notes', undefined],
    ['outbox', {}]
  ])

  const open = device({})
  await clearDevice({pool: 'a'.repeat(32), notes: 'scope-of-the-shell'}, open.parts)
  assert.deepEqual(open.calls, [
    ['notes', {scope: 'scope-of-the-shell'}],
    ['outbox', {scope: 'a'.repeat(32)}]
  ])
  // A link that was never open in this page has no scope of a shell: its outbox goes.
  const shut = device({})
  await clearDevice({pool: 'b'.repeat(32), notes: null}, shut.parts)
  assert.deepEqual(shut.calls, [['outbox', {scope: 'b'.repeat(32)}]])

  const failing = device({
    outbox: async () => {
      throw new Error('not_stored')
    }
  })
  await clearDevice(null, failing.parts)
  assert.deepEqual(failing.log, ['outbox_clear_failed'])
  const broken = device({})
  broken.parts.files.notes = async () => {
    throw new Error('no_file')
  }
  await clearDevice(null, broken.parts)
  assert.deepEqual(broken.log, ['clear_failed'])

  // One that never answers: the sign-out goes on after 2 s.
  const stuck = device({notes: () => new Promise(() => {})})
  let over = false
  const done = clearDevice(null, stuck.parts).then(() => (over = true))
  await stuck.parts.clock.advance(1999)
  assert.equal(over, false)
  await stuck.parts.clock.advance(1)
  await done
  assert.equal(over, true)

  const never = device({names: ['another']})
  await clearDevice(null, never.parts)
  assert.equal(never.files(), 0)
  // A browser that cannot list its databases is taken to hold them.
  const old = device({})
  old.parts.indexedDB = {}
  await clearDevice(null, old.parts)
  assert.equal(old.calls.length, 2)

  // Where the shell calls it: after the sign-out was confirmed and before the page leaves, and at both removals.
  const press = script.slice(script.indexOf("$('signout').onclick"))
  const confirmed = press.indexOf('signOutLocally'),
    clear = press.indexOf('await clearDevice()'),
    leave = press.indexOf('location.replace')
  assert.ok(confirmed > 0 && confirmed < clear && clear < leave)
  // The third is Unpair on the last screen of the Pair sheet. Two more drop what a person kept of the
  // owner's things, once the owner has taken them back.
  assert.equal(count(script, 'clearDevice('), 6)
  assert.equal(count(script, 'void clearDevice({pool:selected.pool,notes:null})'), 1)
  assert.equal(count(script, 'void clearDevice({pool:id,notes:engineShell?.shell.scope()??null})'), 1)
  // A session that has run out clears nothing.
  const lost = script.slice(script.indexOf('function clearAccount(){'), script.indexOf('function lostSession('))
  assert.equal(count(lost, 'clearDevice'), 0)
})

test('the place of the sign-out in the workspace says how many edits were not sent, in the singular and the plural, and says nothing with none', async () => {
  const document = fakeDocument()
  const menu = document.createElement('div')
  const scope = document.createElement('small')
  scope.id = 'logout-scope'
  scope.hidden = true
  const button = document.createElement('button')
  menu.append(scope, button)
  let unsent = 0,
    asked = 0
  const log = []
  const parts = {
    scope,
    log: code => log.push(code),
    indexedDB: {databases: async () => [{name: 'luma.notes'}]},
    files: {notes: async () => ({unsentNotes: async () => (asked++, unsent)})}
  }
  const place = unsentNote(button, parts)
  const note = button.previousSibling
  assert.equal(note.id, 'unsent-notes')
  assert.equal(note.hidden, true)

  await place.ask()
  assert.equal(note.hidden, true)
  assert.equal(note.textContent, '')
  assert.equal(button.getAttribute('aria-describedby') ?? null, null)

  unsent = 1
  await place.ask()
  assert.equal(note.textContent, '1 edit to a note was not sent. It stays on this device after you sign out.')
  assert.equal(note.hidden, false)
  assert.equal(button.getAttribute('aria-describedby'), 'unsent-notes')

  unsent = 3
  scope.hidden = false
  await place.ask()
  assert.equal(note.textContent, '3 edits to notes were not sent. They stay on this device after you sign out.')
  assert.equal(button.getAttribute('aria-describedby'), 'logout-scope unsent-notes')

  // An error is a code in the log and shows nothing.
  parts.files.notes = async () => {
    throw new Error('no_file')
  }
  await place.ask()
  assert.deepEqual(log, ['unsent_notes_failed'])
  assert.equal(note.hidden, true)
  assert.equal(button.getAttribute('aria-describedby'), 'logout-scope')
  scope.hidden = true
  place.describe()
  assert.equal(button.getAttribute('aria-describedby') ?? null, null)

  // A browser without a copy of notes is asked for no file.
  const before = asked
  const bare = document.createElement('button')
  menu.append(bare)
  const none = unsentNote(bare, {
    indexedDB: {databases: async () => []},
    files: {notes: async () => ({unsentNotes: async () => (asked++, 5)})}
  })
  await none.ask()
  assert.equal(asked, before)
  assert.equal(bare.previousSibling.hidden, true)
  await flush()

  // The shell asks each time that the Settings page is opened, and holds nothing for it.
  assert.equal(count(script, "if(detail==='settings') void unsent.ask()"), 1)
  assert.equal(count(script, "unsentNote($('signout'),{scope:$('logout-scope')})"), 1)
  assert.equal(count(script, 'unsent.describe()'), 1)
  assert.equal(count(script, "setAttribute('aria-describedby','logout-scope')"), 0)
})

test('the entries workflows, goals and schedules of class workflows open their own pages. At today none of these files is asked for', () => {
  const pages = productPages()
  for (const [name, file] of [
    ['workflows', '/workflow-page.js'],
    ['goals', '/plan-page.js'],
    ['schedules', '/plan-page.js']
  ]) {
    assert.equal(pages[name].class, 'workflows', name)
    assert.ok(String(pages[name].load).includes("import('" + file + "')"), name)
    assert.equal(count(script, file), 0, name)
  }
  // The shell lays the two pages of chats beside them, and both come only with an engine.
  assert.equal(count(script, 'Object.assign(pages,products.productPages(),chatPages())'), 1)
})

test('a running turn shows its session block once, in its turn, and its old place under the turn is gone', () => {
  // The portal adds the kind to the shell and draws no block of its own: web/chat-results.js does, in the turn.
  assert.equal(count(script, 'sessionBlocks(engineShell)'), 1)
  assert.equal(count(script, 'blocks.draw'), 0)
  assert.equal(count(script, 'blocks.add'), 0)
  assert.equal(count(read('web/chat-results.js'), "shell.blocks.draw(root, {kind: 'session'"), 1)
})

test('the portal serves the new file, and every file it asks for', () => {
  const portal = assets()
  assert.ok(portal.pages.has('/workspace-chats.js'))
  assert.equal(count(script, "from '/workspace-chats.js'"), 1)
  for (const name of ['chat-page', 'chat-popup', 'chat-handover', 'chat-outbox', 'note-link'])
    assert.ok(portal.pages.has('/' + name + '.js'), name)
})
