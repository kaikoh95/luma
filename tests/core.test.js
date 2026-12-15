const catalog={apps:['Safari','Google Chrome','Visual Studio Code','System Settings','Calendar'],browsers:['Safari','Google Chrome']}
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hub } from '../hub/core.js'
import { desktop, duration, plan, validate } from '../hub/planner.js'
import { start } from '../hub/server.js'

function temporaryDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-core-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  return dir
}
const fixture = (t, options = {}) => new Hub(temporaryDirectory(t), {catalog,...options})
const basic=['note','timer','open_url','maps','clipboard']
function pair(hub, platform='windows', capabilities=basic) {
  return hub.pair({name:platform, platform, capabilities, clipSync:false, code:hub.createInvite().code})
}
const mac = {...catalog,id:'mac', platform:'macos', name:'Mac', online:true, capabilities:desktop}
const restrictedDesktop = {id:'phone', platform:'windows', name:'Office', online:false, capabilities:basic}
const windows = {id:'win', platform:'windows', name:'PC', online:true, capabilities:['window','launch','note']}
const parse = (text, target=mac) => plan(text, target, [mac, restrictedDesktop, windows])

test('planner turns familiar phrases into specific, reviewable values', () => {
  for (const [input, action, value, device] of [
    ['Hey Luma, could you please open Google Chrome?', 'launch', 'Google Chrome'],
    ['open Visual Studio Code', 'launch','Visual Studio Code'],
    ['launch Notepad', 'launch', 'Notepad', windows],
    ['open settings','launch','Settings', windows],
    ['open settings','launch','System Settings', mac],
    ['set the volume to 35 percent', 'volume','35'],
    ['mute volume', 'volume','0'],
    ['tile my window to the left', 'window','left'],
    ['maximize the window', 'window','maximize', windows],
    ['run shortcut Morning focus', 'shortcut', 'Morning focus'],
    ['take a quick note: Coffee\nTea', 'note','Coffee\nTea', restrictedDesktop],
    ['copy Hello world to the clipboard','clipboard','Hello world', restrictedDesktop],
    ['maps for Kyoto','maps','Kyoto', restrictedDesktop],
    ['directions to Kyoto Station','maps','Kyoto Station', restrictedDesktop],
    ['visit https://EXAMPLE.org/coffee','open_url','https://example.org/coffee'],
    ['set a 5 minute timer','timer','300'],
    ['start a timer for one hour and five minutes','timer','3900'],
    ['set a minute timer','timer','60'],
    ['set an hour timer','timer','3600'],
    ['timer 1h2m3s','timer','3723'],
    ['timer for 1.5 min','timer','90'],
    ['timer for 24 hours','timer','86400']
  ]) {
    const result = parse(input, device)
    assert.equal(result?.action, action, input)
    assert.equal(result.value, value, input)
    assert.ok(result.summary.length > 0, input)
  }
  assert.equal(duration(3662), '1 hour 1 minute 2 seconds')
})

test('planner respects target capabilities and rejects invalid arguments', () => {
  for (const [input, device] of [
    ['open Safari', restrictedDesktop], ['open Safari', windows], ['open Notepad', mac],
    ['volume 101%'], ['timer 0 seconds'], ['timer 1 day'], ['timer 25 hours'],
    ['open http://example.com'], ['visit https://user@example.org/'],
    ['run shortcut -test'], ['note ' + 'x'.repeat(1801)]
  ]) {
    assert.equal(parse(input, device)?.job, null, input)
  }
  assert.equal(validate('window','bottom',mac).job, null)
  assert.equal(validate('timer', 5, mac).job, null)
  assert.equal(validate('reminder','first\nsecond',restrictedDesktop).job, null)
  assert.equal(validate('note', 'a'.repeat(1800), restrictedDesktop).action, 'note')
  assert.match(parse('list my devices').reply, /Office · offline/)
  assert.match(parse('what can you do?',restrictedDesktop).reply, /timer/i)
  assert.doesNotMatch(parse('help',restrictedDesktop).reply, /volume/i)
  assert.match(parse('help',windows).reply, /Open Calculator/)
  assert.doesNotMatch(parse('help',windows).reply, /Calendar/)
  assert.equal(parse('compose an opera'), null)
})

