import { readFileSync } from 'node:fs'
import { personTitle } from '../hub/engine-contract.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCards } from '../hub/engine-cards.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import { createRegistry, registry, toolRows } from '../hub/action-registry.js'
import { todayRows } from '../hub/action-rows-today.js'
import { sameShape } from './simulator/doubles.js'

const cards = createCards({ registry, limits: contract.limits })

const connection = 'conn_a'
const owner = { kind:'coordinator', id:'m-0', account:{ id:'acct-1', standing:'owner' }, origin:'none' }
const agent = { kind:'connection', id:connection, account:{ id:'acct-1', standing:'owner' }, origin:{ connection, grant:2 } }
const emptyView = { connection:() => null, chat:() => null, row:() => null }
const rows = { notes:{ 'note-1':{ kind:'note', id:'note-1', revision:4, title:'Release plan', author:{ kind:'owner', id:'acct-1', label:'none' },
  restrictedTo:'none', body:{ text:'a' } } } }
const connected = { ...emptyView, connection:id => id===connection ? { label:'laptop-agent', reportedName:'An agent' } : null }
const spec = fields => ({ class:'save', action:'notes.draft.change', target:{ kind:'note', id:'note-1', revision:4 },
  input:null, requester:owner, launch:null, prompt:null, candidates:[], references:[], chat:null, expires:1000, ...fields })
const change = label => ({ note:'note-1', base_revision:4,
  changes:[{ op:'split-edge', edge:'e1', node:{ id:'review', label, shape:'box' }, keep:'first' }] })
const made = (view, fields) => {
  const answer = cards.card(view, spec(fields))
  assert.equal(answer.ok, true, answer.code)
  return answer
}

test('hidden and bidirectional characters are refused', () => {
  for(const bad of ['\u0000', '\r', '\u007f', '\u200b', '\u200d', '\u202e', '\u2066', '\u2028', '\u2029', '\ue000', '\u{f0000}',
    '\u0378', '\ufdd0', '\u{e0041}', '\u{e0000}', '\ud800']){
    const refused = cards.show(`a${bad}b`)
    assert.equal(refused.ok, false, JSON.stringify(bad))
    assert.equal(refused.code, 'text_not_displayable')
  }
  assert.deepEqual(cards.show('one\ttwo\nthree é'), { ok:true, quote:'one\ttwo\nthree é' })
  assert.equal(cards.show('e\u0301').quote, '\u00e9')
  for(const input of [change('Security\u202e review'), { ...change('x'), title:'a\u200bb' }, { ...change('x'), content:'a\u0007' }]){
    const answer = cards.card(emptyView, spec({ input }))
    assert.equal(answer.ok, false)
    assert.equal(answer.code, 'text_not_displayable')
  }
})

test("a draft's card shows its changes, and two changes to one note have two digests", () => {
  const input = change('Security review')
  const first = made(emptyView, { input })
  assert.deepEqual(first.card.patch, { digest:identity.patchDigest(input), title:null, changes:input.changes })
  assert.equal(first.card.control, 'save-discard')
  assert.equal(first.card.text, null)
  const second = made(emptyView, { input:change('Legal review') })
  assert.notEqual(first.digest, second.digest)
  const written = made(emptyView, { action:'notes.draft.new', target:{ kind:'note', id:'new', revision:null },
    input:{ title:'Plan', content:'Ship it' } })
  assert.equal(written.card.patch.title, 'Plan')
  assert.equal(written.card.text, 'Ship it')
})

test('the content part holds no label, connection, chat or key', () => {
  const { card, shown } = made(connected, { input:change('Security review'), requester:agent, chat:'chat_1' })
  assert.equal(card.label, 'laptop-agent')
  assert.deepEqual(Object.keys(shown).sort(),
    ['addresses','ceiling','effort','fields','files','machine','mode','model','patch','provider','references','text'])
  for(const private_ of ['laptop-agent', connection, 'chat_1']) assert.equal(JSON.stringify(shown).includes(private_), false, private_)
  assert.deepEqual(made(emptyView, { input:change('Security review') }).shown, shown)
})

