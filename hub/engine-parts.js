// The one product file that names every real part of the engine (Contract O). It puts nothing together: whoever
// starts an engine calls these with its own ports. Nothing that hub/server.js loads imports it.
import {openJournal} from './engine-journal.js'
import {createRegistry, toolRows} from './action-registry.js'
import {todayRows} from './action-rows-today.js'
import {createOperations} from './engine-operations.js'
import {createAccess} from './connections.js'
import {createIsolation} from './engine-isolation.js'
import {createLimits} from './engine-limits.js'
import {createActivity} from './engine-activity.js'
import {createGate} from './engine-gate.js'
import {createCards} from './engine-cards.js'
import {createHandoffs} from './engine-handoffs.js'
import {createContext} from './engine-context.js'
import {createRoutes} from './engine-routes.js'
import {createTurns} from './engine-turns.js'
import {createMachine} from './engine-machine.js'
import {createBridge} from './engine-bridge.js'
import {linearScheduler} from './engine-workflow.js'
import {createControl} from './engine-control.js'
import {createReconcile} from './engine-reconcile.js'
import {createEngine} from './engine.js'
import {createContract, createStamp, createToolCall} from './connector.js'
import {createExecutor} from './engine-executor.js'
import {createTab} from './engine-tab.js'
import {serve, connect, pair} from './connector-channel.js'
import {run} from './luma-mcp.js'
import {createCodec} from './connector-mcp.js'
import {createSurfaces} from './engine-surfaces.js'
import {createTabs} from './engine-browser.js'
import {createInput} from './engine-input.js'
import {createPresence, createPressDoor} from './engine-press.js'
import {createBeamTask} from './engine-beam.js'
import {createAppTask} from './engine-app.js'
import {createProducts} from './engine-products.js'

export const engineParts = Object.freeze({
  journal: openJournal,
  registry: createRegistry,
  toolRows,
  todayRows,
  operations: createOperations,
  access: createAccess,
  isolation: createIsolation,
  limits: createLimits,
  activity: createActivity,
  gate: createGate,
  cards: createCards,
  handoffs: createHandoffs,
  context: createContext,
  routes: createRoutes,
  turns: createTurns,
  machine: createMachine,
  bridge: createBridge,
  scheduler: linearScheduler,
  control: createControl,
  reconcile: createReconcile,
  engine: createEngine,
  contract: createContract,
  stamp: createStamp,
  toolCall: createToolCall,
  executor: createExecutor,
  tab: createTab,
  channel: Object.freeze({serve, connect, pair}),
  launcher: run,
  codec: createCodec,
  surfaces: createSurfaces,
  tabs: createTabs,
  input: createInput,
  press: Object.freeze({createPresence, createPressDoor}),
  beam: createBeamTask,
  appTask: createAppTask,
  products: createProducts
})
