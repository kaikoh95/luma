// Contract 6.3: the one place that puts the engine together. engineOf hands the host every kind, door, adapter, port
// and attach of the products, in one fixed order, with the workspace and the account of the first start.
// No ts-check: hub/engine-parts.js and hub/universe-learning.js, which this file imports, hold model instructions.
import {devicesKind} from './products-devices.js'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {releaseTag} from '../web/release.js'
import {automationsAttach, createAutomationDoors} from './automations-door.js'
import {automationsToday} from './automations-today.js'
import {attachAll, chatParts} from './chat-parts.js'
import {clipsAttach, clipsOf} from './clip-store.js'
import {clipDoors, clipsToday} from './clips-today.js'
import {createBackups, openBackup} from './backup-doors.js'
import {classes} from './cutover.js'
import {createDiagramIndex, diagramDoors} from './diagram-index.js'
import {realClock} from './engine-clock.js'
import {fromConnection} from './engine-contract.js'
import {engineParts} from './engine-parts.js'
import {createProducts} from './engine-products.js'
import {helperAttach, helperCall} from './helper-calls.js'
import {hostSecrets} from './host-secrets.js'
import {abortMove, createMoveDoors, finishMove} from './engine-transfer.js'
import {machinePorts} from './machine-ports.js'
import {findFile} from './program-places.js'
import {speechDoors} from './note-transcripts.js'
import {createNotesDoors} from './notes-door.js'
import {notesToday} from './notes-today.js'
import {createPortal} from './portal-port.js'
import {assertNotMoving, householdOf, incomingFolder, keepHere, matchDevice} from './portable.js'
import {automationsKind} from './products-automations.js'
import {diagramKind, noteDiagram} from './products-diagrams.js'
import {notesKind} from './products-notes.js'
import {commandStep} from './products-today.js'
import {universesKind} from './products-universes.js'
import {createIndex} from './universe-index.js'
import {systemFile} from './universe-walk.js'
import {credentialIn} from './universe.js'
import {providerPorts} from './provider-ports.js'
import {drawnStart} from './schedule-forms.js'
import {createStorageCatalogue, storageDoors} from './storage-catalogue.js'
import {createUniverseCarry} from './universe-carry.js'
import {keeperOf, knowledgeToday, universeDoors, universeRows, universesAttach} from './universe-doors.js'
import {learningAttach, lessonDoors} from './universe-learning.js'

// The order in which the products are attached. They are closed in the opposite one.
export const order = Object.freeze([
  'providers',
  'notes',
  'chats',
  'automations',
  'machines',
  'universes',
  'clips',
  'learning'
])

// One table of the doors of every product. A name that is there twice is a fault of this file.
function joined(tables) {
  const all = {}
  for (const table of tables)
    for (const [name, entry] of Object.entries(table)) {
      if (Object.hasOwn(all, name)) throw new Error('kind_taken')
      all[name] = entry
    }
  return Object.freeze(all)
}

// What came across at the first start (Contract 6.1, report.json). folder is the folder of before, or null on a new
// computer. The owner is answered, in the app and in the owner's own web workspace, and the place of the folder goes
// to the app alone. The file is read at each call and nothing of it is kept.
export function beforeDoors(folder) {
  return Object.freeze({
    'storage.before': Object.freeze({
      read: true,
      lane: () => null,
      long: false,
      through: null,
      run: async ({channel, requester, input}) => {
        if (fromConnection(requester) || requester.account?.standing !== 'owner')
          throw Object.assign(Error('not_found'), {code: 'not_found', status: 404})
        if (input === null || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)
          throw Object.assign(Error('invalid_input'), {code: 'invalid_input', status: 400})
        if (!folder) return null
        const {at, counts, left, waiting, bytes} = JSON.parse(await readFile(join(folder, 'report.json'), 'utf8'))
        return {at, counts, left, waiting, bytes, folder: channel?.via === 'app' ? folder : null}
      }
    })
  })
}

// The names of the doors of backup and move. They are made at the attach, over the host.
const late = Object.freeze({
  'backup.state': false,
  'backup.choose': true,
  'backup.now': false,
  'backup.check': false,
  'backup.key': true,
  'backup.off': true,
  'backup.open': false,
  'move.offer': false,
  'move.prepare': false,
  'move.accept': false,
  'move.retire': false,
  'move.waiting': false,
  'move.match': false
})
function lateDoors(made) {
  return Object.fromEntries(
    Object.entries(late).map(([name, setting]) => [
      name,
      Object.freeze({
        read: !setting,
        long: !setting,
        through: setting ? 'setting' : null,
        lane: () => (setting ? 'backup' : null),
        run: async call => {
          const doors = made()
          if (!doors) throw Object.assign(Error('coordinator_offline'), {code: 'coordinator_offline', status: 503})
          return doors[name].run(call)
        }
      })
    ])
  )
}

