// Contract 4E: one function starts the whole coordinator over a folder, in the one safe order. The handle of the store
// is the lock, so a second one over the same folder ends in writer_held. Nothing that the started hub loads imports it.
import {AsyncLocalStorage} from 'node:async_hooks'
import {randomBytes} from 'node:crypto'
import {statSync} from 'node:fs'
import {join} from 'node:path'
import {createAuthority} from './engine-authority.js'
import {realClock} from './engine-clock.js'
import {endConnection, leftBehind, regrantAllowed, removeMachine} from './engine-continuity.js'
import {createOwnFull} from './engine-levels.js'
import {contractVersion, doors, limits, moves, refusal} from './engine-contract.js'
import {fencedLink, prove} from './engine-fence.js'
import {newId as identityId} from './engine-identity.js'
import {engineParts} from './engine-parts.js'
import {Halted} from './engine.js'
import {openRecord} from './engine-record.js'
import {openStore} from './engine-store.js'
import {openTombstones} from './engine-tombstones.js'
import {createUploads, wholeFile} from './workspace-uploads.js'
import {createWorkspace} from './workspace.js'

// The beat with a portal: each minute, and every 5 s where the start waits for the portal or the hosted door is on.
const beatMs = 60000,
  fastMs = 5000,
  holdMs = 5000,
  firstReadMs = 2000
const flushed = {flush: true, lane: 'owner'}
const offline = () => ({ok: false, code: 'coordinator_offline'})
// Thrown inside a transaction that found the host holding. Nothing is written, and it is asked again after the hold.
const held = Symbol('held')

// Whether a move may be prepared: nothing runs and nothing waits. A card of a finished run's draft stands in no run
// that waits, and an upload is no run at all.
export function readiness({view, control}) {
  const blocks = control
    .open(view)
    .map(({run, operation, handoff}) => ({what: handoff ? 'card' : 'run', run, operation, handoff}))
  return {ready: !blocks.length, blocks}
}

// An answer of the portal that is no yes stops the start with its code.
function yes(answer) {
  if (!answer.ok) throw new Error(answer.code)
  return answer
}

// A store with nothing in it is no sign of a lost one only while the record says that none was ever made.
function watched(store, made, seen) {
  return {
    ...store,
    open() {
      const found = store.open()
      seen.blank = !found.entries.length && Object.values(found.tables).every(table => !table.size)
      if (made && seen.blank) {
        store.close()
        throw new Error('store_missing')
      }
      return found
    }
  }
}

