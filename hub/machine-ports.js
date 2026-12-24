// @ts-check
// Contract 5.19, PUT TOGETHER: the one place where the programs, the tab, Beam, the app, the device actions, the
// files of a chat and the reader of a page become ports of the engine on this machine. The caller of start() loads
// this file and hands its answer in: nothing that the started hub loads imports it.
import {spawn as nodeSpawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {referencePrompt} from '../web/workflows.js'
import {browserArgs, browserSupport} from './agent-browser.js'
import {connectWork} from './assist.js'
import {flowOf, flowsOf, removeFlow, saveFlow} from './beam-flows.js'
import {site} from './cloud.js'
import {baseId} from './coordinator.js'
import {Problem} from './core.js'
import {permittedLabel} from './desktop-task.js'
import {checkTarget} from './destinations.js'
import {createAppTask} from './engine-app.js'
import {createBeamTask} from './engine-beam.js'
import {createTabs, startChromium} from './engine-browser.js'
import {realClock} from './engine-clock.js'
import {limits} from './engine-contract.js'
import {createInput} from './engine-input.js'
import {createInstalled} from './installed.js'
import {createSurfaces} from './engine-surfaces.js'
import {createActions, machineKind} from './machine-actions.js'
import {createConnectorWork} from './machine-connectors.js'
import {machineDoors} from './machine-doors.js'
import {machineExecutor, machineLink, works} from './machine-link.js'
import {findProgram, probeProgram} from './model-program.js'
import {browserAddress, createPageReader} from './page-read.js'
import {plan, routeCommand, validate} from './planner.js'
import {filesKind} from './products-files.js'
import {todayKind} from './products-today.js'
import {claude} from './program-claude.js'
import {codex} from './program-codex.js'
import {gemini} from './program-gemini.js'
import {createPrograms} from './program-run.js'
import {eligible, matchesIntent} from './requests.js'
import {createSessions} from './run-session.js'

const PROGRAMS = ['codex', 'claude', 'gemini-cli']
const DEVICE = 'devices.run.'
// How often a job on another device is looked at: today's hub tells of no change of one.
const LOOK_MS = 250

/**
 * find of Contract 5.19 over the checks of hub/model-program.js. Nothing is kept from one call to the next.
 * @param {string} id
 */
async function findReal(id) {
  const entry = await findProgram(id)
  if (!entry) return null
  const {help} = await probeProgram(entry)
  return {file: entry.file, script: entry.script ?? null, help}
}

// The value of today's proposal, from the fields of a row devices.run.<type>.
function rawValue(type, input) {
  switch (type) {
    case 'timer':
      return String(input.seconds)
    case 'volume':
      return String(input.level)
    case 'launch':
      return input.app
    case 'window':
      return input.position
    case 'open_url':
      return input.address
    case 'browse':
      return JSON.stringify({browser: input.app, url: input.address})
    case 'shortcut':
      return input.name
    default:
      return input.text
  }
}

/**
 * The one step from an input to today's {action, value}: act does what it gives, and allows and saysExactly judge
 * it, so that what is compared is what is done. null where today's rules do not take it for this device.
 * @returns {{action: string, value: string, summary: string} | null}
 */
function proposed(type, input, device) {
  const checked = validate(type, rawValue(type, input ?? {}), device)
  return checked.action === type ? {action: type, value: checked.value, summary: checked.summary} : null
}

const trimmed = value => (typeof value === 'string' ? value.trim() : null)

// A reference of a kind that has no row (Contract 5.3).
const hit = (kind, workspace, id, name, at) => ({
  reference: {
    v: 1,
    kind,
    workspace,
    id,
    universe: null,
    revision: null,
    sub: null,
    label: Array.from(name).slice(0, 200).join('')
  },
  title: name,
  line: null,
  bytes: 0,
  newest: null,
  author: null,
  draftedBy: null,
  at,
  archived: false,
  published: false,
  universe: null,
  note: null
})

// things(requester, host) -> [{id, name, at}], those that this requester may name.
function named(kind, things) {
  const all = (requester, host, workspace) =>
    workspace === null || workspace === requester.workspace
      ? things(requester, host).map(({id, name, at}) => hit(kind, requester.workspace, id, name, at))
      : []
  const missing = {state: 'not_found', item: null, candidates: []}
  return {
    resolve(_view, requester, reference, host) {
      const known = all(requester, host, reference.workspace)
      const found =
        reference.id === null
          ? known.filter(one => one.title === reference.label)
          : known.filter(one => one.reference.id === reference.id)
      if (found.length === 1) return {state: 'ok', item: found[0], candidates: []}
      return found.length ? {state: 'ambiguous', item: null, candidates: found} : missing
    },
    search(_view, requester, {query, cursor}, host) {
      if (cursor) return {items: [], cursor: null}
      const wanted = (query ?? '').toLowerCase()
      return {
        items: all(requester, host, null).filter(one => one.title.toLowerCase().includes(wanted)),
        cursor: null
      }
    }
  }
}

/**
 * open is what a test hands in in place of what this machine has: browser() -> a browser for createTabs, beams and
 * helper in place of made.hub.beams and of the adapter of made.hub.assistance, act in place of today's own way, and
 * beside them clock, spawn, home, resolve, request, connect and serve, each the real one where it is left out.
 *
 * @param {{base: any, dir: string, classes?: any, find?: (id: string) => Promise<any>, open?: any}} options
 */
export function machinePorts({base, dir, find = findReal, open = {}}) {
  const clock = open.clock ?? realClock()
  const newId = prefix => prefix + randomUUID()
  const resolve = open.resolve ?? browserAddress
  const surfaces = createSurfaces({portal: site})
  const sessions = createSessions({clock, newId})

  // What attach was handed, and what link made. Both are null until then, and attach is null again after its close.
  /** @type {{host: any, made: any} | null} */
  let at = null
  /** @type {any} */
  let here = null
  const hub = () => at?.made.hub ?? null
  const own = () => at?.host.machine ?? null
  const todayId = machine => (machine === own() ? baseId : machine)

  // The parts of today's hub, read at each use: null before attach and while the part is not there.
  const beams = () => (at ? (open.beams ?? hub().beams ?? null) : null)
  const assistance = () => (at ? (hub().assistance ?? null) : null)
  const helper = () => (at ? (open.helper ?? assistance()?.adapter ?? null) : null)

  // ------------------------------------------------------------------ today's own way of a device action

  const refusedSay = say => ({state: 'refused', say})

  // The receipt of another device, waited for until the time of the command is over or the run is stopped. A job
  // that the device never took is cancelled, so that it cannot run later behind the person's back.
  async function receiptOf(today, job, {until, stopped}) {
    for (;;) {
      if (job.status === 'done' || job.status === 'failed') return {state: job.status, say: job.result}
      if (['declined', 'cancelled', 'expired'].includes(job.status)) return refusedSay(job.result)
      const left = until - clock.now()
      if (left <= 0 || stopped()) break
      await clock.sleep(Math.min(LOOK_MS, left))
    }
    if (job.status === 'pending')
      try {
        await today.resolve(baseId, job.id, {status: 'cancelled'})
        return refusedSay('The device did not answer.')
      } catch {
        // The device took the job in that moment: it may run.
      }
    throw new Error('no_answer')
  }

  /**
   * @param {any} request
   * @param {{until?: number, stopped?: () => boolean}} [wait] how long the receipt of another device is waited for
   */
  async function act({action, machine, operation, ...fields}, {until = clock.now(), stopped = () => false} = {}) {
    const today = hub()
    if (!today) return refusedSay('Luma is not ready on this machine.')
    /** @type {any} */
    let job = null
    let far = false
    try {
      const device = today.device(todayId(machine), baseId)
      const found = proposed(action, fields, device)
      if (!found)
        return refusedSay(
          action === 'browse'
            ? fields.app + ' cannot open this link on this machine, so nothing was opened.'
            : 'This action is not available on this machine.'
        )
      job = today.enqueue(baseId, device, found.summary, found).job
      far = device.id !== baseId
      job.operation = operation
      await today.runAuthorized(baseId, device, job)
    } catch (error) {
      // Nothing was begun: the request leaves the list again.
      if (job?.status === 'pending') today.resolve(baseId, job.id, {status: 'cancelled'}).catch(() => {})
      if (!job || job.status === 'pending' || job.status === 'cancelled')
        return refusedSay(error instanceof Problem ? error.message : 'This action could not be begun.')
      throw error
    }
    if (far) return receiptOf(today, job, {until, stopped})
    if (job.status === 'done' || job.status === 'failed') return {state: job.status, say: job.result}
    throw new Error('no_answer')
  }

  // ------------------------------------------------------------------ what the catalogue says of today's rules

  // The device of today, with its apps and browsers, or null.
  function deviceOf(machine) {
    const today = hub()
    if (!today || typeof machine !== 'string') return null
    return today.device(todayId(machine), baseId)
  }

  function allows({machine, action, input}) {
    try {
      const device = deviceOf(machine)
      if (!device || !String(action).startsWith(DEVICE)) return false
      const found = proposed(action.slice(DEVICE.length), input, device)
      return !!found && eligible(device, found, true) === true
    } catch {
      return false
    }
  }

  function saysExactly({machine, words, action, input, direct = false}) {
    try {
      const device = deviceOf(machine)
      if (!device || typeof words !== 'string' || referencePrompt(words)) return false
      const devices = hub().devices(baseId)
      const intent = routeCommand(words, devices, device.id)
      if (intent.error || intent.selected !== device.id) return false
      let found
      if (action === 'notes.draft.new') {
        const typed = plan(intent.message, device, devices)
        if (typed?.action !== 'note') return false
        const {value} = typed,
          title = trimmed(input?.title),
          content = input?.content === undefined ? undefined : trimmed(input.content)
        if (content !== undefined && content !== value) return false
        if (title === null || !title || (content === undefined ? title !== value : !value.startsWith(title)))
          return false
        found = {action: 'note', value}
      } else {
        if (!String(action).startsWith(DEVICE)) return false
        found = proposed(action.slice(DEVICE.length), input, device)
        if (!found) return false
      }
      return (
        matchesIntent(intent.message, found, device, devices) === true &&
        (direct === true ? eligible(device, found, true) : eligible(device, found)) === true
      )
    } catch {
      return false
    }
  }

  // ------------------------------------------------------------------ the machine of a turn's device action

  // What was offered already, by sender, chat and action: an offer comes once.
  const offered = new Set()

  /**
   * The saved destination of the one who asked, else one offer of a machine with room. Null where the step stands.
   * Else a refusal that names machines. may says whether the asker may use another machine for this action.
   * @param {{sender: {kind: string, id: string}, machine: string, action: string, input: object, chosen: boolean,
   *   chat: string, may: (machine: string) => boolean}} step
   */
  function elsewhere({sender, machine, action, input, chosen, chat, may}) {
    const today = hub()
    if (!today || typeof machine !== 'string' || !action.startsWith(DEVICE)) return null
    const type = action.slice(DEVICE.length)
    // The rules are kept under the sender: the app is the coordinator itself, a portal or a phone its own ID.
    const id = sender.kind === 'coordinator' && sender.id === own() ? baseId : sender.id
    const target = todayId(machine)
    const named = device => ({id: device.id === baseId ? own() : device.id, name: device.name ?? null})

    const rule = today.data?.destinations?.find(one => one.sender === id && one.action === type)
    if (rule) {
      try {
        checkTarget(today, id, target, type)
        return null
      } catch (error) {
        if (!(error instanceof Problem)) throw error
        const saved = today.devices(id).find(one => one.id === rule.target)
        const usable = saved?.online && saved.platform !== 'web' && saved.capabilities.includes(type)
        return {
          code:
            saved && !saved.online ? 'machine_offline' : usable && target !== rule.target ? 'ambiguous' : 'unsupported',
          say: usable && target !== rule.target ? 'savedMachine' : undefined,
          note: error.message,
          machines: [named(saved ?? {id: rule.target})]
        }
      }
    }

    const key = JSON.stringify([id, chat, type])
    if (chosen || !today.pool || offered.has(key)) return null
    try {
      today.pool.refresh()
      const device = today.device(target, id)
      const found = proposed(type, input, device)
      const next = found && today.pool.recommend(id, device, found)
      if (!next) return null
      const other = named(today.devices(id).find(one => one.id === next.id))
      if (!may(other.id)) return null
      offered.add(key)
      return {code: 'ambiguous', say: 'whichMachine', machines: [named(device), other]}
    } catch {
      // An offer is advice: without it the step goes on to the machine that was named.
      return null
    }
  }

  // ------------------------------------------------------------------ what this machine has told, and what is open

  function inventory(machine) {
    const today = hub()
    if (!today) return null
    const told = machine === own() ? today.catalog : today.data?.devices?.find(device => device.id === machine)?.catalog
    if (!told) return null
    return {
      apps: [...(told.apps ?? [])],
      shortcuts: [...(told.shortcuts ?? [])],
      seenAt: base.catalogue.machine(machine)?.seenAt ?? clock.now()
    }
  }

  function opened(machine, workspace) {
    if (!at || !here || machine !== own()) return null
    if (workspace !== at.host.inside.workspace) return {tabs: [], beams: [], flows: []}
    const {tabs, input} = here
    const mine = tabs.list().filter(({tab, live}) => {
      const held = tabs.held(tab)
      return (
        live &&
        held?.workspace === workspace &&
        isDeepStrictEqual(held.lease.target().control, held.actor) &&
        !input.hides(tab)
      )
    })
    const beam = beams()
    const attached = beam
      ? [...beam.tabs.values()].filter(
          tab => beam.links.has(tab.beam) && tab.controller === 'agent' && tab.private !== true
        )
      : []
    return {
      tabs: mine.map(({tab, revision}) => ({tab, revision, address: tabs.show(tab).address})),
      beams: attached.map(tab => ({
        tab: tab.key,
        beam: beam.profiles[tab.beam]?.name ?? tab.beam,
        address: tab.view?.url ?? null
      })),
      flows: (hub().beamFlows?.list() ?? []).map(({id, name, revision, url}) => ({
        workflow: id,
        name,
        revision,
        address: url
      }))
    }
  }

  // ------------------------------------------------------------------ the skills and the connectors

  // That of the providers, which looks. A base without one has not looked.
  const installed = base.installed ?? createInstalled({hub, fetcher: open.fetcher})
  const connectorWork = createConnectorWork({
    connectors: installed.connectors,
    list: installed.list,
    call: installed.call,
    machine: own,
    clock
  })

  // ------------------------------------------------------------------ the table of work

  // A part of today's hub that is made at the first use that finds it. Until then ready says unsupported.
  function lazy(actions, make) {
    let made = null
    const part = () => (made ||= make() || null)
    return {
      actions,
      ready(command) {
        const found = part()
        return found ? found.ready(command) : 'unsupported'
      },
      perform: (command, tools) => part().perform(command, tools)
    }
  }

  // ------------------------------------------------------------------ the link, made by the host in its step 4

  /** @param {any} given */
  async function link({machine, program, secret, epoch, made, may, other = null, carries}) {
    const tabs = createTabs({
      start:
        open.browser ??
        (async () => startChromium({executablePath: await browserSupport.executable(), args: browserArgs()})),
      surfaces,
      newId,
      device: machine,
      resolve,
      ...(open.connect && {connect: open.connect}),
      ...(open.serve && {serve: open.serve})
    })
    const input = createInput({tabs, surfaces, clock, sessions})
    const programs = createPrograms({
      machine,
      catalogue: base.catalogue,
      // A tool is started only as the yes named it.
      find: async id => (base.tools?.has(id) ? base.tools.program(id, base.catalogue.bound(machine, id)) : find(id)),
      // The tools' own object, so that one that is added later has its adapter.
      adapters: Object.assign(base.tools?.adapters ?? {}, {codex, claude, 'gemini-cli': gemini}),
      clock,
      home: open.home ?? homedir(),
      spawn: open.spawn ?? nodeSpawn,
      sessions: /** @type {any} */ (sessions),
      launcher: open.launcher ?? {
        node: process.execPath,
        script: fileURLToPath(new URL('./luma-mcp.js', import.meta.url)),
        data: dir
      }
    })
    const work = works({
      parts: [
        {actions: ['browser.act', 'browser.read'], ready: input.ready, perform: input.perform},
        lazy(['beam.act', 'beam.read', 'beam.replay', 'beam.manage'], () => {
          const found = beams()
          return found && createBeamTask({beams: found, surfaces, newChat: randomUUID, sessions, clock})
        }),
        lazy(['desktop.activate', 'desktop.inspect'], () => {
          const adapter = helper()
          return (
            adapter &&
            createAppTask({adapter, surfaces, sessions, allowed: label => permittedLabel(label) === true, clock})
          )
        }),
        createActions({act: open.act ?? act, clock}),
        connectorWork,
        lazy(['screens.control'], () => {
          const assist = assistance()
          return (
            assist &&
            connectWork({
              assist,
              sessions,
              account: () => at?.host.inside.account ?? null,
              sleep: ms => clock.sleep(ms)
            })
          )
        })
      ]
    })
    /** @type {Promise<void> | null} */
    let shut = null
    // The sessions, the programs, the tabs: in this order, once.
    const end = () =>
      (shut ??= (async () => {
        sessions.close()
        await programs.close()
        await tabs.close()
      })())
    here = {tabs, input, programs, end, work, secret, program}
    let executor
    try {
      executor = await machineExecutor({
        dir,
        machine,
        secret,
        program,
        made,
        view: () => at?.host.view ?? null,
        clock,
        limits,
        provider: programs,
        work,
        // The host tells the epoch that its record held at the start, which a restart never raises.
        epoch: () => at?.host.epoch() ?? epoch,
        may,
        carries
      })
    } catch (error) {
      await end()
      here = null
      throw error
    }
    const port = machineLink({machine, receive: executor.receive, carries, other})
    return {
      send: port.send,
      async close() {
        try {
          await end()
        } finally {
          await executor.close()
        }
      }
    }
  }

  // ------------------------------------------------------------------ the executor of a far coordinator

  /**
   * Contract 5.24, 6: the executor for the work that the coordinator of this machine's link sends, over far.db and
   * with the provider and the works of this computer. machine is the device of the link, may and epoch are those of
   * the far end, and open and closed are its two around each perform, so that the first input finds a word. lent holds
   * the capability of each run for as long as its program goes on.
   *
   * @param {{machine: string, may: (command: any) => any, epoch: () => number,
   *   open: (operation: string) => Promise<void>, closed: (operation: string) => void,
   *   lent?: {add(capability: string): () => void}}} given
   */
  async function far({machine, may, epoch, open: opened, closed, lent}) {
    if (!here) throw new Error('no_link')
    const {programs, work, secret, program} = here
    return machineExecutor({
      dir,
      machine,
      secret,
      program,
      // The file is new with this part, and this machine has no view of the coordinator's journal.
      made: false,
      view: () => null,
      clock,
      limits,
      provider: {
        ...programs,
        start(launch, given) {
          const end = given.capability ? lent?.add(given.capability) : null
          const run = programs.start(launch, given)
          if (end) run.over.then(end)
          return run
        }
      },
      work: {
        ready: work.ready,
        async perform(command, tools) {
          await opened(command.operation)
          try {
            return await work.perform(command, tools)
          } finally {
            closed(command.operation)
          }
        }
      },
      epoch,
      may: (_operation, command) => may(command),
      file: 'far.db'
    })
  }

  // ------------------------------------------------------------------ the doors, the kinds and the references

  // asks is told for a program of the own machine, before any start (Contract 5.10).
  const lists = base.doors['providers.list']
  // A yes changes no record of the catalogue, so the page's next read of the list is when a tool is first asked.
  let learnNow = () => {}
  const listing = Object.freeze({
    ...lists,
    async run(call) {
      learnNow()
      const answer = await lists.run(call)
      return {
        ...answer,
        machines: answer.machines.map(machine =>
          machine.id === answer.own
            ? {
                ...machine,
                providers: machine.providers.map(row =>
                  row.type === 'cli' ? {...row, asks: here?.programs.asks(row.provider) ?? null} : row
                )
              }
            : machine
        )
      }
    }
  })

  const more = {
    machine: named('machine', (requester, host) =>
      requester.account?.standing === 'owner'
        ? base.catalogue.list().flatMap(id => {
            const found = base.catalogue.machine(id)
            return found?.account === host.inside.account ? [{id, name: found.name, at: found.seenAt}] : []
          })
        : []
    ),
    // The profiles of Beam belong to the owner of this hub.
    beam: named('beam', (requester, host) => {
      const found = beams()
      return found && requester.account?.standing === 'owner' && requester.account.id === host.inside.account
        ? Object.entries(found.profiles).map(([id, profile]) => ({id, name: profile.name ?? id, at: null}))
        : []
    })
  }

  // ------------------------------------------------------------------ attach: the host, and what today's hub made

  // The recordings of Beam as rows of the store (Contract 5.20): a save has one place.
  function flows(host) {
    const refused = code =>
      Object.assign(new Problem(code === 'invalid_input' ? 400 : 409, 'This recording could not be saved.'), {code})
    async function write(change) {
      const done = await host.parts.journal.transact(
        view => {
          const found = change(view)
          return found.ok ? {entries: [], changes: found.changes, value: found} : {value: found}
        },
        {flush: true, lane: 'owner'}
      )
      if (done?.ok !== true) throw refused(done?.code ?? 'coordinator_offline')
      return done.value
    }
    return {
      list: () => flowsOf(host.view),
      get: id => flowOf(host.view, id),
      save: row => write(view => saveFlow(view, {...row, account: host.inside.account})),
      remove: (id, revision) => write(view => removeFlow(view, {id, revision}))
    }
  }

  /** @param {any} given */
  async function attach(given) {
    const first = await base.attach(given)
    const {host, made} = given
    at = {host, made}
    made.hub.beamFlows = flows(host)

    // What each consented program says of asking: now, and when the catalogue tells of a change. One look at a time
    // for a program, and nothing but the probe is started.
    const looking = new Map()
    const learn = (ids = [...PROGRAMS, ...(base.tools?.ids() ?? [])]) => {
      const programs = here?.programs
      if (!programs) return
      for (const id of ids)
        if (!looking.has(id) && programs.consented(id))
          looking.set(
            id,
            Promise.resolve(
              base.tools?.has(id)
                ? base.tools.introduce(id, base.catalogue.bound(host.machine, id))
                : programs.learn(id)
            )
              .catch(() => {})
              .finally(() => looking.delete(id))
          )
    }
    const unheard = base.catalogue.on(() => learn())
    // A tool is asked once for one yes. The three programs are looked at on a change of the catalogue alone.
    learnNow = () => learn(base.tools?.ids() ?? [])
    learn()

    return {
      async close() {
        unheard()
        learnNow = () => {}
        await Promise.all(looking.values())
        made.hub.beamFlows = null
        try {
          await here?.end()
        } finally {
          at = null
          await first?.close()
        }
      }
    }
  }

  return Object.freeze({
    link,
    // How a job reaches a device. A phone's own AI as a model of a chat is asked through it.
    act: open.act ?? act,
    web: createPageReader({clock, surfaces, resolve, ...(open.request && {request: open.request})}),
    catalogue: {...base.catalogue, allows, saysExactly, elsewhere},
    kinds: [
      filesKind({clock}),
      machineKind({clock, inventory, open: opened}),
      todayKind({clock, installed: installed.detected})
    ],
    doors: {...base.doors, 'providers.list': listing, ...machineDoors({sessions, tabs: () => here?.tabs ?? null})},
    more,
    attach,
    far
  })
}
