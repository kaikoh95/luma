// A real host with notes, diagrams and automations in a temporary folder, a stand-in of today's hub, the scripted
// models and two scripted machines beside the coordinator (desk with claude, laptop with codex), the doors of the
// three products and the keeper on the world's clock.
//
//   await graphWorld(t, {dir, at, lines, drawn, attach, hub})
//     dir and at open a host again over the folder of an earlier one that was closed, at a later time.
//     lines: model script (models.js). drawn: whether drawn workflows are on. attach: false for no keeper, or a
//     function in place of the world's own, which gets clock and drawn beside host, made and channelOf. hub: the stand-in of today's hub, whose adapters a test sets.
//   world.inApp(entry, input) / world.inPortal(entry, input)   the door: what the entry gave
//   world.owner            {channel, requester}: the app, with the proof of a press
//   world.start(action, input, more) / world.call(entry, input) / world.answer(card, decision, more)   the contract
//   world.keep(action, input, base)   a change of a row of the three kinds, as the owner
//   world.workflow(steps, name) / world.schedule(fields) / world.activate(id) / world.goal(fields)   -> the ID
//   world.advance(ms)      time passes, and what it woke runs to its next wait. world.done(promise) moves the clock
//                          until the promise settles
//   world.machines         the fleet (machines.js), .models, .hub, .host, .view, .clock, .marks(id), .row(table, id)
import assert from 'node:assert/strict'
import {Temporal} from '@js-temporal/polyfill'
import {automationsAttach, createAutomationDoors} from '../../hub/automations-door.js'
import {openEngine} from '../../hub/cutover.js'
import {diagramDoors} from '../../hub/diagram-index.js'
import {engineParts} from '../../hub/engine-parts.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {notesDoors} from '../../hub/notes-door.js'
import {automationsKind} from '../../hub/products-automations.js'
import {diagramKind, noteDiagram} from '../../hub/products-diagrams.js'
import {notesKind} from '../../hub/products-notes.js'
import {drawnFrom} from '../../hub/workflow-definition.js'
import {clock as scripted, random} from './clock.js'
import {machines as fleet} from './machines.js'
import {models as modelPort} from './models.js'
import {fakeHub} from './notes-hub.js'
import {tempFolder} from './temp.js'
import {ids, machineList} from './world.js'

export {ids}
export const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222',
  pairing = 'pair_1'
export const hour = 3_600_000
export const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})

