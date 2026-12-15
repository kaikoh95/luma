// Opt in with LUMA_TAILSCALE_SMOKE=1 node tests/tailscale-smoke.js
// One temporary hub and one test client on this same Mac. No peer discovery.
import assert from 'node:assert/strict'
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {interfaces, isTailscaleIPv4, start} from '../hub/server.js'

function request(origin, path, token, data, tls) {
  const transport = tls ? https : http
  const headers = {}
  if (token) headers.Authorization = 'Bearer '+token
  if (data) headers['Content-Type'] = 'application/json'
  return new Promise((resolve,reject) => {
    const req = transport.request(new URL('/v1/'+path,origin), {
      ...tls, method:data?'POST':'GET', headers, agent:false,
      signal:AbortSignal.timeout(8000)
    }, async response => {
      try {
        assert.equal(response.statusCode,200)
        let body=''
        response.setEncoding('utf8')
        for await (const chunk of response) body+=chunk
        resolve(JSON.parse(body))
      } catch (error) { reject(error) }
    })
    req.on('error',reject)
    req.end(data ? JSON.stringify(data) : undefined)
  })
}

let stage='checking this Mac’s Tailscale interface'
async function smoke() {
  const nic=interfaces().find(i=>i.kind==='tailscale' && isTailscaleIPv4(i.host))
  if (!nic) throw new Error('No verified local Tailscale address.')
  const dir=await mkdtemp(join(tmpdir(),'luma-tail-smoke-'))
  let app
  try {
    stage='starting an isolated hub'
    app=await start({dir,port:0,lanPort:0,execute:null,think:null,hosts:()=>[nic],
      token:randomBytes(32).toString('base64url'),instance:null})
    const local=(path,body)=>request('http://127.0.0.1:'+app.port,path,app.token,body)
    assert.equal((await local('state')).managedDevices.length,0)
    stage='creating a test account and a single-address invitation'
    const {account}=await local('accounts',{op:'create',name:'Smoke test member'})
    const {link}=await local('invite',{host:nic.host,accountId:account.id})
    const invitation=new URL(link)
    assert.equal(invitation.protocol,'luma:')
    assert.equal(invitation.hostname,'pair')
    const origin=new URL(invitation.searchParams.get('url'))
    assert.equal(origin.protocol,'https:')
    assert.equal(origin.hostname,nic.host)
    assert.ok(origin.port && !origin.username && !origin.password)
    const pin=Buffer.from(invitation.searchParams.get('pin'),'hex')
    assert.equal(pin.length,32)
    let verified=0
    const tls={
      localAddress:nic.host, family:4, minVersion:'TLSv1.2',
      ca:await readFile(join(dir,'hub.pem')), rejectUnauthorized:true,
      checkServerIdentity(host,cert) {
        const actual=createHash('sha256').update(cert.raw).digest()
        if (host!==nic.host || !timingSafeEqual(pin,actual)) return new Error('Pin mismatch.')
        verified++
      }
    }
    stage='pairing over certificate-pinned HTTPS'
    const device=await request(origin,'pair',null,{code:invitation.searchParams.get('code'),
      name:'Temporary client',platform:'windows',capabilities:['note']},tls)
    assert.ok(device.token && device.deviceId && verified===1)
    const client=(path,data)=>request(origin,path,device.token,data,tls)
    stage='checking account-scoped device and request state'
    const member=await client('state')
    assert.equal(member.account.id,account.id)
    assert.equal(member.account.role,'member')
    assert.deepEqual(member.devices.map(d=>d.id),[device.deviceId])
    const {job}=await client('ask',{text:'Note temporary test',target:member.self})
    assert.equal(job.status,'pending')
    assert.equal((await client('state')).jobs[0].id,job.id)
    const owner=await local('state')
    assert.deepEqual(owner.activeNetworks,[nic.host])
    assert.deepEqual(owner.devices.map(d=>d.id),['mac'])
    assert.equal(owner.jobs.length,0)
    await client('jobs/'+job.id+'/resolve',{status:'cancelled'})
    stage='unpairing and closing the temporary listener'
    await client('unpair',{})
    await nextTurn()
    const after=await local('state')
    assert.equal(after.managedDevices.length,0)
    assert.deepEqual(after.activeNetworks,[])
    assert.equal(verified,6)
  } finally {
    app?.close()
    await rm(dir,{recursive:true,force:true})
  }
}

if (process.env.LUMA_TAILSCALE_SMOKE!=='1') {
  console.log('Skipped. Set LUMA_TAILSCALE_SMOKE=1 to test this Mac’s verified Tailscale address.')
} else {
  try {
    await smoke()
    console.log('Passed on this Mac’s own Tailscale IPv4 address. Pinned pairing, account isolation, request cancellation, unpair and cleanup verified.')
  } catch {
    // Never print request details, diagnostic objects, pairing links or credentials.
    console.error('Tailscale smoke failed while '+stage+'.')
    process.exitCode=1
  }
}