export async function startHost({
  dir,
  secrets,
  portal = null,
  program,
  account,
  workspace,
  ports,
  onStep,
  later = false
}) {
  const clock = ports.clock ?? realClock(),
    random = ports.random ?? randomBytes
  const step = name => onStep?.('start.' + name)
  // Contract 6.3: the fence is on wherever there is a portal. Without one the host works alone and shows no statement.
  const fence = Boolean(portal)

  // 1
  const record = await openRecord({dir, secrets, program})
  if (record.phase !== 'active') throw new Error('host_' + record.phase)
  const tombstones = openTombstones({file: join(dir, 'tombstones')})
  let journal = null,
    engine = null,
    stopBeat = null,
    linked = null
  const wasMade = record.made
  try {
    await step(1)

    // 2: a restart never raises the epoch. The same calls give the same answers after a crash.
    if (record.epoch === 0) {
      if (portal && !later) {
        const transfer = 'first_' + record.machine,
          destination = {machine: record.machine, key: record.hostKey}
        yes(await portal.open({workspace, transfer, kind: 'first', from: 0, destination}))
        const {epoch, statement} = yes(await portal.promote({workspace, transfer, from: 0, to: 1, destination}))
        await step('2.promoted')
        record.update({epoch, statement, workspace, account})
      } else {
        record.update({epoch: 1, workspace, account})
      }
    }
    await step(2)

    // What the host writes by itself stands under its own name.
    const head = () => ({
      epoch: record.epoch,
      workspace,
      account,
      run: null,
      step: null,
      operation: null,
      requester: {
        kind: 'coordinator',
        id: record.machine,
        account,
        machine: record.machine,
        grant: 'none',
        origin: 'none'
      }
    })
    const written = entries => entries.map(entry => ({...head(), ...entry}))

    // 3: a new store is never put in place of one that is gone or cannot be read.
    const file = join(dir, 'engine.db')
    // stat opens nothing: a store that another handle holds keeps its lock.
    if (record.made && !statSync(file, {throwIfNoEntry: false})?.size) throw new Error('store_missing')
    const store = openStore({file, key: record.secret('store'), id: record.storeId, machine: record.machine, program})
    const seen = {}
    journal = engineParts.journal({
      store: watched(store, record.made, seen),
      clock,
      moves,
      versions: [contractVersion, contractVersion - 1]
    })
    if (!record.made) {
      // So that the next start does not take the store of a host that nobody has used yet for a lost one.
      if (seen.blank)
        await journal.transact(() => ({entries: written([{type: 'setting', name: 'host.made', value: true}])}), flushed)
      record.update({made: true})
    }
    await step(3)

    // 4
    const newId = prefix => identityId(prefix, random)
    const shared = {journal, clock, workspace, account, keys: record.keys}
    const replicas = createWorkspace({...shared, newId, limits})
    const uploads = createUploads({...shared, folder: dir})

    // While the host holds, the lanes of everyone but the owner wait, so that work which was admitted before the
    // portal could be read sees what ended there before it starts anything.
    let hold = null
    // A call that passed a door carries its mark here, which its first written transaction resolves. drain waits for it.
    const mark = new AsyncLocalStorage(),
      unwritten = new Set()
    const through = journal
    const gated = {
      view: through.view,
      after: through.after,
      changed: through.changed,
      close: through.close,
      transact(fn, options = {}) {
        const wrote = mark.getStore()
        const ask = () =>
          hold
            ? hold.done.then(ask)
            : through
                .transact(view => {
                  if (hold) throw held
                  return fn(view)
                }, options)
                .catch(error => (error === held ? ask() : Promise.reject(error)))
        const done = options.lane === 'owner' ? through.transact(fn, options) : ask()
        return wrote
          ? done.then(value => {
              wrote()
              return value
            })
          : done
      }
    }

    const authority = createAuthority({portal, record, tombstones, workspace, clock})
    // Whether the portal's record names this host. With later it is asked after the doors are open, and until then
    // the host shows no statement and proves nothing.
    let joined = !later || !portal
    // A link that is made here gets what only the host has. Its secrets are made once, one asker at a time.
    let port = ports.link
    if (typeof port === 'function') {
      const secrets = new Map()
      const secret = name => {
        if (!secrets.has(name))
          secrets.set(
            name,
            (async () => {
              if ((await record.load(name)) === null) await record.keep(name, randomBytes(32))
              return record.secret(name)
            })().finally(() => secrets.delete(name))
          )
        return secrets.get(name)
      }
      const may = operation => (engine ? engine.may(operation) : {ok: false, state: 'blocked', code: 'not_found'})
      port = linked = await port({
        machine: record.machine,
        dir,
        program,
        secret,
        epoch: record.epoch,
        made: wasMade,
        may
      })
    }
    const link = fencedLink({
      link: port,
      epoch: () => record.epoch,
      statement: () => (joined ? record.statement : null),
      privateKey: record.secret('host'),
      fence
    })
    const products = replicas.recorded(ports.products)
    const own = {
      store,
      clock,
      random,
      newId,
      secret: record.secret('operation'),
      machineId: record.machine,
      link,
      models: ports.models,
      products,
      web: ports.web,
      catalogue: ports.catalogue,
      command: ports.command,
      presence: ports.presence,
      authority
    }

    const made = engineParts,
      parts = {journal: gated}
    const registry = (parts.registry = made.registry(ports.registryRows ?? [...made.toolRows, ...made.todayRows]))
    parts.bridge = made.bridge({random, clock})
    const access = (parts.access = made.access({
      clock,
      random,
      registry,
      authority,
      bridge: parts.bridge,
      machineId: record.machine
    }))
    const isolation = (parts.isolation = made.isolation({access, coordinator: record.machine}))
    const work = (parts.operations = made.operations({clock, secret: own.secret, limits}))
    parts.limits = made.limits({clock, limits, newId})
    parts.activity = made.activity({clock, secret: own.secret})
    const cards = (parts.cards = made.cards({registry, limits}))
    const routes = (parts.routes = made.routes({clock}))
    // The full mode that a run of the owner's own takes where they chose none (hub/engine-levels.js).
    const ownFull = (parts.ownFull = createOwnFull({
      catalogue: ports.catalogue,
      proven: ports.ownDevice,
      oldLinks: ports.oldLinks
    }))
    parts.context = made.context({
      isolation,
      access,
      registry,
      products,
      clock,
      machineId: record.machine,
      guide: ports.systemGuide,
      index: ports.index,
      owns: ports.owns,
      facts: ports.facts
    })
    const handoffs = (parts.handoffs = made.handoffs({
      clock,
      access,
      operations: work,
      cards,
      presence: ports.presence,
      newId,
      limits
    }))
    parts.gate = made.gate({
      ownFull,
      access,
      isolation,
      registry,
      operations: work,
      limits: parts.limits,
      activity: parts.activity,
      cards,
      routes,
      catalogue: ports.catalogue,
      products,
      authority,
      clock,
      machineId: record.machine
    })
    parts.turns = made.turns({
      ownFull,
      context: parts.context,
      routes,
      limits: parts.limits,
      models: ports.models,
      catalogue: ports.catalogue,
      registry,
      newId,
      clock
    })
    parts.machine = made.machine({
      coordinator: record.machine,
      access,
      isolation,
      products,
      handoffs,
      cards,
      routes,
      bridge: parts.bridge,
      link,
      catalogue: ports.catalogue,
      clock,
      newId,
      limits,
      files: (id, signal) => wholeFile(uploads, id, signal)
    })
    parts.scheduler = made.scheduler()
    parts.control = made.control({clock, operations: work, handoffs, limits})
    parts.reconcile = made.reconcile({link, models: ports.models, products, clock, newId})
    engine = made.engine({ports: own, parts})
    parts.contract = made.contract({engine, parts, ports: own})
    parts.stamp = made.stamp({parts})
    parts.toolCall = made.toolCall({contract: parts.contract, parts})
    await step(4)

    // 5: offline is no error. With later the start gives the portal 2 s and goes on, and the read that is still
    // under way ends before the first beat.
    let running = Promise.resolve()
    let read = authority.refresh()
    if (later && portal) {
      const first = read.catch(error => ({ok: false, code: error.message}))
      const waited = new AbortController()
      running = first.then(() => {})
      read = Promise.race([first, clock.sleep(firstReadMs, waited.signal).then(() => ({ok: false}))])
      read.then(() => waited.abort())
    }
    read = await read
    if (read.code === 'coordinator_offline') throw new Error('host_retired')
    let failed = !read.ok
    await step(5)

    // 6: the portal's rows and the tombstones first, where the journal does not have them yet, then what is still to
    // be left behind, all before any door opens. The engine writes what ended, so that its cards and runs end with it:
    // for that it takes the coordinator in the form of a requester.
    const requester = {
      kind: 'coordinator',
      id: record.machine,
      account: {id: account, standing: 'owner'},
      workspace,
      machine: record.machine,
      grant: 'none',
      origin: 'none'
    }
    const applying = first => engine.applying({requester, first})
    const apply = async () => {
      if (access.applying(journal.view).entries.length) await applying()
    }
    await apply()
    const left = {journal, access, tombstones, keys: record.keys, fence}
    if (record.program !== program) await leftBehind({...left, head: head(), as: 'upgrade', epoch: record.epoch})
    const {transfer} = record
    if (transfer?.side === 'destination')
      await leftBehind({
        ...left,
        head: head(),
        as: transfer.kind,
        from: transfer.machine,
        backupAt: transfer.backupAt,
        epoch: record.epoch,
        line: transfer.kind === 'restore' ? transfer.id : null
      })
    record.update({program, transfer: null})
    // A host that has not joined yet clears nothing at the portal: the record may be another host's.
    if (joined) await authority.confirm(journal.view)
    if (record.phase === 'retired') throw new Error('host_retired')
    await step(6)

    // 7: a refused start would lock the owner out, so a fault here is only told.
    let fault = null
    try {
      await engine.recover()
    } catch (error) {
      fault = error.message
    }
    await step(7)

    // 8, and what goes on while the host runs
    let drained = false,
      retired = false,
      closing = null,
      away = false
    let queued = 0,
      next = null,
      unwritable = null,
      wanted = null,
      told = null,
      telling = Promise.resolve()
    const shut = () => drained || retired || closing !== null

    const release = () => hold?.release()
    function holding() {
      if (hold) return
      const stop = new AbortController()
      let end
      const mine = {
        done: new Promise(resolve => {
          end = resolve
        }),
        release() {
          hold = null
          stop.abort()
          end()
        }
      }
      hold = mine
      clock.sleep(holdMs, stop.signal).then(() => {
        if (hold === mine) mine.release()
      })
    }
    // Another host was promoted in this one's place. The record says retired already.
    function retire() {
      if (retired) return
      retired = true
      fault = 'host_retired'
      stopBeat?.()
      engine.close()
      // So that workspace and uploads of this host take no edit and no piece any more.
      unwritable = journal.close()
      release()
    }
    // The portal's record, asked whether it names this host. Without a record this host makes it, at its own epoch.
    async function joinRecord() {
      if (!portal || joined) return {ok: true}
      if (retired || closing) return offline()
      const replaced = () => {
        record.update({phase: 'retired'})
        retire()
        return offline()
      }
      const destination = {machine: record.machine, key: record.hostKey}
      // A call that the portal does not answer is tried at the next beat.
      const unreached = {ok: false, code: 'portal_offline'}
      const ask = call => call.catch(() => unreached)
      const there = await ask(portal.read({workspace}))
      if (there.ok === false && there.code !== 'record_missing') return there
      if (there.ok === false || there.epoch === 0) {
        const transfer = 'first_' + record.machine
        const opened = await ask(portal.open({workspace, transfer, kind: 'first', from: 0, destination}))
        if (!opened.ok) return opened
        const promoted = await ask(portal.promote({workspace, transfer, from: 0, to: record.epoch, destination}))
        if (promoted.code === 'epoch_moved') return replaced()
        if (!promoted.ok) return promoted
        await step('join.promoted')
        record.update({statement: promoted.statement})
      } else if (
        there.epoch !== record.epoch ||
        there.host?.machine !== record.machine ||
        there.host.key !== record.hostKey
      )
        // Another host is the coordinator.
        return replaced()
      // Its statement is taken, as after a crash between the promotion and the write.
      else record.update({statement: there.statement})
      joined = true
      told = null
      return {ok: true}
    }
    // The live handles and the hosted route, sent where they differ from what the portal was told last.
    function tell() {
      telling = telling.then(async () => {
        if (!portal || !joined || !wanted || wanted === told || retired || closing) return
        const {live, route} = (told = wanted)
        let answer = null
        try {
          answer = await portal.tell({workspace, epoch: record.epoch, live, route})
        } catch {}
        // A failure is sent again at the next beat.
        if (!answer?.ok && told === wanted) told = null
        if (answer?.code === 'epoch_moved') {
          record.update({phase: 'retired'})
          retire()
        }
      })
      return telling
    }
    async function sync() {
      try {
        if (!joined) {
          const here = await joinRecord()
          if (!here.ok) {
            failed = true
            return
          }
        }
        const read = await authority.refresh()
        if (!read.ok) {
          if (read.code === 'coordinator_offline') retire()
          else failed = true
          return
        }
        // The record is gone: the own rows stay, and the next beat joins again.
        if (read.missing) {
          joined = false
          return
        }
        // The first good read after a failed one holds as online(true) does.
        if (failed) holding()
        failed = false
        await apply()
        await authority.confirm(journal.view)
        if (record.phase === 'retired') return retire()
        await tell()
      } catch (error) {
        // The engine that close or a retirement shut while this beat was under way writes no more.
        if (error instanceof Halted && (closing || retired)) return
        // Tried again at the next beat. Only the code is told.
        failed = true
        fault ??= error.message
      }
    }
    // One at a time. One that has not begun serves everyone who asks meanwhile, and a hold ends with the last.
    function beat() {
      if (next) return next
      queued++
      const mine = (running = running
        .then(() => {
          next = null
          return sync()
        })
        .then(() => {
          if (!--queued) release()
        }))
      next = mine
      return mine
    }
    const tick = () => (away || queued || retired ? running : beat())
    let period = 0
    const arm = ms => {
      if (ms === period) return
      period = ms
      stopBeat?.()
      stopBeat = clock.every(ms, tick)
    }
    if (portal) arm(later ? beatMs : fastMs)

    const entry = name => async call => {
      if (shut()) return refusal('coordinator_offline')
      // A call over an agent's door and every answer to a card wait for the portal's word.
      if (hold && (doors.includes(call.channel?.via) || name === 'answer')) {
        await hold.done
        if (shut()) return refusal('coordinator_offline')
      }
      // Nothing is awaited between the last look at the doors and the call. One that only reads writes no run, and
      // may wait on a card for long.
      if (name === 'inspect' || name === 'describe') return parts.contract[name](call)
      let wrote
      const written = new Promise(resolve => {
        wrote = resolve
      })
      unwritten.add(written)
      written.then(() => unwritten.delete(written))
      return mark.run(wrote, () => parts.contract[name](call)).finally(wrote)
    }
    const contract = Object.freeze(Object.fromEntries(Object.keys(parts.contract).map(name => [name, entry(name)])))
    const tools = made.toolCall({contract, parts})
    const toolCall = async call => {
      if (shut()) return refusal('coordinator_offline')
      if (hold && doors.includes(call.channel?.via)) {
        await hold.done
        if (shut()) return refusal('coordinator_offline')
      }
      return tools(call)
    }
    const ending = () => ({journal, access, tombstones, portal, workspace, head: head(), applying, clock})

    // A piece is laid on disk before the journal is asked, so the closed journal alone would still let one be written.
    const pieces = {...uploads, piece: async (...args) => (retired ? offline() : uploads.piece(...args))}

    const host = {
      contract,
      toolCall,
      stamp: channel => (shut() ? offline() : parts.stamp(channel)),
      parts,
      consented: given => (shut() ? Promise.resolve() : engine.consented(given)),
      view: journal.view,
      workspace: replicas,
      uploads: pieces,
      machine: record.machine,
      epoch: () => record.epoch,
      get fault() {
        return fault
      },
      prove: ({nonce, to}) =>
        fence && joined && record.statement
          ? {proof: prove({nonce, to}, {privateKey: record.secret('host')}), statement: record.statement}
          : null,
      online(here) {
        if (closing || retired) return
        away = !here
        if (!here || !portal) return
        holding()
        return beat()
      },
      join: joinRecord,
      // A refresh now, and one more where one runs.
      async wake() {
        if (portal && !away && !retired && !closing) await beat()
      },
      contact: () => (portal ? (record.portalRead ?? 0) : null),
      tell(live, route = null) {
        const same = JSON.stringify([wanted?.live, wanted?.route]) === JSON.stringify([live, route])
        if (!same) wanted = {live, route}
        // While the hosted door is on, an end at the portal counts within 5 s.
        if (portal && later && !retired && !closing) arm(route === null ? beatMs : fastMs)
        return tell()
      },
      async change(request) {
        return shut() ? offline() : engine.change(request)
      },
      async end(connection) {
        if (shut()) return offline()
        const answer = await endConnection({...ending(), id: connection})
        return answer.ok ? {ok: true, connection: journal.view.connection(connection)} : answer
      },
      async remove(machine) {
        if (shut()) return offline()
        const answer = await removeMachine({...ending(), machine})
        // Its replica ends with it. A machine that had none answers not_found, and nothing is to be done.
        await replicas.remove(machine)
        return answer
      },
      async regrant({id, record: grant, confirmed}) {
        if (shut()) return offline()
        const allowed = regrantAllowed({view: journal.view, authority})
        if (!allowed.ok) return allowed
        return journal.transact(view => {
          const answer = access.change(view, {op: 'regrant', id, record: grant, by: null, reason: null, confirmed})
          return answer.ok
            ? {entries: written(answer.entries), value: {ok: true}}
            : {value: {ok: false, code: answer.code}}
        }, flushed)
      },
      async drain() {
        drained = true
        await Promise.all(unwritten)
        const found = readiness({view: journal.view, control: parts.control, uploads})
        if (found.ready) return {ready: true}
        drained = false
        return found
      },
      resume() {
        drained = false
      },
      close() {
        closing ??= (async () => {
          stopBeat?.()
          engine.close()
          release()
          // A beat that is under way writes the record: it ends before another host may start over this folder.
          await running
          await new Promise(setImmediate)
          // A second close of a journal does not wait for the append in hand: the first one does.
          await (unwritable ?? journal.close())
          await linked?.close()
          tombstones.close()
        })()
        return closing
      },
      inside: {dir, secrets, store, record, tombstones, portal, account, workspace, program}
    }
    await step(8)
    // The portal is asked for the first time after the doors are open, and nobody waits for it.
    if (portal && later) beat()
    return host
  } catch (error) {
    stopBeat?.()
    engine?.close()
    await journal?.close()
    await linked?.close()
    tombstones.close()
    throw error
  }
}
