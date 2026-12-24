// Contract 5.14, part 6: one turn, drawn from plain values into the document double. The store, the shell and the
// client only record what they are asked. Widths and edges need a browser and are not shown here.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {drawTurn} from '../../web/chat-turn.js'
import {fakeDocument, flush} from './dom.js'

// The text of an answer is drawn in a frame: the tests run the frames themselves.
const frames = []
globalThis.requestAnimationFrame = run => frames.push(run)
globalThis.cancelAnimationFrame = () => {}
const frame = () => frames.splice(0).forEach(run => run())

const ORDER = [
  'question',
  'status',
  'jump',
  'waiting',
  'before',
  'answer',
  'rest',
  'results',
  'sources',
  'activity',
  'actions'
]
const WEAKER = 'On this computer a press stops only an agent that stays inside its tools.'
const counts = {input: 120, cacheRead: 30, cacheWrite: 10, output: 40, reasoning: 5, cost: null}
const none = {
  input: 'unknown',
  cacheRead: 'unknown',
  cacheWrite: 'unknown',
  output: 'unknown',
  reasoning: 'unknown',
  cost: null
}
const call = (more = {}) => ({
  call: 'call_1',
  kind: 'model',
  phase: 'answer',
  machine: null,
  provider: 'provider_a',
  model: 'model_a',
  effort: 'medium',
  permission: 'read',
  attempt: 1,
  state: 'done',
  ms: 1500,
  usage: counts,
  ...more
})
const part = text => ({id: 'text_1', author: {}, text, length: text.length, references: []})
const turn = (more = {}) => ({
  id: 'turn_1',
  chat: 'chat_a',
  run: 'run_1',
  operation: 'op_1',
  kind: 'turn',
  at: 1,
  state: 'done',
  reason: null,
  paused: false,
  machine: null,
  ask: part('What is in the note?'),
  steers: [],
  answer: null,
  steps: [],
  cards: [],
  activity: {revision: 4, partial: false, calls: [call()], total: counts},
  results: [],
  sources: [],
  ...more
})
const live = (turnMore = {}, more = {}) => {
  const made = turn(turnMore)
  const text = made.answer?.text ?? ''
  return {
    turn: made,
    seq: 0,
    text,
    final: Boolean(made.answer),
    link: 'live',
    code: null,
    gap: false,
    offers: [],
    ...more
  }
}
const cardValue = (handoff, card = {}, more = {}) => ({
  handoff,
  operation: 'op_1',
  run: 'run_1',
  class: 'approval',
  control: 'press',
  digest: 'sha256:' + handoff,
  state: 'open',
  decision: null,
  choice: null,
  text: null,
  expires: 0,
  ...more,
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
    ceiling: {calls: 0, wallMs: 0, outputBytes: 0, hold: 'none'},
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
    expires: 0,
    ...card
  }
})
const left = {
  kind: 'left',
  step: 2,
  title: 'Save the note',
  reason: 'needs_person',
  operation: 'op_2',
  draft: null,
  control: 'continue'
}
const file = {
  kind: 'artefact',
  id: 'art_1',
  name: 'report.md',
  mime: 'text/markdown',
  bytes: 1200,
  sha: 'sha256:a',
  machine: 'machine_desk',
  state: 'ready',
  reason: null
}
const citation = (id, title) => ({id, kind: 'note', title, machine: null, revision: 2, sha: null, at: null})

// The seven states of the plan (09:381).
const STATES = {
  live: () =>
    live(
      {state: 'running', activity: {revision: 2, partial: true, calls: [], total: {input: 50, output: 9}}},
      {text: 'It says'}
    ),
  waiting: () => live({state: 'waiting', cards: ['hand_a']}),
  stopped: () => live({state: 'stopped', results: [left]}),
  failed: () => live({state: 'failed', reason: 'machine_offline'}),
  done: () => live({answer: part('It says hello.'), results: [file], sources: [citation('cite_1', 'Trip plan')]}),
  historical: () =>
    live({
      kind: 'earlier',
      run: null,
      operation: null,
      answer: part('An old answer.'),
      activity: {revision: 0, partial: false, calls: [], total: none}
    }),
  'settings alone': () =>
    live({
      kind: 'earlier',
      run: null,
      operation: null,
      ask: null,
      activity: {
        revision: 0,
        partial: false,
        calls: [call({usage: none, ms: 'unknown', attempt: 'unknown', state: 'unknown'})],
        total: none
      }
    })
}