// The devices that a move or a backup brought by name (Contract 6.6, HOUSEHOLD). A device gets its rights back only
// by the owner's match, over today's hub, which saves it.
export function waitingDevices(hub) {
  const named = ({id, name, accountId}) => ({id, name, accountId})
  return {
    list: () => ({
      waiting: (hub.data.household?.devices ?? []).map(named),
      devices: hub.data.household?.devices?.length ? (hub.data.devices ?? []).map(named) : []
    }),
    match(asked) {
      if (!matchDevice(hub.data, asked)) return false
      hub.save()
      return true
    }
  }
}

// What the start page answers to 'Choose which computer stays' (Contract 6.6). answer is 'this' or 'other'. For the
// mark of an old move 'this' removes it and 'other' changes nothing. For a move of v1 'this' calls it off and 'other'
// retires this computer, once the record of the portal names the new one. accept says that the owner takes it that
// what stays locked cannot be read on the new computer. send is that of openSend of hub/cloud.js, or null.
export async function stays({dir, wrapKey = null, send, answer, accept = false}) {
  if (answer !== 'this' && answer !== 'other') return {ok: false, code: 'invalid_input'}
  try {
    assertNotMoving(dir)
  } catch (error) {
    if (error.message !== 'moved') throw error
    if (answer === 'this') keepHere(dir)
    return {ok: true}
  }
  const at = join(dir, 'engine')
  if (!existsSync(join(at, 'host.json'))) return {ok: false, code: 'not_found'}
  const given = {
    dir: at,
    secrets: hostSecrets({dir: at, wrapKey: /** @type {any} */ (wrapKey)}),
    portal: createPortal({send, clock: realClock()})
  }
  try {
    if (answer === 'this') return await abortMove(given)
    const said = await finishMove({...given, accepted: []})
    if (said.ok || !accept) return said
    return await finishMove({...given, accepted: said.locked})
  } catch (error) {
    return {ok: false, code: error.message}
  }
}

/**
 * hub is today's hub and dir its folder. start is what firstStart answered: the workspace and the account are its
 * own, and folder is the folder of before. ports are those of Contract 4E that the caller has, such as clock, random and presence. Beside them a test
 * hands in open, in place of what this machine has: fetcher, scan and programs for the providers, find and sources,
 * and what open of hub/machine-ports.js takes. wrapKey is the wrapping key of the host's secrets.
 *
 * @param {{hub: any, dir: string, start: {workspace: string, account: string, folder?: string|null}, ports?: any, made?: any,
 *   wrapKey?: any}} given
 */