test('pairing is one-use and time-limited, with platform-filtered actions', t => {
  const hub = fixture(t)
  const invite = hub.createInvite()
  const phone = {name:'My phone', platform:'linux', code:invite.code, capabilities:['note','launch','shortcut','note']}
  assert.throws(() => hub.pair({...phone, name:' '}), {status:400})
  assert.throws(() => hub.pair({...phone, capabilities:[]}), {status:400})
  const paired = hub.pair(phone)
  assert.deepEqual(hub.device(paired.deviceId).capabilities, ['note'])
  assert.throws(() => hub.pair(phone), {status:403})
  assert.equal(hub.authenticate(paired.token), paired.deviceId)
  const expired = hub.createInvite()
  expired.expires = Date.now() - 1
  assert.throws(() => hub.pair({...phone, code:expired.code}), {status:403})
  const pc = pair(hub, 'windows', ['note','launch','window','volume','shortcut','reminder'])
  assert.deepEqual(hub.device(pc.deviceId).capabilities.sort(), ['launch','note','window'])
  assert.equal(hub.device(pc.deviceId).online, true)
  hub.seen.set(pc.deviceId, Date.now() - 16_000)
  assert.equal(hub.device(pc.deviceId).online, false)
  assert.equal(hub.authenticate(pc.token), pc.deviceId)
  assert.equal(hub.device(pc.deviceId).online, true)
})

test('only participants see a request and only its target can claim and complete it', async t => {
  const hub = fixture(t)
  const sender = pair(hub, 'windows').deviceId
  const target = pair(hub).deviceId
  const {job} = await hub.ask(sender, {text:'Note green tea', target})
  assert.equal(job.status, 'pending')
  assert.equal(job.from, sender)
  assert.equal(job.target, target)
  assert.equal(hub.state(sender).jobs[0].id, job.id)
  assert.equal(hub.state(target).jobs[0].id, job.id)
  assert.deepEqual(hub.state('mac').jobs, [])
  await assert.rejects(hub.resolve(sender, job.id, {status:'running'}), {status:403})
  await assert.rejects(hub.resolve(target, job.id, {status:'cancelled'}), {status:403})
  await assert.rejects(hub.resolve(target, job.id, {status:'done'}), {status:409})
  await assert.rejects(hub.resolve(target, job.id, {status:'invalid'}), {status:400})
  const claim = await hub.resolve(target, job.id, {status:'running'})
  assert.equal(claim.job.status, 'running')
  await assert.rejects(hub.resolve(target, job.id, {status:'running'}), {status:409})
  await assert.rejects(hub.resolve(sender, job.id, {status:'cancelled'}), {status:409})
  const receipt = await hub.resolve(target, job.id, {status:'done', result:'  Saved.  '})
  assert.equal(receipt.job.status, 'done')
  assert.equal(hub.state(sender).jobs[0].result, 'Saved.')
  await assert.rejects(hub.resolve(target, job.id, {status:'failed'}), {status:409})
})

test('sender cancellation and target decline are terminal, including self requests', async t => {
  const hub = fixture(t)
  const phone = pair(hub).deviceId
  const own = (await hub.ask(phone, {text:'copy green tea'})).job
  assert.equal(own.target, phone)
  assert.equal(own.status, 'pending')
  await hub.resolve(phone, own.id, {status:'declined'})
  await assert.rejects(hub.resolve(phone, own.id, {status:'running'}), {status:409})
  const target = pair(hub,'windows').deviceId
  const sent = (await hub.ask(phone, {text:'note coffee',target})).job
  await hub.resolve(phone, sent.id, {status:'cancelled'})
  await assert.rejects(hub.resolve(target, sent.id, {status:'running'}), {status:409})
  assert.deepEqual(hub.state('mac').notes, [])
  assert.deepEqual(hub.state(phone).jobs.map(j => j.status), ['cancelled','declined'])
})