async function drawn(first, {frame: where = 'full', cards = {}, replies = {}, source = null} = {}) {
  const document = fakeDocument()
  const calls = [],
    asked = []
  const client = {
    surface: 'app',
    async call(entry, input) {
      calls.push([entry, input])
      if (entry === 'inspect') {
        const value = cards[input.handoff]
        if (value instanceof Error) throw value
        return {state: 'waiting', data: value ? [{kind: 'card', value}] : []}
      }
      if (entry === 'agents.guard') return {sentences: [WEAKER]}
      return replies[entry]
    },
    async answer(value, decision) {
      calls.push(['answer', {handoff: value.handoff, decision}])
      return replies.answer
    }
  }
  const record =
    name =>
    async (...given) =>
      void asked.push([name, ...given])
  const store = {
    recheck: record('recheck'),
    stop: record('stop'),
    pause: record('pause'),
    resume: record('resume'),
    sendAgain: record('sendAgain')
  }
  const shell = {surface: 'app', engine: client, toast: record('toast'), go: record('go'), blocks: {draw: () => null}}
  const view = drawTurn(document.body, first, {store, shell, frame: where, source: source?.(document) ?? null})
  await flush()
  frame()
  const root = document.body.querySelector('.luma-turn')
  const column = root.children[1]
  const nodes = () => root.all()
  return {
    document,
    view,
    root,
    column,
    calls,
    asked,
    nodes,
    part: name => column.querySelector(`.luma-turn-${name}`),
    button: word => nodes().find(node => node.tag === 'button' && node.textContent === word),
    buttons: word => nodes().filter(node => node.tag === 'button' && node.textContent === word),
    cards: () => nodes().filter(node => node.className === 'luma-card'),
    text: () => root.textContent,
    count: entry => calls.filter(one => one[0] === entry).length,
    // What a reader of the page gets: each node with its role, its name and its own words. The frame is apart.
    tree: () =>
      nodes()
        .filter(node => !node.closest('.luma-card'))
        .map(node => [
          node.tag,
          node.className,
          node.hidden,
          node.attributes.role ?? '',
          node.attributes['aria-label'] ?? '',
          node.own
        ]),
    async update(next) {
      view.update(next)
      await flush()
      frame()
    }
  }
}
const shown = d =>
  d.column.children.filter(node => !node.hidden).map(node => node.className.split(' ').at(-1).replace('luma-turn-', ''))

test('one seeded turn in each state (live, waiting, stopped, failed, done, historical, settings alone), folded and open, frame full and popup: every part stands in the one column in the one order, and both frames draw the same nodes, roles, names and words', async () => {
  for (const [name, seed] of Object.entries(STATES)) {
    for (const folded of [false, true]) {
      const [full, popup] = await Promise.all(
        ['full', 'popup'].map(async where => {
          const d = await drawn(seed(), {frame: where, cards: {hand_a: cardValue('hand_a')}})
          if (folded) d.button('Collapse').click()
          return d
        })
      )
      assert.equal(full.root.dataset.frame, 'full', name)
      assert.equal(popup.root.dataset.frame, 'popup', name)
      assert.deepEqual(full.tree(), popup.tree(), name)
      // One grid: the mascot in its gutter and one column, and in the column the parts in the order of the contract.
      assert.deepEqual(
        full.root.children.map(node => node.className),
        ['luma-turn-mascot', 'luma-turn-column'],
        name
      )
      assert.deepEqual(
        full.column.children.map(node => node.className.split(' ').at(-1)),
        [...ORDER.map(part => `luma-turn-${part}`), 'luma-turn-fold'],
        name
      )
      if (folded)
        assert.ok(
          shown(full).every(part => ['question', 'status', 'jump', 'fold'].includes(part)),
          name
        )
    }
  }
  const of = async name => shown(await drawn(STATES[name](), {cards: {hand_a: cardValue('hand_a')}}))
  assert.deepEqual(await of('live'), ['question', 'status', 'answer', 'activity', 'actions', 'fold'])
  assert.deepEqual(await of('waiting'), ['question', 'status', 'waiting', 'activity', 'actions', 'fold'])
  assert.deepEqual(await of('stopped'), ['question', 'status', 'results', 'activity', 'fold'])
  assert.deepEqual(await of('failed'), ['question', 'status', 'activity', 'fold'])
  assert.deepEqual(await of('done'), ['question', 'answer', 'results', 'sources', 'activity', 'fold'])
  assert.deepEqual(await of('historical'), ['question', 'answer', 'activity', 'fold'])
  assert.deepEqual(await of('settings alone'), ['activity', 'fold'])
})

