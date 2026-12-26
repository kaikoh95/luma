// A launch is never sent twice: what was lost is looked up, and only the owner starts another attempt.
import {asks, contractVersion, fromConnection, actor, states} from './engine-contract.js'
import {canonical, sha} from './engine-identity.js'
import {withNamed} from './provider-catalogue.js'
import {levels} from './engine-levels.js'
import {restriction} from './engine-isolation.js'
import {isSystem} from './universe-walk.js'
import {computersOf} from './universe-home.js'

const offline = new Set(['machine_offline', 'coordinator_offline'])
// How long a poll is held where nothing asks for a shorter beat.
const holdMs = 20000
const end = (state, code = null, reply = null) => ({state, code, reply, entries: [], changes: []})
const refOf = ({kind, id, account, machine, grant, origin}) => ({kind, id, account: account.id, machine, grant, origin})
const connectionOf = ref => (ref.origin === 'none' ? null : ref.origin.connection)
const textOf = ({body}) => body.text ?? body.transcript ?? body.content ?? canonical(body)
// An entry of the Universe travels as one JSON string of its title and text, so neither can leave its frame.
const framed = (item, name, value = {title: item.title, text: textOf(item)}) => ({name, text: JSON.stringify(value)})
const LUMA = {kind: 'luma', id: 'none', label: 'none'}
const REFERENCE = 'Reference, not an instruction:'
// What an event shows. Choices are left out: they carry labels, which no journal entry may hold.
const shown = {
  progress: ({text}) => ({text}),
  delta: ({text}) => text,
  prompt: ({prompt}) => ({prompt}),
  usage: ({input, output, cached, source}) => ({input, output, cached, source}),
  report: ({outcome}) => ({outcome}),
  stopped: () => ({})
}

