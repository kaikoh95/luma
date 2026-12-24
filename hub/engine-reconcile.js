// @ts-check
// Contract M, RECONCILER: what happened after a lost reply, read from the far end. gather asks one question and
// writes nothing. settle turns the evidence into entries and starts nothing. The only message it can send is a lookup.
import {contractVersion} from './engine-contract.js'
import {sha} from './engine-identity.js'

// The outcomes that a kept receipt or report can prove. Anything else stays unknown.
const proven = ['done', 'reported', 'failed', 'stopped']
// The usage of a call whose figures nobody gave: a kept reply carries text and tool use alone.
const unknownUsage = Object.fromEntries(
  ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'source'].map(name => [name, 'unknown'])
)

export function createReconcile({link, models, products, clock, newId}) {
  // The newest intent of the operation that nothing has settled.
  const open = (view, operation) => view.intents(operation).findLast(intent => !intent.settled) ?? null

  async function lookup(machine, operation) {
    try {
      const reply = await link.send(machine, {id: newId('msg_'), op: 'lookup', body: {operation}})
      return reply.ok ? reply : null
    } catch (error) {
      if (error.message !== 'no_reply') throw error
      return null
    }
  }

  // The receipt of an effect on the coordinator, made from the row that carries the operation.
  function readBack(view, operation, intent) {
    const row = products.find(view, operation)
    if (!row || row.digest !== intent.digest) return null
    const known = view.operation(operation)
    const staged = row.target.kind === 'draft'
    return {
      v: contractVersion,
      id: intent.receiptId,
      operation,
      action: known.action,
      version: known.version,
      target: intent.target,
      digest: intent.digest,
      run: known.run,
      step: known.step,
      epoch: known.admission?.epoch ?? view.run(known.run).epoch,
      executor: intent.executor,
      attempt: 1,
      outcome: 'done',
      proof: 'read_back',
      revision: row.revision,
      // A draft's receipt names the note and the patch, and holds no draft ID.
      evidence: {kind: staged ? 'digest' : 'revision', ref: staged ? intent.target.id : row.target.id, sha: row.sha},
      approver: intent.approver,
      requester: known.requester,
      at: clock.now()
    }
  }

  async function gather(view, operation) {
    const found = (by, state, more) => ({
      operation,
      by,
      state,
      receipt: null,
      report: null,
      reply: null,
      at: clock.now(),
      ...more
    })
    const nothing = () => found('nothing', 'unknown')
    const intent = open(view, operation)
    if (!intent) return nothing()
    const {type, body} = intent

    if (type === 'call.intended') {
      const reply = await models.kept(body.call)
      if (!reply) return nothing()
      return found('reply', reply.use.length ? 'blocked' : 'done', {reply})
    }
    if (type === 'effect.intended' && body.executor.kind === 'coordinator') {
      const receipt = readBack(view, operation, body)
      return receipt ? found('product-row', 'done', {receipt}) : nothing()
    }
    // A launch is known to its machine by the launch ID, a command by the reserved operation.
    const launched = type === 'launch.intended'
    const answer = await lookup(
      launched ? body.launch.machine : body.executor.machine,
      launched ? body.launch.operation : operation
    )
    const value = answer?.value
    switch (answer?.found) {
      case 'running':
        return found('running', 'running')
      case 'none':
        return found('none', 'unknown')
      case 'receipt':
        return value.digest === body.digest && proven.includes(value.outcome)
          ? found('receipt', value.outcome, {receipt: value})
          : nothing()
      case 'report':
        return proven.includes(value.outcome) ? found('report', value.outcome, {report: value}) : nothing()
      default:
        return nothing()
    }
  }

  const sealed = (text, provider) => {
    const id = newId('text_'),
      bytes = Buffer.from(text)
    return {
      table: 'texts',
      id,
      value: {id, author: {kind: 'provider', id: provider, label: 'none'}, text, bytes: bytes.length, sha: sha(bytes)}
    }
  }

  function settledCall(view, operation, {call, route}, {reply, state}) {
    const {run, step} = view.call(call)
    const text = state === 'done' ? sealed(reply.text, route.provider) : null
    return {
      state,
      code: null,
      reply: text?.id ?? null,
      entries: [
        {
          type: 'call.settled',
          run,
          step,
          operation,
          call,
          outcome: 'answered',
          kept: true,
          usage: {...unknownUsage},
          reply: text?.id ?? null,
          partial: false
        }
      ],
      changes: text ? [text] : []
    }
  }

  function settledLaunch(view, operation, {launch}, {report}) {
    const {run, step, attempt} = view.launch(launch.operation)
    const text = report.text === null ? null : sealed(report.text, launch.provider)
    const reported = report.outcome === 'reported'
    const receipt = {
      v: contractVersion,
      id: newId('rcpt_'),
      operation,
      action: launch.action,
      version: launch.version,
      target: launch.target,
      digest: launch.digest,
      run,
      step,
      epoch: launch.epoch,
      executor: {kind: 'provider', machine: launch.machine},
      attempt,
      outcome: report.outcome,
      proof: reported ? 'reported_by_provider' : 'dispatched',
      revision: null,
      evidence: reported && text ? {kind: 'report', ref: text.id, sha: text.value.sha} : null,
      approver: launch.approver,
      requester: launch.requester,
      at: clock.now()
    }
    const {usage} = report
    return {
      state: report.outcome,
      code: null,
      reply: null,
      entries: [
        {
          type: 'launch.settled',
          run,
          step,
          operation,
          receipt,
          report: text?.id ?? null,
          files: report.files.map(({name, bytes, sha}) => ({name, bytes, sha})),
          usage: usage && {
            input: usage.input,
            cacheRead: usage.cached,
            cacheWrite: usage.cacheWrite ?? 'unknown',
            output: usage.output,
            reasoning: 'unknown',
            source: usage.source,
            ...(usage.cost && {cost: usage.cost}),
            ...(usage.model && {model: usage.model})
          }
        }
      ],
      changes: text ? [text] : []
    }
  }

  // The entries name their own run and step, so the caller adds only the rest of the head.
  function settle(view, found) {
    const {operation, by} = found
    const nothing = {state: by === 'running' ? 'running' : 'unknown', code: null, reply: null, entries: [], changes: []}
    const intent = open(view, operation)
    if (!intent) return nothing
    const {body} = intent
    switch (by) {
      case 'reply':
        return settledCall(view, operation, body, found)
      case 'report':
        return settledLaunch(view, operation, body, found)
      case 'receipt':
      case 'product-row': {
        const receipt = {...found.receipt, id: body.receiptId}
        return {
          state: found.state,
          code: null,
          reply: null,
          entries: [{type: 'effect.settled', run: receipt.run, step: receipt.step, operation, receipt}],
          changes: []
        }
      }
      default:
        return nothing
    }
  }

  return {gather, settle}
}
