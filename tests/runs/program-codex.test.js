// Full access in Codex: the thread is started with no sandbox and no question, and nothing is sent where the program
// does not say that it took both.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {NOT_TAKEN, codex} from '../../hub/program-codex.js'

const launch = {mode: 'danger-full-access', model: 'undisclosed', effort: null, goal: 'Tidy up.', inputs: []}
const line = (program, value) => program.line(JSON.stringify(value))
const answered = approvalPolicy => {
  const program = codex.open({launch, help: '--approve-for-me'})
  const [start] = line(program, {id: 1, result: {}}).write.slice(-1)
  const thread = {id: 't1', ephemeral: true}
  const got = line(program, {
    id: 2,
    result: {thread, sandbox: {type: 'dangerFullAccess'}, approvalPolicy, model: 'm'}
  })
  return {start: JSON.parse(start).params, got}
}

test('full access asks for no approvals, and a program that says another policy gets no goal', () => {
  const taken = answered('never')
  assert.deepEqual(
    [taken.start.sandbox, taken.start.approvalPolicy, taken.got.done, JSON.parse(taken.got.write[0]).method],
    ['danger-full-access', 'never', false, 'turn/start']
  )
  const refused = answered('on-request')
  assert.deepEqual([refused.got.done, refused.got.write, refused.got.events[0].text], [true, [], NOT_TAKEN])
})

test('without the app server, full access passes the one flag for both where the help lists it', () => {
  const args = help => codex.open({launch, help}).args
  assert.ok(args('--dangerously-bypass-approvals-and-sandbox').includes('--dangerously-bypass-approvals-and-sandbox'))
  assert.ok(args('').includes('danger-full-access'))
})
