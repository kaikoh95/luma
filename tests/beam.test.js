import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {createConnection} from 'node:net'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {Beams,beamURL} from '../hub/beam.js'
import {beamPackets,sendBeam} from '../hub/beam-host.js'
import {beamRequest} from '../hub/beam-turn.js'

const address='https://beam-fixture.test/results?q=red#summary'
const chat=()=>randomUUID()
const awaitResult=()=>{
  const result=Promise.withResolvers()
  return {...result,wait:()=>Promise.race([result.promise,delay(2000,undefined,{ref:false}).then(()=>{throw Error('Fixture reply timed out')})])}
}

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'beam-test-'))
  const appRoot=join(dir,'Applications')
  await mkdir(join(appRoot,'Google Chrome.app'),{recursive:true})
  const hub={data:{},identity:id=>({id:id==='member'?'member':'owner'}),device:()=>({name:'Fixture Mac'}),save(){}}
  const beam=new Beams(hub,dir,{home:dir,location:appRoot,platform:'darwin'})
  if(process.platform==='win32'){t.skip('Native fixtures use a local Unix socket');await rm(dir,{recursive:true,force:true});return}
  await beam.start()
  const created=new Map(),calls=[],profile=randomUUID()
  let count=0,socket,hook
  async function connect(code){
    socket=createConnection(beam.route)
    const ready=awaitResult()
    socket.on('error',ready.reject)
    beamPackets(socket,async message=>{
      if(message.type==='hello' || message.type==='error') return ready.resolve(message)
      if(message.type!=='command') return
      calls.push(message)
      if(hook && await hook(message,socket)) return
      const tab=created.get(message.tab)
      const emit=value=>sendBeam(socket,{type:'result',id:message.id,status:'ok',value})
      if(message.op==='open'){
        const id=++count
        created.set(id,{url:message.url,title:'Fixture '+id,headings:['Ready'],pageText:['The result is available.'],
          controls:[{ref:0,role:'button',label:'Show results',op:'click'}]})
        emit({id,window:1})
      }else if(message.op==='inspect') emit({...tab,revision:randomUUID()})
      else if(message.op==='act'){
        tab.headings=['Results verified']
        emit(true)
      }else emit(true)
    },()=>socket.destroy())
    sendBeam(socket,{type:'hello',profile,name:'Fixture',code})
    return ready.wait()
  }
  const {code}=beam.install('chrome')
  assert.equal((await connect(code)).type,'hello')
  t.after(async()=>{socket.destroy();beam.close();await rm(dir,{recursive:true,force:true})})
  return {beam,profile,created,calls,connect,get socket(){return socket},set hook(fn){hook=fn},open:()=>beam.open({chat:chat(),url:address})}
}

test('Beam scopes URLs and mentions to public tasks',()=>{
  assert.equal(beamURL(address),address)
  for(const value of ['http://beam-fixture.test/','https://intranet.local/','https://user:pw@example.com/','https://example.com/?access_token=abc','https://example.com/?code=something','https://127.0.0.1/'])
    assert.equal(beamURL(value),undefined)
  assert.equal(beamRequest('Use @Beam[Second profile] to check '+address).wanted,'Second profile')
  assert.equal(beamRequest('Use Beam to check '+address).url,address)
  assert.equal(beamRequest('Show the setup for @Beams'),undefined)
})

test('Beam queues same-tab reads, permits distinct tabs and prioritizes takeover',async t=>{
  const f=await fixture(t)
  if(!f) return
  const {beam,calls}=f
  assert.throws(()=>beam.inventory('member'),/paired owner/)
  assert.equal(beam.inventory('mac').beams[0].connected,true)
  const [a,b]=await Promise.all([f.open(),f.open()])
  assert.notEqual(a.key,b.key)
  assert.equal((await beam.handle('mac',{op:'inspect',key:b.key})).view.pageText,'The result is available.')
  const first=awaitResult()
  const sent=awaitResult()
  f.hook=async (m,socket)=>{
    if(m.op!=='inspect' || m.tab!==a.id || first.sent) return false
    first.sent=true
    sent.resolve()
    await first.wait()
    sendBeam(socket,{type:'result',id:m.id,status:'ok',value:{...f.created.get(a.id),revision:randomUUID()}})
    return true
  }
  a.controller='agent'
  const running=beam.action(a,a.chat,{op:'inspect'})
  await sent.wait()
  const queued=beam.action(a,a.chat,{op:'inspect'})
  const denied=assert.rejects(queued,/human control/)
  assert.equal(beam.publicTab(a).waiting.length,1)
  await beam.handle('mac',{op:'inspect',key:b.key})
  const takeover=beam.control(a,'private')
  assert.equal(a.controller,'human')
  first.resolve()
  assert.equal((await running).private,true)
  await denied
  await takeover
  assert.equal(calls.filter(call=>call.op==='inspect' && call.tab===a.id).length,1)
  assert.equal((await beam.handle('mac',{op:'state',key:a.key})).view,undefined)
})

test('Beam reconnect checks uncertain input and revocation requires fresh enrollment',async t=>{
  const f=await fixture(t)
  if(!f) return
  const {beam,profile}=f
  const tab=await f.open()
  const init=await beam.inspect(tab)
  f.hook=async (m,socket)=>{
    if(m.op!=='act') return false
    f.created.get(tab.id).headings=['Input effect already happened']
    socket.destroy()
    return true
  }
  await assert.rejects(beam.action(tab,'human',{op:'click',ref:0,revision:init.revision}),/disconnected/)
  assert.equal(tab.uncertain,true)
  assert.equal((await f.connect()).type,'hello')
  await assert.rejects(beam.action(tab,'human',{op:'click',ref:0,revision:init.revision}),/changed/)
  assert.deepEqual((await beam.inspect(tab)).headings,['Input effect already happened'])
  assert.equal(!!tab.uncertain,false)
  await beam.handle('mac',{op:'revoke',beam:profile})
  await delay(20)
  assert.equal((await f.connect()).type,'error')
  assert.equal(beam.inventory('mac').tabs.length,0)
})

test('Beam records public controls, suppresses private input and replays the same revision',async t=>{
  const f=await fixture(t)
  if(!f) return
  const {beam,profile}=f
  const tab=await f.open()
  await beam.handle('mac',{op:'record',key:tab.key})
  const event=value=>beam.event(beam.links.get(profile),{event:'step',tab:tab.id,value})
  event({op:'click',role:'button',label:'Show results',value:'ignored'})
  await beam.control(tab,'private')
  event({op:'manual',label:'Private typed value'})
  const {draft}=await beam.handle('mac',{op:'stopRecord',key:tab.key})
  assert.deepEqual(draft.steps,[{op:'click',role:'button',label:'Show results'},{op:'manual',label:'Private step'}])
  const {workflow}=beam.saveWorkflow({name:'Check result',url:draft.url,
    steps:[draft.steps[0],{op:'check',label:'Results verified'}]})
  const replay=await beam.replay({id:workflow.id,chat:chat()})
  assert.equal(replay.done,true)
  assert.notEqual(replay.tab.key,tab.key)
  const changed=beam.saveWorkflow({...workflow,steps:[{op:'click',role:'button',label:'Show changed control'}]}).workflow
  const paused=await beam.replay({id:changed.id,chat:chat()})
  assert.equal(paused.paused,true)
  assert.equal(paused.index,0)
  await beam.control(beam.tabs.get(paused.tab.key),'handback')
  const corrected=await beam.replay({id:changed.id,key:paused.tab.key,verified:true})
  assert.equal(corrected.done,true)
})
