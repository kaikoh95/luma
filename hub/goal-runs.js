// @ts-check
// Contract 5.18, 6: a goal is started and taken up again here, one run for each attempt, and its state is read from
// its runs. Nothing here starts an attempt by itself.
import {createHash} from 'node:crypto'
import {holdOf, leftOf} from './automation-holds.js'
import {realClock} from './engine-clock.js'
import {refusal} from './engine-contract.js'
import {homeOf} from './universe-home.js'
import {isAway} from './universe-lists.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url')

// The key of the one run of an attempt, so that a repeat finds that run.
export const goalKey = (goal, attempt) => 'goal_' + digest([goal, attempt])

const spent = left => left !== null && Object.values(left).includes(0)

/**
 * @param {{host: any, channel: object, requester: any, goal: string, resume: boolean,
 *   drawn?: ((view: any, automation: {automation: string, revision: number, digest: string}) => any) | null,
 *   clock?: {now(): number}}} options
 * @returns {Promise<any>} the RESULT of the run of the attempt, or a refusal
 */
export async function startGoal({host, channel, requester, goal, resume, drawn = null, clock = realClock()}) {
  const {view} = host
  const account = requester.account.id
  const row = view.row('goals', goal)
  if (!row || row.account !== account || row.status === 'deleted') return refusal('not_found')
  const {body} = row
  // A classic goal runs on today's jobs.
  if (body.classic !== null) return refusal('unsupported')
  // A goal whose Universe is deleted does not start until it is restored.
  if (isAway(view, homeOf(view, row))) return refusal('unsupported')
  const flow = body.automation ? view.row('automations', body.automation.id) : null
  if (flow?.body.mode === 'drawn') {
    if (!drawn) return refusal('unsupported')
    const {id, revision, digest: pinned} = body.automation
    const judged = drawn(view, {automation: id, revision, digest: pinned})
    if (!judged.ok) return refusal(judged.code)
  }
  if (holdOf(view, row) !== null) return refusal('stale_revision')

  let {attempt} = body
  // An active goal whose present attempt has no run yet, as after a stop between the two: that attempt is started,
  // and nothing is written.
  let writes = body.status !== 'active'
  if (!writes && resume) {
    const seen = await host.contract.inspect({channel, requester, input: {key: goalKey(goal, attempt), wait: 0}})
    if (seen.problem !== 'not_found' && !seen.ids.operation) return seen
    writes = seen.problem !== 'not_found'
  }
  if (writes) {
    // A repeat of a run finds it whatever is left. A new attempt needs a rest.
    if (spent(leftOf(view, row))) return refusal('budget_reached')
    const op = resume ? 'resume' : 'start'
    const base = row.revision
    const command = {
      operation: 'op_goal_' + digest([goal, op, base]),
      requester,
      account,
      action: 'goals.change',
      input: {goal, op},
      base,
      at: clock.now()
    }
    const kept = await host.workspace.keep({account, self: null, command})
    if (!kept.ok) return refusal(kept.code)
    if (resume) attempt += 1
  }

  // The owner's own words. What the earlier attempts ended with stands in the chat of the goal.
  // A workflow takes the brief, the evidence and the references of the goal as the input of its run.
  const references = body.references ?? []
  const fields = ['brief', 'evidence'].flatMap(name => (body[name] ? [{name, value: body[name]}] : []))
  const input = body.automation
    ? {
        automation: body.automation.id,
        revision: body.automation.revision,
        input: fields,
        ...(references.length && {references})
      }
    : {
        text: body.evidence ? body.brief + '\n\n' + body.evidence : body.brief,
        references: body.references,
        chat: body.chat,
        machine: body.machine
      }
  return host.contract.start({
    channel,
    requester,
    input: {
      action: body.automation ? 'automations.run' : 'luma.ask',
      input,
      key: goalKey(goal, attempt),
      about: {kind: 'goal', id: goal},
      wait: 0,
      review: false,
      tell: 'chat'
    }
  })
}

// leftOf is the one place that counts. What one run and the runs below it took is what it takes from a budget
// that is large enough.
const ROOM = Number.MAX_SAFE_INTEGER
function spentBy(view, id, run) {
  const alone = {...view, runsAbout: () => [run]}
  /** @type {any} */
  const left = leftOf(alone, {id, body: {budget: {calls: ROOM, input: ROOM, output: ROOM}}})
  return {calls: ROOM - left.calls, input: ROOM - left.input, output: ROOM - left.output}
}

// The receipts of a run and of the runs below it.
function receiptsOf(view, run) {
  const tree = [run]
  for (const id of tree) tree.push(...(view.run(id)?.children ?? []))
  return tree.flatMap(id => view.receipts(id))
}

/**
 * What the page shows of a goal. Running, waiting, failed and ready to accept come from the state of the run, and the
 * evidence is what the receipts prove. The owner accepts.
 * @param {any} view
 * @param {any} goal the row, or its ID
 */
export function stateOf(view, goal) {
  const row = typeof goal === 'string' ? view.row('goals', goal) : goal
  const runs = view.runsAbout('goal', row.id)
  // A run holds no number of its attempt. They are counted from the first, one run for each.
  const attempts = runs.map((id, at) => {
    const run = view.run(id)
    return {
      attempt: at + 1,
      operation: run.operation,
      state: run.state,
      spent: spentBy(view, row.id, id),
      evidence: receiptsOf(view, id)
    }
  })
  return {
    status: row.body.status,
    run: runs.at(-1) ?? null,
    attempts,
    left: leftOf(view, row),
    hold: holdOf(view, row)
  }
}
