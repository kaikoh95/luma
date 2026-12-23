import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCards } from '../hub/engine-cards.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import { registry } from '../hub/action-registry.js'
import { sameShape } from './simulator/doubles.js'

const cards = createCards({ registry, limits: contract.limits })

const connection = 'conn_a'
const owner = { kind:'coordinator', id:'m-0', account:{ id:'acct-1', standing:'owner' }, origin:'none' }
const agent = { kind:'connection', id:connection, account:{ id:'acct-1', standing:'owner' }, origin:{ connection, grant:2 } }
const emptyView = { connection:() => null, chat:() => null, row:() => null }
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
    ['addresses','ceiling','effort','files','mode','model','patch','provider','references','text'])
  for(const private_ of ['laptop-agent', connection, 'chat_1']) assert.equal(JSON.stringify(shown).includes(private_), false, private_)
  assert.deepEqual(made(emptyView, { input:change('Security review') }).shown, shown)
})

test('a link shows its label and its host, and an address stands whole', () => {
  assert.equal(cards.show('Read [the plan](https://docs.example.test/a/b?c=1) now').quote, 'Read the plan (docs.example.test) now')
  assert.equal(cards.show('![chart](https://img.example.test/x.png "t")').quote, 'chart (img.example.test)')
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

test('the real part has the shape of its stand-in (sameShape)', () => {
  assert.deepEqual(sameShape(cards, 'cards'), [])
})
