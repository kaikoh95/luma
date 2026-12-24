// A run handle over the real journal of a world, for one driver alone (turns, machine, control, reconcile). The
// engine drives nothing of this run.
//
//   await createRun(world, {action = 'tasks.run', input, by = world.owner, kind, chat, deadline, contract})
//     writes run.opened, operation.reserved and step 0. kind is 'turn' for luma.ask, else 'command'.
//   run.id, run.operation, run.chat, run.requester
//   run.handle      the RUN that a driver takes: {id, requester, signal, view, record, event, step, text}
//   run.write(entries, changes = [])   appends as this run. Head fields that an entry lacks are filled, so the makers of
//     journal-entries.js, which bring a head of their own, need it replaced: {...maker(), ...run.head}
//   run.events      [{type, value}] that the driver told
//   run.steps       what the driver asked of handle.step. run.onStep = async use => RESULT replaces the done result.
//   run.records     the entries of each record() call, in order
//   await run.halt('stopped' | 'blocked' | 'unavailable' | 'closed' | 'held', code)
//     record() is refused from then on as after a stop, a pause ('blocked'), a new epoch ('unavailable'), a close or a
//     hold on the connection ('held', code such as 'paused'). Stop and pause are also written. All but a pause end the
//     signal. A record with claim is still taken, except after a close.
//   await run.lift()   continue after a pause or hold
//   await run.prepare({goal, machine, provider, ...})   parts.machine.prepare, journalled; returns the LAUNCH
import {contractVersion, result} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {Halted} from '../../hub/engine.js'
import {admission, reserved, runOpened, stepOpened, textRow} from './journal-entries.js'

const refOf = ({kind, id, account, machine, grant, origin}) => ({kind, id, account: account.id, machine, grant, origin})

export async function createRun(world, options = {}) {
  const {action = 'tasks.run', by = world.owner, deadline = null, contract = contractVersion} = options
  const {ids, newId} = world
  const requester = by.requester,
    ref = refOf(requester),
    row = world.parts.registry.action(action)
  const input =
    options.input ??
    (action === 'luma.ask' ? {text: 'hello'} : {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'})
  const kind = options.kind ?? (action === 'luma.ask' ? 'turn' : 'command')
  const id = newId('run_'),
    operation = newId('op_'),
    chat = options.chat ?? newId('chat_'),
    inputId = newId('text_')
  const journal = world.parts.journal
  const head = () => ({
    epoch: world.authority.epoch(),
    workspace: ids.workspace,
    account: ids.account,
    requester: ref,
    run: id,
    step: 0,
    operation
  })
  const filled = entry => ({
    ...head(),
    ...entry,
    ...(entry.type === 'state' && entry.of === 'run' && {step: null})
  })
  const append = (fn, flush = true) =>
    journal.transact(
      view => {
        const made = fn(view)
        return {entries: (made.entries ?? []).map(filled), changes: made.changes ?? [], value: made.value}
      },
      {flush, lane: 'owner'}
    )

  const target = world.parts.registry.targetOf(row, input)
  const stored = JSON.stringify(input)
  await append(() => ({
    entries: [
      {
        ...runOpened({chat, turn: kind === 'turn' ? newId('turn_') : null, kind, contract, deadline}),
        ...head(),
        step: null
      },
      {
        ...reserved({
          action,
          version: row.version,
          target,
          digest: sha(Buffer.from(stored)),
          input: inputId,
          deadline,
          origin: ref.origin === 'none' ? 'client' : 'connection',
          admission: admission({
            via: by.channel.via,
            connection: ref.origin === 'none' ? 'none' : ref.origin.connection,
            grant: ref.grant,
            epoch: world.authority.epoch(),
            constellation: ids.constellation,
            at: world.clock.now()
          })
        }),
        ...head()
      },
      {
        ...stepOpened({action, title: row.title, machine: input.machine ?? null, provider: input.provider ?? null}),
        ...head()
      }
    ],
    changes: [textRow(inputId, stored, {author: requester.author})]
  }))

  let abort = new AbortController(),
    refusal = null
  const run = {
    id,
    operation,
    chat,
    requester,
    get head() {
      return head()
    },
    events: [],
    steps: [],
    records: [],
    onStep: async () =>
      result({
        state: 'done',
        proof: null,
        ids: {operation: null, run: id, chat: null, receipt: null, cursor: null, omitted: 0},
        steps: [],
        waiting: null,
        problem: null,
        next: null,
        repeated: null,
        error: false,
        data: []
      }),
    write: (entries, changes = []) => append(() => ({entries, changes})),
    async halt(state, code = null) {
      if (state === 'stopped') await run.write([{type: 'stop.asked', by: ref}])
      if (state === 'blocked') await run.write([{type: 'paused', by: ref}])
      refusal =
        state === 'closed'
          ? ['unavailable', 'coordinator_offline', true]
          : state === 'unavailable'
            ? ['unavailable', code ?? 'coordinator_offline']
            : state === 'held'
              ? ['blocked', code ?? 'paused']
              : [state, code]
      if (state !== 'blocked') abort.abort()
    },
    async lift() {
      await run.write([{type: 'continued', by: ref}])
      refusal = null
      if (abort.signal.aborted) abort = new AbortController()
    },
    async prepare({goal = 'Run the checks.', machine = ids.desk, provider = 'claude', choice, ...more} = {}) {
      const made = await append(view => {
        const answer = world.parts.machine.prepare(view, {
          run: id,
          step: 0,
          operation,
          launchId: newId('op_'),
          attempt: 1,
          requester,
          rights: world.parts.access.rights(view, requester),
          choice: choice ?? {machine, provider, model: null, effort: null, mode: null},
          goal,
          continuity: null,
          references: [],
          needsApprover: false,
          approver: null,
          ...more
        })
        return {entries: answer.entries, changes: answer.changes, value: answer}
      })
      if (!made.ok) throw new Error('run.prepare: ' + made.code)
      return made.launch
    }
  }

  run.handle = Object.freeze({
    id,
    requester,
    get signal() {
      return abort.signal
    },
    view: () => journal.view,
    record(fn, {flush = true, claim = false} = {}) {
      return append(view => {
        if (refusal && (refusal[2] || !claim)) throw new Halted(refusal[0], refusal[1])
        const made = fn(view)
        run.records.push(structuredClone(made.entries ?? []))
        return made
      }, flush)
    },
    event(type, value) {
      run.events.push({type, value})
      return Promise.resolve()
    },
    async step(use) {
      run.steps.push(structuredClone(use))
      return run.onStep(use)
    },
    text(value, author) {
      const textId = newId('text_')
      return {id: textId, change: textRow(textId, value, {author})}
    }
  })
  return run
}
