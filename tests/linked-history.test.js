import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {ChatSessions} from '../hub/sessions.js'
import {CloudTasks} from '../hub/cloud.js'
import {Metrics} from '../hub/metrics.js'

const hex=()=>randomBytes(16).toString('hex')
const untilRemoved=Date.UTC(9999,11,31)
const turn=(options={})=>({chatId:randomUUID(),turnId:randomUUID(),target:'mac',text:'Describe an open meadow',...options})
const stored=(self,options={})=>turn({self,account:'owner',state:'complete',reply:'Mist over the meadow.',
  updatedAt:new Date().toISOString(),...options})

function fixture(t,{bind=true,think}={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-linked-history-'))
  const start=()=>{
    const hub=new Hub(dir,{hostPlatform:'macos',think})
    const sessions=hub.sessions=new ChatSessions(hub,new Metrics(hub),{grace:1})
    const cloud=new CloudTasks(hub,{},()=>assert.fail('Fixture must be offline'))
    hub.workspaceOwner=id=>cloud.pairingOwner(id)
    hub.workspacePool=id=>cloud.workspace.pool(hub.clipOwner(id))
    const revision=self=>hub.state(self).linkedChatRevision
    const read=(self,revision,offset=0)=>sessions.handle(self,{op:'history',revision,offset})
    const page=self=>read(self,revision(self))
    const pair=({platform='web',accountId='owner',direct=false,bound=true}={})=>{
      const invitation=hub.createInvite(accountId)
      invitation.browser=platform==='web'
      if(!direct) invitation.cloudPin=hex()+hex()
      const {deviceId}=hub.pair({platform,name:'Test device',capabilities:['timer'],code:invitation.code},invitation.browser)
      if(bound && !direct && invitation.browser) link(deviceId)
      return deviceId
    }
    const link=id=>assert.equal(cloud.workspace.run(hub.clipOwner(id),{op:'bind',pool:hex(),
      access:randomBytes(64).toString('base64url')}).status,200)
    t.after(()=>{cloud.close();sessions.close()})
    return {hub,sessions,cloud,revision,page,read,pair,link,start}
  }
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const f=start()
  f.hub.data.cloud={machineId:hex(),key:randomBytes(32).toString('base64url'),expires:untilRemoved}
  return {...f,web:f.pair({bound:bind})}
}

test('the read-only projection requires a single live, bound web owner and an enrolled coordinator',t=>{
  const {hub,web,pair,link,revision,read}=fixture(t,{bind:false})
  const guest=pair({accountId:hub.manage({op:'create',name:'Guest'}).account.id})
  const peer=pair({platform:'windows'}),local=pair({direct:true})
  const deny=(id,stamp)=>{
    assert.equal(revision(id),undefined)
    assert.throws(()=>read(id,stamp),{status:403})
  }
  deny('mac')
  deny(web)
  link(web)
  const stamp=revision(web)
  assert.match(stamp,/^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(stamp,revision('mac'))
  assert.deepEqual(read(web,stamp),{revision:stamp,rows:[]})
  for(const id of [guest,peer,local]) deny(id,stamp)
  const data=hub.data.cloud,device=hub.clipOwner(web)
  for(const disabled of [{machineId:undefined},{machineId:'invalid'},{signedOut:true},{expires:1},
    {origin:'https://another.example'},{removals:[device.cloudPin]}]){
    hub.data.cloud={...data,...disabled}
    deny('mac',stamp)
    deny(web,stamp)
  }
  hub.data.cloud=data
  const second=pair()
  for(const id of ['mac',web,second]) deny(id,stamp)
  hub.unpair(second)
  assert.equal(revision(web),stamp)
  link(web)
  assert.notEqual(revision(web),stamp,'a new binding cannot reuse a previous cursor')
  assert.throws(()=>read(web,stamp),{status:409})
  device.expiresAt=new Date(0).toISOString()
  deny('mac',stamp)
  assert.throws(()=>read(web,stamp),{status:401})
})

test('existing owner turns survive restart and preserve interleaving while other senders stay private',t=>{
  const {hub,sessions,web,pair,start}=fixture(t)
  const peer=pair({platform:'macos'})
  const chatId=randomUUID()
  const turns=['mac',web,web,'mac',web].map((self,index)=>stored(self,{chatId,text:'Prompt '+index,
    updatedAt:new Date(1000+index).toISOString(),luma:index%2===0}))
  sessions.rows.push(...turns,stored(peer),stored('mac',{account:'guest'}),stored(web,{account:'guest'}),
    stored('mac',{scheduleId:randomUUID()}),stored('mac',{agentGoalId:randomUUID()}),
    stored('mac',{goalId:randomUUID()}),stored(web,{parentChatId:randomUUID(),parentTurnId:randomUUID()}),
    stored(web,{historyCleared:true}),stored(web,{text:''}))
  hub.save()
  const restored=start()
  const mac=restored.page('mac'),portal=restored.page(web)
  assert.deepEqual(mac.rows.map(r=>[r.text,r.order,r.before,r.after]),[
    ['Prompt 1',1,turns[3].turnId,turns[0].turnId],
    ['Prompt 2',2,turns[3].turnId,turns[0].turnId],
    ['Prompt 4',4,undefined,turns[3].turnId]
  ])
  assert.deepEqual(portal.rows.map(r=>[r.text,r.order,r.before,r.after,r.luma]),[
    ['Prompt 0',0,turns[1].turnId,undefined,true],
    ['Prompt 3',3,turns[4].turnId,turns[2].turnId,false]
  ])
  assert(!JSON.stringify(restored.hub.state(web)).includes('Prompt 0'))
  assert(!JSON.stringify(restored.hub.state('mac')).includes('Prompt 1'))
  assert.throws(()=>restored.read(web,mac.revision),{status:409})
  restored.hub.unpair(web)
  assert.equal(restored.revision('mac'),undefined)
  assert.throws(()=>restored.read(web,portal.revision),{status:401})
})

test('only display text crosses the link and progress ticks leave the projection unchanged',t=>{
  const {sessions,web,page,hub,revision}=fixture(t)
  const secret='private-fixture-value',jobId=randomUUID()
  const running=stored('mac',{state:'running',reply:secret,detail:secret,checkpoint:secret,attachments:[secret]})
  const note=stored('mac',{luma:true,text:'Discuss @Note[Trip]\n\nLuma references\n@Note[Trip] →\n'+secret,
    lumaAction:{noteId:secret},engine:{type:'model',name:secret},reply:'Pack lightly.'})
  const terminal=stored('mac',{engine:{type:'observation',name:'tmux'},reply:secret})
  const job=stored('mac',{jobId,reply:secret})
  hub.data.jobs.push({id:jobId,status:'done',from:'mac',target:'mac',result:secret})
  sessions.rows.push(running,note,terminal,job)
  const initial=page(web)
  assert.equal(initial.rows[0].state,'running')
  assert.equal(initial.rows[1].text,'Discuss @Note[Trip]')
  assert.equal(initial.rows[1].reply,'Pack lightly.')
  assert.equal(initial.rows[1].luma,true)
  assert(!JSON.stringify(initial).includes(secret))
  assert.deepEqual(Object.keys(initial.rows[0]).sort(),['chatId','luma','order','reply','state','target','text','turnId','updatedAt'])
  sessions.mark(running,'queued','Planning step 2',Date.now()+500)
  assert.deepEqual(page(web),initial)
  sessions.mark(running,'running','Reading results',Date.now()+1200)
  assert.equal(revision(web),initial.revision)
  sessions.finish(running,{reply:'Finished reading.'})
  assert.notEqual(revision(web),initial.revision)
  assert.equal(page(web).rows[0].reply,'Finished reading.')
})

test('an active sender controls its task and clearing its history never republishes that turn',async t=>{
  const model=Promise.withResolvers()
  const {web,sessions,page,hub}=fixture(t,{think:()=>model.promise})
  const request=turn({background:true})
  try{
    await sessions.ask('mac',request)
    assert.equal(page(web).rows[0].state,'running')
    assert.deepEqual(hub.state(web).chatSessions,[])
    for(const op of ['status','stop','pause','respond']){
      assert.throws(()=>sessions.handle(web,{op,chatId:request.chatId,turnId:request.turnId}),{status:404})
    }
    sessions.handle(web,{op:'forget',chatId:request.chatId})
    assert.equal(page(web).rows[0].turnId,request.turnId)
    const continued=turn({chatId:request.chatId})
    await assert.rejects(sessions.ask(web,continued),{status:409})
    await assert.rejects(sessions.ask(web,{...continued,steer:true,previousTurnId:request.turnId}),{status:409})
    assert.equal(sessions.active.size,1)
    hub.edit({kind:'history'})
    assert.deepEqual(page(web).rows,[])
    await assert.rejects(sessions.ask(web,continued),{status:409})
    sessions.handle('mac',{op:'stop',chatId:request.chatId,turnId:request.turnId})
    assert.deepEqual(page(web).rows,[])
    model.resolve({action:'chat',reply:'Receipt'})
    const reply=await sessions.ask(web,continued)
    assert.equal(reply.session.state,'complete')
    assert.equal(page('mac').rows[0].turnId,continued.turnId)
    assert.equal(hub.state(web).chatSessions[0].turnId,continued.turnId)
  }finally{model.resolve({action:'chat',reply:'Ignored'})}
})

test('pending device actions block new turns, and committed or retired IDs cannot be replayed across the link',async t=>{
  const {web,sessions,page,pair,hub}=fixture(t)
  const destination=pair({platform:'windows'})
  const req=turn({text:'Set a 5 minute timer',target:destination})
  const result=await sessions.ask(web,req)
  assert.equal(result.session.state,'waiting')
  assert.equal(page('mac').rows[0].state,'waiting')
  assert.equal(page('mac').rows[0].reply,'Waiting for input.')
  const ask=()=>sessions.ask('mac',turn({chatId:req.chatId,text:'Set a 1 minute timer'}))
  await assert.rejects(ask(),{status:409})
  const duplicate=()=>sessions.ask('mac',turn({turnId:req.turnId.toUpperCase(),text:'Set a 3 minute timer'}))
  await assert.rejects(duplicate(),{status:409})
  assert.equal(hub.data.jobs.length,1)
  sessions.handle(web,{op:'stop',chatId:req.chatId,turnId:req.turnId})
  sessions.handle(web,{op:'forget',chatId:req.chatId})
  await assert.rejects(duplicate(),{status:409})
  assert.deepEqual(page('mac').rows,[])
  const next=await ask()
  assert.equal(next.job.from,'mac')
  assert.equal(next.job.status,'pending')
  assert.equal(hub.data.timers.length,0,'a follow-up retains its sender’s approval policy')
})

test('history pages enforce revision, boundaries and byte limits without dropping rows',t=>{
  const {sessions,web,revision,read}=fixture(t)
  const rows=Array.from({length:65},(_,i)=>stored('mac',{reply:i<30?'Short':'🌍'.repeat(5000)}))
  sessions.rows.push(...rows)
  const stamp=revision(web),all=[]
  let offset=0
  do{
    const page=read(web,stamp,offset)
    assert(page.rows.length>0 && page.rows.length<=24)
    assert(Buffer.byteLength(JSON.stringify(page))<200*1024)
    all.push(...page.rows)
    if(!page.next) break
    assert(page.next>offset)
    offset=page.next
  }while(offset<rows.length)
  assert.deepEqual(all.map(r=>r.turnId),rows.map(r=>r.turnId))
  for(const invalid of [-1,'0',0.5,1,rows.length,Number.MAX_SAFE_INTEGER])
    assert.throws(()=>read(web,stamp,invalid),{status:400})
  assert.throws(()=>sessions.handle(web,{op:'history',revision:stamp,offset:0,self:'mac'}),{status:400})
  sessions.rows.splice(25,1)
  assert.throws(()=>read(web,stamp,24),{status:409})
})

test('a pre-enrollment invitation bound late needs verification against the enrolled account',async t=>{
  const {cloud,hub,web,link,revision}=fixture(t,{bind:false})
  const machineId=hub.data.cloud.machineId
  delete hub.data.cloud.machineId
  const verify=async pool=>{
    cloud.send=async payload=>{
      if(payload.op==='verifyDevice'){
        assert.equal(payload.id,pool||'0'.repeat(32))
        return {ok:true}
      }
      assert.equal(payload.op,'finishDevice')
      return {id:machineId}
    }
    await cloud.startSignIn()
    assert.equal(cloud.status.signedIn,true)
  }
  await verify()
  link(web)
  assert.equal(revision('mac'),undefined)
  assert.equal(revision(web),undefined)
  await verify(hub.workspacePool(web))
  assert(revision('mac'))
  assert(revision(web))
})
