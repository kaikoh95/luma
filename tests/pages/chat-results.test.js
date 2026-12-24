// Contract 5.15, 2: the result cards of a turn, drawn from plain values. The store, the shell and the preview only
// record what they are asked.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {resultCards, speakable} from '../../web/chat-results.js'
import {fakeDocument, flush} from './dom.js'

const child = (more = {}) => ({
  kind: 'child',
  chat: 'chat_b',
  turn: 'turn_7',
  title: 'Check the build',
  machine: 'machine_desk',
  state: 'done',
  reason: null,
  summary: {id: 'text_1', text: 'All checks pass.', length: 16, author: {}, references: []},
  left: [],
  ...more
})
const file = (more = {}) => ({
  kind: 'artefact',
  id: 'art_1',
  name: 'report.md',
  mime: 'text/markdown',
  bytes: 1200,
  sha: 'sha256:a',
  machine: 'machine_desk',
  state: 'ready',
  reason: null,
  ...more
})
const reference = (kind, id, revision) => ({kind, id, revision, label: 'x'})
const item = (more = {}) => ({
  kind: 'item',
  reference: reference('note', 'note_1', 4),
  title: 'Trip plan',
  line: 'Fly on Monday',
  change: 'saved',
  undo: null,
  ...more
})
const left = (more = {}) => ({
  kind: 'left',
  step: 2,
  title: 'Save the note',
  reason: 'needs_person',
  operation: 'op_1',
  draft: null,
  control: 'continue',
  ...more
})
const session = (more = {}) => ({
  kind: 'block',
  name: 'session',
  id: 'op_9',
  title: 'Browse',
  value: {run: 'run_1', step: 1, operation: 'op_9', action: 'browser.act'},
  ...more
})
const diagram = (value = {}, more = {}) => ({
  kind: 'block',
  name: 'diagram',
  id: 'receipt_1',
  title: 'Release flow',
  value: {
    reference: reference('diagram', 'd', 3),
    revision: 3,
    items: [
      {
        diagram: {id: 'd', title: ''},
        nodes: [
          {id: 'd.A', label: 'Build', shape: 'box'},
          {id: 'd.B', label: 'Test', shape: 'box'},
          {id: 'd.C', label: 'Ship', shape: 'box'}
        ],
        edges: [
          {id: 'd.E', from: 'd.A', to: 'd.B', label: 'compiled'},
          {id: 'd.F', from: 'd.A', to: 'd.C', label: 'urgent'}
        ]
      }
    ],
    partial: false,
    omitted: 0,
    moved: false,
    ...value
  },
  ...more
})

function drawn(cards, {draw} = {}) {
  const document = fakeDocument()
  const host = document.createElement('div')
  document.body.append(host)
  const asked = {go: [], resume: [], preview: [], draw: [], disposed: 0}
  const shell = {
    go: (...args) => asked.go.push(args),
    blocks: {
      draw: (into, ITEM) => {
        asked.draw.push(ITEM)
        return draw === null ? null : () => asked.disposed++
      }
    }
  }
  const store = {resume: async operation => void asked.resume.push(operation)}
  const made = resultCards(host, cards, {store, shell, preview: card => asked.preview.push(card)})
  const all = () => host.querySelectorAll('section')
  const visible = node => !node.hidden && (!node.parentNode || visible(node.parentNode))
  const buttons = (within = host) => within.querySelectorAll('button').filter(visible)
  const text = (node = host) =>
    node.hidden ? '' : (node.own + node.childNodes.map(one => text(one)).join(' ')).replace(/\s+/g, ' ')
  const press = word =>
    buttons()
      .find(one => one.textContent === word)
      ?.click()
  return {document, host, made, asked, all, buttons, text, press}
}

