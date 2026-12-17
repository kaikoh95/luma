// Run with "node ios/Tests/check.mjs" on macOS after installing hub dependencies.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { start } from '../../tests/apple-fixture.js'
import { cloudFixture } from './cloudFixture.mjs'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'LumaTest-'))
const binary = join(dir, 'ProtocolSmoke')
let server
try {
  await promisify(execFile)('swiftc', [
    '-swift-version', '6', 'Tests/ProtocolSmoke.swift', 'Luma/Routing.swift', 'Luma/Actions.swift', 'Luma/Resources.swift', 'Luma/CloudTask.swift', 'Luma/Protocol.swift', 'Luma/Hub.swift', '-o', binary
  ], {cwd})
  const responses = ['Draft', 'Check the time', 'Meet at eleven']
  const continuations = []
  server = await start({
    dir, port: 0, lanPort: 0, hosts: () => [{name: 'Test', host: '127.0.0.1'}],
    execute: null, sample: () => ({cores:4, cpuPercent:20, memoryTotalBytes:8000000000, memoryAvailableBytes:5000000000}),
    think: async (request, args, signal) => {
      if (args?.[0] === '--check') return { available: true }
      if (args?.[0] === '--agent') {
        const plan = JSON.parse(request.text)
        assert.equal(plan.goal, 'List the files and wait to summarize them.')
        if (plan.continued) {
          continuations.push(plan.followUp)
          return {tool:'finish', input:'{}', answer:'Checked the existing result.'}
        }
        if (!plan.completed.length) return {tool:'files.list', input:'{}', answer:''}
        await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}))
        return {tool:'finish', input:'{}', answer:'Obsolete response.'}
      }
      if (request.text === 'Describe a covered bridge') {
        await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}))
        return {action:'chat',reply:'A stale answer'}
      }
      return { reply: responses.shift() }
    }
  })
  const dashboard = async (route, data) => {
    const res = await fetch('http://127.0.0.1:' + server.port + '/v1/' + route, {
      method: 'POST', headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
    if (!res.ok) throw new Error('Test dashboard request failed at ' + route)
    return res.json()
  }
  const {account} = await dashboard('accounts', {op:'create', name:'Test member'})
  const {link} = await dashboard('invite', {accountId:'owner'})
  await new Promise((resolve, reject) => {
    const smoke = execFile(binary, [join(cwd,'Shared/orb.png')], {cwd: dir, timeout: 60000}, (error, output) => {
      if (error) reject(error)
      else { console.log(output.trim().split('\n').at(-1)); resolve() }
    })
    // Each new invitation replaces the previous one. Wait until the first client has paired.
    const events = createInterface({input:smoke.stdout})
    events.on('line', line => {
      if (line.startsWith('TEST_CLOUD ')) {
        try { smoke.stdin.write(cloudFixture(line.slice(11))) }
        catch (error) { smoke.kill(); reject(error) }
      }
      if (line === 'phone-question') {
        // Simulate a ready on-device model while running the real coordinator
        // and iOS job protocol on a Mac without Apple Intelligence.
        const phone = server.hub.state('mac').devices.find(d=>d.platform === 'ios' && d.accountId === 'owner')
        assert.ok(phone && !phone.capabilities.includes('ask_ai'))
        server.hub.pool.record(phone.id, {phoneScreen:true, capabilities:[...phone.capabilities,'ask_ai'],mobileAI:{apple:true}})
        const turn = {chatId:randomUUID(),turnId:randomUUID()}
        dashboard('ask',{text:'Ask device AI Rewrite this, then open Maps tomorrow', target:phone.id, ...turn})
          .then(async ({job})=>{
            await dashboard('sessions',{op:'requestPhoneScreen', ...turn, jobId:job.id})
            smoke.stdin.write(job.id + '\n')
          })
          .catch(error=>{smoke.kill(); reject(error)})
      }
      if (line === 'owner-invite') {
        dashboard('invite', {accountId:'owner'})
          .then(next => smoke.stdin.end(next.link + '\n'))
          .catch(error => { smoke.kill(); reject(error) })
      }
      if (line === 'member-invite') {
        dashboard('invite', {accountId:account.id})
          .then(next => smoke.stdin.write(next.link + '\n'))
          .catch(error => { smoke.kill(); reject(error) })
      }
    })
    smoke.stdin.write(link + '\n')
  })
  assert.deepEqual(responses, [])
  assert.deepEqual(continuations, ['Keep the summary brief.'])
  assert.deepEqual(server.hub.state('mac').notes, [])
  assert.deepEqual(server.hub.state('mac').goals, [])
} finally {
  server?.close()
  await rm(dir, {force: true, recursive: true})
}