export function engineOf({hub, dir, start, ports = {}, wrapKey = null}) {
  const {open = {}, ...own} = ports
  const clock = own.clock ?? realClock()
  // The host and the clip store, from the attach to its close.
  let at = null
  // The one index of what can go along, for the turns and for the searches.
  const index = createIndex()

  const offered = engineParts
    .registry([...engineParts.toolRows, ...engineParts.todayRows])
    .actions.filter(row => row.exposure.models !== 'none')
    .map(row => row.id)

  // The parts name each other: the providers ask the chats for a title, and the chats take the kinds of the others.
  let chats = null
  const providers = providerPorts({
    clock,
    fetcher: open.fetcher,
    scan: open.scan,
    programs: open.programs,
    findFile: open.findFile ?? findFile,
    names: {chat: id => chats.names.chat(id)},
    phone: (request, wait) => machines.act(request, wait)
  })
  // The providers are attached first and by themselves, so the machines get a base that attaches nothing.
  const machines = machinePorts({
    base: {...providers, attach: async () => null},
    dir,
    ...(open.find && {find: open.find}),
    open: {...open, clock}
  })
  chats = chatParts({
    clock,
    hub,
    kinds: [
      notesKind({clock, diagram: noteDiagram, index}),
      diagramKind({clock}),
      // Row 25: a schedule or a goal may start a drawn workflow that asks no person, pinned to its revision.
      automationsKind({clock, offered, drawn: drawnStart, index}),
      ...machines.kinds,
      universesKind({clock, index}),
      devicesKind({
        hub,
        clock,
        ended: run => !['running', 'waiting'].includes(at?.view.run(run)?.state)
      })
    ]
  })

  const storage = createStorageCatalogue({
    index: createDiagramIndex(),
    universes: [universeRows],
    clips: (view, account) => (at && clipsOf(at)?.all(view, account)) || [],
    places: () =>
      Object.fromEntries(
        machines.catalogue.list().flatMap(id => {
          const found = machines.catalogue.machine(id)
          return found ? [[id, {name: found.name, here: id === at?.machine, online: found.online === true}]] : []
        })
      )
  })

  // Contract 6.7: the small model calls outside a chat get the model port and the catalogue with the providers.
  const helpers = helperAttach({models: providers.models, catalogue: machines.catalogue, clock})
  const steps = {
    providers: async given => {
      const made = await providers.attach(given)
      const helper = await helpers(given)
      return {
        async close() {
          helper.close()
          await made.close()
        }
      }
    },
    // Its service and its queue are made at the first call that asks for them.
    notes: async () => null,
    chats: chats.attach,
    automations: given => automationsAttach({...given, clock, drawn: drawnStart}),
    machines: machines.attach,
    universes: given => universesAttach({...given, clock, sources: open.sources ?? null, forget: () => index.clear()}),
    clips: given => clipsAttach({...given, clock}),
    // Row 27, open with Kai: learning goes on only where it ran before. The stored choice is not changed.
    learning: learningAttach({models: providers.models, catalogue: machines.catalogue, clock, release: true})
  }
  const all = attachAll(order.map(name => steps[name]))
  // Contract 6.6: the backups of this host and the doors of a move. The HOUSEHOLD of a bundle is read from the hub.
  let kept = null
  function transfer({host, made}) {
    host.household = () => householdOf(made.hub.data)
    const carry = createUniverseCarry({dir, keychain: made.keychain})
    const backups = createBackups({host, clock, carry, keyIn: wrapKey ? 'keychain' : 'file'})
    const incoming = join(dir, incomingFolder)
    const moves = createMoveDoors({
      host,
      dir,
      incoming,
      secrets: folder => hostSecrets({dir: folder, wrapKey}),
      // Without a portal account there is no authority for a move.
      portal: () => (made.hub.data.cloud?.key ? host.inside.portal : null),
      backups,
      open: openBackup,
      devices: waitingDevices(made.hub),
      carry,
      clock
    })
    kept = {...backups.doors, ...moves}
    void backups.start().catch(() => {})
    return backups
  }
  async function attach(given) {
    at = given.host
    try {
      const made = await all(given)
      index.warm(given.host.view)
      const backups = transfer(given)
      return {
        async close() {
          try {
            await backups.close()
            await made.close()
          } finally {
            at = kept = null
          }
        }
      }
    } catch (error) {
      at = kept = null
      throw error
    }
  }

  return {
    classes: Object.fromEntries(classes.map(name => [name, 'v1'])),
    account: start.account,
    workspace: start.workspace,
    program: releaseTag.slice(1),
    secrets: hostSecrets({dir: join(dir, 'engine'), wrapKey}),
    ports: {
      ...own,
      clock,
      systemGuide: () => systemFile(dir, credentialIn),
      index,
      owns: id => machines.catalogue.machine(id)?.account === start.account,
      facts: () => ({
        computers: machines.catalogue.list().flatMap(id => {
          const found = machines.catalogue.machine(id)
          return found?.account === start.account ? [{id, name: found.name, online: found.online === true}] : []
        })
      }),
      // A turn waits for a pass of the keeper that runs, so that an entry saved a moment ago is found.
      universeReady: () => keeperOf(at)?.waiting(300),
      products: createProducts({kinds: chats.kinds}),
      models: providers.models,
      catalogue: machines.catalogue,
      // Contract 6.8: the command in words, with the small model call of this host and the planner's rules.
      command: commandStep({
        helper: call => helperCall({host: at, ...call}),
        allows: machines.catalogue.allows
      }),
      web: machines.web,
      link: machines.link,
      far: machines.far
    },
    // hub/server.js fills send, site and identity. The record of the portal goes over the same send, and the fence
    // is on wherever there is a portal.
    connector: true,
    portal: true,
    fence: true,
    far: true,
    // Those of the providers come through the machines.
    doors: joined([
      machines.doors,
      createNotesDoors({now: () => clock.now()}),
      speechDoors,
      diagramDoors({more: [universeRows]}),
      chats.doors,
      createAutomationDoors({clock, drawn: drawnStart}),
      universeDoors(),
      storageDoors({catalogue: storage}),
      beforeDoors(start.folder ?? null),
      clipDoors(),
      lessonDoors(),
      lateDoors(() => kept)
    ]),
    more: machines.more,
    today: Object.freeze({
      notes: notesToday,
      chat: chats.today.chat,
      workflows: given => automationsToday({...given, clock}),
      knowledge: knowledgeToday,
      clipboard: clipsToday
    }),
    attach
  }
}
