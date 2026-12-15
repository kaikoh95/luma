import { start } from '../../hub/server.js'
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

let app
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
    'src/app/luma/AgentUsage.java','test/AgentUsageTest.java'])
  await run('java', ['-cp',dir,'app.luma.AgentUsageTest'])
  await run('java', ['-cp',dir,'app.luma.ScreenLinkTest'])
  await run('java', ['-cp',dir,'app.luma.CloudTaskTest'])
  // Keep the production runner and TLS route. Only the on-device language model is a fixture.
  const think = async ({ text }, args, signal) => {
    if (args?.includes('--check')) return { available: true }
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
  app = await start({dir, port:0, lanPort:0, hosts: () => [{host:'127.0.0.1'}], execute:null, sample:()=>({cores:4, memoryTotalBytes:8000000000,memoryAvailableBytes:6000000000}), think})
  await owner('accounts', {op:'rename', accountId:'owner', name:'Fixture owner'})
  const { account } = await owner('accounts', {op:'create', name:'Household test'})
  await owner('clipboard', {enabled:true})
  await owner('clipboard', {text:'Owner clipboard item'})
  const { link } = await owner('invite', {accountId:account.id})
  await run('java', ['-cp', dir, 'app.luma.TransportTest'], link + '\n')
} finally {
  app?.close()
  await rm(dir, {recursive:true, force:true})
}
