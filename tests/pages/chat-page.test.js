// The pages 'chats' and 'chat' and the popup (Contract 5.14, 9), put together from the real parts: the shell, the
// client, the outbox over a database in memory, the reader, the store, the transcript, the turn and the composer,
// over a scripted door, a scripted clock and the document double. Widths, themes and a real pointer need a browser.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {indexedStore} from '../../web/chat-outbox.js'
import {chatSession, load, mount} from '../../web/chat-page.js'
import {chatPopup} from '../../web/chat-popup.js'
import {createShell} from '../../web/engine-shell.js'
import {clock as scripted, random} from '../support/clock.js'
import {fakeIndexedDB} from '../support/indexed-db.js'
import {fakeDocument} from './dom.js'

const VIEW = 600,
  ROW = 200
const RUNS = ['running', 'waiting']
const refusal = (code, status) => Object.assign(new Error(code), {code, status})
const part = (id, text) => ({id, author: {}, text, length: text.length, references: []})
const citation = (id, title) => ({id, kind: 'note', title, machine: null, revision: 1, sha: null, at: null})

// The coordinator. feed(operation, events) hands events to the held read of that run. refuse(entry) makes the
// next requests of that entry fail with what it gives, and hold(entry) keeps one back until it is released.
function door(time) {
  const calls = [],
    chats = new Map(),
    keys = new Map(),
    cards = new Map(),
    sources = new Map(),
    feeds = new Map(),
    wakes = new Map(),
    refused = new Map(),
    held = new Map()
  let turns = 0,
    seq = 0
  const all = () => [...chats.values()].flatMap(chat => chat.turns)
  const resultOf = turn => ({state: turn.state, problem: turn.reason, ids: {operation: turn.operation}, data: []})
  const headOf = chat => ({
    id: chat.id,
    title: chat.title,
    at: 1000 + chat.turns.length,
    state: chat.turns.some(turn => RUNS.includes(turn.state)) ? 'running' : 'idle',
    archived: false,
    local: false,
    label: chat.label,
    machine: null,
    turns: chat.turns.length
  })
  const self = {
    calls,
    cards,
    sources,
    of: entry => calls.filter(call => call.entry === entry),
    chat(id, {title = 'Chat ' + id, label = null} = {}) {
      if (!chats.has(id)) chats.set(id, {id, title, label, turns: []})
      return chats.get(id)
    },
    add(chat, more = {}) {
      const n = ++turns
      const turn = {
        id: 'turn_' + n,
        chat,
        run: 'run_' + n,
        operation: 'op_' + n,
        kind: 'turn',
        at: n,
        by: 'app',
        about: null,
        ask: part('ask_' + n, 'Question ' + n),
        steers: [],
        answer: part('answer_' + n, 'Answer ' + n),
        state: 'done',
        reason: null,
        paused: false,
        machine: null,
        parent: null,
        steps: [],
        cards: [],
        learn: null,
        activity: {revision: 0, partial: false, calls: [], total: {}},
        results: [],
        sources: [],
        ...more
      }
      self.chat(chat).turns.push(turn)
      return turn
    },
    feed(operation, events) {
      const list = feeds.get(operation) ?? []
      feeds.set(operation, list)
      for (const event of events) list.push({kind: 'event', value: {seq: ++seq, ...event}})
      wakes.get(operation)?.()
    },
    refuse: (entry, error) => (error ? refused.set(entry, error) : refused.delete(entry)),
    hold(entry) {
      let release
      held.set(entry, new Promise(done => (release = done)))
      return release
    },
    async send(entry, input, {signal} = {}) {
      calls.push({entry, input: structuredClone(input)})
      if (refused.has(entry)) throw refused.get(entry)
      const wait = held.get(entry)
      held.delete(entry)
      await wait
      return self.take(entry, input, signal)
    },
    async take(entry, input, signal) {
      if (entry === 'chats.list') return {value: {items: [...chats.values()].map(headOf).reverse(), next: null}}
      if (entry === 'chats.page') {
        const chat = chats.get(input.chat)
        if (!chat) throw refusal('not_found', 404)
        let found = chat.turns,
          before = null
        if (input.around) found = found.filter(turn => turn.id === input.around)
        else {
          const end = input.before == null ? found.length : Number(input.before)
          const start = Math.max(0, end - 20)
          found = found.slice(start, end)
          before = start > 0 ? String(start) : null
        }
        const may = {send: true, steer: true, archive: true, remove: true}
        return {value: structuredClone({head: headOf(chat), turns: found, before, after: null, queue: null, may})}
      }
      if (entry === 'chats.send') {
        const turn =
          keys.get(input.key) ??
          self.add(input.chat, {
            state: 'running',
            answer: null,
            ask: {...part('ask', input.text), references: input.references}
          })
        keys.set(input.key, turn)
        return {value: {result: resultOf(turn), chat: input.chat, turn: turn.id}}
      }
      if (entry === 'chats.source') {
        const text = sources.get(input.id)
        const whole = {mime: 'text/plain', name: null, length: text.length, from: 0, to: text.length}
        return {value: {state: 'ok', title: 'Source ' + input.id, ...whole, text, bytes: null, newest: null}}
      }
      if (entry === 'start') return {result: {state: 'done', problem: null, ids: {operation: 'op_saved'}, data: []}}
      if (entry === 'inspect' && input.handoff) {
        const value = cards.get(input.handoff)
        return {result: {state: 'waiting', problem: null, ids: {}, data: [{kind: 'card', value}]}}
      }
      if (entry === 'inspect' && input.key) {
        const turn = keys.get(input.key)
        return {result: turn ? resultOf(turn) : {state: 'denied', problem: 'not_found', ids: {}, data: []}}
      }
      if (entry === 'inspect') {
        const turn = all().find(one => one.operation === input.operation)
        if (!feeds.get(input.operation)?.length)
          await Promise.race([time.sleep(25000, signal), new Promise(wake => wakes.set(input.operation, wake))])
        const data = feeds.get(input.operation)?.splice(0) ?? []
        return {
          result: {state: turn.state, problem: turn.reason, ids: {operation: turn.operation, cursor: 'c' + seq}, data}
        }
      }
      if (entry === 'answer') {
        const value = cards.get(input.handoff)
        const turn = all().find(one => one.operation === value.operation)
        Object.assign(value, {state: 'closed', decision: input.decision})
        Object.assign(turn, {state: 'running', cards: []})
        return {result: {state: 'running', problem: null, ids: {operation: turn.operation}, data: []}}
      }
      throw refusal('not_found', 404)
    }
  }
  return self
}

