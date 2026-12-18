// Disposable profiles only. No default home, LAN, outside services, helpers,
// recordings, model or real backup. The "transfer" is an allowlisted copy.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chmodSync,cpSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assertNotMoving,move,offlineMove,readiness,recordingKey} from '../hub/move-coordinator.js'
import {certificate} from '../hub/portable.js'
import {start} from '../hub/server.js'
import {fixture,reading} from './cloud-fixture.js'

const marker='coordinator-move.json',sourceTag='.move-source',keyFile='.recording-local'
const folders=['attachments','agent-workspaces','web-workspaces']
const payload=[marker,'luma.json','hub.key','hub.pem',...folders]
const privateFile={mode:0o600}
const read=(dir,name='luma.json')=>JSON.parse(readFileSync(join(dir,name),'utf8'))
const write=(dir,data,name='luma.json')=>writeFileSync(join(dir,name),JSON.stringify(data),privateFile)
function directory(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-move-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
function profile(fields={}){
  return {profile:{name:'Fixture'},accounts:[{id:'owner',role:'owner',name:'Fixture'}],
    devices:[],jobs:[],timers:[],notes:[],...fields}
}
function source(t,data=profile()){
  const dir=directory(t)
  write(dir,data)
  certificate(dir)
  return dir
}
function transfer(t,from){
  const dest=directory(t)
  for(const name of payload) if(existsSync(join(from,name)))
    cpSync(join(from,name),join(dest,name),{recursive:true,force:false,errorOnExist:true})
  return dest
}
const settings=dir=>({dir,hostPlatform:'linux',hosts:()=>[],port:0,lanPort:0,token:randomUUID(),
  instance:null,execute:null,assistAdapter:null,providerKey:null,think:null,sample:()=>reading,
  cloudSend:()=>assert.fail('No external traffic expected')})

test('readiness blocks active work across the entire pool without mentioning its contents',t=>{
  const dir=source(t)
  const active=[
    ...['running','pending'].map(status=>({jobs:[{status,value:'private'}]})),
    ...['queued','running','waiting'].map(state=>({chatRuns:[{state,self:'peer',text:'private'}]})),
    {goals:[{state:'active'}]},{schedules:[{status:'active',name:'private'}]},
    {timers:[{endsAt:Date.now()+60000}]}
  ]
  const idle=profile({schedules:[{status:'paused'}],goals:[{state:'complete'}],jobs:[{status:'done'}],
    chatRuns:[{state:'stopped'}],timers:[{endsAt:Date.now()-1}]})
  assert.equal(readiness(idle).ready,true)
  for(const state of [{sharing:true},{terminal:true},{invite:true}]) assert.equal(readiness(idle,state).ready,false)
  for(const work of active){
    const data=profile(work)
    write(dir,data)
    const result=readiness(data)
    assert.equal(result.ready,false)
    assert.equal(result.checks.filter(row=>!row.ok).length,1)
    assert.doesNotMatch(JSON.stringify(result),/private/)
    assert.throws(()=>move(dir,'prepare'),error=>!error.message.includes('private'))
    for(const name of [sourceTag,marker]) assert.equal(existsSync(join(dir,name)),false)
    assert.deepEqual(read(dir),data)
  }
})

test('the source alone can cancel and only an untouched restored copy can adopt',t=>{
  const from=source(t)
  const original=read(from)
  assert.throws(()=>move(from,'check'))
  move(from,'prepare')
  assert.throws(()=>move(from,'prepare'))
  assert.throws(()=>move(from,'adopt'))
  assert.throws(()=>assertNotMoving(from))
  for(const name of [sourceTag,marker]){
    const stat=statSync(join(from,name))
    assert.ok(stat.isFile())
    if(process.platform!=='win32') assert.equal(stat.mode & 0o077,0)
  }
  const restored=transfer(t,from)
  assert.throws(()=>move(restored,'cancel'))
  assert.throws(()=>assertNotMoving(restored))
  const before=read(from,marker)
  assert.match(before.digest,/^[a-f0-9]{64}$/)
  assert.equal(move(restored,'check'),move(from,'check'))
  assert.deepEqual(read(from,marker),before)
  assert.deepEqual(read(restored,marker),before)
  move(from,'cancel')
  assertNotMoving(from)
  assert.deepEqual(read(from),original)
  assert.equal(existsSync(join(from,sourceTag)),false)
  assert.throws(()=>move(from,'cancel'))
  move(from,'prepare')
  assert.equal(read(from,marker).digest,before.digest)
})

test('missing, modified, additional and linked files fail verification without unlocking the copy',t=>{
  const from=source(t)
  for(const folder of folders){
    mkdirSync(join(from,folder,'nested'),{recursive:true})
    writeFileSync(join(from,folder,'nested','asset'),Buffer.alloc(140000,1),privateFile)
  }
  move(from,'prepare')
  const asset=dir=>join(dir,'attachments','nested','asset')
  for(const change of [
    dir=>rmSync(join(dir,'agent-workspaces'),{recursive:true}),
    dir=>rmSync(join(dir,'hub.pem')),
    dir=>writeFileSync(asset(dir),Buffer.concat([Buffer.alloc(139999,1),Buffer.from([2])])),
    dir=>writeFileSync(join(dir,'web-workspaces','new'),Buffer.alloc(0)),
    dir=>linkSync(asset(dir),join(dir,'other')),
    dir=>write(dir,{...read(dir),profile:{name:'Changed'}}),
    dir=>write(dir,{...read(dir,marker),portal:'https://other.invalid'},marker),
    dir=>write(dir,{...read(dir,marker),digest:'0'.repeat(64)},marker)
  ]){
    const copy=transfer(t,from)
    change(copy)
    const unchanged=read(copy)
    for(const operation of ['check','adopt']) assert.throws(()=>move(copy,operation))
    assert.throws(()=>assertNotMoving(copy))
    assert.deepEqual(read(copy),unchanged)
  }
  const extra=transfer(t,from)
  writeFileSync(join(extra,keyFile),Buffer.alloc(32),privateFile)
  assert.throws(()=>move(extra,'adopt'))
  assert.throws(()=>assertNotMoving(extra))
  move(from,'check')
})

test('adoption preserves records, companion identity and TLS pin but resets local capabilities and consent',t=>{
  const data=profile({
    profile:{name:'Fixture',clipSync:true,autoClip:true,autoMedia:true,intelligence:true,model:'old'},
    network:'192.0.2.8',webOrigin:'http://192.0.2.8:9443',pool:{name:'Fixture',autoRun:true},
    devices:[{id:'direct',platform:'windows',host:'192.0.2.8',screenTrusted:true},
      {id:'remote',platform:'linux',cloudPin:'fixture-pin',screenTrusted:true}],
    shares:[{deviceId:'mac',accountId:'guest'},{deviceId:'remote',accountId:'guest'}],
    destinations:[{action:'note',target:'mac'}],assistAccounts:['owner'],screenLink:'local-peer',
    agentSettings:{enabled:true},agentConnectors:[{}],chatRoute:{},featureRoutes:[{}],
    noteWriterPreference:{provider:'fixture'},linkAttempts:[{}],
    notes:[{text:'Example'}],schedules:[{id:'paused',status:'paused',autoRun:true},{id:'done',status:'finished'}],
    cloud:{machineId:'fixture-registration'},usage:{owner:{requests:3}},chatRuns:[{state:'complete'}]
  })
  const from=source(t,data),pin=certificate(from).pin
  const originalKey=recordingKey(from)
  assert.ok(/^[\w-]{43}$/.test(originalKey))
  assert.ok(recordingKey(from)===originalKey)
  mkdirSync(join(from,'agent-workspaces'))
  writeFileSync(join(from,'agent-workspaces','example.txt'),'Synthetic document',privateFile)
  const instructions=move(from,'prepare')
  assert.doesNotMatch(instructions,/\.recording-local|\.move-source/)
  assert.ok(!instructions.includes(originalKey) && !JSON.stringify(read(from,marker)).includes(originalKey))
  const target=transfer(t,from)
  move(target,'check')
  move(target,'adopt')
  assertNotMoving(target)
  assert.throws(()=>move(target,'adopt'))
  assert.throws(()=>assertNotMoving(from))
  assert.deepEqual(read(from),data)
  assert.equal(certificate(target).pin,pin)
  assert.equal(readFileSync(join(target,'agent-workspaces','example.txt'),'utf8'),'Synthetic document')
  const next=read(target)
  for(const key of ['accounts','notes','usage','chatRuns','cloud']) assert.deepEqual(next[key],data[key])
  assert.deepEqual(next.devices,[{id:'direct',platform:'windows'},{id:'remote',platform:'linux',cloudPin:'fixture-pin'}])
  assert.deepEqual(next.shares,[data.shares[1]])
  assert.equal(next.network,null)
  assert.deepEqual(next.assistAccounts,[])
  assert.deepEqual(next.destinations,[])
  assert.equal(Object.hasOwn(next.pool,'autoRun'),false)
  assert.deepEqual(next.profile,{name:'Fixture',clipSync:false,autoClip:false,autoMedia:false,intelligence:false})
  assert.deepEqual(next.schedules,[{id:'paused',status:'paused',autoRun:false,needsConsent:true},data.schedules[1]])
  for(const key of ['webOrigin','screenLink','agentSettings','agentConnectors','chatRoute',
    'featureRoutes','noteWriterPreference','linkAttempts']) assert.ok(!(key in next),key)
  assert.equal(existsSync(join(target,keyFile)),false)
  const newKey=recordingKey(target)
  assert.ok(newKey && newKey!==originalKey && newKey===recordingKey(target))
  assert.ok(!JSON.stringify(next).includes(originalKey))
})

test('a missing TLS pair is allowed only when no direct installed device relies on it',t=>{
  for(const devices of [[],[{id:'fixture',platform:'linux',cloudPin:'fixture'}]]){
    const from=directory(t)
    write(from,profile({devices}))
    move(from,'prepare')
    const copy=transfer(t,from)
    move(copy,'check')
    move(copy,'adopt')
    assert.deepEqual(read(copy).devices,devices)
    assert.equal(existsSync(join(copy,'hub.key')),false)
  }
  const direct=directory(t)
  write(direct,profile({devices:[{id:'fixture',platform:'linux',host:'192.0.2.8'}]}))
  assert.throws(()=>move(direct,'prepare'))
  for(const missing of ['hub.pem','hub.key']){
    const dir=source(t)
    rmSync(join(dir,missing))
    assert.throws(()=>move(dir,'prepare'))
  }
})

test('invalid or shared recording keys stay untouched and unavailable',t=>{
  const dir=directory(t),path=join(dir,keyFile)
  writeFileSync(path,Buffer.alloc(31),privateFile)
  assert.equal(recordingKey(dir),undefined)
  assert.equal(statSync(path).size,31)
  writeFileSync(path,Buffer.alloc(32))
  if(process.platform!=='win32'){
    chmodSync(path,0o644)
    assert.equal(recordingKey(dir),undefined)
    chmodSync(path,0o600)
  }
  linkSync(path,join(dir,'linked'))
  assert.equal(recordingKey(dir),undefined)
})

test('a running coordinator blocks preparation, stopped snapshots block startup until adoption or cancellation',async t=>{
  const from=source(t)
  const running=await start(settings(from))
  const recording=randomUUID(),transcript=randomUUID()
  try{
    await assert.rejects(offlineMove(from,'prepare',running.port),/quit|stop/i)
    assertNotMoving(from)
    const folder=running.hub.noteFiles.root
    mkdirSync(folder,{recursive:true,mode:0o700})
    writeFileSync(join(folder,recording),'audio',privateFile)
    writeFileSync(join(folder,transcript),'words',privateFile)
    running.hub.data.notes.push({id:randomUUID(),text:'Remember this synthetic note',
      attachments:[{id:recording,name:'voice.m4a',kind:'audio',mime:'audio/mp4',size:5,transcript:{id:transcript,size:5}}]})
    running.hub.save()
  }finally{running.close()}
  await offlineMove(from,'prepare',0)
  const dest=transfer(t,from)
  for(const dir of [from,dest]){
    await assert.rejects(async()=>{
      const unexpected=await start(settings(dir))
      unexpected.close()
    },/move/i)
    await offlineMove(dir,'check',0)
  }
  await offlineMove(dest,'adopt',0)
  const adopted=await start(settings(dest))
  try{
    const note=adopted.hub.data.notes[0]
    assert.equal(note.text,'Remember this synthetic note')
    const get=data=>adopted.hub.noteFiles.handle(adopted.hub,'owner',note,{fileId:recording,...data})
    assert.equal(Buffer.from(get({action:'read',offset:0}).bytes,'base64url').toString(),'audio')
    assert.equal(get({action:'transcript',revision:transcript}).text,'words')
    assert.throws(()=>assertNotMoving(from))
  }finally{adopted.close()}
})

test('preparation finishing during startup blocks both early discovery and late setup races',async t=>{
  for(const phase of ['discovery','sampler']){
    const dir=source(t)
    let prepared=false
    const finishPreparation=()=>{
      if(prepared) return
      move(dir,'prepare')
      prepared=true
    }
    const options=settings(dir)
    if(phase==='discovery') options.think=async()=>{finishPreparation();return {available:false}}
    else options.sample=()=>{finishPreparation();return reading}
    await assert.rejects(async()=>{
      const unexpected=await start(options)
      unexpected.close()
    },/move/i,phase)
    assert.equal(prepared,true)
    move(dir,'check')
  }
})

test('only the local owner can check readiness and receive the machine-local Notes key',async t=>{
  const dir=source(t)
  const app=await start({...settings(dir),browserOrigin:'loopback'})
  t.after(()=>app.close())
  const origin='http://127.0.0.1:'+app.port
  const headers={authorization:'Bearer '+app.token}
  async function request(path,body,status=200,auth=headers,base=origin){
    const res=await fetch(base+'/v1/'+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
      headers:{...auth,...(body?{'content-type':'application/json',origin:base}:{})}})
    assert.equal(res.status,status,path)
    assert.equal(res.headers.get('cache-control'),'no-store')
    const result=await res.json()
    if(status!==200) assert.deepEqual(Object.keys(result),['error'])
    return result
  }
  await request('host/move',null,401,{})
  await request('organizer',{op:'draft'},401,{})
  await request('host/move',{op:'prepare'},404)
  await request('host/move',null,403,{...headers,origin:app.browserURL})
  assertNotMoving(dir)
  const report=()=>request('host/move')
  assert.equal((await report()).ready,true)
  const {link}=await request('browser/invite',{accountId:'owner'})
  const pending=await report()
  assert.equal(pending.ready,false)
  assert.ok(pending.checks.some(c=>!c.ok && /invit/i.test(c.label)))
  assert.ok(!JSON.stringify(pending).includes(link))
  const code=new URLSearchParams(new URL(link).hash.slice(1)).get('join')
  const pair=await fetch(app.browserURL+'/v1/pair',{method:'POST',
    headers:{origin:app.browserURL,'content-type':'application/json'},
    body:JSON.stringify({code,platform:'web',name:'Browser fixture',capabilities:[]})})
  assert.equal(pair.status,200)
  const cookie={cookie:pair.headers.get('set-cookie').split(';')[0]}
  assert.equal((await request('state',null,200,cookie,app.browserURL)).self,(await pair.json()).deviceId)
  await request('host/move',null,404,cookie,app.browserURL)
  await request('organizer',{op:'draft'},404,cookie,app.browserURL)
  assert.equal((await report()).ready,true)

  const draft=await request('organizer',{op:'draft'})
  assert.ok(/^[\w-]{43}$/.test(draft.recordingKey))
  assert.ok(recordingKey(dir)===draft.recordingKey)
  const note=(await request('organizer',{op:'create',kind:'notes',text:'[ ] Test'})).notes[0]
  const edited=await request('organizer',{op:'draft',id:note.id})
  assert.ok(edited.recordingKey===draft.recordingKey)
  const line=await request('organizer',{op:'draft',id:note.id,version:note.version,checkLine:0})
  for(const result of [line,await report(),await request('state'),await request('organizer',{op:'list'}),read(dir)]){
    assert.ok(!JSON.stringify(result).includes(draft.recordingKey))
    assert.ok(!('recordingKey' in result))
  }
})

test('an owner on the synthetic encrypted portal never receives the local recording key',async t=>{
  globalThis.location={origin:'https://fixture.invalid'}
  const {exchange}=await import('../site/public/workspace-pools.js').finally(()=>delete globalThis.location)
  const f=await fixture()
  t.after(f.close)
  const key=recordingKey(f.dir)
  assert.ok(key)
  const owner=await f.pair('owner','web')
  const {data:result}=await exchange(owner.peer,'organizer',{op:'draft'},undefined,f.send)
  assert.equal(result.autosave,true)
  assert.ok(!('recordingKey' in result) && !JSON.stringify(result).includes(key))
})
