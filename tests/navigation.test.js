import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hub } from '../hub/core.js'
import { Goals } from '../hub/goals.js'

// Everything, including the installed apps, model responses, and execution receipts,
// is local to the fixture. These tests never invoke a browser or a native helper.
function fixture(t, model) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-navigation-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const catalog = {
    apps:['Safari','Google Chrome','Calendar','Visual Studio Code','Tidal Sketchbook','Ember Notes','Ocean Notes'],
    browsers:['Safari','Google Chrome']
  }
  const queries = [], executions = []
  const hub = new Hub(dir, {
    catalog,
    think: model && (async (query, args) => {
      queries.push({query,args})
      return model(query,args)
    }),
    execute: async command => {
      executions.push(command)
      return {ok:true, result:'Simulated app handoff.'}
    }
  })
  hub.goalRunner = new Goals(hub)
  const ask = text => hub.ask('mac', {text})
  return {hub, ask, catalog, queries, executions}
}

function pending(response, action) {
  assert.ok(response.job, response.reply)
  assert.equal(response.job.action, action, response.job.text)
  assert.equal(response.job.status, 'pending')
  assert.equal(response.job.target, 'mac')
  return response.job
}

function noJob(response) {
  assert.equal(response.job, null)
  assert.ok(response.reply?.trim())
}

test('Mac launches match the injected catalog, including aliases and ambiguous names', async t => {
  const {ask,hub,executions} = fixture(t)
  for (const [request,app] of [
    ['Open Safari','Safari'], ['Open Chrome', 'Google Chrome'],
    ['launch VS Code', 'Visual Studio Code'], ['open tidal sketchbook', 'Tidal Sketchbook']
  ]) {
    assert.equal(pending(await ask(request), 'launch').value, app)
  }
  for (const request of ['Open Notes','Open Not Installed','Open /Applications/Safari']) noJob(await ask(request))
  assert.equal(hub.state('mac').jobs.length, 4)
  assert.deepEqual(executions, [])
})

test('an installed .app name launches the application', async t => {
  const {ask} = fixture(t)
  assert.equal(pending(await ask('Open Safari.app'), 'launch').value, 'Safari')
})

test('explicit web destinations keep the requested browser, page, query and fragment without AI', async t => {
  const {hub,ask,queries,executions} = fixture(t, () => ({url:'https://wrong.example/'}))
  for (const [request,browser,url] of [
    ['Open Safari and go to https://www.reddit.com/r/books/?sort=new#top', 'Safari', 'https://www.reddit.com/r/books/?sort=new#top'],
    ['open Safari go to reddit.com', 'Safari', 'https://reddit.com/'],
    ['Visit www.reddit.com in Chrome', 'Google Chrome', 'https://www.reddit.com/']
  ]) {
    const job = pending(await ask(request), 'browse')
    assert.deepEqual(JSON.parse(job.value), {browser,url})
    assert.ok(job.summary.includes(url) && job.summary.includes(browser))
    assert.equal((await hub.resolve('mac', job.id, {status:'declined'})).job.status, 'declined')
  }
  assert.equal(pending(await ask('Visit reddit.com'), 'open_url').value, 'https://reddit.com/')
  assert.deepEqual(queries, [])
  assert.deepEqual(executions, [])
})

test('a browser name within a URL is part of the destination', async t => {
  const {ask} = fixture(t)
  const url = 'https://www.reddit.com/r/safari'
  assert.equal(pending(await ask('Open ' + url), 'open_url').value, url)
})

test('named Safari site requests use the model and produce exactly one reviewable browser action', async t => {
  const {hub,ask,catalog,queries,executions} = fixture(t, () => ({
    browser:'Google Chrome', url:'https://www.reddit.com', question:''
  }))
  const job = pending(await ask('open safari go to reddit'), 'browse')
  assert.deepEqual(JSON.parse(job.value), {browser:'Safari', url:'https://www.reddit.com/'})
  assert.equal(queries.length, 1)
  assert.deepEqual(queries[0].args, ['--navigate'])
  assert.deepEqual(queries[0].query.browsers, catalog.browsers)
  assert.equal(hub.state('mac').jobs.length, 1)
  assert.deepEqual(executions, [])
  assert.equal((await hub.resolve('mac', job.id, {status:'running'})).job.status, 'done')
  assert.deepEqual(executions, [{action:'browse',value:job.value}])
  await assert.rejects(hub.resolve('mac', job.id, {status:'running'}), {status:409})
  assert.equal(executions.length, 1)
})

test('a site request with no named browser leaves the browser choice to the system', async t => {
  const {ask} = fixture(t, () => ({browser:'Safari',url:'https://www.reddit.com/'}))
  const job = pending(await ask('Take me to the Reddit website'), 'open_url')
  assert.equal(job.value, 'https://www.reddit.com/')
})