test('a link shows its label and its host, and an address stands whole', () => {
  assert.equal(cards.show('Read [the plan](https://docs.example.test/a/b?c=1) now').quote, 'Read the plan (docs.example.test) now')
  assert.equal(cards.show('![chart](https://img.example.test/x.png "t")').quote, 'chart "t" (img.example.test)')
  assert.equal(cards.show('[wiki](https://example.test/a_(b))').quote, 'wiki (example.test)')
  assert.equal(cards.show('see https://example.test/whole/path?q=1').quote, 'see https://example.test/whole/path?q=1')
  assert.equal(cards.show('[run](javascript:alert(1))').quote, '[run](javascript:alert(1))')
  const address = 'https://pages.example.test/a/long/path'
  const read = made(emptyView, { class:'approval', action:'web.read', target:{ kind:'address', id:'addr_1', revision:null },
    input:{ address } })
  assert.deepEqual(read.card.addresses, [address])
})

test('two cards with one content and two expiries have one digest', () => {
  const input = change('Security review')
  const early = made(emptyView, { input, expires:1000 })
  const late = made(emptyView, { input, expires:2000 })
  assert.equal(early.digest, late.digest)
  assert.equal(late.card.expires, 2000)
  const { expires, ...face } = late.card
  assert.equal(late.digest, identity.sha(face))
})

const launch = { machine:'m-1', provider:'codex', model:'m-large', effort:'high', mode:'default', routeRevision:2,
  budget:{ calls:8, wallMs:600000, outputBytes:262144, hold:'soft' } }
const machineTarget = { kind:'machine', id:'m-1', revision:null }
const nothing = { kind:'none', id:'none', revision:null }

test('long text is a named file, and the press waits until it was shown', () => {
  const short = 'a'.repeat(contract.limits.inline), long = `${short}b`
  const task = goal => made(emptyView, { class:'start', action:'tasks.run', target:machineTarget, launch,
    input:{ machine:'m-1', provider:'codex', goal } })
  assert.deepEqual(task(short).card.files, [])
  const { card, shown } = task(long)
  assert.equal(card.text, long)
  // The press must carry this sha (Contract H).
  assert.deepEqual(card.files, [{ name:'text.txt', bytes:long.length, sha:identity.sha(Buffer.from(long)) }])
  assert.deepEqual(shown.files, card.files)
  const changed = made(emptyView, { input:{ note:'note-1', base_revision:4,
    changes:[{ op:'replace-text', from:'a', to:long }] } })
  assert.equal(changed.card.patch.changes[0].to, long)
  assert.deepEqual(changed.card.files.map(file => file.sha), [identity.sha(Buffer.from(long))])
})

