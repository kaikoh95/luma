// Which model a call may use (Contract E, choose; Contract D, routes.changed). The routes are synthetic.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRoutes} from '../../hub/engine-routes.js'
import {claude} from '../../hub/program-claude.js'

const route = (id, x) => ({
  id,
  provider: 'synthetic',
  host: 'm-1',
  model: 'model-' + id,
  effort: null,
  type: 'api',
  holds: ['reasoning-only', 'machine-run'],
  allowed: 'yes',
  ready: 'yes',
  available: 'yes',
  takes: {images: true, audio: true},
  context: 100000,
  price: {input: 1, output: 1},
  revision: 'r1',
  ...x
})
const ask = (catalogue, x) => ({
  purpose: 'reasoning-only',
  rights: {providers: 'all'},
  dataClass: 'usual',
  size: {bytes: 100, images: 0, audio: 0},
  budget: {money: null},
  catalogue,
  ...x
})
const {choose, changed} = createRoutes()
const refused = reason => ({ok: false, code: 'unsupported', reason})
const pin = (id, x) => ({route: id, revision: 'r1', effort: null, mode: null, ...x})
const taken = answer => [answer.ok, answer.route?.id]

test('A route that does not serve the purpose is refused for purpose', () => {
  const only = [route('a', {holds: ['machine-run']})]
  assert.deepEqual(choose(ask(only)), refused('purpose'))
})

test('A route that is not allowed or not ready is refused for policy', () => {
  for (const x of [{allowed: 'no'}, {allowed: 'unknown'}, {ready: 'no'}, {available: 'no'}])
    assert.deepEqual(choose(ask([route('a', x)])), refused('policy'))
})

test('A machine route that is not ready passes the choice, since the launch judges that', () => {
  const list = [route('a', {ready: 'no', available: 'no'})]
  assert.deepEqual(taken(choose(ask(list, {purpose: 'machine-run'}))), [true, 'a'])
})

test('A machine provider outside the grant is refused for rights', () => {
  const rights = {providers: new Set(['m-1/other'])}
  assert.deepEqual(choose(ask([route('a')], {purpose: 'machine-run', rights})), refused('rights'))
})

test('A cloud route is refused for data class when the question is local only', () => {
  assert.deepEqual(choose(ask([route('a')], {dataClass: 'local-only'})), refused('data-class'))
})

test('A route that takes no images is refused for modality when one is sent', () => {
  const list = [route('a', {takes: {images: false, audio: true}})]
  assert.deepEqual(choose(ask(list, {size: {bytes: 100, images: 1, audio: 0}})), refused('modality'))
})

test('A route whose context is too small or unknown is refused for context', () => {
  const size = {bytes: 4001, images: 0, audio: 0}
  assert.deepEqual(choose(ask([route('a', {context: 1000})], {size})), refused('context'))
  assert.deepEqual(choose(ask([route('a', {context: 'unknown'})])), refused('context'))
})

test('A route without a known price is refused for budget under a money limit', () => {
  const budget = {money: {currency: 'USD', amount: 1000}}
  for (const price of ['unpriced', 'unknown', null])
    assert.deepEqual(choose(ask([route('a', {price})], {budget})), refused('budget'))
})

test('When no route is left the refusal names the filter that took the last one', () => {
  const list = [route('a', {holds: []}), route('b', {context: 1})]
  assert.deepEqual(choose(ask(list)), refused('context'))
})

test('Without a choice the first route that passes every filter is taken', () => {
  const list = [route('a', {allowed: 'no'}), route('b'), route('c')]
  const answer = choose(ask(list))
  assert.deepEqual([...taken(answer), answer.why], [true, 'b', 'first'])
})

test('The choice of a step goes before chat, feature, role and machine choices, in that order', () => {
  const list = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => route(id))
  const pins = {explicit: pin('f'), saved: pin('e'), feature: pin('d'), role: pin('c'), machineOverride: pin('b')}
  const why = x => {
    const answer = choose(ask(list, x))
    return [answer.why, answer.route.id]
  }
  assert.deepEqual(why(pins), ['explicit', 'f'])
  assert.deepEqual(why({...pins, explicit: null}), ['saved', 'e'])
  assert.deepEqual(why({...pins, explicit: null, saved: null}), ['feature', 'd'])
  assert.deepEqual(why({...pins, explicit: null, saved: null, feature: null}), ['role', 'c'])
  assert.deepEqual(why({...pins, explicit: null, saved: null, feature: null, role: null}), ['machineOverride', 'b'])
})

test('The effort of a choice goes with the route that it chose', () => {
  const list = [route('a'), route('b')]
  const saved = pin('b', {effort: 'high'})
  const chosen = choose(ask(list, {saved})).route
  assert.deepEqual([chosen.id, chosen.effort], ['b', 'high'])
  const stepped = choose(ask(list, {explicit: pin('a'), saved})).route
  assert.deepEqual([stepped.id, stepped.effort], ['a', null])
})

test('A chosen route that is gone is refused and no other one is taken', () => {
  const list = [route('a'), route('b')]
  assert.deepEqual(choose(ask(list, {explicit: pin('gone'), saved: pin('a')})), refused(null))
})

test('A named model never matches a route whose model is undisclosed', () => {
  const list = [route('a', {model: 'undisclosed'})]
  const named = model => ({machine: 'm-1', provider: 'synthetic', model, effort: null, mode: null})
  assert.deepEqual(choose(ask(list, {explicit: named('undisclosed')})), refused(null))
  assert.deepEqual(choose(ask(list, {explicit: named('model-a')})), refused(null))
  assert.deepEqual(taken(choose(ask(list, {explicit: named(null)}))), [true, 'a'])
})

test('A route pinned with another revision is refused with stale_revision by the choice', () => {
  const list = [route('a', {revision: 'r2'}), route('b')]
  assert.deepEqual(choose(ask(list, {explicit: pin('a')})), {ok: false, code: 'stale_revision', reason: null})
})

test('A route in use is compared with its own record and never with a new default', () => {
  const list = [route('new', {revision: 'r9'}), route('used')]
  assert.deepEqual(changed(list, {id: 'used', revision: 'r1'}), {same: true, route: list[1]})
  assert.deepEqual(changed(list, {id: 'used', revision: 'r0'}), {same: false, route: list[1]})
  assert.deepEqual(changed(list, {id: 'gone', revision: 'r9'}), {same: false, route: null})
})

test('A model that no list names reaches the program', () => {
  const list = [route('a', {type: 'cli', model: 'undisclosed', connection: 'conn_a'})]
  const explicit = {machine: 'm-1', provider: 'synthetic', model: 'model-nobody-lists', effort: 'max', mode: null}
  const {ok, route: chosen} = choose(ask(list, {purpose: 'machine-run', explicit}))
  assert.deepEqual([ok, chosen.model, chosen.effort], [true, 'model-nobody-lists', 'max'])
  // What a card holds, the ID and the revision alone, still finds it.
  assert.equal(changed(list, {id: chosen.id, revision: chosen.revision}).same, true)
  const launch = {model: chosen.model, mode: 'default', goal: 'Do it', inputs: []}
  const {args} = claude.open({launch, help: ''})
  assert.equal(args[args.indexOf('--model') + 1], 'model-nobody-lists')
})
