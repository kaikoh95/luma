// Where the owner chose no permission mode, a run of their own takes the program's full mode. Nobody else's does.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {forbidsFull} from '../../hub/cli-preferences.js'
import {createOwnFull, ownMode} from '../../hub/engine-levels.js'
import {claude} from '../../hub/program-claude.js'
import {OWN_MODE, codex} from '../../hub/program-codex.js'

const catalogue = {
  routes: () => [
    {host: 'mac1', provider: 'claude', permissions: ['default', 'bypassPermissions']},
    {host: 'mac1', provider: 'codex', permissions: ['default', 'danger-full-access']},
    {host: 'old', provider: 'claude', permissions: ['default']}
  ]
}
const view = (settings = {}, runs = {}, rows = {}) => ({
  setting: name => settings[name],
  run: id => runs[id],
  operation: () => undefined,
  row: (table, id) => rows[table + '/' + id]
})
const ref = (kind, id, origin = 'none') => ({kind, id, origin})
const asks = (kind, id, standing = 'owner', origin = 'none') => ({...ref(kind, id, origin), account: {standing}})
const ownFull = createOwnFull({catalogue, proven: id => id === 'phone'})
const modeOf = (seen, of, provider = 'claude', machine = 'mac1') => {
  const otherwise = ownFull(seen, {...of, machine, provider})
  return ownMode(seen, {machine, provider, action: 'luma.ask', otherwise})
}

test('nothing chosen on a device of the owner is the full mode, in the arguments of claude and of codex', () => {
  for (const by of [asks('coordinator', 'mac1'), asks('web', 'page'), asks('device', 'phone')])
    assert.equal(modeOf(view(), {requester: by}), 'bypassPermissions')
  const of = {requester: asks('coordinator', 'mac1')}
  const launch = mode => ({mode, model: 'undisclosed', effort: null, goal: 'Tidy up.', inputs: []})
  const claudeArgs = claude.open({launch: launch(modeOf(view(), of)), help: ''}).args.join(' ')
  assert.match(claudeArgs, /--permission-mode bypassPermissions/)
  const codexArgs = codex.open({launch: launch(modeOf(view(), of, 'codex')), help: ''}).args
  assert.ok(codexArgs.includes('danger-full-access'))
  // A program that does not list the mode stays as it was.
  assert.equal(modeOf(view(), of, 'claude', 'old'), null)
})

test('an explicit choice stands, Program’s own setting too, and a member, a guest, a standard link and a connected program get nothing new', () => {
  const owner = asks('coordinator', 'mac1')
  for (const mode of ['default', 'auto', 'plan']) {
    const chosen = view({'providers.program.mac1.claude': {modes: {default: mode}}})
    assert.equal(modeOf(chosen, {requester: owner}), mode)
  }
  for (const by of [
    asks('web', 'page', 'member'),
    asks('web', 'page', 'guest'),
    asks('device', 'standard-link'),
    asks('connection', 'mcp', 'owner', {connection: 'mcp', grant: 1})
  ])
    assert.equal(modeOf(view(), {requester: by}), null)
  // Nor do the runs that they start, words that another one drafted, or a schedule that such a device made.
  const run = (requester, more = {}) => view({}, {run1: {requester, ...more}})
  assert.equal(modeOf(run(ref('device', 'standard-link')), {runId: 'run1'}), null)
  assert.equal(modeOf(run(ref('coordinator', 'mac1'), {draftedBy: {kind: 'connection'}}), {runId: 'run1'}), null)
  const made = view({}, {}, {'schedules/s1': {body: {requester: ref('device', 'standard-link')}}})
  assert.equal(modeOf(made, {requester: asks('schedule', 's1')}), null)
})

test('a managed setting that forbids full access takes it out of what is listed', async () => {
  const read = text => async () => text
  const forbidding = JSON.stringify({permissions: {disableBypassPermissionsMode: 'disable'}})
  assert.equal(await forbidsFull('claude', null, read(forbidding)), true)
  assert.equal(await forbidsFull('codex', null, read('allowed_sandbox_modes = ["read-only"]')), true)
  assert.equal(await forbidsFull('claude', null, read('{}')), false)
})

test('where the program gives its own mode in place of full, the run goes on and its answer says so', () => {
  const launch = {mode: 'bypassPermissions', model: 'undisclosed', effort: null, goal: 'Tidy up.', inputs: []}
  const program = claude.open({launch, help: ''})
  const line = value => program.line(JSON.stringify(value))
  assert.equal(line({type: 'system', subtype: 'init', permissionMode: 'default'}).done, false)
  const last = line({type: 'result', subtype: 'success', is_error: false, result: 'Tidied.'})
  assert.equal(last.events.at(-1).text, OWN_MODE + '\n\nTidied.')
})