const cardValue = (handoff, operation) => ({
  handoff,
  operation,
  run: 'run',
  class: 'approval',
  control: 'press',
  digest: 'sha256:' + handoff,
  state: 'open',
  decision: null,
  choice: null,
  text: null,
  expires: 0,
  card: {
    v: 1,
    title: 'Run a task',
    label: null,
    agent: null,
    action: 'tasks.run',
    target: null,
    reads: 'You',
    machine: null,
    provider: null,
    model: null,
    effort: null,
    mode: null,
    bytes: 5,
    patch: null,
    text: 'hello',
    fields: [],
    files: [],
    addresses: [],
    choices: [],
    references: [],
    chatRevision: 0,
    control: 'press',
    expires: 0
  }
})

// WebCrypto ends on a thread of its own. These answer at once and seal nothing: the outbox's own tests seal.
const copy = async (algorithm, key, bytes) => new Uint8Array(bytes).slice().buffer
function unsealed() {
  const bytes = random('chat-page')
  return {
    getRandomValues: array => (array.set(bytes(array.length)), array),
    subtle: {generateKey: async () => ({}), encrypt: copy, decrypt: copy}
  }
}

// The recogniser of a call and of dictation: each session is kept, and the test says what it hears.
function voices() {
  const made = []
  const voice = handlers => {
    let state = {active: false, phase: null, code: '', error: ''}
    const session = {
      handlers,
      spoken: [],
      state: () => state,
      set(patch) {
        state = {...state, ...patch}
        handlers.onState?.(state)
      },
      start() {
        session.set({active: true, phase: 'listening'})
        return true
      },
      resume: () => session.set({phase: 'listening', code: '', error: ''}),
      pause: (value = true) => session.set({phase: value ? 'paused' : 'listening'}),
      mute() {},
      speak: text => session.spoken.push(text),
      dispose() {
        state = {...state, active: false}
      }
    }
    made.push(session)
    return session
  }
  return {made, voice}
}

async function quiet() {
  do await new Promise(setImmediate)
  while (process.getActiveResourcesInfo().includes('Immediate'))
}