test('Local dashboard Mac side effects wait for approval and concurrent claims execute only once', async t => {
  let finish
  const calls = []
  const hub = fixture(t, {execute: payload => new Promise(resolve => { calls.push(payload); finish = resolve })})
  const send = async text => (await hub.ask('mac', {text,target:'mac'})).job
  const job = await send('Open Safari')
  assert.equal(calls.length, 0)
  const run = hub.resolve('mac', job.id, {status:'running'})
  assert.deepEqual(calls, [{action:'launch', value:'Safari'}])
  await assert.rejects(hub.resolve('mac', job.id, {status:'running'}), {status:409})
  await assert.rejects(hub.resolve('mac', job.id, {status:'done'}), {status:403})
  finish({ok:true,result:'Opened.'})
  assert.equal((await run).job.status, 'done')
  assert.equal(calls.length, 1)
  const failed = await send('Open Calendar')
  const second = hub.resolve('mac', failed.id, {status:'running'})
  finish({ok:false,result:'Calendar is unavailable.'})
  assert.equal((await second).job.status, 'failed')
  assert.equal(hub.state('mac').jobs[0].result, 'Calendar is unavailable.')
})

test('local notes and timers persist, stay local and can be removed independently', async t => {
  const dir = temporaryDirectory(t)
  const hub = new Hub(dir)
  const {deviceId,token} = pair(hub)
  assert.deepEqual(hub.device('mac').capabilities, ['note','timer'])
  for (const text of ['Note tea leaves', 'Timer 3 minutes']) {
    const {job} = await hub.ask(deviceId, {text,target:'mac'})
    assert.equal(job.status, 'done')
    await assert.rejects(hub.resolve('mac', job.id, {status:'running'}), {status:409})
  }
  const restored = new Hub(dir)
  assert.equal(restored.authenticate(token), deviceId)
  const state = restored.state('mac')
  assert.equal(state.notes[0].text, 'tea leaves')
  assert.equal(state.timers[0].seconds, 180)
  const remote = restored.state(deviceId)
  for (const key of ['notes','timers','profile']) assert.ok(!(key in remote))
  assert.ok(remote.devices.every(d => !('hash' in d) && !('token' in d)))
  restored.edit({kind:'history'})
  for (const kind of ['notes','timers']) {
    assert.equal(restored.state('mac')[kind].length, 1)
    restored.edit({kind, id:state[kind][0].id})
    assert.equal(restored.state('mac')[kind].length, 0)
  }
  assert.equal(restored.state('mac').jobs.length, 0)
})

test('expired and interrupted work gets a terminal status and cannot be re-run', async t => {
  const hub = fixture(t)
  const target = pair(hub).deviceId
  const send = async () => (await hub.ask('mac', {text:'Note green tea',target})).job
  const pending = await send()
  const claimed = await send()
  await hub.resolve(target, claimed.id, {status:'running'})
  hub.edit({kind:'history'})
  assert.equal(hub.state('mac').jobs.length, 2)
  pending.createdAt = new Date(Date.now() - 25 * 3600_000).toISOString()
  claimed.startedAt = new Date(Date.now() - 6 * 60_000).toISOString()
  assert.deepEqual(hub.state('mac').jobs.map(j => j.status), ['failed','expired'])
  for (const job of [pending, claimed]) {
    await assert.rejects(hub.resolve(target, job.id, {status:'running'}), {status:409})
  }
})