test('each kind in each state: the state, its own reason and what is left. Done in part keeps what was done within reach', () => {
  const states = {
    running: 'Running',
    waiting: 'Waiting',
    done: 'Done',
    denied: 'Denied',
    unavailable: 'Unavailable',
    stopped: 'Stopped',
    unknown: 'Not known',
    blocked: 'Blocked',
    reported: 'Reported'
  }
  for (const [state, word] of Object.entries(states)) {
    const page = drawn([child({state, reason: 'budget_reached', left: []})])
    assert.match(page.text(), new RegExp(word), state)
    assert.match(page.text(), /budget/i, state)
  }
  const part = drawn([child({left: ['Publish it']})])
  assert.match(part.text(), /Done in part/)
  assert.match(part.text(), /Left to do.*Publish it/)
  assert.match(part.text(), /All checks pass\./)
  part.press('Open chat')
  assert.equal(part.asked.go.length, 1)

  const files = {offline: /offline/i, changed: /changed/i, revoked: /revoked/i, ready: /Ready/}
  for (const [state, word] of Object.entries(files)) {
    const page = drawn([file({state})])
    assert.match(page.text(), word, state)
    assert.equal(
      page.buttons().some(one => one.textContent === 'Open file'),
      state === 'ready',
      state
    )
  }
  const reasons = ['denied', 'machine_offline', 'some_new_code'].map(reason => drawn([left({reason})]).text())
  assert.equal(new Set(reasons).size, 3)
  assert.match(reasons[2], /some new code/i)
  for (const change of [
    ['saved', 'Saved'],
    ['draft', 'Draft'],
    ['published', 'Published']
  ])
    assert.match(drawn([item({change: change[0]})]).text(), new RegExp(change[1]))
  const gone = drawn([child({state: 'unavailable', reason: 'not_found', title: null, summary: null})])
  assert.match(gone.text(), /Unavailable/)
  assert.equal(gone.buttons().length, 0)
})

test('an update keeps node, focus and an open detail. The same values after a reload give the same cards', async () => {
  const cards = [child({state: 'running', summary: null, left: ['One']}), left()]
  const page = drawn(cards)
  const [first, second] = page.all()
  const button = page.buttons(first)[0]
  const detail = first.querySelector('details')
  detail.open = true
  button.focus()
  const next = [item(), child({left: ['One']}), left()]
  page.made.update(next)
  assert.equal(page.all()[1], first)
  assert.equal(page.all()[2], second)
  assert.equal(page.buttons(first)[0], button)
  assert.equal(page.document.activeElement, button)
  assert.equal(first.querySelector('details'), detail)
  assert.equal(detail.open, true)
  assert.match(page.text(first), /All checks pass\./)
  const reloaded = drawn(JSON.parse(JSON.stringify(next)))
  assert.equal(reloaded.text(), page.text())
  page.made.update([left()])
  assert.deepEqual(page.all(), [second])
  page.press('Continue')
  await flush()
  assert.deepEqual(page.asked.resume, ['op_1'])
})

test('Open chat asks for exactly that chat and turn. Note receipts say Open note with the revision of the receipt', () => {
  const note = item()
  const page = drawn([child(), note])
  page.press('Open chat')
  assert.deepEqual(page.asked.go, [['chat', 'chat_b/turn_7']])
  assert.match(page.text(page.all()[1]), /Revision 4/)
  page.press('Open note')
  assert.deepEqual(page.asked.preview, [note])
  assert.equal(page.asked.preview[0].reference.revision, 4)
})

test('unverified says that it cannot be checked and why, shows no path and starts nothing', () => {
  const page = drawn([file({state: 'unverified', reason: 'no_receipt', name: '/Users/someone/private/report.md'})])
  assert.match(page.text(), /This file cannot be checked/)
  assert.match(page.text(), /No receipt was kept for this file\./)
  assert.match(page.text(), /report\.md/)
  assert.doesNotMatch(page.text(), /Users|private/)
  assert.doesNotMatch(page.all()[0].getAttribute('aria-label'), /Users|private/)
  assert.equal(page.buttons().length, 0)
  assert.deepEqual(page.asked, {go: [], resume: [], preview: [], draw: [], disposed: 0})
})

test('speakable of a turn with a child, a file, a path or a machine name holds none of them', () => {
  const answer = text => ({id: 'text_9', text, references: []})
  const turn = more => ({state: 'done', machine: null, results: [], answer: answer('It is sunny.'), ...more})
  assert.equal(speakable(turn({})), 'It is sunny.')
  const hidden = [
    turn({results: [child()], answer: answer('Check the build said all checks pass')}),
    turn({results: [file()], answer: answer('I wrote report.md')}),
    turn({answer: answer('It is in /Users/someone/report.md now')}),
    turn({answer: answer('See ~/notes/a.txt')}),
    turn({answer: answer('See C:\\Users\\a.txt')}),
    turn({machine: 'machine_desk', answer: answer('Desk Mac says hello')})
  ]
  for (const one of hidden) assert.equal(speakable(one), 'Done. The result is in the chat.')
  assert.equal(speakable(turn({state: 'waiting', answer: null})), 'Luma is waiting for you.')
})

