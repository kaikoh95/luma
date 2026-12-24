import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRegistry, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {createCards} from '../../hub/engine-cards.js'
import {limits, personTitle} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'

const cards = createCards({registry: createRegistry([...toolRows, ...todayRows]), limits})
const EXPIRES = 1_800_000_000_000
const machine = 'a11ce000-0000-4000-8000-000000000002'
const owner = {kind: 'coordinator', id: machine, origin: 'none'}
const agent = {kind: 'connection', id: 'conn_1', origin: {connection: 'conn_1', grant: 1}}
const notShown = {ok: false, code: 'text_not_displayable', at: null, entries: []}

const viewOf = ({rows = {}, chats = {}, connections = {}} = {}) => ({
  row: (table, id) => rows[table + '/' + id] ?? null,
  chat: id => chats[id] ?? null,
  connection: id => connections[id] ?? {label: 'laptop', reportedName: 'helper'}
})

const spec = x => ({
  class: 'approval',
  action: 'devices.run.timer',
  target: {kind: 'machine', id: machine, revision: null},
  input: {machine, action: 'timer', seconds: 60},
  requester: owner,
  launch: null,
  prompt: null,
  candidates: [],
  references: [],
  chat: null,
  limited: null,
  expires: EXPIRES,
  ...x
})

const made = (x, view = viewOf()) => cards.card(view, spec(x))
const face = (x, view) => {
  const answer = made(x, view)
  assert.equal(answer.ok, true)
  return answer.card
}
const task = (goal, x) =>
  spec({class: 'start', action: 'tasks.run', input: {machine, provider: 'synthetic', goal}, ...x})
const budget = hold => ({calls: 8, wallMs: 600_000, outputBytes: 4096, hold})
const launch = x => ({
  machine,
  provider: 'synthetic',
  model: 'model-1',
  effort: 'high',
  mode: 'default',
  budget: budget('soft'),
  ...x
})
const note = x => ({title: 'Shopping', author: {kind: 'owner'}, revision: 4, body: {}, restrictedTo: 'none', ...x})
const onNote = {kind: 'note', id: 'note-1', revision: 4}
const change = changes =>
  spec({class: 'save', action: 'notes.draft.change', target: onNote, input: {note: 'note-1', changes}})

test('text with control, invisible or direction-changing characters is refused as not displayable', () => {
  const hidden = [
    'a\u0007b',
    'a\rb',
    'a\u200bb',
    'a\u202eb',
    'a\u2066b',
    'a\u2028b',
    'a\u2029b',
    'a\ue000b',
    'a\u{e0041}b',
    'a\ud800b'
  ]
  for (const text of hidden) assert.deepEqual(cards.show(text), notShown, JSON.stringify(text))
  assert.deepEqual(made(task('say a\u202eb')), notShown)
})

test('line feeds and tabs may stand in shown text, and a letter that can be stored in two ways gets one form', () => {
  assert.deepEqual(cards.show('one\n\ttwo'), {ok: true, quote: 'one\n\ttwo'})
  assert.deepEqual(cards.show('Cafe\u0301'), cards.show('Caf\u00e9'))
  assert.equal(cards.show('Cafe\u0301').quote, 'Caf\u00e9')
})

test('a link shows its label, its title and its host', () => {
  assert.equal(
    cards.show('see [Docs](https://example.com/a/b?q=1 "The guide").').quote,
    'see Docs "The guide" (example.com).'
  )
  assert.equal(cards.show('![Chart](https://img.example.com/c.png)').quote, 'Chart (img.example.com)')
})

test('a link without a host stays as it was written', () => {
  for (const text of ['[go](javascript:alert(1))', '[here](./notes/one)', '[mail](mailto:someone@example.com)'])
    assert.equal(cards.show(text).quote, text)
})