test('model-assisted launch suggestions still have to match installed apps', async t => {
  const {hub,ask,catalog,queries} = fixture(t, query => ({
    action:'launch', value:query.text.includes('drawing') ? 'Tidal Sketchbook' : 'Phantom App'
  }))
  assert.equal(pending(await ask('Bring up my drawing app'), 'launch').value, 'Tidal Sketchbook')
  assert.deepEqual(queries[0].query.apps, catalog.apps)
  noJob(await ask('Bring up my other app'))
  assert.equal(hub.state('mac').jobs.length, 1)
})

test('unavailable, disabled or interrupted AI never fabricates a named destination', async t => {
  for (const model of [null, () => ({available:false}), () => ({error:'Unavailable'}), () => { throw new Error('Interrupted') }]) {
    const {hub,ask,executions} = fixture(t, model)
    noJob(await ask('Open Safari and go to Reddit'))
    assert.equal(hub.state('mac').jobs.length, 0)
    assert.equal(pending(await ask('Open Safari'), 'launch').value, 'Safari')
    const job = pending(await ask('Open Safari and go to https://reddit.com'), 'browse')
    assert.equal(JSON.parse(job.value).url, 'https://reddit.com/')
    assert.deepEqual(executions, [])
  }
  const {hub,ask,queries} = fixture(t, () => ({url:'https://www.reddit.com/'}))
  hub.edit({kind:'profile', intelligence:false})
  noJob(await ask('Visit Reddit in Safari'))
  assert.deepEqual(queries, [])
})

test('invalid navigation proposals, ambiguous destinations and unsupported model actions leave the queue empty', async t => {
  for (const reply of [
    {url:'http://example.org'}, {url:'https://person@example.org/'}, {url:'file:///tmp/example'},
    {url:'', question:'Which site did you mean?'}, {action:'launch',value:'Calendar'}
  ]) {
    const {hub,ask} = fixture(t, () => reply)
    noJob(await ask('Open Safari and visit the website'))
    assert.deepEqual(hub.state('mac').jobs, [])
  }
  const {hub,ask,executions} = fixture(t, () => ({action:'shortcut', value:'Example'}))
  noJob(await ask('Choose something useful'))
  noJob(await ask('Open Safari and go to http://reddit.com'))
  assert.deepEqual(hub.state('mac').jobs, [])
  assert.deepEqual(executions, [])
})

test('independent commands become an ordered plan and wait for review', async t => {
  const {hub,ask,executions} = fixture(t, () => ({action:'routine',value:'Open Calendar\nSet volume to 20%'}))
  const result = await ask('Bring up my calendar and turn the volume to 20%')
  noJob(result)
  assert.equal(result.goal.state, 'planned')
  assert.deepEqual(result.goal.steps.map(s => [s.action,s.value,s.state]), [
    ['launch','Calendar','queued'], ['volume','20','queued']
  ])
  await hub.goalRunner.tick()
  assert.deepEqual(hub.state('mac').jobs, [])
  assert.deepEqual(executions, [])
})

for (const request of [
  'Open Calendar and go to https://reddit.com',
  'Open Safari and go to https://reddit.com then set volume to 25%',
  'Open Safari and Chrome and go to https://reddit.com'
]) {
  test('compound request avoids a partial action for “' + request + '”', async t => {
    const {hub,ask,executions} = fixture(t, () => ({question:'Which action should I take?',url:''}))
    noJob(await ask(request))
    assert.deepEqual(hub.state('mac').jobs, [])
    assert.deepEqual(executions, [])
  })
}

test('a remote browse-only grant permits named navigation, keeps app launch private, and can be revoked', async t => {
  const {hub,executions} = fixture(t, () => ({browser:'Safari',url:'https://www.reddit.com/'}))
  const {account} = hub.manage({op:'create', name:'Guest'})
  const {deviceId} = hub.pair({
    code:hub.createInvite(account.id).code, platform:'windows', name:'Guest phone', capabilities:['note']
  })
  const grant = capabilities => hub.share('mac', {deviceId:'mac',accountId:account.id,capabilities})
  const send = text => hub.ask(deviceId, {text,target:'mac'})
  grant(['browse'])
  noJob(await send('Open Safari'))
  const job = pending(await send('Open Safari and go to Reddit'), 'browse')
  assert.equal(job.from, deviceId)
  assert.equal(job.fromAccountName, 'Guest')
  grant([])
  assert.equal(hub.state('mac').jobs.find(j => j.id === job.id).status, 'cancelled')
  await assert.rejects(hub.resolve('mac', job.id, {status:'running'}), {status:409})
  assert.deepEqual(executions, [])
})
