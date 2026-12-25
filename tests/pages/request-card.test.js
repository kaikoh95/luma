import {test} from 'node:test'
import assert from 'node:assert/strict'
import {requestCard} from '../../web/request-card.js'
import {fakeDocument, flush} from './dom.js'

const WEAKER = 'On this computer a press stops only an agent that stays inside its tools.'

const cardValue = (card = {}, more = {}) => ({
  handoff: 'hand_aaaaaaaa',
  digest: 'sha256:a',
  state: 'open',
  decision: null,
  choice: null,
  text: null,
  ...more,
  card: {
    v: 1,
    title: 'Run a task',
    label: null,
    agent: null,
    action: 'notes.save',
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
    expires: 0,
    ...card
  }
})
const connection = (card = {}, more = {}) => cardValue({label: 'Desk agent', ...card}, more)
const job = (more = {}) => ({id: 'press_1', state: 'open', waits: ['challenge'], approve: null, code: null, ...more})
const approve = {code: 'ABCD1234', url: 'https://portal.invalid/approve#x.y'}
const done = (answered, result = {state: 'done'}) => job({state: 'done', waits: [], value: {answered, result}})

// A card in a document, with a client that records what it is asked. replies: what each entry answers.
async function drawn(value, {surface = 'portal', replies = {}, options = {}} = {}) {
  const document = fakeDocument()
  const calls = []
  const client = {
    surface,
    async call(entry, input) {
      calls.push([entry, input])
      if (entry === 'agents.guard') return {sentences: [WEAKER]}
      const reply = replies[entry]
      if (reply instanceof Error) throw reply
      return reply
    },
    async answer(card, decision, more) {
      calls.push(['answer', {decision, ...more}])
      return replies.answer
    }
  }
  const card = requestCard(document.body, value, {client, ...options})
  await flush()
  const nodes = () => document.body.all()
  const button = word => nodes().find(node => node.tag === 'button' && node.textContent === word)
  return {
    document,
    card,
    calls,
    button,
    text: () => document.body.textContent,
    link: () => nodes().find(node => node.tag === 'a'),
    count: entry => calls.filter(call => call[0] === entry).length,
    async press(word) {
      document.view()
      button(word).click()
      await flush()
    }
  }
}

test('a card of the owner’s own work goes through client.answer as before, with no sentence of a gate', async () => {
  const d = await drawn(cardValue(), {replies: {answer: {state: 'done'}}})
  await d.press('Approve')
  assert.deepEqual([d.count('answer'), d.count('agents.guard'), d.count('agents.press')], [1, 0, 0])
  assert.ok(d.text().includes('Approved'))
  assert.ok(!d.text().includes(WEAKER))
})

test('the weaker sentences stand on a connection’s card and Approve stays off until the end of the text was in view', async () => {
  const d = await drawn(connection())
  assert.ok(d.text().includes(WEAKER))
  assert.equal(d.button('Approve').disabled, true)
  assert.equal(d.button('Decline').disabled, false)
  d.document.view()
  assert.equal(d.button('Approve').disabled, false)
})

test('a page of the app drawn in the portal gives its plain button btn without primary', async () => {
  const d = await drawn(cardValue())
  const names = word => d.button(word).className.split(' ')
  assert.ok(names('Decline').includes('btn'))
  assert.ok(!names('Decline').includes('primary'))
  assert.ok(names('Approve').includes('btn'))
})

test('requestCard gets no surface from its caller and takes that of the client, app and portal', async () => {
  for (const [surface, href, target] of [
    ['portal', approve.url, '_blank'],
    ['app', '#', undefined]
  ]) {
    const d = await drawn(connection(), {
      surface,
      replies: {'agents.press': job({approve}), 'agents.cancel': job({state: 'cancelled'})}
    })
    await d.press('Approve')
    assert.ok(d.text().includes(approve.code))
    assert.deepEqual([d.link().href, d.link().target], [href, target])
    d.button('Cancel').click()
    await flush()
  }
})