test('optional local model returns chat or validated proposals, never direct execution', async t => {
  const outputs = [
    {action:'chat',reply:' Hello '},
    {action:'timer',value:'90'},
    {action:'timer',value:'100000'},
    {action:'shortcut',value:'Morning'},
    {action:'open_url',value:'https://example.org'}
  ]
  const hub = fixture(t, {
    execute: () => assert.fail('A proposal must wait for approval'),
    think: async ({capabilities}) => {
      assert.ok(!capabilities.includes('shortcut') && !capabilities.includes('open_url'))
      if (!outputs.length) throw new Error('Unavailable')
      return outputs.shift()
    }
  })
  const ask = () => hub.ask('mac', {text:'I could use some help today'})
  assert.equal((await ask()).reply, 'Hello')
  for (let i=0; i<5; i++) assert.equal((await ask()).job, null)
  assert.equal(hub.state('mac').jobs.length, 0)
  assert.equal((await hub.ask('mac', {text:'Note tea'})).job.action, 'note')
})

test('clipboard opt-in is per-device, with bounded, expiring shared entries and global deletion', t => {
  const hub = fixture(t)
  const phone = pair(hub).deviceId
  assert.equal(hub.state(phone).clipSync, false)
  assert.throws(() => hub.clipboard(phone, {text:'hello'}), {status:403})
  hub.clipboard('mac', {enabled:true})
  hub.clipboard('mac', {auto:true})
  hub.clipboard('mac', {text:'hello'})
  assert.deepEqual(hub.state(phone).clips, [])
  hub.clipboard(phone, {enabled:true})
  assert.equal(hub.state(phone).clips[0].text, 'hello')
  for (const text of [' ', 'x'.repeat(1801)]) {
    assert.throws(() => hub.clipboard(phone, {text}), {status:400})
  }
  for (let i=0; i<51; i++) hub.clipboard(phone, {text:'tea ' + i})
  hub.clipboard(phone, {text:'tea 50'})
  const state = hub.state('mac')
  assert.equal(state.clips.length, 50)
  assert.equal(state.clips.at(-1).text, 'tea 1')
  assert.equal(state.clips[0].from, phone)
  hub.clipboard('mac', {delete:state.clips[0].id})
  assert.equal(hub.state(phone).clips[0].text, 'tea 49')
  hub.data.clips[0].createdAt = new Date(Date.now() - 91*86400000).toISOString()
  assert.equal(hub.state(phone).clips[0].text, 'tea 48')
  hub.clipboard('mac', {enabled:false})
  assert.equal(hub.state('mac').profile.autoClip, false)
  assert.deepEqual(hub.state('mac').clips, [])
  assert.equal(hub.state(phone).clips.length, 50)
  hub.clipboard('mac', {enabled:true})
  hub.clipboard('mac', {clear:true})
  assert.deepEqual(hub.state(phone).clips, [])
})

// The HTTPS client trusts only the test hub's ephemeral certificate. Its identity
// check uses the exact leaf fingerprint distributed by the pairing invitation.
function peerRequest(origin, pin, ca, token) {
  return (path, data, status=200) => new Promise((resolve, reject) => {
    const client = request(new URL('/v1/' + path, origin), {
      ca, agent:false,
      checkServerIdentity(_host, cert) {
        const actual = cert.fingerprint256.replaceAll(':','').toLowerCase()
        return actual === pin ? undefined : new Error('Certificate differs from invitation')
      },
      method:data === undefined ? 'GET' : 'POST',
      headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})}
    }, response => {
      response.setEncoding('utf8')
      let body = ''
      response.on('data', chunk => { body += chunk })
      response.on('error', reject)
      response.on('end', () => {
        try {
          assert.equal(response.statusCode, status, path + ' ' + response.statusCode)
          assert.equal(response.headers['cache-control'], 'no-store')
          const value = JSON.parse(body)
          if (status >= 400) assert.equal(typeof value.error,'string')
          resolve(value)
        } catch (error) { reject(error) }
      })
    })
    client.on('error', reject)
    client.end(JSON.stringify(data))
  })
}

