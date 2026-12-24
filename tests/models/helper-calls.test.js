// Contract 6.7: a small model call outside a chat, over the real journal, limits, activity and routes, with a
// scripted model port and a catalogue in memory.
import assert from 'node:assert/strict'
import test from 'node:test'
import {helperAttach, helperCall} from '../../hub/helper-calls.js'
import {noteWriter, previewNote} from '../../hub/note-writing.js'
import {outline} from '../../hub/outline.js'
import {account, gateWorld, machine, other, route, workspace} from '../support/gate.js'
import {models as scripted} from '../support/models.js'
import {settle} from '../support/engine.js'

const MEMBER = 'member_1'
const api = route({id: 'route_api', provider: 'openai', connection: 'conn_api'})
const program = route({id: 'route_cli', provider: 'claude', type: 'cli', connection: 'conn_cli', model: 'undisclosed'})
const local = route({id: 'route_local', provider: 'ollama', type: 'local', connection: 'conn_local', model: 'small'})
const pin = found => ({machine: found.host, provider: found.provider, model: null, effort: null, mode: null})

async function world(routes = [api]) {
  const w = await gateWorld({connect: false})
  w.routes = routes
  w.models = scripted([], {clock: w.clock})
  w.host = {
    view: w.view,
    machine,
    epoch: () => w.epoch,
    inside: {account, workspace},
    parts: {routes: w.routing, limits: w.limits, activity: w.activity, journal: w.journal}
  }
  // Today's hub, as far as a plan asks it.
  w.hub = {
    thinking: false,
    withModel: fn => fn(),
    identity: self => ({id: self === 'mac' ? 'owner' : MEMBER}),
    device: () => ({platform: 'macos', capabilities: ['open_url'], apps: [], browsers: []}),
    devices: () => []
  }
  let count = 0
  w.attached = await helperAttach({
    models: w.models,
    catalogue: w.catalogue,
    clock: w.clock,
    newId: () => 'call_' + ++count
  })({host: w.host, made: {hub: w.hub}})
  w.ask = (purpose, more = {}) =>
    helperCall({host: w.host, account, purpose, input: {system: 'Synthetic rule.', user: 'Synthetic text.'}, ...more})
  w.usage = () =>
    w.view
      .activity()
      .filter(entry => entry.kind === 'usage')
      .map(entry => entry.row)
  return w
}

test('a preview, a plan, a written goal and a suggested theme each make one call and one usage row', async () => {
  const w = await world()
  for (const purpose of ['preview', 'goal', 'theme']) {
    w.models.script({text: 'Made.', usage: {input: 7, output: 3, source: 'provider'}})
    const made = await w.ask(purpose)
    assert.equal(made.ok, true)
    assert.equal(made.value, 'Made.')
    assert.equal(made.usage.input, 7)
  }
  // The plan goes the whole way from today's hub, with the instruction of its own file.
  w.models.script({text: JSON.stringify({commands: ['Open https://example.com']}), usage: {input: 5, output: 2}})
  const planned = await outline(w.hub, {brief: 'Open the example page', target: 'mac'}, 'mac')
  assert.deepEqual(planned.commands, ['Open https://example.com'])

  assert.equal(w.models.calls.length, 4)
  const rows = w.usage()
  assert.equal(rows.length, 4)
  assert.equal(new Set(rows.map(row => row.call)).size, 4)
  for (const [index, row] of rows.entries()) {
    assert.equal(row.requester.account, account)
    assert.equal(row.call, w.models.calls[index].call)
  }
  // No tool, and the caller's instruction alone in the instruction channel.
  for (const call of w.models.calls) {
    assert.deepEqual(call.tools, [])
    assert.equal(call.route.id, 'route_api')
    assert.equal(call.parts.filter(part => part.trusted).length, 1)
    assert.equal(call.parts.at(-1).trusted, false)
  }
})

test('local only never goes to a provider that is not local, and no call falls to another provider', async () => {
  const w = await world([api, local])
  w.models.script({text: 'Made.'})
  const made = await w.ask('preview', {
    input: {system: 'Synthetic rule.', user: 'Synthetic text.', local_only: true}
  })
  assert.equal(made.ok, true)
  assert.equal(w.models.calls[0].route.id, 'route_local')

  // With no local route there is no call at all.
  w.routes = [api]
  assert.deepEqual(await w.ask('preview', {input: {user: 'Synthetic text.', local_only: true}}), {
    ok: false,
    code: 'unsupported'
  })
  // The owner's choice for Notes is gone from the catalogue: the call is refused, and no other route takes it.
  await w.set('route.feature.notes.draft', pin(local))
  assert.deepEqual(await w.ask('preview'), {ok: false, code: 'unsupported'})
  // A connection that the owner has not agreed to is not used either.
  w.routes = [{...local, allowed: 'no'}, api]
  assert.deepEqual(await w.ask('preview'), {ok: false, code: 'unsupported'})
  assert.equal(w.models.calls.length, 1)
  assert.equal(w.usage().length, 1)
})