test("the input's own address and each address that a link hides stand whole on the card, each once", () => {
  const own = 'https://example.com/start?q=1'
  const hidden = 'https://other.example.com/a/b'
  const goal = `[home](${own}) [one](${hidden}) [two](${hidden})`
  const card = face({
    action: 'browser.act',
    target: {kind: 'tab', id: 'tab-1', revision: 1},
    input: {machine, tab: 'tab-1', address: own, goal}
  })
  assert.deepEqual(card.addresses, [own, hidden])
})

test('two texts whose links differ only in the path give two digests', () => {
  const one = made(task('[read](https://example.com/one)'))
  const two = made(task('[read](https://example.com/two)'))
  assert.equal(one.card.text, two.card.text)
  assert.deepEqual(one.shown.addresses, ['https://example.com/one'])
  assert.deepEqual(two.shown.addresses, ['https://example.com/two'])
  assert.notEqual(one.digest, two.digest)
})

test('text over 2,000 characters stands whole and is named as a file with its size and digest', () => {
  const long = '\u00e9'.repeat(2001)
  const card = made(task(long)).card
  assert.equal(card.text, long)
  assert.deepEqual(card.files, [{name: 'text.txt', bytes: 4002, sha: sha(Buffer.from(long))}])
  assert.deepEqual(made(task('\u00e9'.repeat(2000))).card.files, [])
})

test('an address over 2,000 characters is named as a file too', () => {
  const address = 'https://example.com/' + 'a'.repeat(2000)
  const card = face({action: 'devices.run.open_url', input: {machine, action: 'open_url', address}})
  assert.deepEqual(card.addresses, [address])
  assert.deepEqual(card.files, [{name: 'addresses.0.txt', bytes: address.length, sha: sha(Buffer.from(address))}])
})

test('a start card shows machine, provider, model, effort, mode and ceiling', () => {
  const card = made(task('Tidy up', {launch: launch()})).card
  assert.deepEqual(
    [card.machine, card.provider, card.model, card.effort, card.mode],
    [machine, 'synthetic', 'model-1', 'high', 'default']
  )
  assert.deepEqual(card.ceiling, budget('soft'))
})

test('the ceiling on a card says whether it is hard, soft or none', () => {
  for (const hold of ['hard', 'soft', 'none'])
    assert.equal(made(task('Tidy up', {launch: launch({budget: budget(hold)})})).card.ceiling.hold, hold)
  assert.deepEqual(face().ceiling, {calls: 0, wallMs: 0, outputBytes: 0, hold: 'none'})
})

test('each class of card offers its own way to answer: press, save or discard, choose, or answer', () => {
  const candidates = [{kind: 'note', source: {id: 'note-1'}, value: {title: 'One'}}]
  const prompt = {text: 'Which?', choices: [{id: 'a', label: 'A'}]}
  const controls = [
    [{class: 'approval'}, 'press'],
    [{class: 'start'}, 'press'],
    [{class: 'save'}, 'save-discard'],
    [{class: 'ambiguity', candidates}, 'choose'],
    [{class: 'question', candidates}, 'choose'],
    [{class: 'provider-prompt', action: 'tasks.run', prompt}, 'choose'],
    [{class: 'question', action: null, prompt: {text: 'Which?', choices: []}}, 'answer']
  ]
  for (const [x, control] of controls) assert.equal(face(x).control, control, x.class)
})

test("a draft's card shows its title, its text and every change", () => {
  const drafted = face({
    class: 'save',
    action: 'notes.draft.new',
    target: {kind: 'draft', id: 'draft_1', revision: null},
    input: {title: 'Plan', content: 'First, write it down.'}
  })
  assert.equal(drafted.patch.title, 'Plan')
  assert.equal(drafted.text, 'First, write it down.')
  const changes = [{find: 'old words', replace: 'new words'}, {append: 'one more line'}]
  assert.deepEqual(cards.card(viewOf(), change(changes)).card.patch.changes, changes)
})

test('two different changes to one note give two cards with two digests', () => {
  const one = cards.card(viewOf(), change([{append: 'milk'}]))
  const two = cards.card(viewOf(), change([{append: 'eggs'}]))
  assert.notEqual(one.card.patch.digest, two.card.patch.digest)
  assert.notEqual(one.digest, two.digest)
})