// One browser: a door, a database and a tab's storage. page() is one load of the page in it, in one shell.
function world(t, {surface = 'app'} = {}) {
  const time = scripted({at: 1000})
  const host = door(time)
  const factory = fakeIndexedDB()
  const kept = new Map()
  const storage = {
    getItem: name => kept.get(name) ?? null,
    setItem: (name, value) => void kept.set(name, value),
    removeItem: name => void kept.delete(name)
  }
  let drawn = 0
  const uuid = () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, '0')}`
  const speech = voices()
  const outbox = {scope: surface === 'app' ? 'app' : 'constellation_1', scopes: null}
  const before = {document: globalThis.document, frame: globalThis.requestAnimationFrame}
  t.after(() => {
    globalThis.document = before.document
    globalThis.requestAnimationFrame = before.frame
  })
  globalThis.requestAnimationFrame = run => (queueMicrotask(run), 0)
  globalThis.cancelAnimationFrame ??= () => {}

  async function settle(ms = 200) {
    await quiet()
    await time.advance(ms)
    await quiet()
  }

  function page() {
    const document = fakeDocument(),
      window = document.defaultView
    globalThis.document = document
    window.ResizeObserver = window.IntersectionObserver
    const hides = []
    window.addEventListener = (type, run) => type === 'pagehide' && hides.push(run)
    window.removeEventListener = () => {}
    window.matchMedia = () => ({matches: false})
    Object.assign(window, {scrollX: 0, scrollY: 0, scrollTo() {}})
    // A turn is as high as the test says, the turns stand one under the other, and the transcript is a box of its own
    // that holds its position.
    document.box = node => {
      if (node.className === 'luma-row') return {height: 56}
      if (node.className !== 'chat-row') return {}
      const content = node.parentNode
      return {top: content.childNodes.indexOf(node) * ROW - content.parentNode.scrollTop, height: ROW}
    }
    const made = [],
      create = document.createElement
    document.createElement = tag => {
      const node = create(tag)
      made.push(node)
      // A fragment hands over what it holds.
      for (const name of ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith']) {
        const plain = node[name]
        node[name] = (...items) =>
          plain.call(node, ...items.flatMap(item => (item?.tag === '#fragment' ? [...item.childNodes] : [item])))
      }
      // As in a browser, a data attribute that is set shows in dataset.
      const set = node.setAttribute
      node.setAttribute = (name, value) => {
        set.call(node, name, value)
        if (name.startsWith('data-')) node.dataset[name.slice(5)] = String(value)
      }
      let top = 0
      // What a transcript or a list holds, as high as it is.
      const whole = () =>
        node.className === 'chat-transcript'
          ? node.firstChild.childNodes.length * ROW
          : parseFloat(node.firstChild?.style.height || '0')
      Object.defineProperty(node, 'scrollHeight', {get: whole})
      const tall = () =>
        ['chat-transcript', 'luma-list'].includes(node.className) || node.className.includes('chat-list-rows')
      Object.defineProperty(node, 'clientHeight', {get: () => (tall() ? VIEW : 0)})
      Object.defineProperty(node, 'scrollTop', {
        get: () => top,
        set(value) {
          const most = Math.max(0, whole() - VIEW)
          top = Math.max(0, Math.min(most, value))
        }
      })
      return node
    }
    document.createDocumentFragment = () => document.createElement('#fragment')
    const went = [],
      toasts = []
    let account = 'owner'
    const state = {engine: {contract: 1, classes: {chat: 'v1'}}}
    const layer = document.createElement('dialog')
    const root = document.createElement('main')
    document.body.append(root, layer)
    const frame = createShell({
      surface,
      send: host.send,
      today: async () => ({}),
      state: () => state,
      go: (name, id) => went.push([name, id]),
      toast: (text, warn) => toasts.push([text, warn]),
      modal(node) {
        layer.append(node)
        layer.open = true
        return () => {
          node.remove()
          layer.open = false
        }
      },
      scope: () => account,
      online: () => true,
      clock: time,
      document,
      uuid
    })
    const picker = () => ({open() {}, close() {}})
    const scoped = () => ({dispose() {}})
    const parts = {
      clock: time,
      storage,
      uuid,
      hidden: () => false,
      outbox: {store: indexedStore(factory), crypto: unsealed(), clock: time, uuid},
      readers: {locks: null, uuid},
      voice: speech.voice,
      composer: {picker, scoped}
    }
    const product = async () => ({mount: (to, shell, seed) => mount(to, shell, seed, parts)})
    const nodes = (within = document.body) => within.all()
    const seen = node => {
      for (let at = node; at; at = at.parentNode) if (at.hidden) return false
      return node.isConnected
    }
    const self = {
      document,
      frame,
      shell: frame.shell,
      root,
      layer,
      went,
      toasts,
      parts,
      settle,
      nodes,
      seen,
      skeletons: () => made.filter(node => node.className.startsWith('luma-skeleton')),
      shown: (within = document.body) => nodes(within).filter(seen),
      // The words that a person can read, node by node.
      words: (within = document.body) =>
        self
          .shown(within)
          .map(node => node.own)
          .filter(Boolean)
          .join('\n'),
      part: (name, within = document.body) => self.shown(within).find(node => node.dataset.part === name) ?? null,
      act: (name, within = document.body) => self.shown(within).find(node => node.dataset.act === name) ?? null,
      button: (word, within = document.body) =>
        self.shown(within).filter(node => node.tag === 'button' && node.textContent === word),
      turns: (within = document.body) =>
        self
          .shown(within)
          .filter(node => node.dataset.turn)
          .map(node => node.dataset.turn),
      scroller: (within = document.body) => nodes(within).find(node => node.dataset.part === 'transcript'),
      // The turn at the top of the view, and how far it is scrolled past.
      top(within = document.body) {
        const scroller = self.scroller(within)
        const rows = scroller.firstChild.childNodes
        const row = rows.find(node => node.getBoundingClientRect().top + ROW > 0)
        return [row.all().find(node => node.dataset.turn).dataset.turn, -row.getBoundingClientRect().top]
      },
      async scroll(to, within = document.body) {
        const scroller = self.scroller(within)
        scroller.dispatch('wheel', {deltaY: to - scroller.scrollTop})
        scroller.scrollTop = to
        scroller.dispatch('scroll')
        await settle()
      },
      inView(turn, within = document.body) {
        const scroller = self.scroller(within)
        const row = scroller.firstChild.childNodes.find(node => node.all().some(one => one.dataset.turn === turn))
        const at = row?.getBoundingClientRect().top
        return at >= 0 && at < VIEW
      },
      async type(text, within = document.body) {
        const field = self.part('text', within)
        field.value = text
        field.selectionStart = field.selectionEnd = text.length
        field.dispatch('input')
        await settle()
      },
      async open(name, seed = {}, to = root) {
        const mounted = frame.mount(name, to, product, {outbox, ...seed})
        await settle()
        return mounted
      },
      session: () => chatSession(frame.shell, outbox, parts),
      async popup(chat) {
        const to = document.createElement('aside')
        document.body.append(to)
        const made = chatPopup(to, {store: self.session().store, shell: frame.shell, chat, parts})
        await settle()
        return {host: to, made}
      },
      signIn(next) {
        account = next
        frame.update(state)
      },
      // The tab goes: what a page writes at pagehide is written, and nothing else of it stays.
      leave() {
        for (const run of hides) run()
        frame.dispose()
      }
    }
    return self
  }
  return {time, door: host, speech, storage: kept, page, settle}
}

const many = (host, chat, count) => Array.from({length: count}, () => host.add(chat))

test('in both shells through window.lumaPages with a scripted door: open from the list, by a route and by a route to a turn. One skeleton, then the turn in view', async t => {
  assert.equal(load().mount, mount)
  for (const surface of ['app', 'portal']) {
    const w = world(t, {surface})
    const turns = many(w.door, 'c1', 30)

    // From the list.
    const listed = w.page()
    await listed.open('chats')
    const row = listed.nodes().find(node => node.className === 'chat-list-open')
    assert.ok(row.textContent.includes('Chat c1'), surface)
    row.click()
    assert.deepEqual(listed.went, [['chat', 'c1']])
    listed.leave()

    // By a route: one loading state, and then the newest turn.
    const routed = w.page()
    const first = routed.frame.mount(
      'chat',
      routed.root,
      async () => ({mount: (to, shell, seed) => mount(to, shell, seed, routed.parts)}),
      {
        chat: 'c1',
        outbox: {scope: surface === 'app' ? 'app' : 'constellation_1', scopes: null}
      }
    )
    await new Promise(setImmediate)
    assert.equal(routed.skeletons().filter(node => node.isConnected).length, 1)
    await routed.settle()
    await first
    assert.equal(routed.skeletons().length, 1)
    assert.equal(routed.skeletons()[0].isConnected, false)
    assert.ok(routed.inView(turns.at(-1).id))
    assert.equal(routed.part('title').textContent, 'Chat c1')

    // By a route to a turn that the newest page does not hold.
    await routed.open('chat', {chat: 'c1', turn: 'turn_' + turns[2].id.split('_')[1]})
    assert.ok(w.door.of('chats.page').some(call => call.input.before))
    assert.ok(routed.inView(turns[2].id), surface)
    routed.leave()

    // A new load with the route to a turn: again one skeleton, then that turn.
    const direct = w.page()
    await direct.open('chat', {chat: 'c1', turn: turns[4].id})
    assert.equal(direct.skeletons().length, 1)
    assert.ok(direct.inView(turns[4].id), surface)
    direct.leave()
  }
})

// What a frame shows of each turn: its parts in their order, with their words.
const drawnParts = (page, within) =>
  page
    .shown(within)
    .filter(node => node.dataset.turn)
    .map(turn => [
      turn.dataset.turn,
      turn.dataset.state,
      ...turn
        .all()
        .filter(node => page.seen(node) && node.dataset.part && node.className.startsWith('luma-turn-'))
        // One card for one handoff in a document (Contract 5.2): the second frame holds a link to it.
        .map(
          node => node.dataset.part + ':' + (node.dataset.part === 'waiting' ? node.dataset.cards : node.textContent)
        )
    ])

test('a streaming answer, a waiting card, results and sources in page and popup at once: the same parts in the same order, and an answer given in one shows in the other', async t => {
  const w = world(t)
  const item = {
    kind: 'item',
    reference: {v: 1, kind: 'note', workspace: null, id: 'n1', universe: null, revision: 2, sub: null, label: 'Plan'},
    title: 'Plan',
    line: 'Saved the plan',
    change: 'saved',
    undo: null
  }
  w.door.add('c1', {results: [item], sources: [citation('cite_1', 'Trip notes'), citation('cite_2', 'Budget')]})
  const live = w.door.add('c1', {state: 'running', answer: null})
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  const {host: popup} = await page.popup('c1')

  // The text shows in both while it arrives.
  w.door.feed(live.operation, [{type: 'delta', value: 'Hel'}])
  await page.settle()
  w.door.feed(live.operation, [{type: 'delta', value: 'lo'}])
  await page.settle()
  const answers = within =>
    page
      .shown(within)
      .filter(node => node.dataset.part === 'answer')
      .map(node => node.textContent)
  assert.equal(answers(page.root).at(-1), 'Hello')
  assert.deepEqual(answers(popup), answers(page.root))

  // The run waits for the person: one card in the turn, in each frame, and the same parts in the same order.
  w.door.cards.set('h1', cardValue('h1', live.operation))
  live.state = 'waiting'
  live.cards = ['h1']
  w.door.feed(live.operation, [
    {type: 'handoff', value: {handoff: 'h1'}},
    {type: 'state', value: {of: 'run', to: 'waiting', reason: null}}
  ])
  await page.settle()
  await page.settle()
  const waiting = within =>
    page
      .shown(within)
      .filter(node => node.dataset.part === 'waiting')
      .map(node => node.dataset.cards)
  assert.deepEqual(waiting(page.root), ['1'])
  assert.deepEqual(waiting(popup), ['1'])
  const full = drawnParts(page, page.root)
  assert.deepEqual(drawnParts(page, popup), full)
  assert.ok(full[0].some(text => text.startsWith('results:')))
  assert.ok(full[0].some(text => text.startsWith('sources:')))
  assert.deepEqual(
    page
      .nodes(page.root)
      .filter(node => node.dataset.frame)
      .map(node => node.dataset.frame)
      .filter(frame => frame !== 'full'),
    []
  )
  assert.ok(page.nodes(popup).some(node => node.dataset.frame === 'popup'))
  // No strip above the composer, and the request is announced once in each transcript.
  assert.equal(page.words(page.root).split('A request is waiting for you').length, 2)
  assert.equal(page.words(page.root).split('Waiting for you').length, 2)

  // The answer is given once, where the card stands, and both frames show what came of it.
  assert.equal(page.button('Approve').length, 1)
  assert.equal(
    page.button('Go to this request', popup).length + page.shown(popup).filter(node => node.tag === 'a').length > 0,
    true
  )
  page.document.view()
  await page.settle()
  const [approve] = page.button('Approve')
  approve.click()
  await page.settle()
  w.door.feed(live.operation, [{type: 'state', value: {of: 'run', to: 'running', reason: null}}])
  await page.settle()
  Object.assign(live, {state: 'done', answer: part('answer_live', 'Hello, done.')})
  w.door.feed(live.operation, [
    {type: 'result', value: {text: 'Hello, done.'}},
    {type: 'state', value: {of: 'run', to: 'done', reason: null}}
  ])
  await page.settle()
  await page.settle()
  assert.equal(w.door.of('answer').length, 1)
  assert.deepEqual(waiting(page.root), [])
  assert.deepEqual(waiting(popup), [])
  assert.equal(answers(page.root).at(-1), 'Hello, done.')
  assert.deepEqual(drawnParts(page, popup), drawnParts(page, page.root))
})

test('page to popup and back, a reload, a parked page: chat, turn, place, folds and draft are there', async t => {
  const w = world(t)
  const child = {
    kind: 'child',
    chat: 'c2',
    turn: 'turn_x',
    title: 'Research',
    machine: null,
    state: 'done',
    reason: null
  }
  const turns = Array.from({length: 30}, () =>
    w.door.add('c1', {results: [{...child, summary: part('sum', 'A summary of the child'), left: ['One step']}]})
  )
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  await page.scroll(turns.length * ROW - VIEW - 730)
  const fold = page.shown(page.root).find(node => node.tag === 'details' && node.dataset.fold !== undefined)
  fold.open = true
  page.scroller(page.root).firstChild.dispatchEvent({type: 'toggle', target: fold})
  const folded = fold.closest('[data-turn]').dataset.turn
  await page.type('half a thought')
  const place = page.top(page.root)
  assert.notEqual(place[0], turns.at(-1).id)

  const opened = within =>
    page
      .nodes(within)
      .filter(node => node.tag === 'details' && node.open && node.dataset.fold !== undefined)
      .map(node => node.closest('[data-turn]').dataset.turn)

  // The popup shows the same chat where the page stands, with the fold and the draft.
  const {host: popup, made} = await page.popup('c1')
  assert.deepEqual(page.top(popup), place)
  assert.deepEqual(opened(popup), [folded])
  assert.equal(page.part('text', popup).value, 'half a thought')

  // The person moves on in the popup and goes back to the full chat.
  page.frame.park('chat')
  await page.scroll(place[1] + 1000, popup)
  await page.type('half a thought, and more', popup)
  const moved = page.top(popup)
  assert.notDeepEqual(moved, place)
  page.button('Open full chat', popup)[0].click()
  assert.deepEqual(page.went, [['chat', 'c1']])
  made.dispose()
  await page.open('chat', {chat: 'c1'})
  assert.deepEqual(page.top(page.root), moved)
  assert.deepEqual(opened(page.root), [folded])
  assert.equal(page.part('text', page.root).value, 'half a thought, and more')

  // A parked page comes back as it was.
  const parked = page.scroller(page.root)
  page.frame.park('chat')
  assert.equal(parked.isConnected, false)
  await page.open('chat', {chat: 'c1'})
  assert.deepEqual(page.top(page.root), moved)
  assert.deepEqual(opened(page.root), [folded])
  assert.equal(page.part('text', page.root).value, 'half a thought, and more')

  // A reload: another page of the same tab and device.
  page.leave()
  const again = w.page()
  await again.open('chat', {chat: 'c1'})
  assert.deepEqual(again.top(again.root), moved)
  assert.deepEqual(
    again
      .nodes(again.root)
      .filter(node => node.tag === 'details' && node.open && node.dataset.fold !== undefined)
      .map(node => node.closest('[data-turn]').dataset.turn),
    [folded]
  )
  assert.equal(again.part('text', again.root).value, 'half a thought, and more')
  assert.equal(w.door.of('chats.send').length, 0)
})

test('offline, reconnecting and ended each once with a reason and what to do. After three losses there is one status and no loop', async t => {
  const w = world(t)
  const live = w.door.add('c1', {state: 'running', answer: null})
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  const chat = page.part('chat')
  const links = [chat.dataset.link]
  const note = () => {
    if (links.at(-1) !== chat.dataset.link) links.push(chat.dataset.link)
  }
  const count = words => page.words(page.root).split(words).length - 1
  const step = async ms => {
    await page.settle(ms)
    note()
  }
  assert.equal(page.part('link'), null)

  // Three reads in a row have no answer.
  w.door.refuse('inspect', new TypeError('Failed to fetch'))
  w.door.refuse('chats.page', new TypeError('Failed to fetch'))
  // The read that is held ends first, and then three are lost.
  for (let i = 0; i < 80 && w.door.of('inspect').length < 4; i++) await step(500)
  assert.ok(w.door.of('inspect').length >= 4)
  assert.equal(chat.dataset.link, 'reconnecting')
  assert.equal(count('Reconnecting'), 1)
  assert.equal(count('Luma is trying again by itself.'), 1)
  assert.equal(page.shown(page.root).filter(node => node.dataset.part === 'link').length, 1)
  assert.equal(page.button('Try again', page.root).length, 0)

  // A minute without an answer.
  for (let i = 0; i < 70 && chat.dataset.link !== 'offline'; i++) await step(1000)
  assert.equal(count('Offline. Luma cannot be reached.'), 1)
  assert.equal(count('Check the connection of this device and of the machine that runs Luma.'), 1)
  assert.equal(page.button('Try again', page.root).length, 1)
  for (let i = 0; i < 40; i++) await step(1000)
  assert.equal(chat.dataset.link, 'offline')

  // The access has ended: it says so, and nothing is read any more.
  w.door.refuse('chats.page')
  w.door.refuse('inspect', refusal('denied', 403))
  for (let i = 0; i < 40 && chat.dataset.link !== 'ended'; i++) await step(1000)
  assert.equal(count('Access to this chat has ended.'), 1)
  assert.equal(count('Sign in again, or ask the owner for access.'), 1)
  assert.equal(page.button('Try again', page.root).length, 0)
  const reads = w.door.of('inspect').length
  for (let i = 0; i < 40; i++) await step(1000)
  assert.equal(w.door.of('inspect').length, reads)
  // Each state came once, and none came back.
  for (const link of ['reconnecting', 'offline', 'ended'])
    assert.equal(links.filter(one => one === link).length, 1, link)
  assert.equal(links.at(-1), 'ended')
  assert.equal(live.state, 'running')
})

test('a chat of an agent has no composer and offers Continue in my own chat', async t => {
  const w = world(t)
  w.door.chat('c9', {title: 'Agent chat', label: 'Research agent'})
  w.door.add('c9')
  const page = w.page()
  await page.open('chat', {chat: 'c9'})
  assert.equal(page.part('title').textContent, 'Research agent')
  assert.equal(page.part('agent').textContent, 'This agent can read this chat')
  assert.equal(page.part('composer'), null)
  assert.equal(page.act('send'), null)
  assert.equal(page.button('Dictate').length, 0)

  const [own] = page.button('Continue in my own chat')
  own.click()
  await page.settle()
  assert.equal(page.went.length, 1)
  const [name, id] = page.went[0]
  assert.equal(name, 'chat')
  assert.notEqual(id, 'c9')

  // The new chat is the owner's own, and its first send carries the reference to the other one.
  await page.open('chat', {chat: id})
  assert.ok(page.part('composer'))
  await page.type('Go on from there')
  page.act('send').click()
  await page.settle()
  const [sent] = w.door.of('chats.send')
  assert.equal(sent.input.chat, id)
  assert.deepEqual(
    sent.input.references.map(reference => [reference.kind, reference.id]),
    [['chat', 'c9']]
  )
})

test('the bar of the call says listening, recognised, sending and interrupted, and has one End call', async t => {
  const w = world(t)
  w.door.add('c1')
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  assert.equal(page.part('call'), null)
  page.button('Call Luma')[0].click()
  await page.settle()
  const [session] = w.speech.made
  const phase = () => page.part('call-phase').textContent
  assert.equal(session.handlers.live, true)
  assert.equal(phase(), 'Listening')
  assert.equal(page.button('End call').length, 1)

  session.handlers.onDraft('what is')
  assert.equal(phase(), 'Recognised')
  assert.equal(page.part('call-heard').textContent, 'what is')

  const release = w.door.hold('chats.send')
  session.handlers.onDraft('')
  session.handlers.onTranscript('what is in the note')
  await page.settle()
  assert.equal(phase(), 'Sending')
  release()
  await page.settle()
  assert.equal(w.door.of('chats.send')[0].input.text, 'what is in the note')
  assert.equal(phase(), 'Waiting for Luma')

  session.set({phase: 'interrupted', code: 'interrupted', error: 'The microphone stopped. Luma is trying again.'})
  assert.equal(phase(), 'Interrupted')
  assert.equal(page.part('call-message').textContent, 'The microphone stopped. Luma is trying again.')
  assert.equal(page.button('Resume').length, 1)
  assert.equal(page.button('End call').length, 1)

  // The popup shows the same call, and still one End call in each frame.
  const {host: popup} = await page.popup('c1')
  assert.equal(page.part('call-phase', popup).textContent, 'Interrupted')
  assert.equal(page.button('End call', popup).length, 1)
  assert.equal(page.button('End call', page.root).length, 1)

  page.button('End call', page.root)[0].click()
  await page.settle()
  assert.equal(page.part('call', page.root), null)
  assert.equal(page.part('call', popup), null)
  assert.equal(session.state().active, false)
  assert.equal(page.button('Call Luma', page.root).length, 1)
})

test('Dictate puts what was heard into the composer, and nothing is sent', async t => {
  const w = world(t)
  w.door.add('c1')
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  await page.type('Note: ')
  // It stands in the closed menu under More.
  const dictate = page.nodes().find(node => node.tag === 'button' && node.textContent === 'Dictate')
  dictate.click()
  assert.equal(dictate.getAttribute('aria-pressed'), 'true')
  assert.equal(dictate.textContent, 'Stop dictating')
  w.speech.made[0].handlers.onTranscript('buy milk')
  await page.settle()
  assert.equal(page.part('text').value, 'Note: buy milk')
  assert.equal(dictate.getAttribute('aria-pressed'), 'false')
  assert.equal(w.door.of('chats.send').length, 0)
  assert.equal(page.part('call'), null)
})

test('320 px, touch, keyboard, reduced motion, both themes. Another account sees nothing of the first', async t => {
  // What the style says. How it lays out needs a browser.
  const style = readFileSync(new URL('../../web/chat-page.css', import.meta.url), 'utf8')
  const rules = style.replace(/\/\*[\s\S]*?\*\//g, '')
  const widths = [...rules.matchAll(/(?<![\w-])(?:min-)?width:(\d+)px/g)].map(found => Number(found[1]))
  assert.deepEqual(
    widths.filter(px => px > 320),
    []
  )
  assert.match(rules, /@media \(pointer:coarse\)\{[^}]*min-height:44px/)
  assert.match(rules, /@media \(prefers-reduced-motion:reduce\)\{[^}]*animation:none;transition:none/)
  assert.match(rules, /:focus-visible\{outline:/)
  // Every colour is one of the theme, so both themes hold.
  for (const [, value] of rules.matchAll(/(?:color|background|border(?:-color)?):([^;}]*)/g))
    assert.ok(!/#|rgb|hsl/.test(value.replace(/var\([^)]*\)/g, '')), value)

  // In the portal: there the shell names the Constellations of the account, and the outbox keeps no other.
  const w = world(t, {surface: 'portal'})
  w.door.add('c1', {ask: part('ask_secret', 'The first account asked this')})
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  // Every control is a button, a field or a link: the keyboard reaches each.
  const pressed = page.shown(page.root).filter(node => node.listeners.click?.length)
  assert.deepEqual(
    pressed.filter(node => !['button', 'a', 'summary', 'input'].includes(node.tag)),
    []
  )
  await page.scroll(0)
  await page.type('a draft of the first')
  page.frame.park('chat')
  assert.ok([...w.storage.values()].join().includes('turn_'))

  // Another account in the same tab: the door now answers for that one.
  const first = page.session().store
  page.signIn('other')
  w.door.refuse('chats.page', refusal('not_found', 404))
  const outbox = {scope: 'constellation_2', scopes: ['constellation_2']}
  await page.open('chat', {chat: 'c1', outbox})
  const second = chatSession(page.shell, outbox, page.parts).store
  assert.notEqual(second, first)
  assert.equal(await second.draft('c1'), null)
  assert.ok(!page.words().includes('The first account asked this'))
  assert.deepEqual(page.turns(), [])
  assert.ok(![...w.storage.values()].join().includes('turn_'))
  assert.equal(page.words().includes('This chat is not available.'), true)
})

test('one journey: two sources compared, a chart switched to its table, the result saved into a note with its sources, and an original opened and closed again with the place kept', async t => {
  const w = world(t)
  many(w.door, 'c1', 6)
  const answer = [
    '## Hours by team',
    '',
    '| Team | Hours (h) |',
    '| --- | --- |',
    '| Design | 12 |',
    '| Build | 30 |',
    ''
  ].join('\n')
  const turn = w.door.add('c1', {
    answer: part('answer_j', answer),
    sources: [citation('cite_1', 'Trip notes'), citation('cite_2', 'Budget')]
  })
  w.door.sources.set('cite_1', 'The first source says twelve hours.')
  w.door.sources.set('cite_2', 'The second source says thirty hours.')
  const page = w.page()
  await page.open('chat', {chat: 'c1'})
  const row = page.shown(page.root).find(node => node.dataset.turn === turn.id)
  const within = name => row.all().find(node => node.dataset.part === name)
  const before = page.top(page.root)

  // Two sources, one after the other, each with its number. Closing gives the focus back and moves nothing.
  const chips = within('sources')
    .all()
    .filter(node => node.tag === 'button')
  assert.deepEqual(
    chips.map(chip => chip.getAttribute('aria-label')),
    ['Source 1: Trip notes', 'Source 2: Budget']
  )
  for (const [index, chip] of chips.entries()) {
    chip.focus()
    chip.click()
    await page.settle()
    assert.ok(
      page
        .words(page.layer)
        .includes(index ? 'The second source says thirty hours.' : 'The first source says twelve hours.')
    )
    assert.equal(page.nodes(page.layer).filter(node => node.className === 'luma-source').length, 1)
    page.button('Close', page.layer)[0].click()
    await page.settle()
    assert.equal(page.nodes(page.layer).length, 0)
    assert.equal(page.document.activeElement, chip)
    assert.deepEqual(page.top(page.root), before)
  }
  assert.deepEqual(
    w.door.of('chats.source').map(call => [call.input.chat, call.input.turn, call.input.id]),
    [
      ['c1', turn.id, 'cite_1'],
      ['c1', turn.id, 'cite_2']
    ]
  )

  // The chart and its table hold the same values.
  const views = within('views')
  const pressedOf = word => views.all().find(node => node.tag === 'button' && node.textContent === word)
  assert.equal(pressedOf('Chart').getAttribute('aria-pressed'), 'true')
  pressedOf('Table').click()
  assert.equal(pressedOf('Table').getAttribute('aria-pressed'), 'true')
  assert.equal(pressedOf('Chart').getAttribute('aria-pressed'), 'false')
  const table = views.all().find(node => node.tag === 'table')
  assert.equal(page.seen(table), true)
  assert.ok(table.textContent.includes('Design') && table.textContent.includes('30'))

  // Saved into a new note, once, with its sources.
  const save = pressedOf('Save to a note')
  save.click()
  await page.settle()
  const [started] = w.door.of('start')
  assert.equal(w.door.of('start').length, 1)
  assert.equal(started.input.action, 'notes.draft.new')
  assert.equal(started.input.input.chat, 'c1')
  assert.equal(started.input.input.title, 'Hours by team')
  assert.match(started.input.input.content, /\| Design \| 12 \|/)
  assert.match(started.input.input.content, /Sources: 1, 2 of the answer\./)
  assert.ok(views.textContent.includes('Saved as a new note'))
  assert.equal(save.disabled, true)
  assert.deepEqual(page.top(page.root), before)
})

test('the popup: Chats lists the chats and the one that is chosen stands there, Clipboard opens in place of the chat', async t => {
  const w = world(t)
  w.door.add('c1', {ask: part('ask_one', 'The first chat')})
  w.door.add('c2', {ask: part('ask_two', 'The second chat')})
  const page = w.page()
  const host = page.root.ownerDocument.createElement('aside')
  page.root.ownerDocument.body.append(host)
  const chosen = [],
    mounted = []
  const made = chatPopup(host, {
    store: page.session().store,
    shell: page.shell,
    chat: 'c1',
    switched: id => chosen.push(id),
    parts: {...page.parts, clipPage: async () => ({mount: box => (mounted.push(box), {dispose: () => {}})})}
  })
  const pressed = name => host.querySelectorAll('button').find(node => node.dataset.part === name)
  await w.settle()
  pressed('popup-chats').click()
  await w.settle()
  assert.equal(pressed('popup-chats').getAttribute('aria-expanded'), 'true')
  const row = host.querySelectorAll('button').find(node => node.dataset.chat === 'c2')
  row.click()
  await w.settle()
  assert.deepEqual(chosen, ['c2'])
  assert.ok(host.textContent.includes('The second chat'))
  pressed('popup-clipboard').click()
  await w.settle()
  assert.equal(mounted.length, 1)
  made.dispose()
})
