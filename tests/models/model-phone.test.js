// A phone's own AI as a route of the model port. The phone is a function in memory.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {levels} from '../../hub/engine-levels.js'
import {createRoutes} from '../../hub/engine-routes.js'
import {createPhone} from '../../hub/model-phone.js'
import {createModels} from '../../hub/model-port.js'
import {createCatalogue} from '../../hub/provider-catalogue.js'
import {todayOf} from '../../hub/provider-ports.js'
import {clock} from '../support/clock.js'

const phone = over => ({
  id: 'phone-1',
  name: 'Pixel',
  platform: 'android',
  accountId: 'owner',
  shared: false,
  online: true,
  capabilities: ['ask_ai'],
  mobileAI: {gemini: true},
  ...over
})

function catalogueOf(devices) {
  const today = todayOf(() => ({hub: {devices: () => devices}, own: 'own-1'}))
  const catalogue = createCatalogue({clock: clock({at: 0}), scan: async () => ({}), today})
  catalogue.attach({
    own: 'own-1',
    account: 'account',
    name: 'Mac',
    view: {setting: () => undefined},
    append: async () => {},
    connections: []
  })
  return catalogue
}

test('the phone gets the literal newest text and no other route is called', async () => {
  const sent = []
  const act = async request => (sent.push(request), {state: 'done', say: 'Paris.'})
  const other = {ask: () => assert.fail('another adapter was asked')}
  const models = createModels({
    adapters: {paired: other, phone: createPhone({act, clock: clock({at: 0})})},
    own: () => 'own-1',
    clock: clock({at: 0}),
    failed: () => {}
  })
  const spec = {
    call: 'call_1',
    purpose: 'reasoning-only',
    route: {id: 'route_1', host: 'phone-1', provider: 'phone'},
    parts: [
      {name: 'wrapper', text: 'kept here', trusted: true},
      {name: 'history', text: 'earlier', trusted: false},
      {name: 'other', text: 'then what, tomorrow?', trusted: false}
    ]
  }
  const events = await Array.fromAsync(models.call(spec))
  assert.deepEqual(sent, [{action: 'ask_ai', machine: 'phone-1', text: 'then what, tomorrow?'}])
  assert.equal(events.at(-1).text, 'Paris.')
})

test("the phone's route is taken by a chat that names it and by nothing else", () => {
  const routes = catalogueOf([phone()]).routes(null)
  const pin = {machine: 'phone-1', provider: 'phone', model: null, effort: null, mode: null}
  const settings = {
    'route.chat.chat_1': pin,
    'route.automation.auto_1': pin,
    'route.feature.luma.ask': pin,
    'route.role.reasoning-only': pin
  }
  const choose = (chat, automation) =>
    createRoutes().choose({
      purpose: 'reasoning-only',
      ...levels({setting: name => settings[name]}, {action: 'luma.ask', chat, automation, purpose: 'reasoning-only'}),
      rights: {providers: 'all'},
      dataClass: 'usual',
      size: {bytes: 10, images: 0, audio: 0},
      budget: {money: null},
      catalogue: routes
    })
  assert.equal(choose('chat_1', null).route?.host, 'phone-1')
  assert.equal(choose('chat_2', null).ok, false)
  assert.equal(choose(null, null).ok, false)
  assert.equal(choose('chat_1', 'auto_1').ok, false)
})

test("only the owner's own phone with a ready model has a route", () => {
  const hosts = catalogueOf([
    phone(),
    phone({id: 'member', accountId: 'someone'}),
    phone({id: 'shared', shared: true}),
    phone({id: 'no-model', mobileAI: {gemini: false}})
  ])
    .routes(null)
    .map(route => route.host)
  assert.deepEqual(hosts, ['phone-1'])
})