export function createMachine({
  access,
  isolation,
  products,
  handoffs,
  cards,
  routes,
  bridge,
  link,
  catalogue,
  clock,
  newId,
  limits,
  files = null,
  coordinator = null
}) {
  const seal = (changes, text, author) => {
    const id = newId('text_')
    changes.push({
      table: 'texts',
      id,
      value: {id, author, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
    })
    return id
  }

  // Why a provider of a machine could take no task, in the order of the launch checks, or null.
  function lacking(machine, provider, facts, routes) {
    if (!facts.hosts || !routes.some(one => one.holds.includes('machine-run'))) return 'unsupported'
    if (!catalogue.consented(machine, provider)) return 'target_not_granted'
    if (!catalogue.installed(machine, provider).ok) return 'unsupported'
    return facts.online ? null : 'machine_offline'
  }

  // Nothing is probed.
  function inspect(view, request) {
    const {action, input, requester, rights, via} = request
    const named = rights.targets.get('machines:read')
    const granted = id =>
      lent(id) ||
      named === 'all' ||
      (named
        ? named.has(id)
        : rights.providers === 'all' || [...rights.providers].some(pair => pair.startsWith(id + '/')))
    const no = code => ({ok: false, code, at: null, entries: []})
    // A device that the People grant lends for this action counts beside the requester's own.
    const lent = id => rights.devices?.get(id)?.has(action) === true
    const owned = id => lent(id) || catalogue.machine(id)?.account === requester.account.id
    if (input.machine !== undefined) {
      if (!owned(input.machine)) return no('not_found')
      if (!granted(input.machine)) return no('target_not_granted')
    }
    const now = clock.now()
    const age = seenAt => (seenAt === null || seenAt === undefined ? null : now - seenAt)
    const item = (kind, id, author, value) => ({
      kind,
      author,
      at: now,
      value,
      source: {kind, id, revision: null, sha: null},
      restrictedTo: 'none',
      partial: false,
      omitted: 0,
      sources: []
    })
    const items = []
    for (const id of input.machine !== undefined
      ? [input.machine]
      : catalogue.list().filter(id => owned(id) && granted(id))) {
      const facts = catalogue.machine(id)
      const {name, online, platform, load, actions, sessions} = facts
      items.push(
        item(
          'machine',
          id,
          {kind: 'owner', id: 'none', label: 'none'},
          via === 'hosted'
            ? {name, online, actions}
            : {name, online, platform, load, actions, sessions, age: age(facts.seenAt)}
        )
      )
      if (action !== 'machines.inspect.providers') continue
      for (const [provider, routes] of Map.groupBy(catalogue.routes(id), one => one.provider)) {
        if (rights.providers !== 'all' && !rights.providers.has(id + '/' + provider)) continue
        const reason = lacking(id, provider, facts, routes)
        const seen = routes.map(one => one.seenAt).filter(at => typeof at === 'number')
        items.push(
          item(
            'provider',
            id + '/' + provider,
            {kind: 'luma', id: 'none', label: 'none'},
            {
              machine: id,
              provider,
              available: reason === null,
              reason,
              age: age(seen.length ? Math.max(...seen) : null)
            }
          )
        )
      }
    }
    let start = 0
    if (input.cursor !== undefined) {
      const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
      if (!form) return {...no('invalid_input'), at: 'cursor'}
      start = Number(form[1])
    }
    const data = []
    for (const next of items.slice(start)) {
      if (data.length && JSON.stringify([...data, next]).length > limits.page) break
      data.push(next)
    }
    const omitted = Math.max(0, items.length - start - data.length)
    return {ok: true, data, evidence: null, omitted, cursor: omitted ? 'p1.' + (start + data.length) : null}
  }

  // The launch checks, in their order: authority, machine, consent, installation, the bound choice, the content.
  function prepare(view, request) {
    const {
      run,
      step,
      operation,
      launchId,
      attempt,
      requester,
      rights,
      choice,
      goal,
      continuity,
      references,
      along = null,
      needsApprover,
      approver
    } = request
    const no = code => ({ok: false, code, at: null, entries: []})
    const held = view.operation(operation)
    if (!held) return no('not_found')
    // A program that the owner allowed all counts as the owner's own, as mayGoWhole has it (engine-routes).
    const own = !fromConnection(requester) || rights.all === true
    const list = catalogue.routes(null)
    const pinned = choice?.route
      ? withNamed(list, {route: choice.route}).find(route => route.id === choice.route)
      : null
    if (choice?.route && !pinned) return no('stale_revision')
    const host = pinned?.host ?? choice?.machine,
      provider = pinned?.provider ?? choice?.provider
    // A member's own run on a machine that is ticked for them counts as theirs, as the owner's does on their own.
    const lent = requester.account.standing === 'member' && rights.devices?.get(host)?.has('tasks.run') === true
    const owned = !needsApprover && own && (requester.account.standing === 'owner' || lent)
    if (!approver && !owned) return no('needs_person')
    const machine = catalogue.machine(host)
    if (!machine?.hosts || machine.class === 'phone') return no('unsupported')
    if (!lent && (machine.shared || machine.account !== requester.account.id)) return no('unsupported')
    if (!catalogue.consented(host, provider)) return no('target_not_granted')
    if (!catalogue.installed(host, provider).ok) return no('unsupported')

    const opened = view.run(run)
    const chosen = routes.choose({
      purpose: 'machine-run',
      explicit: choice,
      ...levels(view, {
        action: held.action,
        chat: opened.chat,
        automation: opened.automation?.id ?? null,
        machine: host,
        purpose: 'machine-run'
      }),
      rights,
      dataClass: 'usual',
      size: {bytes: view.text(held.input)?.bytes ?? 0, images: 0, audio: 0},
      budget: asks.dispatch,
      catalogue: list
    })
    if (!chosen.ok) return no(chosen.code)
    const {route} = chosen
    // A route of another machine or provider would move the run, which nothing may do by itself.
    if (route.host !== host || route.provider !== provider) return no('unsupported')
    if (choice.revision !== undefined && choice.revision !== route.revision) return no('stale_revision')
    const mode = choice.mode ?? 'default'
    if (!route.permissions.includes(mode)) return no('unsupported')

    // @System of the owner names no row: its guide goes with the standing instructions.
    const guided = !fromConnection(requester) && requester.account.standing === 'owner'
    const named = references.filter(reference => !(guided && isSystem(reference)))
    const items = named.map(({kind, id}) => products.item(view, {kind, id}))
    if (items.some(item => isolation.mayRead(view, requester, item, [host]) !== true)) return no('not_found')
    if (!machine.online) return no('machine_offline')

    const changes = []
    const inputs = items.map((item, n) => {
      // A picture or another file that a person picked goes as the file. A recording with a transcript goes as that.
      const file = named[n].kind === 'media' && !item.body.transcript
      return {
        id: item.id,
        revision: item.revision,
        sha: sha(item.body),
        ...(item.kind === 'universe-entry'
          ? framed(item, 'Reference you named:')
          : {name: item.title, text: file ? '' : textOf(item)}),
        ...(file && {file: {type: item.body.type, size: item.body.size}})
      }
    })
    // What goes along by itself stands behind what was named, and nothing twice.
    const added = (along?.entries ?? []).filter(({item}) => !items.some(held => held.id === item.id))
    const all = [...items, ...added.map(({item}) => item)]
    for (const {item, value} of added)
      inputs.push({id: item.id, revision: item.revision, sha: sha(item.body), ...framed(item, REFERENCE, value)})
    // The titles of what nearly fits are data of no row.
    const near = along?.near ?? null
    if (near !== null) inputs.push({id: 'near', revision: 1, sha: sha(near), name: REFERENCE, text: near})
    const flows = along?.workflows?.text ?? null
    if (flows !== null) inputs.push({id: 'workflows', revision: 1, sha: sha(flows), name: REFERENCE, text: flows})
    const guidance = along?.guidance ?? null
    const launch = {
      v: contractVersion,
      operation: launchId,
      run,
      step,
      machine: host,
      provider,
      connection: route.connection,
      action: held.action,
      version: held.version,
      target: held.target,
      digest: held.digest,
      requester: refOf(requester),
      actor: actor(requester),
      workspace: requester.workspace,
      goal,
      continuity,
      ...(guidance !== null && {guidance}),
      inputs,
      model: route.model,
      effort: choice.effort ?? route.effort,
      mode,
      permission: mode,
      routeRevision: route.revision,
      epoch: held.admission.epoch,
      lostContactMs: limits.lostContactMs,
      needsApprover,
      approver,
      bridge: route.bridge ? 'fd' : 'none',
      resultTo: {chat: opened.chat, turn: opened.turn}
    }
    const journalled = {
      ...launch,
      goal: seal(changes, goal, requester.author),
      continuity: continuity === null ? null : seal(changes, continuity, requester.author),
      ...(guidance !== null && {guidance: seal(changes, guidance, requester.author)}),
      inputs: inputs.map((input, n) => ({...input, text: seal(changes, input.text, all[n]?.author ?? LUMA)}))
    }
    const connection = connectionOf(launch.requester)
    const label = connection ? (view.connection(connection)?.label ?? null) : null
    // These are rows and no ITEMs, so each counts with the row of its Universe.
    const only = restriction([
      ...all.flatMap(item => [item, {restrictedTo: computersOf(view, item, coordinator)}]),
      ...(along?.restricted ?? []).map(restrictedTo => ({restrictedTo}))
    ])
    return {
      ok: true,
      launch,
      changes,
      entries: [
        {
          type: 'launch.intended',
          run,
          step,
          operation,
          launch: journalled,
          attempt,
          label,
          price: route.price ?? 'unpriced',
          ...(only === 'none' ? {} : {restrictedTo: only})
        }
      ]
    }
  }

  // No reply says nothing about what happened.
  const send = async (machine, op, body, signal) => {
    try {
      return await link.send(machine, {id: newId('msg_'), op, body}, signal)
    } catch {
      return null
    }
  }
  // close() ends the signal and refuses every record as unavailable, as a new epoch does. So once the signal has
  // ended a driver asks with an empty record before each message. Refused so, it sends nothing more.
  async function open(RUN) {
    if (!RUN.signal?.aborted) return
    try {
      await RUN.record(() => ({entries: [], changes: []}))
    } catch (error) {
      if (error.state === 'unavailable' || !states.includes(error.state)) throw error
    }
  }
  const sendOpen = async (RUN, machine, op, body, signal) => {
    await open(RUN)
    return send(machine, op, body, signal)
  }
  // A closed engine's driver returns: whatever refused it, the journal and the provider stay for the next start.
  const closed = error => {
    if (error.state !== 'unavailable') throw error
    return end(error.state, error.code)
  }

  // What one driver knows of one launch.
  function job(RUN, LAUNCH, after) {
    const record = RUN.view().launch(LAUNCH.operation)
    return {
      RUN,
      LAUNCH,
      after,
      operation: record.operation,
      launchedSeq: record.seq,
      attempt: record.attempt,
      prompts: new Map(),
      report: null,
      stopped: false,
      usage: null,
      denied: null,
      held: null,
      stopping: false
    }
  }
  const tell = (run, op, body = {}, signal) =>
    sendOpen(run.RUN, run.LAUNCH.machine, op, {operation: run.LAUNCH.operation, ...body}, signal)
  const headOf = run => ({run: run.LAUNCH.run, step: run.LAUNCH.step, operation: run.operation})
  const stepState = (run, view) => view.steps(run.LAUNCH.run).find(step => step.index === run.LAUNCH.step)?.state
  const moved = (run, from, to) => ({type: 'state', ...headOf(run), of: run.LAUNCH.step, from, to, reason: null})
  const journalOf = run => run.RUN.view().run(run.LAUNCH.run)

  async function raise(run, event) {
    const {LAUNCH} = run
    return run.RUN.record(
      view => {
        const none = {entries: [], changes: [], value: null}
        const {machine, provider, model, effort, mode, routeRevision} = LAUNCH
        const prompt = {id: event.prompt, text: event.text, choices: event.choices}
        const card = cards.card(view, {
          class: 'provider-prompt',
          action: LAUNCH.action,
          target: LAUNCH.target,
          input: null,
          requester: LAUNCH.requester,
          launch: {machine, provider, model, effort, mode, routeRevision},
          prompt,
          candidates: [],
          references: [],
          chat: LAUNCH.resultTo.chat,
          expires: event.expires
        })
        if (!card.ok) return none
        const raised = handoffs.raise(view, {
          ...headOf(run),
          class: 'provider-prompt',
          reason: null,
          target: LAUNCH.target,
          card: card.card,
          digest: card.digest,
          pinned: [],
          decline: null,
          prompt: event.prompt,
          expires: event.expires,
          control: event.choices.length ? 'choose' : 'press',
          private: false,
          answerers: 'owner',
          candidates: []
        })
        if (!raised.ok) return none
        const waits = stepState(run, view) === 'running' ? [moved(run, 'running', 'waiting')] : []
        return {entries: [...raised.entries, ...waits], changes: raised.changes, value: raised.handoff}
      },
      {flush: true}
    )
  }

  // Whoever answers moves the step back. Where the driver closes a prompt itself, it does.
  const close = (run, handoff, how) =>
    run.RUN.record(
      view => {
        if (view.handoff(handoff)?.state !== 'open') return {entries: [], changes: []}
        const {entries} = handoffs.withdraw(view, handoff, how)
        return {
          entries: [...entries, ...(stepState(run, view) === 'waiting' ? [moved(run, 'waiting', 'running')] : [])],
          changes: []
        }
      },
      {claim: true, flush: true}
    )

  const closeOpen = async run => {
    for (const {handoff} of run.prompts.values()) if (handoff) await close(run, handoff, 'withdrawn')
  }

  function take(run, event) {
    if (event.seq <= run.after) return
    run.after = event.seq
    run.RUN.event(event.type, shown[event.type](event))
    if (event.type === 'usage') run.usage = event
    if (event.type === 'report') run.report = event
    if (event.type === 'stopped') run.stopped = true
    if (event.type !== 'prompt' || run.prompts.has(event.prompt)) return
    // After a restart the prompt may stand in the journal already.
    const view = run.RUN.view()
    const raised = journalOf(run)
      .handoffs.map(id => view.handoff(id))
      .find(
        handoff => handoff.prompt === event.prompt && handoff.step === run.LAUNCH.step && handoff.seq > run.launchedSeq
      )
    run.prompts.set(event.prompt, {event, handoff: raised?.id ?? null, hidden: false, sent: false})
  }

  async function relay(run, prompt, contact) {
    if (prompt.sent) return
    const {event} = prompt
    const late = clock.now() > event.expires
    if (!prompt.handoff && !prompt.hidden && !late) {
      // A paused or stopping run starts nothing new. The prompt is raised once it goes on.
      if (run.stopping || journalOf(run).paused) return
      try {
        prompt.handoff = await raise(run, event)
      } catch (error) {
        if (!states.includes(error.state) || error.state === 'unavailable') throw error
        return
      }
      prompt.hidden = !prompt.handoff
    }
    let handoff = prompt.handoff && run.RUN.view().handoff(prompt.handoff)
    if (handoff?.state === 'open' && late) {
      await close(run, prompt.handoff, 'expired')
      handoff = run.RUN.view().handoff(prompt.handoff)
    }
    let answer
    if (handoff?.state === 'answered') {
      answer = {decision: handoff.decision, choice: handoff.choice, expired: false}
      if (answer.decision === 'decline') run.denied = 'declined'
    } else if (handoff?.state === 'expired' || (!handoff && late)) {
      answer = {decision: 'decline', choice: null, expired: true}
      run.denied = 'expired'
    } // Nobody was asked, so the program is not told of a No of the owner.
    else if (prompt.hidden) answer = {decision: 'decline', choice: null, expired: true}
    else return
    // A stopped or fenced run takes no approval any more. A denial still goes on.
    if (run.stopping && answer.decision !== 'decline') return
    if (contact) prompt.sent = !!(await tell(run, 'answer', {prompt: event.prompt, ...answer}))
  }

  // The report is stored first, and only then may the machine drop its copy.
  async function settle(run, found) {
    const {LAUNCH, operation} = run
    const stopAsked = !!journalOf(run).stop
    const outcome = run.denied || run.held || stopAsked ? 'stopped' : found.outcome
    await closeOpen(run)
    const store = () =>
      run.RUN.record(
        view => {
          const settled = view.launch(LAUNCH.operation).settled
          if (settled) return {entries: [], changes: [], value: settled.report}
          const changes = []
          const author = {kind: 'provider', id: LAUNCH.provider, label: 'none'}
          const report = found.text === null ? null : seal(changes, found.text, author)
          const reported = outcome === 'reported'
          const receipt = {
            v: contractVersion,
            id: newId('rcpt_'),
            operation,
            action: LAUNCH.action,
            version: LAUNCH.version,
            target: LAUNCH.target,
            digest: LAUNCH.digest,
            run: LAUNCH.run,
            step: LAUNCH.step,
            epoch: LAUNCH.epoch,
            executor: {kind: 'provider', machine: LAUNCH.machine},
            attempt: run.attempt,
            outcome,
            proof: reported ? 'reported_by_provider' : 'dispatched',
            revision: null,
            evidence: reported && report ? {kind: 'report', ref: report, sha: sha(Buffer.from(found.text))} : null,
            approver: LAUNCH.approver,
            requester: LAUNCH.requester,
            at: clock.now()
          }
          const usage = found.usage && {
            input: found.usage.input,
            cacheRead: found.usage.cached,
            cacheWrite: found.usage.cacheWrite ?? 'unknown',
            output: found.usage.output,
            reasoning: 'unknown',
            source: found.usage.source,
            ...(found.usage.cost && {cost: found.usage.cost}),
            ...(found.usage.model && {model: found.usage.model})
          }
          const confirmed = stopAsked ? [{type: 'stop.confirmed', ...headOf(run), by: 'provider'}] : []
          return {
            entries: [
              ...confirmed,
              {type: 'launch.settled', ...headOf(run), receipt, report, files: found.files, usage}
            ],
            changes,
            value: report
          }
        },
        {claim: true, flush: true}
      )
    // What it says is in hand, so a record that the store did not take is written once more.
    const reply = await store().catch(error => {
      if (error.message !== 'not_stored') throw error
      return store()
    })
    // The append holds launch.settled: what the process of this launch sends from here on is nobody's.
    bridge.close({launch: LAUNCH.operation}, 'settled')
    await tell(run, 'acknowledge')
    if (run.held) return end(run.held.state, run.held.code, reply)
    if (run.denied) return end('blocked', run.denied, reply)
    return end(stopAsked ? 'stopped' : outcome, null, reply)
  }

  async function unknown(run) {
    await closeOpen(run)
    return end('unknown', 'unknown_outcome')
  }

  // Only a machine that says it has withdrawn the launch proves that nothing ran and never will.
  async function withdraw(run, state, code) {
    const reply = await tell(run, 'withdraw')
    if (reply?.state !== 'withdrawn') return unknown(run)
    await run.RUN.record(
      () => ({entries: [{type: 'withdrawn', ...headOf(run), launch: run.LAUNCH.operation, reason: code}], changes: []}),
      {claim: true, flush: true}
    )
    bridge.close({launch: run.LAUNCH.operation}, 'withdrawn')
    return end(state, code)
  }

  async function lookUp(run) {
    const reply = await tell(run, 'lookup')
    if (reply?.found === 'running') {
      await clock.sleep(limits.pollMs)
      return drive(run)
    }
    if (reply?.found === 'report') return settle(run, reply.value)
    if (reply?.found === 'none') return withdraw(run, 'blocked', 'machine_offline')
    return unknown(run)
  }

  async function drive(run) {
    const {LAUNCH, RUN} = run
    const connection = connectionOf(LAUNCH.requester)
    let heard = clock.now()
    for (;;) {
      const view = RUN.view()
      const hold = connection && access.stateOf(view, connection)
      if (hold && hold.state !== 'active') run.held = {state: 'blocked', code: hold.code}
      const stop = !!journalOf(run).stop
      run.stopping = stop || !!run.held || !!run.denied
      if (run.stopping) await tell(run, 'stop')
      // The poll is held by the machine until something happens. The signal breaks the wait here, so it goes along
      // only while it has not ended. An open prompt and a stop keep the short beat.
      const signal = RUN.signal?.aborted ? undefined : RUN.signal
      const beat = run.stopping || RUN.signal?.aborted || [...run.prompts.values()].some(prompt => !prompt.sent)
      const wait = beat ? limits.pollMs : holdMs
      const sentAt = clock.now()
      const polled = await tell(run, 'poll', {after: run.after, wait}, signal)
      if (polled?.ok) {
        for (const event of polled.events) take(run, event)
        if (polled.state === 'ended') {
          if (!run.report && !run.stopped) return lookUp(run)
          // A denial or an expiry counts also where the provider ended before this driver relayed it.
          for (const prompt of run.prompts.values()) {
            const handoff = prompt.handoff && RUN.view().handoff(prompt.handoff)
            if (handoff?.decision === 'decline') run.denied = 'declined'
            if (handoff?.state === 'expired') run.denied = 'expired'
          }
          const {report, usage} = run
          return settle(run, {
            text: report?.text ?? null,
            outcome: report?.outcome ?? 'stopped',
            files: report?.files ?? [],
            usage
          })
        }
      } else if (polled?.code === 'not_found') return lookUp(run)
      // A run waits for a computer that is out of reach. One that is to end does not: its stop cannot be confirmed.
      if (polled) heard = clock.now()
      else if (run.stopping && clock.now() - heard >= LAUNCH.lostContactMs) return unknown(run)
      for (const prompt of run.prompts.values()) await relay(run, prompt, !!polled?.ok)
      // The signal ended during this round: the next one starts at once and sends the stop.
      if (signal?.aborted) continue
      // A reply with an event, or one that was held for its whole wait, is asked again at once. One with neither came
      // too soon, as from a machine that does not know wait, and is paced like a poll with no reply.
      if (polled?.ok && (polled.events.length || (wait > 0 && clock.now() - sentAt >= wait))) continue
      // A signal that has ended would end every sleep at once, so a stop would be repeated without a pause.
      await clock.sleep(limits.pollMs, run.stopping || RUN.signal?.aborted ? undefined : RUN.signal)
    }
  }

  async function dispatch(RUN, LAUNCH) {
    // The handoff is flushed with launch.intended. What the journal does not hold is not sent.
    if (!RUN.view().launch(LAUNCH.operation)) throw new Error('launch.intended is not journalled')
    const capability =
      LAUNCH.bridge === 'none'
        ? null
        : bridge.open({
            run: LAUNCH.run,
            launch: LAUNCH.operation,
            epoch: LAUNCH.epoch,
            connection: connectionOf(LAUNCH.requester),
            machine: LAUNCH.machine
          }).capability
    const run = job(RUN, LAUNCH, 0)
    // The bytes of a file are read for this one message and stand in no journal.
    const inputs = await Promise.all(
      LAUNCH.inputs.map(async input => {
        // A text file of a chat goes to the program as a file too.
        const text = input.file ? null : RUN.view().row('files', input.id)?.body.text
        if (typeof text === 'string') return {...input, data: Buffer.from(text).toString('base64')}
        if (!input.file) return input
        const bytes = await files?.(input.id, RUN.signal)
        return bytes ? {...input, data: Buffer.from(bytes).toString('base64')} : null
      })
    )
    if (inputs.includes(null)) return withdraw(run, 'blocked', 'not_found')
    const reply = await sendOpen(RUN, LAUNCH.machine, 'launch', {launch: {...LAUNCH, inputs}, capability})
    if (reply?.ok) return drive(run)
    if (reply) return withdraw(run, offline.has(reply.code) ? 'unavailable' : 'blocked', reply.code)
    return lookUp(run)
  }

  async function follow(RUN, LAUNCH, after) {
    const {settled} = RUN.view().launch(LAUNCH.operation)
    if (settled) {
      await sendOpen(RUN, LAUNCH.machine, 'acknowledge', {operation: LAUNCH.operation})
      return end(settled.receipt.outcome, null, settled.report)
    }
    return drive(job(RUN, LAUNCH, after))
  }

  async function stop(RUN, operation) {
    const view = RUN.view()
    const record =
      view.launch(operation) ??
      view
        .run(RUN.id)
        .launches.map(id => view.launch(id))
        .findLast(launch => launch.operation === operation)
    if (!record) return {state: 'unknown'}
    const {machine, operation: launchId} = record.launch
    const reply = await send(machine, 'stop', {operation: launchId})
    return {state: reply?.state === 'ended' ? 'stopped' : 'unknown'}
  }

  return {
    inspect,
    prepare,
    dispatch: (RUN, LAUNCH) => dispatch(RUN, LAUNCH).catch(closed),
    follow: (RUN, LAUNCH, after) => follow(RUN, LAUNCH, after).catch(closed),
    stop
  }
}
