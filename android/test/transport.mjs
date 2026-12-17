import { start } from '../../tests/apple-fixture.js'
import { seal, unseal } from '../../hub/cloud.js'
import { createHash } from 'node:crypto'
import { cloudFixture } from '../../ios/Tests/cloudFixture.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'luma-android-'))
const studio = '/Applications/Android Studio.app/Contents/jbr/Contents/Home'
const jdk = process.env.JAVA_HOME || (existsSync(studio) ? studio : null)
async function run(tool, args, input) {
  const child = spawn(jdk ? join(jdk, 'bin', tool) : tool, args, { cwd, stdio:['pipe','pipe','inherit'] })
  const exited = once(child, 'exit')
  if (input) child.stdin.write(input)
  else if (!args.includes('app.luma.CloudTaskTest')) child.stdin.end()
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith('TEST_RECOVERY_BOX ')) {
      const pin='a'.repeat(64), token='t'.repeat(43)
      const key=createHash('sha256').update(token).digest('hex')
      const {op,data,token:identity}=unseal(line.slice('TEST_RECOVERY_BOX '.length),key,pin,'request')
      assert.equal(identity,token)
      const {chatId,turnId}=data
      if (op==='sessions') {
        assert.deepEqual(data,{op:'pause',chatId,turnId})
        checkpoint={chatId,turnId}
      } else {
        assert.equal(op,'ask')
        assert.notEqual(turnId,checkpoint.turnId)
        assert.deepEqual(data,{chatId:checkpoint.chatId,turnId,agent:true,steer:false,background:true,
          target:'mac',advise:true,text:'Only the remaining work',agentRevision:'fixture-revision',resumeTurnId:checkpoint.turnId})
        recovered=true
      }
      continue
    }
    if (line.startsWith('TEST_WATCH_BOX ')) {
      const pin = 'a'.repeat(64), token = 't'.repeat(43)
      const key = createHash('sha256').update(token).digest('hex')
      const { request, op, data, token:identity } = unseal(line.slice(15), key, pin, 'request')
      const { chatId, turnId } = data
      assert.equal(op, 'sessions')
      assert.equal(identity, token)
      assert.deepEqual(data, { op:'watch', chatId, turnId, after:0 })
      const session = { chatId, turnId, state:'running', agent:{live:true,serial:1} }
      const events = [{seq:1,kind:'progress',text:'Planning step 1',state:'running'}]
      child.stdin.write(seal({request,status:200,data:{session,events,cursor:1,ended:false}},key,pin,'response') + '\n')
      continue
    }
    if (line === 'TEST_WATCH_HELD') {
      for (let i=0; i<150 && !app.hub.sessions.events.readers.size; i++) await new Promise(resolve=>setTimeout(resolve,20))
      child.stdin.write((app.hub.sessions.events.readers.size ? 'held' : 'absent')+'\n')
      continue
    }
    if (line.startsWith('TEST_CLOUD ')) {
      try { child.stdin.write(cloudFixture(line.slice(11))) }
      catch (error) { child.kill(); throw error }
      continue
    }
    if (line === 'TEST_REMOTE_READY') {
      const member = (await owner('state')).accounts.find(a => a.role === 'member')
      const {link} = await owner('invite', {accountId:member.id})
      child.stdin.end(link + '\n')
      continue
    }
    if (line === 'TEST_CHOICE_READY') {
      const state = await owner('state')
      const member = state.accounts.find(a => a.role === 'member')
      await owner('shares',{deviceId:'mac',accountId:member.id,capabilities:['note']})
      continue
    }
    if (line !== 'TEST_GRANT_READY') { console.log(line); continue }
    const view = await owner('state')
    const phone = view.devices.find(d => d.shared && d.name === 'Test Android')
    assert.equal(phone?.accountName, 'Household test')
    assert.deepEqual(phone?.capabilities, ['note'])
    const report = view.pool.machines.find(m => m.id === phone.id)
    assert.ok(report && !report.metrics && !report.usage && !report.series)
    assert.ok(!view.clips.some(clip => clip.text === 'This is shared'))
    const request = await owner('ask', {target:phone.id, text:'Note shared phone test'})
    assert.equal(request.job.status, 'pending')
  }
  const [code] = await exited
  if (code !== 0) throw new Error(tool + ' failed')
}