/** @param {import('node:test').TestContext} t */
export async function graphWorld(
  t,
  {
    dir = tempFolder(t),
    at = 1_796_083_200_000,
    lines = [],
    drawn = null,
    attach = true,
    hub = fakeHub(dir),
    kinds = () => []
  } = {}
) {
  const clock = scripted({at})
  const registry = engineParts.registry([...engineParts.toolRows, ...engineParts.todayRows])
  const offered = registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)
  const products = createProducts({
    kinds: [
      notesKind({clock, diagram: noteDiagram}),
      diagramKind({clock}),
      automationsKind({clock, offered, drawn}),
      ...kinds(clock)
    ]
  })
  const models = modelPort(lines, {clock})
  // The machines are made when the host knows its own ID, and the catalogue asks them from then on.
  let machines = null,
    host = null
  const bridgeCall = (channel, call) => {
    const from = host.stamp(channel)
    if (!from.ok) return Promise.resolve({ok: false, code: from.code})
    return host.toolCall({channel, requester: from.requester, signal: new AbortController().signal, ...call})
  }
  const link = async ({machine, epoch, may}) => {
    machines = fleet(machineList(machine, account), {clock, epoch, may, bridgeCall})
    return {...machines.link, close() {}}
  }
  const catalogue = Object.fromEntries(
    ['list', 'routes', 'machine', 'consented', 'installed', 'refresh'].map(name => [
      name,
      (...args) => machines.catalogue[name](...args)
    ])
  )
  // A test's own attach gets the clock of the world beside what the door hands over.
  const own =
    attach === true
      ? given => automationsAttach({...given, drawn, clock})
      : attach
        ? given => attach({...given, clock, drawn})
        : undefined
  const opened = await openEngine({
    dir,
    made: {dir, hub},
    engine: {
      classes: {notes: 'v1', diagrams: 'v1', workflows: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {
        products,
        clock,
        random: random('graph-world'),
        link,
        models,
        web: {},
        catalogue,
        presence: {check: channel => ({ok: !!channel.proof, proofClass: channel.proof ?? 'none'})}
      },
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors: {...notesDoors, ...diagramDoors(), ...createAutomationDoors({clock, drawn})},
      attach: own
    }
  })
  let closed = null
  const close = () => (closed ??= opened.close())
  t.after(close)
  host = /** @type {any} */ (opened.host)
  const {door} = opened
  if (!host) return {dir, clock, hub, opened, door, host, close}

  const ask =
    surface =>
    async (entry, input = {}) => {
      const peer = surface === 'portal' ? {id: pairing} : null
      const answer = await door.handle({surface, peer, body: {entry, input}})
      return answer.value ?? answer.result
    }
  const channel = {
    via: 'app',
    account: {id: account, standing: 'owner'},
    constellation: opened.constellation,
    workspace,
    machine: host.machine,
    deviceClass: 'hub',
    label: null,
    handle: null,
    capability: null,
    peer: null,
    insideRun: null,
    proof: 'os-prompt'
  }
  const owner = {
    channel,
    get requester() {
      const answer = host.stamp(channel)
      if (!answer.ok) throw new Error('world: stamp ' + answer.code)
      return answer.requester
    }
  }

  const settle = async () => {
    for (let i = 0; i < 40; i++) await clock.advance(0)
  }
  const advance = async ms => {
    await clock.advance(ms)
    await settle()
  }
  // Time stands while work can go on by itself. Only a call that waits on the clock moves it.
  async function done(promise, {ms = 120000} = {}) {
    let there = false
    const end = () => {
      there = true
    }
    promise.then(end, end)
    for (let passed = 0; ; passed += 100) {
      for (let i = 0; i < 40 && !there; i++) await clock.advance(0)
      if (there) return promise
      if (passed >= ms) throw new Error('world: no reply in ' + ms + ' ms of the clock')
      await clock.advance(100)
    }
  }
  const call = (entry, input) =>
    done(
      host.contract[entry]({
        channel: owner.channel,
        requester: owner.requester,
        input,
        signal: new AbortController().signal
      })
    )
  let made = 0
  const start = (action, input = {}, more = {}) =>
    call('start', {action, input, key: '4e700000-0000-4000-8000-' + String(++made).padStart(12, '0'), ...more})
  function answer(card, decision = 'approve', {choice = null, text = null, shown = []} = {}) {
    const id = typeof card === 'string' ? card : card.waiting?.handoff
    const handoff = host.view.handoff(id)
    if (!handoff) throw new Error('world: no card ' + id)
    return call('answer', {handoff: id, digest: handoff.digest, decision, choice, text, shown})
  }

  async function keep(action, input, base = null) {
    const command = {
      operation: 'op_world_' + String(++made).padStart(8, '0'),
      requester: owner.requester,
      account,
      action,
      input,
      base,
      at: clock.now(),
      offered
    }
    const kept = await host.workspace.keep({account, self: 'mac', command})
    assert.equal(kept.ok, true, kept.code)
    return kept
  }
  const row = (table, id) => host.view.row(table, id)
  // A saved workflow of one column. steps: [{title, instructions, machine, provider}], as automations.draft takes them.
  const workflow = async (steps, name = 'Workflow') =>
    (await keep('workflows.save', {name, drawn: JSON.stringify(drawnFrom(steps))})).id
  const activate = id => keep('workflows.activate', {schedule: id, on: true}, row('schedules', id).revision)
  // An active schedule that asks Luma, whose first slot is `first` after now.
  async function schedule({first = hour, cadence = 'interval', minutes = 60, on = true, ...more} = {}) {
    const timing = {cadence, firstAt: iso(clock.now() + first), timeZone: 'UTC', minutes}
    const template = {action: 'luma.ask', input: {text: 'Water the plants', references: [], machine: host.machine}}
    const {id} = await keep('schedules.change', {op: 'create', name: 'Plants', timing, template, ...more})
    if (on) await activate(id)
    return id
  }
  const goal = async (fields = {}) =>
    (await keep('goals.change', {op: 'create', brief: 'Tidy the notes', ...fields})).id
  const marks = id => {
    const text = host.view.text('timing_' + id)
    return text ? JSON.parse(text.text) : null
  }

  return {
    dir,
    clock,
    hub,
    opened,
    door,
    host,
    close,
    products,
    registry,
    offered,
    models,
    get machines() {
      return machines
    },
    get view() {
      return host.view
    },
    inApp: ask('app'),
    inPortal: ask('portal'),
    owner,
    settle,
    advance,
    done,
    call,
    start,
    answer,
    keep,
    row,
    workflow,
    activate,
    schedule,
    goal,
    marks
  }
}