test('the marks of a turn: data-turn, data-part=answer and data-part=status, and a stopped turn says Stopped with what is left to do', async () => {
  const d = await drawn(STATES.stopped())
  assert.equal(d.root.dataset.turn, 'turn_1')
  assert.equal(d.part('answer').dataset.part, 'answer')
  assert.equal(d.part('status').dataset.part, 'status')
  assert.equal(d.part('status').textContent, 'Stopped. Left to do: Save the note')
  const failed = await drawn(STATES.failed())
  assert.equal(failed.part('status').textContent, 'This did not work. The machine cannot be reached.')
  // A settings-alone turn leaves no place empty: every figure reads Unavailable.
  const old = await drawn(STATES['settings alone']())
  assert.ok(old.part('activity').textContent.includes('Unavailable'))
})

test('a waiting run has one card in its turn. With no open card it says blocked or out of date with Check again, and the client double sees reads alone', async () => {
  const d = await drawn(STATES.waiting(), {cards: {hand_a: cardValue('hand_a')}})
  assert.equal(d.cards().length, 1)
  assert.equal(d.cards()[0].closest('.luma-turn-waiting'), d.part('waiting'))
  assert.equal(d.part('status').textContent, 'Waiting for you')
  assert.equal(d.part('orphan').hidden, true)
  // The same state again draws no second card and asks nothing again.
  await d.update(STATES.waiting())
  assert.equal(d.cards().length, 1)
  assert.deepEqual(d.calls, [['inspect', {handoff: 'hand_a', wait: 0}]])

  // No handoff at all, with the reason of the run: blocked.
  const blocked = await drawn(live({state: 'waiting', reason: 'machine_offline'}))
  assert.equal(blocked.part('orphan').textContent, 'This is blocked. The machine cannot be reached.')
  assert.equal(blocked.part('status').hidden, true)
  assert.doesNotMatch(blocked.text(), /Waiting for/)
  // A handoff that is named and no longer open: out of date.
  const stale = await drawn(STATES.waiting(), {cards: {hand_a: cardValue('hand_a', {}, {state: 'withdrawn'})}})
  assert.equal(stale.cards().length, 0)
  assert.equal(stale.part('orphan').textContent, 'This may be out of date.')
  // One whose read fails says the same and starts nothing.
  const lost = await drawn(STATES.waiting(), {cards: {hand_a: new Error('unreachable')}})
  assert.equal(lost.part('orphan').textContent, 'This may be out of date.')

  for (const one of [blocked, stale, lost]) {
    one.button('Check again').click()
    await flush()
  }
  assert.deepEqual(stale.asked, [['recheck', 'op_1']])
  for (const one of [d, blocked, stale, lost]) assert.ok(one.calls.every(([entry]) => entry === 'inspect'))
  assert.equal(stale.count('inspect'), 2)
})

test('two cards of one agent: its label, one Decline all, one proof for each', async () => {
  const agent = handoff => cardValue(handoff, {label: 'Desk agent', agent: 'Agent'})
  const job = {
    id: 'press_1',
    state: 'done',
    waits: [],
    approve: null,
    code: null,
    value: {answered: 'decline', result: {state: 'done'}}
  }
  const d = await drawn(live({state: 'waiting', cards: ['hand_a', 'hand_b']}), {
    cards: {hand_a: agent('hand_a'), hand_b: agent('hand_b')},
    replies: {'agents.press': job}
  })
  assert.equal(d.cards().length, 2)
  const stack = d.nodes().filter(node => node.className === 'luma-card-stack')
  assert.equal(stack.length, 1)
  assert.equal(stack[0].children[0].textContent, 'Desk agent')
  assert.equal(d.buttons('Decline all').length, 1)
  d.button('Decline all').click()
  await flush()
  await flush()
  const presses = d.calls.filter(([entry]) => entry === 'agents.press')
  assert.deepEqual(presses.map(([, input]) => input.handoff).sort(), ['hand_a', 'hand_b'])
  assert.equal(d.count('answer'), 0)
})

test('a folded turn that waits has a link to its request, and the press of the person opens the turn at it', async () => {
  const d = await drawn(STATES.waiting(), {cards: {hand_a: cardValue('hand_a')}})
  assert.equal(d.part('jump').hidden, true)
  d.button('Collapse').click()
  assert.equal(d.part('waiting').hidden, true)
  assert.equal(d.part('jump').hidden, false)
  assert.equal(d.button('Expand').attributes['aria-expanded'], 'false')
  // The turn asks the transcript to show the request and moves neither the scroll nor the focus itself.
  const asked = []
  d.part('waiting').addEventListener('chat-reveal', event => asked.push(event.detail))
  d.part('jump').click()
  assert.equal(d.part('waiting').hidden, false)
  assert.deepEqual(asked, [{focus: true}])
  assert.notEqual(d.document.activeElement, d.part('waiting'))
  // The card was not made anew.
  assert.equal(d.cards().length, 1)
  assert.equal(d.count('inspect'), 1)
})