test('each class has a card as data, with host, destination, mode and target', () => {
  const edge = { kind:'edge', source:{ kind:'edge', id:'e1' },
    value:{ diagram:{ id:'d1', title:'Hosting' }, from:{ id:'a', label:'Build' }, to:{ id:'b', label:'Release' }, label:'' } }
  const task = { action:'tasks.run', target:machineTarget, launch, input:{ machine:'m-1', provider:'codex', goal:'Run it' } }
  const of = {
    start:{ ...task },
    approval:{ action:'devices.run.timer', target:machineTarget, input:{ machine:'m-1', seconds:300 } },
    'private-step':{ action:'devices.run.clipboard', target:machineTarget, input:{ machine:'m-1', text:'copy me' } },
    save:{ input:change('Security review') },
    ambiguity:{ action:'diagrams.query', target:{ kind:'note', id:'note-1', revision:4 }, input:{ note:'note-1', query:'path' },
      candidates:[edge] },
    question:{ action:null, target:nothing, prompt:{ id:'step-1', text:'Which one?', choices:[] } },
    'provider-prompt':{ ...task, input:null, prompt:{ id:'p1', text:'Allow?', choices:[{ id:'yes', label:'Yes' }] } }
  }
  assert.deepEqual(Object.keys(of).sort(), [...contract.classes].sort())
  const view = { ...emptyView, row:(table, id) => rows[table]?.[id] ?? null }
  const cardsOf = Object.fromEntries(Object.entries(of).map(([name, fields]) => [name, made(view, { class:name, ...fields }).card]))
  const facts = card => [card.machine, card.provider, card.mode, card.target.kind, card.control]
  assert.deepEqual(facts(cardsOf.start), ['m-1','codex','default','machine','press'])
  assert.deepEqual(facts(cardsOf.approval), ['m-1',null,null,'machine','press'])
  assert.deepEqual(facts(cardsOf['private-step']), ['m-1',null,null,'machine','press'])
  assert.deepEqual(facts(cardsOf.save), [null,null,null,'note','save-discard'])
  assert.deepEqual(facts(cardsOf.ambiguity), [null,null,null,'note','choose'])
  assert.deepEqual(facts(cardsOf.question), [null,null,null,'none','answer'])
  assert.deepEqual(facts(cardsOf['provider-prompt']), ['m-1','codex','default','machine','choose'])
  assert.deepEqual(cardsOf.start.ceiling, launch.budget)
  assert.deepEqual(cardsOf.approval.ceiling, { calls:0, wallMs:0, outputBytes:0, hold:'none' })
  assert.deepEqual(cardsOf.approval.fields, [{ name:'seconds', value:'300' }])
  assert.equal(cardsOf['private-step'].text, 'copy me')
  assert.deepEqual(cardsOf['private-step'].fields, [])
  assert.deepEqual(cardsOf.ambiguity.choices, [{ id:'e1', label:'Hosting · Build · Release' }])
  assert.equal(cardsOf.question.title, 'Your answer is needed')
  assert.deepEqual(cardsOf.save.target.name, { kind:'note', author:rows.notes['note-1'].author, at:0, value:'Release plan',
    source:{ kind:'note', id:'note-1', revision:4, sha:identity.sha({ text:'a' }) }, restrictedTo:'none', partial:false,
    omitted:0, sources:[] })
})

test("a provider's prompt and its choices stand on the card whole", () => {
  const text = 'Delete the folder?\n'.repeat(200)
  const choices = [{ id:'yes', label:'Yes, delete it' }, { id:'no', label:'n'.repeat(contract.limits.inline + 1) }]
  const { card } = made(emptyView, { class:'provider-prompt', action:'tasks.run', target:machineTarget, launch,
    prompt:{ id:'p1', text, choices } })
  assert.equal(card.text, text)
  assert.deepEqual(card.choices, choices)
  assert.deepEqual(card.files.map(file => file.name), ['text.txt', 'choices.no.txt'])
  assert.equal(cards.card(emptyView, spec({ class:'provider-prompt', action:'tasks.run', target:machineTarget, launch,
    prompt:{ id:'p1', text:'ok', choices:[{ id:'a', label:'a\u202eb' }] } })).code, 'text_not_displayable')
})

test('an input field with no other place on the card is a field, but never the chat', () => {
  const { card } = made(connected, { class:'start', action:'luma.ask', target:nothing, requester:agent, chat:'chat_1',
    launch:{ ...launch, mode:'reasoning-only' },
    input:{ text:'hello', chat:'chat_1', machine:'m-1', answer_only:false, local_only:true } })
  assert.deepEqual(card.fields, [{ name:'answer_only', value:'false' }, { name:'local_only', value:'true' }])
  assert.equal(card.machine, 'm-1')
  assert.equal(card.agent, 'An agent')
  assert.equal(card.reads, 'You and the connected agent')
  const revised = made({ ...emptyView, chat:() => ({ revision:7 }) }, { input:change('x'), chat:'chat_1' }).card
  assert.equal(revised.chatRevision, 7)
  assert.equal(revised.reads, 'You')
})

test('a field that only shares the target ID still stands on the card', () => {
  const { card } = made(emptyView, { class:'approval', action:'devices.run.session', target:machineTarget,
    input:{ machine:'m-1', name:'m-1' } })
  assert.deepEqual(card.fields, [{ name:'name', value:'m-1' }])
})