test('HTTP dashboard and paired HTTPS client exchange approved actions on loopback', {timeout:15_000}, async t => {
  const dir = temporaryDirectory(t)
  const server = await start({
    dir, port:0, lanPort:0, hosts:() => [{name:'test',host:'127.0.0.1'}],
    execute:null, think:null
  })
  try {
    const root = 'http://127.0.0.1:' + server.port
    const dashboard = async (path, data, expected=200) => {
      const response = await fetch(root + '/v1/' + path, {
        method:data === undefined ? 'GET' : 'POST',
        headers:{Authorization:'Bearer ' + server.token, 'Content-Type':'application/json'},
        body:JSON.stringify(data)
      })
      assert.equal(response.status, expected, path + ' ' + response.status)
      return response.json()
    }
    assert.equal((await fetch(root + '/health')).status, 200)
    assert.equal((await fetch(root + '/v1/state')).status, 401)
    assert.equal((await dashboard('state')).network, null)
    await dashboard('ask', {text:''}, 400)
    await dashboard('ask', {text:'note tea',target:'unpaired'}, 404)
    await dashboard('invite', {host:'not-the-test-address'}, 409)
    const createDevice = async platform => {
      const {link,qr,expires} = await dashboard('invite', {})
      assert.match(qr, /^data:image\/png;base64,/)
      assert.ok(expires > Date.now())
      const invite = new URL(link)
      assert.equal(invite.protocol, 'luma:')
      assert.equal(invite.host, 'pair')
      const {url,pin,code} = Object.fromEntries(invite.searchParams)
      assert.match(url, /^https:\/\/127\.0\.0\.1:\d+$/)
      assert.match(pin, /^[0-9a-f]{64}$/)
      const ca = readFileSync(join(dir,'hub.pem'))
      const publicApi = peerRequest(url,pin,ca)
      await publicApi('state', undefined, 401)
      const enrollment = {platform, clipSync:false, name:'Test ' + platform, code, capabilities:['note','timer']}
      const {token, deviceId} = await publicApi('pair', enrollment)
      await publicApi('pair', enrollment, 403)
      return {id:deviceId, api:peerRequest(url,pin,ca,token)}
    }
    const phone = await createDevice('windows')
    const tablet = await createDevice('windows')
    assert.equal((await phone.api('state')).self, phone.id)
    assert.equal((await dashboard('state')).devices.length, 3)
    const unsupported = await phone.api('ask', {text:'Open Safari', target:tablet.id})
    assert.equal(unsupported.job, null)
    const {job} = await phone.api('ask', {text:'Note meeting',target:tablet.id})
    const route = 'jobs/' + job.id + '/resolve'
    assert.equal((await tablet.api('state')).jobs[0].status, 'pending')
    assert.deepEqual((await dashboard('state')).jobs, [])
    await phone.api(route, {status:'running'}, 403)
    assert.equal((await tablet.api(route, {status:'running'})).job.status, 'running')
    await tablet.api(route, {status:'done', result:'Saved locally'})
    assert.equal((await phone.api('state')).jobs[0].result, 'Saved locally')
    await tablet.api(route, {status:'running'}, 409)

    await phone.api('clipboard', {enabled:true})
    await phone.api('clipboard', {text:'Fresh tea'})
    assert.deepEqual((await tablet.api('state')).clips, [])
    await tablet.api('clipboard', {enabled:true})
    const [clip] = (await tablet.api('state')).clips
    assert.equal(clip.from, phone.id)
    assert.equal(clip.text, 'Fresh tea')
    await tablet.api('clipboard', {delete:clip.id})
    assert.deepEqual((await phone.api('state')).clips, [])

    const pending = await dashboard('ask', {text:'timer 30 seconds',target:phone.id})
    await dashboard('unpair', {id:phone.id})
    await phone.api('state', undefined, 401)
    const state = await dashboard('state')
    assert.equal(state.jobs.find(j => j.id === pending.job.id).status, 'cancelled')
    assert.equal((await tablet.api('unpair', {})).ok, true)
    assert.deepEqual((await dashboard('state')).devices.map(d => d.id), ['mac'])
  } finally {
    server.close()
  }
})