test('a cancel gives the buttons back', async () => {
  const d = await drawn(connection(), {
    replies: {'agents.press': job({approve}), 'agents.cancel': job({state: 'cancelled'})}
  })
  await d.press('Approve')
  assert.equal(d.button('Approve').disabled, true)
  d.button('Cancel').click()
  await flush()
  assert.ok(d.text().includes('Cancelled.'))
  assert.equal(d.button('Approve').disabled, false)
  assert.equal(d.link(), undefined)
})

test('an expired confirmation gives the buttons back, and a lost hub leaves one clear state', async () => {
  for (const [reply, words] of [
    [job({state: 'expired'}), 'The time ran out. Press again.'],
    [Object.assign(new Error('unreachable'), {code: 'unreachable'}), 'No answer from Luma. Try again.']
  ]) {
    const d = await drawn(connection(), {replies: {'agents.press': reply}})
    await d.press('Approve')
    assert.ok(d.text().includes(words))
    assert.equal(d.button('Approve').disabled, false)
  }
})

test('the words of the native prompt that send nothing are shown', async () => {
  for (const [outcome, words] of [
    ['interrupted', 'The Mac slept or was locked. Press again.'],
    ['busy', 'Another request is open in Luma.'],
    ['unavailable', 'This request is no longer open.']
  ]) {
    const before = globalThis.webkit
    globalThis.webkit = {messageHandlers: {lumaPress: {postMessage: async () => ({outcome})}}}
    try {
      const d = await drawn(connection(), {
        surface: 'app',
        replies: {'agents.press': job({waits: ['os']}), 'agents.cancel': job({state: 'cancelled'})}
      })
      await d.press('Approve')
      assert.ok(d.text().includes(words), words)
    } finally {
      globalThis.webkit = before
    }
  }
})

test('a job done with answered decline says Declined and is no refusal', async () => {
  const d = await drawn(connection(), {replies: {'agents.press': done('decline')}})
  await d.press('Decline')
  assert.ok(d.text().includes('Declined'))
  assert.equal(d.button('Approve'), undefined)
  assert.equal(d.count('inspect'), 0)
})

test('a job done with a problem in its result says Answered and what Luma reports, and never Saved or Approved alone', async () => {
  for (const [control, word, answered] of [
    ['press', 'Approve', 'approve'],
    ['save-discard', 'Save', 'save']
  ]) {
    const d = await drawn(connection({control}), {
      replies: {'agents.press': done(answered, {state: 'failed', problem: 'busy'})}
    })
    await d.press(word)
    assert.ok(d.text().includes('Answered. Luma reports busy.'))
    assert.ok(!/Saved|Approved/.test(d.text()))
  }
})

test('a card that was answered on another surface shows the choice by its label, or the text that was recorded, and never the one that this page sent', async () => {
  const choices = [
    {id: 'c1', label: 'Red'},
    {id: 'c2', label: 'Blue'}
  ]
  const chosen = cardValue({control: 'choose', choices}, {state: 'answered', decision: 'choose', choice: 'c2'})
  assert.ok((await drawn(chosen)).text().includes('Chosen: Blue'))

  const stood = cardValue({control: 'answer'}, {state: 'answered', decision: 'answer', text: 'theirs'})
  const d = await drawn(cardValue({control: 'answer'}), {
    replies: {answer: {repeated: true}, inspect: {data: [{kind: 'card', value: stood}]}}
  })
  const field = d.document.body.all().find(node => node.tag === 'textarea')
  field.value = 'mine'
  for (const run of field.listeners.input) run()
  await d.press('Send')
  assert.ok(d.text().includes('theirs'))
  assert.ok(!d.text().includes('mine'))
})

test('a confirmation ends when the card is answered elsewhere', async () => {
  const d = await drawn(connection(), {
    replies: {'agents.press': job({approve}), 'agents.cancel': job({state: 'cancelled'})}
  })
  await d.press('Approve')
  d.card.update(connection({}, {state: 'answered', decision: 'decline'}))
  await flush()
  assert.equal(d.count('agents.cancel'), 1)
  assert.ok(d.text().includes('Declined'))
})