test("a stopped or refused call leaves the person's text as it was", async () => {
  const w = await world()
  w.models.script({answer: 'refused', code: 'limited'})
  assert.deepEqual(await w.ask('goal'), {ok: false, code: 'limited'})

  const stop = new AbortController()
  w.models.script({usage: {input: 9, output: 1}, hold: true})
  const asked = w.ask('preview', {signal: stop.signal})
  await settle()
  stop.abort()
  assert.deepEqual(await asked, {ok: false, code: 'stopped'})
  // Neither gives a text, and each was counted once, with what the provider had reported.
  const rows = w.usage()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].input, 'unknown')
  assert.equal(rows[1].input, 9)
})

test("a member's preview uses a connected model and never an installed program", async () => {
  const w = await world([program, {...api, id: 'route_far', host: other}, api])
  // The owner's own choice names the installed program.
  await w.set('route.feature.notes.draft', pin(program))
  w.models.script({text: 'Made.'}, {text: 'Made.'})
  assert.equal((await w.ask('preview', {account: MEMBER})).ok, true)
  assert.equal(w.models.calls[0].route.id, 'route_api')
  assert.equal(w.usage()[0].requester.account, MEMBER)
  assert.equal((await w.ask('preview')).ok, true)
  assert.equal(w.models.calls[1].route.id, 'route_cli')

  // With nothing but a program and a paired computer a member gets no call.
  w.routes = [program, {...api, id: 'route_far', host: other}]
  assert.deepEqual(await w.ask('preview', {account: MEMBER}), {ok: false, code: 'unsupported'})
  assert.equal(w.models.calls.length, 2)
})

test('a picture goes only to the route of the call, and only where that route takes pictures', async () => {
  const blind = {...api, takes: {images: false, audio: false}}
  const w = await world([blind, {...api, id: 'route_other', connection: 'conn_other'}])
  const input = {system: 'Synthetic rule.', user: 'Synthetic text.', image: 'data:image/jpeg;base64,AAAA'}
  assert.equal(w.hub.helperTakesPictures({self: 'mac', purpose: 'desktop'}), false)
  assert.deepEqual(await w.ask('desktop', {input}), {ok: false, code: 'unsupported'})
  assert.equal(w.models.calls.length, 0)

  w.routes = [api]
  w.models.script({text: 'Made.'})
  assert.equal((await w.ask('desktop', {input})).ok, true)
  assert.equal(w.models.calls[0].parts.at(-1).data, 'AAAA')
})

// The writing tools of a note, from the list that a person picks in to the call.
async function writing() {
  const outside = {...api, revision: 'a1'}
  const here = {...local, revision: 'l1'}
  const w = await world([outside, here])
  const sender = {platform: 'web'}
  Object.assign(w.hub, {clipOwner: () => sender, devices: () => [{id: 'mac', name: 'This computer'}]})
  await w.set('route.feature.notes.draft', pin(outside))
  const shown = noteWriter(w.hub, 'mac').machines[0].providers.find(choice => choice.id === here.id)
  w.send = () =>
    previewNote(
      w.hub,
      'mac',
      {provider: shown.id, revision: shown.revision, text: 'Synthetic note.', mode: 'brief', consent: true},
      {}
    )
  return {w, outside, here}
}

test('the local model that a person picked writes, although the saved choice for Notes is outside', async () => {
  const {w, here} = await writing()
  w.models.script({text: 'Made.'})
  assert.equal((await w.send()).text, 'Made.')
  assert.deepEqual(
    w.models.calls.map(call => call.route.id),
    [here.id]
  )
})

test('a picked route that changed or is gone is refused and nothing is sent', async () => {
  const {w, outside, here} = await writing()
  for (const routes of [[outside, {...here, revision: 'l2'}], [outside]]) {
    w.routes = routes
    await assert.rejects(async () => w.send(), {status: 409})
    // The port itself refuses it too: it never takes the saved choice in its place.
    const made = await w.ask('preview', {
      input: {user: 'Synthetic text.', route: {route: here.id, revision: here.revision}}
    })
    assert.equal(made.ok, false)
  }
  assert.equal(w.models.calls.length, 0)
})