test("a provider's prompt and all its choices stand on the card whole", () => {
  const text = 'Allow this? ' + 'x'.repeat(3000)
  const choices = [
    {id: 'yes', label: 'Yes'},
    {id: 'always', label: 'Yes, and do not ask again ' + 'y'.repeat(2500)},
    {id: 'no', label: 'No'}
  ]
  const card = face({class: 'provider-prompt', action: 'tasks.run', input: null, prompt: {text, choices}})
  assert.equal(card.text, text)
  assert.deepEqual(card.choices, choices)
})

test("a provider's choice whose ID cannot be shown refuses the card", () => {
  const prompt = {text: 'Allow this?', choices: [{id: 'yes\u200b', label: 'Yes'}]}
  assert.deepEqual(made({class: 'provider-prompt', action: 'tasks.run', input: null, prompt}), notShown)
})

test("the card of a person's step has the one fixed title", () => {
  for (const text of ['Which one?', 'Did it arrive?']) {
    const card = face({class: 'question', action: null, input: null, prompt: {text, choices: []}})
    assert.equal(card.title, personTitle)
    assert.equal(card.text, text)
  }
})

test('every field of the input stands on the card once, but for the chat, which is never shown', () => {
  const card = face({
    class: 'start',
    action: 'luma.ask',
    target: {kind: 'chat', id: 'chat_hidden', revision: null},
    input: {text: 'Hello', chat: 'chat_hidden', machine: 'm-other', answer_only: true, wait: 5}
  })
  assert.equal(card.text, 'Hello')
  assert.deepEqual(card.fields, [
    {name: 'machine', value: 'm-other'},
    {name: 'answer_only', value: 'true'},
    {name: 'wait', value: '5'}
  ])
})

test("a field that only happens to hold the target's ID still stands on the card", () => {
  const card = face({
    action: 'automations.run',
    target: {kind: 'automation', id: 'auto_1', revision: 1},
    input: {automation: 'auto_1', input: 'auto_1'}
  })
  assert.deepEqual(card.fields, [{name: 'input', value: 'auto_1'}])
})

test('a card names an item by its stored title and revision, and a machine or a provider by its ID alone', () => {
  const view = viewOf({rows: {'notes/note-1': note()}})
  const item = cards.card(view, change([{append: 'milk'}])).card.target
  assert.equal(item.name.value, 'Shopping')
  assert.equal(item.name.source.revision, 4)
  assert.deepEqual(face({}, view).target, {kind: 'machine', id: machine, name: null})
  const provider = face({target: {kind: 'provider', id: 'synthetic', revision: null}}, view).target
  assert.deepEqual(provider, {kind: 'provider', id: 'synthetic', name: null})
})

test('a stored title is never refused, and its hidden characters show as visible escapes', () => {
  const view = viewOf({rows: {'notes/note-1': note({title: 'a\u200bb\u{e0041}'})}})
  const answer = cards.card(view, change([{append: 'milk'}]))
  assert.equal(answer.ok, true)
  assert.equal(answer.card.target.name.value, 'a\\u200Bb\\u{E0041}')
})

test('a choice between two arrows names their diagram and both ends', () => {
  const edge = (id, label, to) => ({
    kind: 'edge',
    source: {id},
    value: {diagram: {title: 'Flow'}, from: {label: 'Start'}, label, to: {label: to}}
  })
  const card = face({class: 'ambiguity', candidates: [edge('e1', '', 'Stop'), edge('e2', 'yes', 'Ship')]})
  assert.deepEqual(card.choices, [
    {id: 'e1', label: 'Flow \u00b7 Start \u00b7 Stop'},
    {id: 'e2', label: 'Flow \u00b7 Start \u00b7 yes \u00b7 Ship'}
  ])
})