test('two links that differ only in their path give two content parts and two digests', () => {
  const ask = text => made(emptyView, { class:'start', action:'luma.ask', target:nothing, launch, input:{ text } })
  const one = ask('[p](https://h.test/aa)'), two = ask('[p](https://h.test/bb)')
  assert.equal(one.card.text, two.card.text)
  assert.deepEqual(one.card.addresses, ['https://h.test/aa'])
  assert.deepEqual(two.shown.addresses, ['https://h.test/bb'])
  assert.notEqual(one.digest, two.digest)
})

test('every address that a link hides stands whole, once, in the order of the text', () => {
  const link = path => `[p](https://h.test/${path})`
  const { card } = made(emptyView, { class:'provider-prompt', action:'tasks.run', target:machineTarget, launch,
    prompt:{ id:'p1', text:`${link('b?q=1')} ${link('a')} ${link('b?q=1')}`, choices:[{ id:'y', label:link('c') }] } })
  assert.deepEqual(card.addresses, ['b?q=1', 'a', 'c'].map(path => `https://h.test/${path}`))
  const drafted = made(emptyView, { input:{ ...change(link('d')), content:link('e') } }).card
  assert.deepEqual(drafted.addresses, ['e', 'd'].map(path => `https://h.test/${path}`))
})

test('a stored title is never refused, and each hidden character in it is visible', () => {
  const titled = { ...rows.notes['note-1'], title:'a\u202Eb\u{e0041}c\u0007' }
  const { card } = made({ ...emptyView, row:() => titled }, { input:change('x') })
  assert.equal(card.target.name.value, 'a\\u202Eb\\u{E0041}c\\u0007')
})

test("a provider's choice ID is checked like its label", () => {
  const answer = cards.card(emptyView, spec({ class:'provider-prompt', action:'tasks.run', target:machineTarget, launch,
    prompt:{ id:'p1', text:'ok', choices:[{ id:'a\u202eb', label:'Yes' }] } }))
  assert.equal(answer.code, 'text_not_displayable')
})

test('the quoted title of a link shows behind its label', () => {
  assert.equal(cards.show('[p](https://h.test/a "one")').quote, 'p "one" (h.test)')
  const ask = title => made(emptyView, { class:'start', action:'luma.ask', target:nothing, launch,
    input:{ text:`[p](https://h.test/a "${title}")` } })
  assert.notEqual(ask('one').digest, ask('two').digest)
})

test('an address longer than the inline limit is a named file too', () => {
  const address = `https://h.test/${'a'.repeat(contract.limits.inline)}`
  const { card, shown } = made(emptyView, { class:'start', action:'luma.ask', target:nothing, launch,
    input:{ text:`[p](${address})` } })
  assert.equal(card.text, 'p (h.test)')
  assert.deepEqual(card.addresses, [address])
  assert.deepEqual(card.files, [{ name:'addresses.0.txt', bytes:address.length, sha:identity.sha(Buffer.from(address)) }])
  assert.deepEqual(shown.files, card.files)
})

test("a candidate's stored title or label is escaped and never refuses the card", () => {
  const items = [{ kind:'note', source:{ id:'n1' }, value:{ title:'a\u202Eb' } },
    { kind:'edge', source:{ id:'e1' }, value:{ diagram:{ title:'d\u200d' }, from:{ label:'f' }, label:'', to:{ label:'t\u0007' } } }]
  const { card } = made(emptyView, { class:'ambiguity', action:'diagrams.query', target:{ kind:'note', id:'note-1', revision:4 },
    input:{ note:'note-1', query:'path' }, candidates:items })
  assert.deepEqual(card.choices, [{ id:'n1', label:'a\\u202Eb' }, { id:'e1', label:'d\\u200D · f · t\\u0007' }])
})

test('the real part has the shape of its stand-in (sameShape)', () => {
  assert.deepEqual(sameShape(cards, 'cards'), [])
})

test('the title of a person\'s step is the constant of the contract file', () => {
  const source = readFileSync(new URL('../hub/engine-cards.js', import.meta.url), 'utf8')
  assert.equal(source.includes(personTitle), false)
  assert.match(source, /personTitle/)
})

