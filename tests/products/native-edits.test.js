// The phone and Windows apps know fewer fields than the rows of v1 hold. An edit of theirs goes through the adapters
// of today, over a real host in a temporary folder, and what they do not know stands afterwards. All data is made up.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {automationsToday} from '../../hub/automations-today.js'
import {clipsAttach, clipsOf} from '../../hub/clip-store.js'
import {clipsToday} from '../../hub/clips-today.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {notesToday} from '../../hub/notes-today.js'
import {handleOrganizer} from '../../hub/organizer.js'
import {drawing} from '../support/drawing-notes.js'
import {fakeHub} from '../support/notes-hub.js'
import {account, notesWorld, workspace} from '../support/notes-world.js'
import {tempFolder} from '../support/temp.js'

const far = '2099-01-01T08:00:00.000Z'
const phone = 'phone-1'

test('an edit from a phone or Windows app of a row with fields that the app does not know keeps those fields or is refused, and never drops them', async t => {
  const world = await notesWorld(t, {today: {notes: notesToday}})
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  hub.adapters = world.today
  const submit = (id, base, change, on) =>
    world.host.workspace.submitLocal({
      account,
      device: baseId,
      operation: world.newId('op_'),
      kind: 'note',
      id,
      base,
      change,
      on
    })

  // A note as the page of v1 makes it: a title, a pin, a drawing among its blocks, and a file.
  const picture = drawing('A box 40 40 132 64 "One"')
  await world.addNote('n-1', ['First words', picture, 'Last words'].join('\n\n'))
  await submit('n-1', 1, {op: 'edit', fields: {title: 'A trip', pinned: true}}, {title: null, pinned: null})
  await world.sendFile('n-1')
  const before = world.row('notes', 'n-1')
  assert.equal(before.title, 'A trip')
  assert.equal(before.body.files.length, 1)
  assert.equal(before.body.diagrams.length, 1)
  assert.equal(before.body.blocks.length, 3)

  // The app has the text alone, and sends the whole of it back with one line changed.
  const ask = data => handleOrganizer(hub, baseId, {kind: 'notes', ...data})
  const {note} = await ask({op: 'draft', id: 'n-1'})
  const text = note.text.replace('Last words', 'Other words')
  await ask({op: 'edit', id: 'n-1', version: note.version, text, checkpoint: true})

  const after = world.row('notes', 'n-1')
  assert.equal(after.body.text, text)
  assert.equal(after.title, 'A trip')
  assert.equal(after.body.pinned, true)
  assert.deepEqual(after.body.files, before.body.files)
  assert.deepEqual(after.body.diagrams, before.body.diagrams)
  // The blocks that the edit left alone are the same blocks.
  assert.deepEqual(after.body.blocks.slice(0, 2), before.body.blocks.slice(0, 2))
  for (const name of ['universe', 'restrictedTo', 'author', 'draftedBy', 'withheld'])
    assert.deepEqual(after[name], before[name], name)
})

test('a schedule keeps its pin, its budget and its references through an edit of today, and one that runs a workflow is never turned into words', async t => {
  const world = await notesWorld(t)
  const {host, clock} = world
  const way = automationsToday({host, clock})
  const hub = {data: {}}
  const requester = {
    kind: 'coordinator',
    id: host.machine,
    account,
    machine: host.machine,
    grant: 'none',
    origin: 'none',
    workspace,
    author: {kind: 'owner', id: account, label: 'none'}
  }
  let made = 0
  const keep = async (action, input) => {
    const command = {operation: 'op_test_' + ++made, requester, account, action, input, base: null, at: clock.now()}
    const answer = await host.workspace.keep({account, self: baseId, command})
    assert.equal(answer.ok, true, answer.code)
    return host.view.row(action === 'workflows.save' ? 'automations' : 'schedules', answer.id)
  }
  const timing = {cadence: 'daily', firstAt: far, timeZone: 'UTC', minutes: null}
  const today = id => way.rows(hub, 'schedules').find(row => row.id === id)
  const row = id => host.view.row('schedules', id)

  // Words, with what the app has no form for.
  const pin = {provider: 'made-up', model: 'm-1'},
    budget = {calls: 4, input: null, output: null},
    references = [{kind: 'note', id: 'n-1'}]
  const template = {action: 'luma.ask', input: {text: 'Water the plants', references, machine: baseId}, pin, budget}
  const asked = await keep('schedules.change', {op: 'create', name: 'Plants', timing, template})
  const was = today(asked.id)
  await way.put(hub, 'schedules', {...was, name: 'Garden', template: {...was.template, brief: 'Water the garden'}}, was)
  assert.equal(row(asked.id).title, 'Garden')
  assert.deepEqual(row(asked.id).body.template, {
    action: 'luma.ask',
    input: {text: 'Water the garden', references, machine: baseId},
    pin,
    budget
  })

  // A workflow: a new name is taken, and words in its place are refused.
  const workflow = await keep('workflows.save', {name: 'Report', prompt: 'Write the report'})
  const run = {
    action: 'automations.run',
    input: {automation: workflow.id, revision: workflow.revision, input: [{name: 'city', value: 'Oslo'}]}
  }
  const running = await keep('schedules.change', {op: 'create', name: 'Weekly', timing, template: run})
  const read = today(running.id)
  await way.put(hub, 'schedules', {...read, name: 'Monthly'}, read)
  assert.equal(row(running.id).title, 'Monthly')
  assert.deepEqual(row(running.id).body.template, running.body.template)
  assert.deepEqual(row(running.id).body.automation, running.body.automation)

  const renamed = row(running.id),
    again = today(running.id)
  await assert.rejects(
    way.put(hub, 'schedules', {...again, template: {...again.template, brief: 'Write it in words'}}, again),
    {status: 400, code: 'invalid_input'}
  )
  assert.deepEqual(row(running.id), renamed)
})

test('what an app does to the clipboard changes no clip but the one it names', async t => {
  const world = await notesWorld(t, {classes: {clipboard: 'v1'}, today: {clipboard: clipsToday}})
  const attached = await clipsAttach({host: world.host, clock: world.clock, newId: world.newId})
  t.after(() => attached.close())
  const way = /** @type {any} */ (world.today.clipboard)
  const hub = {
    ...fakeHub(tempFolder(t)),
    clipOwner: () => ({platform: 'ios', clipSync: true}),
    clipSenders: () => new Set([baseId, phone]),
    clipEcho: () => false
  }
  const add = text => clipsOf(world.host).add(account, {device: baseId, echo: () => false, kind: 'text', text})
  const {clip: kept} = await add('Kept')
  const {clip: other} = await add('Goes')
  const before = world.row('clips', kept.id)

  assert.deepEqual(await way.send(hub, phone, 'From the phone'), {ok: true})
  assert.deepEqual(await way.remove(hub, phone, other.id), {ok: true})
  assert.deepEqual(await way.retention(hub, phone, 30), {ok: true})

  assert.deepEqual(world.row('clips', kept.id), before)
  assert.equal(world.row('clips', other.id), null)
  assert.deepEqual(
    way
      .state(hub, phone)
      .clips.map(clip => clip.text)
      .sort(),
    ['From the phone', 'Kept']
  )
})