test("a card is headed by the owner's label, and an agent's name that cannot be shown is left out", () => {
  const card = reportedName =>
    face({requester: agent}, viewOf({connections: {conn_1: {label: 'laptop', reportedName}}}))
  assert.deepEqual([card('helper').label, card('helper').agent], ['laptop', 'helper'])
  assert.deepEqual([card('helper\u202e').label, card('helper\u202e').agent], ['laptop', null])
})

test('a card says whether the owner alone or also the connected agent reads the result', () => {
  assert.equal(face().reads, 'You')
  assert.equal(face({requester: agent}).reads, 'You and the connected agent')
})

test('the card of a device action or a tab task names the machine that it runs on', () => {
  assert.equal(face().machine, machine)
  const tab = face({
    action: 'browser.act',
    target: {kind: 'tab', id: 'tab-1', revision: 1},
    input: {machine: 'machine-2', tab: 'tab-1', goal: 'Read it'}
  })
  assert.equal(tab.machine, 'machine-2')
})

test('a machine whose name cannot be shown refuses the card', () => {
  const tab = {kind: 'tab', id: 'tab-1', revision: 1}
  const input = {machine: 'laptop\u200b', tab: 'tab-1', goal: 'Read it'}
  assert.deepEqual(made({action: 'browser.act', target: tab, input}), notShown)
  assert.deepEqual(made(task('Go', {launch: launch({machine: 'laptop\u202e'})})), notShown)
})

test('the content that a decline remembers holds no label, connection, chat, key or expiry', () => {
  const view = label => viewOf({connections: {conn_1: {label, reportedName: label}}, chats: {c1: {revision: 9}}})
  const ask = chat => ({
    class: 'start',
    action: 'luma.ask',
    target: {kind: 'chat', id: chat, revision: null},
    input: {text: 'Hello', chat},
    chat,
    requester: agent
  })
  const one = made(ask('c1'), view('laptop'))
  const two = made({...ask('c2'), expires: EXPIRES + 1, requester: owner}, view('desk'))
  assert.deepEqual(Object.keys(one.shown).sort(), [
    'addresses',
    'ceiling',
    'effort',
    'fields',
    'files',
    'machine',
    'mode',
    'model',
    'patch',
    'provider',
    'references',
    'text'
  ])
  assert.deepEqual(one.shown, two.shown)
})

test('two cards that differ only in their expiry have one digest', () => {
  const one = made()
  const two = made({expires: EXPIRES + 1})
  assert.equal(two.card.expires, EXPIRES + 1)
  assert.equal(one.digest, two.digest)
})

test('another machine, provider, ceiling, reference or text gives the card another digest', () => {
  const reference = revision => ({references: [{kind: 'note', id: 'note-1', revision, sha: 's'}]})
  const digest = (goal, x, y) => made(task(goal, {launch: launch(x), ...y})).digest
  const digests = [
    digest('Tidy up'),
    digest('Tidy up', {machine: 'machine-2'}),
    digest('Tidy up', {provider: 'other'}),
    digest('Tidy up', {budget: budget('hard')}),
    digest('Tidy up', {}, reference(1)),
    digest('Tidy up', {}, reference(2)),
    digest('Tidy more')
  ]
  assert.equal(new Set(digests).size, digests.length)
  assert.equal(digest('Tidy up'), digests[0])
})

test('a card made after its chat went on has another digest', () => {
  const at = revision => made({chat: 'chat_1'}, viewOf({chats: {chat_1: {revision}}}))
  assert.deepEqual([at(5).card.chatRevision, at(9).card.chatRevision], [5, 9])
  assert.notEqual(at(5).digest, at(9).digest)
})

test('a draft made from a restricted source names the machines on its card, and no other card has the field', () => {
  const limited = cards.card(viewOf(), {...change([{append: 'milk'}]), limited: [machine]}).card
  assert.deepEqual(limited.limited, [machine])
  assert.equal(Object.hasOwn(cards.card(viewOf(), change([{append: 'milk'}])).card, 'limited'), false)
  assert.equal(Object.hasOwn(face(), 'limited'), false)
})
