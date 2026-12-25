// A direct line to a Mac behind the main one (hub/assist.js): the set-up words go to it over the link only for the
// main computer's own verified viewer, and it takes them only for the person's own link. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {desktop} from '../support/desktop.js'

test('the main computer passes the offer on for its own viewer alone, and the other Mac for its own link alone', async () => {
  const world = desktop(Assistance)
  await world.connect()
  const {assist} = world
  const s = assist.session
  const forwarded = []
  // The made-up computer behind is no host of the relay: its age is not under test.
  assist.expire = () => {}
  s.remote = {live: true, ownerAccess: true, device: {accountId: 'owner', platform: 'macos'}}
  assist.relay.ownerViewer = () => true
  assist.relay.forward = async (_, command) => (forwarded.push(command), {ok: true, sdp: 'offer'})
  let own = false
  world.hub.directViewer = () => own
  const say = () => assist.handle('web-1', {op: 'direct', id: s.id})
  await assert.rejects(say(), {message: 'No direct line for this viewer.'})
  own = true
  assert.deepEqual(await say(), {sdp: 'offer'})
  assert.deepEqual(forwarded, [{op: 'direct'}])

  // The other side: a request that is not the person's own link gets nothing, whatever the main computer says.
  delete s.remote
  s.upstream = 'main'
  assist.link = {current: s}
  assist.direct.stream = () => ({})
  assist.direct.load = async () => assert.fail('Nothing is loaded for a link that is not the own one.')
  assert.deepEqual(await assist.receive(s, {op: 'direct'}), {ok: false})
})

test('unpairing the viewer at the main computer ends its share of the Mac behind at once', async () => {
  const world = desktop(Assistance)
  await world.connect()
  const {assist} = world
  assist.session.remote = {}
  assist.unpaired('web-2')
  assert.ok(assist.session)
  assist.unpaired('web-1')
  assert.equal(assist.session, null)
})