test('details that arrive while it is open are written into the nodes that stand: a sent turn takes its ID, its text and its figures, and no part is made anew', async () => {
  const sending = live({
    id: 'key_1',
    operation: null,
    state: 'sending',
    activity: {revision: 0, partial: true, calls: [], total: {}}
  })
  const d = await drawn(sending)
  assert.equal(d.root.dataset.turn, 'key_1')
  const parts = [...d.column.children],
    inside = d.part('activity').all()
  await d.update(
    live(
      {state: 'running', activity: {revision: 2, partial: true, calls: [], total: {input: 50, output: 9}}},
      {text: 'It says'}
    )
  )
  assert.equal(d.root.dataset.turn, 'turn_1')
  assert.equal(d.part('answer').textContent, 'It says')
  await d.update(live({answer: part('It says hello.')}, {final: true, gap: true, text: 'It says'}))
  // The answer has ended and its text is still being read: it does not show as whole.
  assert.equal(d.part('rest').textContent, 'The rest of this answer is still being read.')
  await d.update(live({answer: part('It says hello.')}))
  assert.equal(d.part('rest').hidden, true)
  assert.equal(d.part('answer').textContent, 'It says hello.')
  assert.deepEqual([...d.column.children], parts)
  const now = d.part('activity').all()
  assert.ok(inside.every(node => now.includes(node)))
})

test('each source has one number and its chip is handed on as returnTo. Without the source preview the sources are a numbered list and a file card offers no Open', async () => {
  const sources = [citation('cite_1', 'Trip plan'), citation('cite_2', null)]
  const opened = []
  const chips = []
  const source = document => ({
    chip(cited, {number, preview}) {
      const made = Object.assign(document.createElement('button'), {number, press: () => preview(cited, made)})
      chips.push(made)
      return made
    },
    openSource: (what, options) => opened.push([what, options])
  })
  const d = await drawn(live({answer: part('Done.'), sources, results: [file]}), {source})
  assert.deepEqual(
    chips.map(chip => chip.number),
    [1, 2]
  )
  chips[1].press()
  assert.equal(opened[0][0], sources[1])
  assert.deepEqual([opened[0][1].chat, opened[0][1].turn, opened[0][1].returnTo], ['chat_a', 'turn_1', chips[1]])
  d.button('Open file').click()
  assert.equal(opened[1][0], file)

  const plain = await drawn(live({answer: part('Done.'), sources, results: [file]}))
  assert.deepEqual(
    plain
      .part('sources')
      .querySelectorAll('li')
      .map(node => node.textContent),
    ['1. Trip plan', '2. Source']
  )
  assert.equal(plain.button('Open file')?.hidden ?? true, true)
})

test('the actions are those the store offers: Stop while it runs, Send again with the sentence that the first did not run, Check again alone where the end is not known, and no Regenerate', async () => {
  const running = await drawn(STATES.live())
  running.button('Stop').click()
  await flush()
  assert.deepEqual(running.asked, [['stop', 'op_1']])

  const refused = await drawn(
    live({id: 'key_1', key: 'key_1', operation: null, state: 'refused', reason: 'busy'}, {offers: ['send_again']})
  )
  assert.equal(refused.part('note').textContent, 'This did not run.')
  refused.button('Send again').click()
  await flush()
  assert.deepEqual(refused.asked, [['sendAgain', 'key_1']])

  const unknown = await drawn(live({state: 'unknown'}, {offers: ['check_again']}))
  assert.equal(unknown.button('Send again').hidden, true)
  assert.equal(unknown.part('note').textContent, 'This may have taken effect. Check before you send it again.')
  unknown
    .part('actions')
    .querySelectorAll('button')
    .find(node => node.textContent === 'Check again')
    .click()
  await flush()
  assert.deepEqual(unknown.asked, [['recheck', 'op_1']])
  assert.equal(unknown.button('Regenerate answer'), undefined)
})

test('Pause stands beside Stop while the turn runs, pauses that turn, and is gone once it is paused', async () => {
  const running = await drawn(STATES.live())
  running.button('Pause').click()
  await flush()
  assert.deepEqual(running.asked, [['pause', 'op_1']])

  const paused = await drawn(live({state: 'running', paused: true}, {offers: ['continue']}))
  assert.equal(paused.button('Pause').hidden, true)
  assert.equal(paused.button('Continue').hidden, false)
})