let app, checkpoint, recovered=false
async function owner(path, body) {
  const response = await fetch('http://127.0.0.1:' + app.port + '/v1/' + path, {
    method: body ? 'POST':'GET',
    headers:{'content-type':'application/json', authorization:'Bearer ' + app.token},
    body: body ? JSON.stringify(body) : undefined
  })
  assert.equal(response.ok, true, 'Owner request failed for ' + path)
  return response.json()
}
try {
  await run('javac', ['-d',dir,'src/app/luma/AccessGuide.java','src/app/luma/Pairing.java','src/app/luma/ClipTransfer.java','src/app/luma/PinnedHttps.java','src/app/luma/ScreenLink.java','src/app/luma/ChatSession.java','src/app/luma/ResourceReading.java','src/app/luma/RemoteApproval.java','src/app/luma/TaskBox.java','test/CloudTaskTest.java','test/TransportTest.java','test/ScreenLinkTest.java',
    'src/app/luma/CopyPolicy.java','src/app/luma/CloudClips.java','src/app/luma/ScreenRequest.java','test/PhoneSharingTest.java',
    'src/app/luma/WorkspacePolicy.java','src/app/luma/PhoneAI.java','src/app/luma/AgentUsage.java','test/AgentUsageTest.java','src/app/luma/AgentProgress.java','test/AgentProgressTest.java'])
  await run('java', ['-cp',dir,'app.luma.PhoneSharingTest'])
  await run('java', ['-cp',dir,'app.luma.AgentUsageTest'])
  await run('java', ['-cp',dir,'app.luma.ScreenLinkTest'])
  await run('java', ['-cp',dir,'app.luma.CloudTaskTest'])
  assert.ok(recovered)
  // Keep the production runner and TLS route. Only the on-device language model is a fixture.
  let checkpoints = 0, continuations = 0
  const think = async ({ text }, args, signal) => {
    if (args?.includes('--check')) return { available: true }
    if (args?.includes('--agent')) {
      const request = JSON.parse(text)
      if (request.goal === 'Prepare a checkpoint greeting') {
        if (request.continued) {
          assert.equal(request.followUp,'Give me just the verified number')
          assert.ok(request.verified.some(value=>value.includes('42')))
          continuations++
          return {tool:'finish',input:'{}',answer:'Verified number 42'}
        }
        if (request.round===1) {
          checkpoints++
          return {tool:'math.calculate',input:'{"expression":"6*7"}',answer:''}
        }
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
        return {tool:'finish',input:'{}',answer:'Should never reach the client'}
      }
      if (request.goal === 'Compose the held greeting')
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
      else await new Promise(resolve=>setTimeout(resolve,850))
      return {tool:'finish',input:'{}',answer:'Verified fixture answer'}
    }
    if (text === 'A gentle greeting') return { action: 'chat', reply: 'Good morning' }
    if (text === 'Hold this thought') {
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
      return {action:'chat',reply:'This response should be discarded'}
    }
    if (text === 'Recover my greeting') {
      await new Promise(resolve=>setTimeout(resolve,750))
      return {action:'chat',reply:'Here is your reply'}
    }
    if (!args?.includes('--write')) throw new Error('Unexpected model request')
    return { reply: text.startsWith('Produce') ? 'Final fixture draft' : 'A test draft or review' }
  }
  const options = {port:0, lanPort:0, hosts: () => [{host:'127.0.0.1'}], execute:null, sample:()=>({cores:4, memoryTotalBytes:8000000000,memoryAvailableBytes:6000000000}), think}
  app = await start({dir,...options})
  await owner('accounts', {op:'rename', accountId:'owner', name:'Fixture owner'})
  const { account } = await owner('accounts', {op:'create', name:'Household test'})
  await owner('clipboard', {enabled:true})
  await owner('clipboard', {text:'Owner clipboard item'})
  const { link } = await owner('invite', {accountId:account.id})
  await run('java', ['-cp', dir, 'app.luma.TransportTest'], link + '\n')
  app.close()
  // The existing transport suite can consume nearly a full minute of the
  // per-address budget. Keep owner progress reads on an isolated fixture.
  app = await start({dir:join(dir,'progress'),...options})
  const live = await owner('invite', {accountId:'owner'})
  await run('java', ['-cp', dir, 'app.luma.AgentProgressTest'], live.link + '\n')
  assert.equal(checkpoints,1)
  assert.equal(continuations,1)
} finally {
  app?.close()
  await rm(dir, {recursive:true, force:true})
}
