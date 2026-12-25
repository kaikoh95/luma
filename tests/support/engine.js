// The run owner over the real journal and the real parts that judge, with a scripted turn and a scripted machine in
// the place of a model and a provider. It stands on gateWorld of gate.js.
import {limits} from '../../hub/engine-contract.js'
import {createControl} from '../../hub/engine-control.js'
import {createReconcile} from '../../hub/engine-reconcile.js'
import {linearScheduler} from '../../hub/engine-workflow.js'
import {createEngine} from '../../hub/engine.js'
import {channel, gateWorld, machine as own, registry as shared} from './gate.js'
import {launch} from './journal-entries.js'

export const FLOW = 'auto_1'
export const human = (id, more = {}) => ({id, kind: 'human', title: 'Ask ' + id, instructions: 'Say yes', ...more})
export const tool = (id, more = {}) => ({
  id,
  kind: 'step',
  title: 'Work ' + id,
  instructions: 'Do the work',
  machine: 'mac',
  provider: 'synthetic',
  model: null,
  mode: null,
  ...more
})
// A straight definition: the nodes in their order, then the result.
export const flow = (...nodes) => ({
  id: FLOW,
  revision: 1,
  nodes: [...nodes, {id: 'end', kind: 'result', title: ''}],
  arrows: nodes.map((node, index) => ({from: node.id, to: nodes[index + 1]?.id ?? 'end'})),
  lines: [],
  layout: {}
})

// Lets what runs on by itself come to its next wait.
export const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise(done => setImmediate(done))
}

export const done = {state: 'done', code: null, reply: null, entries: [], changes: []}

// script(RUN) is what the model does in a turn. dispatched(RUN, LAUNCH) is how a provider run ends.
export async function engineWorld({
  registry = shared,
  script = async () => done,
  dispatched = () => new Promise(() => {}),
  // No machine answers unless a test says so.
  link = {
    send: async () => {
      throw new Error('no_reply')
    }
  },
  products = {},
  connect = false
} = {}) {
  const w = await gateWorld({registry, connect})
  Object.assign(w.products, products)
  w.closed = []
  w.web = {fetch: async () => ({ok: false, code: 'not_found'})}
  w.launches = []
  // Where alone what a provider run read may go, or null.
  w.narrows = null
  w.script = script
  // What the model port kept of a call: nothing, unless a test says so.
  w.models = {kept: async () => null}
  w.dispatched = dispatched
  w.machines = new Map()
  const known = w.catalogue.machine
  w.catalogue.machine = id => w.machines.get(id) ?? known(id)
  w.turns = {
    first: () => ({ok: true, entries: [], call: {}}),
    run: RUN => w.script(RUN)
  }
  w.machine = {
    prepare: (view, asked) => {
      const made = launch({
        operation: asked.launchId,
        run: asked.run,
        step: asked.step,
        machine: asked.choice.machine,
        provider: asked.choice.provider,
        requester: view.operation(asked.operation).requester,
        actor: view.operation(asked.operation).requester,
        workspace: view.operation(asked.operation).workspace,
        inputs: []
      })
      w.launches.push(made)
      const goal = {id: made.goal, author: w.owner.author, text: asked.goal, bytes: 1, sha: 's'}
      return {
        ok: true,
        entries: [
          {
            type: 'launch.intended',
            launch: made,
            attempt: asked.attempt,
            label: null,
            ...(w.narrows && {restrictedTo: w.narrows})
          }
        ],
        changes: [{table: 'texts', id: made.goal, value: goal}],
        launch: made
      }
    },
    dispatch: (RUN, made) => w.dispatched(RUN, made),
    follow: (RUN, made) => w.dispatched(RUN, made),
    stop: async () => {},
    inspect: () => ({ok: false, code: 'not_found'})
  }
  w.open = () => {
    w.engine = createEngine({
      ports: {
        clock: w.clock,
        newId: w.newId,
        secret: Buffer.alloc(32, 3),
        authority: w.authority,
        link,
        products: w.products,
        catalogue: w.catalogue,
        web: {fetch: (...args) => w.web.fetch(...args)},
        machineId: own
      },
      parts: {
        journal: w.journal,
        access: w.access,
        isolation: w.isolation,
        registry,
        operations: w.operations,
        limits: w.limits,
        activity: w.activity,
        gate: w.gate,
        handoffs: w.handoffs,
        cards: w.cards,
        // No Universe in this world: nothing goes along with a launch.
        context: {along: () => ({guidance: null, entries: [], restricted: [], missed: false})},
        turns: w.turns,
        routes: w.routing,
        machine: w.machine,
        bridge: {close: what => w.closed.push(what), find: () => ({})},
        scheduler: linearScheduler(),
        control: createControl({handoffs: w.handoffs, limits}),
        reconcile: createReconcile({
          link,
          models: {kept: call => w.models.kept(call)},
          products: w.products,
          clock: w.clock,
          newId: w.newId
        })
      }
    })
    return w.engine
  }
  w.open()
  // The host is ended and started again: the journal is what stays.
  w.restart = async () => {
    w.engine.close()
    w.open()
    await w.engine.recover()
    await settle()
  }

  w.save = async (definition, over) => {
    await w.put('automation', definition.id, {title: 'Flow', body: definition, ...over})
  }
  // An entry that would wait for a run that goes on is moved past its wait on the scripted clock.
  const entry = async (name, input, requester) => {
    const made = w.engine[name]({channel: channel('app'), requester: requester ?? w.owner, input})
    let ended = false
    made.catch(() => {}).finally(() => (ended = true))
    await settle()
    if (!ended) await w.clock.advance(limits.waitMs.usual)
    return made
  }
  let count = 0
  w.start = async (action, input) => {
    const made = await entry('start', {action, input, key: key(++count)})
    await settle()
    return made
  }
  w.ask = async (input = {}) => {
    const made = await entry('start', {action: 'luma.ask', input: {text: 'go'}, key: key(++count), ...input})
    await settle()
    return made
  }
  w.run = async (input = {}) => {
    const made = await entry('start', {
      action: 'automations.run',
      input: {automation: FLOW, revision: 1},
      key: key(++count),
      ...input
    })
    await settle()
    return made
  }
  w.continue = async operation => {
    const made = await entry('continue', {operation})
    await settle()
    return made
  }
  w.stop = async operation => {
    const made = await entry('stop', {operation})
    await settle()
    return made
  }
  w.withdraw = async operation => {
    const made = await entry('withdraw', {operation})
    await settle()
    return made
  }
  // A person's step takes an answer, every other card an approval.
  w.approve = async (handoff, more = {}) => {
    const decision = handoff.control === 'answer' ? {decision: 'answer', text: 'yes'} : {decision: 'approve'}
    const made = await entry('answer', {handoff: handoff.id, digest: handoff.digest, ...decision, ...more})
    await settle()
    return made
  }
  w.cardsOf = run => view(w).waiting({run})
  w.entries = (run, type) => w.journal.after(run, 0).filter(e => e.type === type)
  return w
}

const view = w => w.journal.view
const key = n => 'k'.repeat(20) + String(n).padStart(2, '0')

// The use of automations.run by the model of a turn.
export const useFlow = (RUN, n = 0, input = {automation: FLOW, revision: 1}) =>
  RUN.step({action: 'automations.run', input, callId: 'use_' + n, place: n})