// browser.act as step 3 changes it (Contract R), written here as plain data.
const string = maxLength => ({ type:'string', maxLength })
const object = (properties, required) => ({ type:'object', properties, required, additionalProperties:false })
const oneOf = values => ({ type:'string', enum:values, maxLength:Math.max(...values.map(value => value.length)) })
const step = object({ op:oneOf(['click','type']), role:oneOf(['button','link','checkbox','radio','tab','textbox','searchbox']),
  name:string(200), text:string(2000) }, ['op','role','name'])
const browserAct = { ...todayRows.find(row => row.id==='browser.act'), version:2, timeoutMs:60000, freeText:['goal','steps'],
  input:object({ machine:string(64), tab:string(64), revision:{ type:'integer', minimum:1, maximum:Number.MAX_SAFE_INTEGER },
    address:string(2000), goal:string(2000), steps:{ type:'array', items:step, minItems:1, maxItems:20 }, key:string(64) },
  ['machine','tab','revision','address','goal','steps','key']) }

test('the card of a tab task names the machine once, the address whole, the goal as its text and the steps and the generation among its fields', () => {
  const tabCards = createCards({ registry:createRegistry([...toolRows, browserAct]), limits:contract.limits })
  const address = 'https://pages.example.test/a/long/path?q=1'
  const steps = [{ op:'type', role:'textbox', name:'Search', text:'plan' }, { op:'click', role:'button', name:'Go' }]
  const answer = tabCards.card(emptyView, spec({ class:'approval', action:'browser.act',
    target:{ kind:'tab', id:'tab_1', revision:3 },
    input:{ machine:'m-1', tab:'tab_1', revision:3, address, goal:'Find the plan', steps } }))
  assert.equal(answer.ok, true, answer.code)
  const { card, shown } = answer
  assert.equal(card.machine, 'm-1')
  assert.equal(shown.machine, 'm-1')
  assert.deepEqual(card.addresses, [address])
  assert.equal(card.text, 'Find the plan')
  assert.deepEqual(card.fields, [{ name:'revision', value:'3' }, { name:'steps', value:identity.canonical(steps) }])
})

test('the machine of a device action and of a launch is what it was', () => {
  const device = made(emptyView, { class:'approval', action:'devices.run.timer', target:machineTarget,
    input:{ machine:'m-1', seconds:300 } })
  assert.equal(device.card.machine, 'm-1')
  const task = made(emptyView, { class:'start', action:'tasks.run', target:machineTarget, launch:{ ...launch, machine:'m-2' },
    input:{ machine:'m-1', provider:'codex', goal:'Run it' } })
  assert.equal(task.card.machine, 'm-2')
  const asked = made(emptyView, { class:'start', action:'luma.ask', target:nothing, input:{ text:'hello', machine:'m-1' } })
  assert.equal(asked.card.machine, null)
})

test('a machine that cannot be displayed refuses the card of a launch, a device action and a tab task', () => {
  const bad = 'm-\u202e1'
  const tabCards = createCards({ registry:createRegistry([...toolRows, browserAct]), limits:contract.limits })
  const codes = [
    cards.card(emptyView, spec({ class:'start', action:'tasks.run', target:machineTarget, launch:{ ...launch, machine:bad },
      input:{ machine:'m-1', provider:'codex', goal:'Run it' } })),
    cards.card(emptyView, spec({ class:'approval', action:'devices.run.timer', target:{ ...machineTarget, id:bad },
      input:{ machine:bad, seconds:300 } })),
    tabCards.card(emptyView, spec({ class:'approval', action:'browser.act', target:{ kind:'tab', id:'tab_1', revision:3 },
      input:{ machine:bad, tab:'tab_1', revision:3, address:'https://pages.example.test/', goal:'Find the plan',
        steps:[{ op:'click', role:'button', name:'Go' }] } }))
  ].map(answer => answer.code)
  assert.deepEqual(codes, Array(3).fill('text_not_displayable'))
})