test('every card and link by keyboard and with a name', () => {
  const page = drawn([child(), file(), item(), left({draft: reference('draft', 'draft_1', null)}), diagram()])
  assert.equal(page.all().length, 5)
  for (const card of page.all()) {
    assert.equal(card.getAttribute('role'), 'group')
    assert.ok(card.getAttribute('aria-label'))
  }
  const names = page.buttons().map(one => {
    assert.equal(one.tag, 'button')
    assert.equal(one.type, 'button')
    return one.getAttribute('aria-label')
  })
  assert.deepEqual(names, [
    'Open chat: Check the build',
    'Open file: report.md',
    'Open note: Trip plan',
    'Continue: Save the note',
    'Open draft: Save the note',
    'Open diagram: Release flow'
  ])
})

test('a diagram card shows the nodes in order, the label of each arrow, the revision and what was left out, without colour too. moved says that the answer is from an earlier version', () => {
  const card = diagram({partial: true, omitted: 2, moved: true})
  const page = drawn([card])
  assert.match(page.text(), /Build ↓ compiled → urgent: to Ship Test Ship/)
  assert.match(page.text(), /Revision 3/)
  assert.match(page.text(), /Only part of the answer is shown\. 2 more left out\./)
  assert.match(page.text(), /This answer is from an earlier version/)
  page.press('Open diagram')
  assert.deepEqual(page.asked.preview, [card])
  const gone = drawn([diagram({items: []}, {title: 'This item is not available'})])
  assert.match(gone.text(), /This item is not available/)
  assert.equal(gone.host.querySelectorAll('li').length, 0)
  assert.equal(gone.buttons().length, 0)
})

test('a session card asks SHELL.blocks.draw once for one operation, keeps its element through updates and shows nothing where no such block was added', () => {
  const page = drawn([session()])
  const [element] = page.all()
  page.made.update([session(), item()])
  page.made.update([session()])
  assert.equal(page.all()[0], element)
  assert.deepEqual(page.asked.draw, [{kind: 'session', id: 'op_9', value: session().value}])
  page.made.dispose()
  assert.equal(page.asked.disposed, 1)
  assert.equal(page.host.childNodes.length, 0)

  const none = drawn([session()], {draw: null})
  none.made.update([session()])
  assert.equal(none.asked.draw.length, 1)
  assert.equal(none.all()[0].hidden, true)
  assert.equal(none.text().trim(), '')
})

test('the list of what is left of a child has data-fold with a name of its own in the turn, and two child cards of one turn have two names', () => {
  const cards = [child({left: ['Publish it']}), child({turn: 'turn_8', left: ['Tell the team']})]
  const page = drawn(cards)
  const names = () => page.host.querySelectorAll('details').map(fold => fold.getAttribute('data-fold'))
  const [first, second] = names()
  assert.ok(first && second)
  assert.notEqual(first, second)
  // Drawn anew, as after the row left the window, each card has its name again.
  assert.deepEqual(
    drawn(cards)
      .host.querySelectorAll('details')
      .map(fold => fold.getAttribute('data-fold')),
    [first, second]
  )
  page.made.update([child({left: ['Publish it', 'Archive it']}), cards[1]])
  assert.deepEqual(names(), [first, second])
})

test('a link with a draft opens the form with it, and the text for another program is copied as it stands', async t => {
  const page = drawn([
    {kind: 'open', page: 'schedules', title: 'Schedules', draft: 'Sum up mail'},
    {kind: 'handover', id: 'rcpt_1', name: 'Review', via: 'Codex', text: 'Use Review. Check the build.'}
  ])
  page.press('Open Schedules')
  assert.deepEqual(page.asked.go.at(-1), ['schedules', {draft: {text: 'Sum up mail', references: []}}])

  const copied = []
  const held = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {clipboard: {writeText: async text => copied.push(text)}}
  })
  t.after(() => Object.defineProperty(globalThis, 'navigator', held))
  page.press('Copy')
  await flush()
  assert.deepEqual(copied, ['Use Review. Check the build.'])
})