test('a card with an empty limited says that no one machine may read it all, and never undefined', async () => {
  const d = await drawn(cardValue({limited: [], control: 'save-discard'}))
  assert.ok(
    d.text().includes('Made from things that no one machine may read together. The saved note has no such limit.')
  )
  assert.ok(!d.text().includes('undefined'))
})

test('the card of a workflow step with limited names the machines that may read the source and the machine that gets the result, also with an empty list', async () => {
  const options = {label: (kind, id) => ({m1: 'Studio', m2: 'Laptop'})[id]}
  const step = limited => cardValue({action: 'tasks.run', machine: 'm2', limited})
  assert.ok(
    (await drawn(step(['m1']), {options}))
      .text()
      .includes('This workflow read something that only Studio may read. Its result goes to Laptop.')
  )
  assert.ok(
    (await drawn(step([]), {options}))
      .text()
      .includes('This workflow read things that no one machine may read together. Its result goes to Laptop.')
  )
})

const workflow = () => cardValue({target: {kind: 'automation', id: 'flow_1', name: {value: 'Nightly'}}})

test('the card of a workflow that a connection drafted says Drafted by with its name', async () => {
  const item = {
    title: 'Nightly tidy',
    bytes: 12,
    author: {kind: 'owner', label: 'none'},
    draftedBy: {kind: 'connection', label: 'Desk agent'}
  }
  const d = await drawn(workflow(), {replies: {'references.resolve': {state: 'current', item}}})
  const [, {reference}] = d.calls.find(([entry]) => entry === 'references.resolve')
  assert.deepEqual([reference.kind, reference.id, reference.revision], ['automation', 'flow_1', null])
  for (const words of ['Nightly tidy', 'Author: You', 'Drafted by: Desk agent']) assert.ok(d.text().includes(words))
})

test('a workflow that is not available says so on its card and leaves the buttons as they are', async () => {
  const d = await drawn(workflow(), {replies: {'references.resolve': {state: 'not_found'}}})
  d.document.view()
  assert.ok(d.text().includes('This item is not available'))
  assert.deepEqual([d.button('Approve').disabled, d.button('Decline').disabled], [false, false])
})

test("the card of a workflow's draft shows Open and Discard and no Save", async () => {
  const opened = []
  const d = await drawn(cardValue({control: 'save-discard', target: {kind: 'automation', id: 'new', name: null}}), {
    options: {open: value => opened.push(value.handoff)}
  })
  assert.deepEqual([!!d.button('Save'), !!d.button('Open'), !!d.button('Discard')], [false, true, true])
  await d.press('Open')
  assert.deepEqual([opened, d.count('answer')], [['hand_aaaaaaaa'], 0])
  // A new workflow has no item yet, so nothing is looked up and nothing is missing.
  assert.equal(d.count('references.resolve'), 0)
})

test('a card that can be approved for its chat has that button, and its press sends the Save with the choice chat', async () => {
  const plain = await drawn(cardValue({control: 'save-discard'}))
  assert.equal(plain.button('Approve for this chat'), undefined)
  const d = await drawn(cardValue({control: 'save-discard', forChat: 'notes.save'}), {
    replies: {answer: {state: 'done'}}
  })
  await d.press('Approve for this chat')
  assert.deepEqual(d.calls.at(-1), ['answer', {decision: 'save', choice: 'chat', text: null, shown: []}])
  assert.ok(d.text().includes('Approved for the rest of this chat'))
})

test('a program’s own question is told from the start of a task by the class of its handoff', async () => {
  const card = {action: 'tasks.run', provider: 'claude', text: 'Change files\n/tmp/hello.txt'}
  const asked = await drawn(cardValue(card, {class: 'provider-prompt'}))
  assert.ok(asked.text().includes('Claude Code wants to change a file'))
  assert.ok(asked.button('Allow once'))
  const start = await drawn(cardValue(card, {class: 'start'}))
  assert.ok(start.button('Approve'))
  assert.equal(start.button('Allow once'), undefined)
})
