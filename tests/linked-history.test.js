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
import {checkLinkedTurn} from '../hub/linked-history.js'
import {fixture as cloudFixture} from './cloud-fixture.js'
import {setTimeout as delay} from 'node:timers/promises'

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

test('linked surfaces decide the same pending machine action and hand back the original turn',async t=>{
  const {hub,mac,web}=await ownerAgent(t)
  delete hub.agent.run
  hub.agent.browser.detect=()=>false
  const note='A checked test note'
  let plans=0
  hub.agent.callModel=async()=>({text:JSON.stringify(plans++%2===0?
    {tool:'machines.act',input:{command:'Note '+note},answer:''}:
    {tool:'finish',input:{},answer:'Finished the requested steps.'})})
  const status=async(viewer,ref,kind)=>{
    for(let i=0;i<80;i++){
      const data=await viewer.call('sessions',{...ref,op:'status'})
      if(data.session.agent?.handoff?.kind===kind) return data.session.agent.handoff
      await delay(10)
    }
    assert.fail('Missing '+kind+' decision')
  }
  for(const [origin,viewer,decision] of [[mac,web,'approve'],[web,mac,'takeover']]){
    const request=turn({text:'Propose a note titled Test',agent:true,luma:true,modelFirst:true,background:true})
    const ref={chatId:request.chatId,turnId:request.turnId,linked:true}
    await origin.call('ask',request)
    const marker=await status(viewer,ref,'approval')
    const exact={...ref,handoffId:marker.id}
    const {session}=await viewer.call('sessions',{...exact,op:'status'})
    assert.equal(session.agent.handoff.deviceAction,true)
    assert.equal(session.agent.handoff.action,note)
    assert.equal(session.agent.handoff.canTakeover,true)
    await assert.rejects(viewer.call('sessions',{...exact,op:'respond',decision,answer:'Change the action'}),{status:400})
    assert.deepEqual(await viewer.call('sessions',{...exact,op:'respond',decision}),{ok:true})
    await assert.rejects(viewer.call('sessions',{...exact,op:'respond',decision}),{status:409})
    if(decision==='takeover'){
      const manual=await status(viewer,ref,'computer')
      assert.deepEqual(await viewer.call('sessions',{...ref,handoffId:manual.id,op:'respond',decision:'continue'}),{ok:true})
    }
    for(let i=0;i<80 && hub.sessions.rows.find(row=>row.turnId===request.turnId).state==='running';i++) await delay(10)
    const row=hub.sessions.rows.find(row=>row.turnId===request.turnId)
    assert.equal(row.state,'complete')
    assert.equal(row.reply,'Finished the requested steps.')
  }
  assert.deepEqual(hub.data.jobs.map(job=>job.status).sort(),['cancelled','done'])
})

test('a linked parent exposes only its visible child turn references and safe status',async t=>{
  const {hub,mac,web,history}=await ownerAgent(t)
  const parent=stored(mac.id,{text:'Delegate a checklist',luma:true,delegating:true})
  const relation={parentChatId:parent.chatId,parentTurnId:parent.turnId}
  const child=stored(mac.id,{...relation,text:'Shared child task',agent:{provider:'Private provider metadata',steps:[]}})
  const hidden=stored(mac.id,{...relation,text:'Private local child'})
  const foreign=stored(web.id,{...relation,text:'Other sender child'})
  const guest=stored(mac.id,{...relation,account:'guest',text:'Other account child'})
  hub.sessions.rows.unshift(guest,foreign,hidden,child,parent)
  const publicHistory=await history(web)
  const summary=publicHistory.rows.find(row=>row.turnId===parent.turnId)
  assert.deepEqual(summary.delegates,[{chatId:child.chatId,turnId:child.turnId,target:'mac',state:'complete',detail:'Finished'},
    {chatId:hidden.chatId,turnId:hidden.turnId,target:'mac',state:'complete',detail:'Finished'}])
  assert.doesNotMatch(JSON.stringify(publicHistory.rows),/Other sender child|Other account child|Private provider metadata|Shared child task|Private local child/)
  hub.data.cloud.localWork={chatIds:[hidden.chatId]}
  const filtered=await history(web)
  assert.notEqual(filtered.revision,publicHistory.revision)
  assert.deepEqual(filtered.rows.find(row=>row.turnId===parent.turnId).delegates,[summary.delegates[0]])
  assert.doesNotMatch(JSON.stringify(filtered),new RegExp(hidden.chatId+'|Private local child'))
  assert.deepEqual(Object.fromEntries(Object.entries(filtered.rows.find(row=>row.turnId===child.turnId))
    .filter(([key])=>key.startsWith('parent'))),relation)
})

test('a browser handoff cannot skip a newer completed turn in the linked owner transcript',t=>{
  const {sessions,web}=fixture(t)
  const prior=stored(web),{chatId}=prior,other=stored('mac',{chatId})
  sessions.rows.push(prior,other)
  const check=()=>checkLinkedTurn(sessions,web,chatId,randomUUID(),()=>'',prior)
  check()
  sessions.rows.reverse()
  assert.throws(check,{status:409})
  other.historyCleared=true
  check()
})

test('linked turns include only sanitized execution details and keep a stable revision for private changes',t=>{
  const {sessions,page,web}=fixture(t)
  const execution={model:'provider-v2',effort:'high',permission:'read-only',reported:{model:true}}
  const agent={execution:{...execution,raw:'hidden'},steps:[{tool:'private'}],goal:'hidden'}
  sessions.rows.push(stored('mac',{agent}))
  const before=page(web)
  assert.deepEqual(before.rows[0].agent,{execution})
  agent.execution.raw='changed'
  assert.equal(page(web).revision,before.revision)
  agent.execution.model='provider-v3'
  assert.notEqual(page(web).revision,before.revision)
  agent.execution={model:'/private/folder',effort:'secret text',permission:'https://test.invalid'}
  assert.equal(page(web).rows[0].agent,undefined)
})

test('earlier run settings stay within the latest owner web turn and never cross a chat, sender or cleared history',t=>{
  const {sessions,web,pair}=fixture(t)
  const chatId=randomUUID(),other=pair({direct:true})
  const receipt=(name,overrides={})=>stored(web,{chatId,agent:{execution:{model:name,raw:'hidden'},
    goal:'hidden',files:[],steps:[]},...overrides})
  const current=receipt('latest'),others=Array.from({length:36},(_,i)=>receipt('model-'+i))
  sessions.rows.push(current,receipt('other-chat',{chatId:randomUUID()}),receipt('other-device',{self:other}),
    receipt('local',{self:'mac'}),receipt('cleared',{historyCleared:true}),receipt('child',{parentChatId:randomUUID()}),
    receipt('other-account',{account:'other'}),receipt('pending',{state:'running'}),...others)
  const expected=others.slice(0,32).map(({turnId},i)=>({turnId,execution:{model:'model-'+i}}))
  assert.deepEqual(sessions.list(web)[0].previousExecutions,expected)
  assert.deepEqual(sessions.status(current).session.previousExecutions,expected)
  for(const row of [others[0],sessions.rows[1],sessions.rows[2],sessions.rows[3]])
    assert.equal(sessions.status(row).session.previousExecutions,undefined)
  current.historyCleared=true
  assert.equal(sessions.list(web)[0].previousExecutions,undefined)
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

test('sender-only commands stay local and clearing history never republishes a turn',async t=>{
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

for(const origin of ['mac','web']) test('linked steering from the other owner replaces a '+origin+' turn, then stops in reverse',async t=>{
  const {web,hub,sessions,page}=fixture(t)
  const [sender,viewer]=origin==='mac'?['mac',web]:[web,'mac']
  const calls=[],result=Promise.withResolvers()
  hub.ask=(self,{text,context})=>{
    calls.push({self,text,context,signal:sessions.signal()})
    return result.promise
  }
  t.after(()=>result.resolve({reply:'Late answer'}))
  const original=turn({background:true,text:'Discuss @Note[Trip]\n\nLuma references\n@Note[Trip] →\nPrivate note.'})
  const {chatId,turnId}=original
  await sessions.ask(sender,original)
  const stop={op:'stop',chatId,turnId,linked:true}
  const update=turn({chatId,text:'Shorten the outline',steer:true,previousTurnId:turnId,background:true,linked:true,
    context:'Unverified client transcript'})
  assert.equal(page(viewer).rows[0].linkedControl,true)
  const status={...stop,op:'status'}
  assert.deepEqual(sessions.handle(viewer,status),{session:hub.state(viewer).linkedChatSessions[0]})
  assert.throws(()=>sessions.handle(viewer,{...status,self:sender}),{status:400})
  assert.throws(()=>sessions.handle(viewer,{...status,handoffId:randomUUID()}),{status:409})
  for(const op of ['approve','respond','forget','pause','watch']){
    assert.throws(()=>sessions.handle(viewer,{...stop,op}),{status:400})
  }
  assert.throws(()=>sessions.handle(viewer,{...stop,self:sender}),{status:400})
  assert.throws(()=>sessions.handle(sender,stop),{status:409})
  await assert.rejects(sessions.ask(viewer,{...update,previousHandoffId:randomUUID()}),{status:400})
  await assert.rejects(sessions.ask(viewer,{...update,previousTurnId:randomUUID()}),{status:409})
  await assert.rejects(sessions.ask(viewer,{...update,turnId}),{status:409})
  assert.equal(calls[0].signal.aborted,false)
  const reply=await sessions.ask(viewer,update)
  assert.equal(reply.session.turnId,update.turnId)
  assert.equal(calls[0].signal.aborted,true)
  assert.equal(calls[1].self,viewer)
  assert.match(calls[1].context,/Discuss @Note\[Trip\].*interrupted/s)
  assert.doesNotMatch(calls[1].context,/Private note|Unverified client transcript/)
  assert.equal(page(viewer).rows[0].state,'stopped')
  assert.equal(page(sender).rows[0].linkedControl,true)
  assert.throws(()=>sessions.handle(viewer,stop),{status:409})
  await assert.rejects(sessions.ask(viewer,{...update,previousTurnId:randomUUID()}),{status:409})
  assert.equal((await sessions.ask(viewer,update)).session.turnId,update.turnId)
  assert.equal(calls.length,2)
  assert.equal(calls[1].signal.aborted,false)
  assert.deepEqual(sessions.handle(sender,{...stop,turnId:update.turnId}),{ok:true})
  assert.equal(calls[1].signal.aborted,true)
  result.resolve({reply:'Late answer'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(page(sender).rows[0].state,'stopped')
  assert.equal(page(sender).rows[0].linkedControl,undefined)
})

test('linked actions revalidate the live owner binding, admission order and visibility before stopping',async t=>{
  const {web,hub,sessions,page,pair}=fixture(t)
  const job=Promise.withResolvers()
  hub.ask=()=>job.promise
  t.after(()=>job.resolve({reply:'Done'}))
  const original=turn({background:true}),{chatId,turnId}=original
  await sessions.ask('mac',original)
  const row=sessions.rows[0],controller=sessions.active.get(row)
  const stop={op:'stop',chatId,turnId,linked:true}
  const update=turn({chatId,steer:true,previousTurnId:turnId,linked:true,background:true})
  const denied=async(self,status)=>{
    assert.throws(()=>sessions.handle(self,stop),{status})
    assert.throws(()=>sessions.handle(self,{...stop,op:'status'}),{status})
    assert.throws(()=>sessions.handle(self,{...stop,op:'respond',handoffId:randomUUID(),decision:'approve'}),{status})
    assert(!hub.state(self).linkedChatSessions?.some(row=>row.turnId===turnId))
    await assert.rejects(sessions.ask(self,update),{status})
    assert(!controller.signal.aborted)
  }
  const guest=pair({accountId:hub.manage({op:'create',name:'Guest'}).account.id})
  await denied(guest,403)
  await denied(pair({platform:'windows'}),403)
  await denied(pair({direct:true}),403)
  const second=pair()
  await denied(web,403)
  hub.unpair(second)
  hub.data.cloud.signedOut=true
  await denied(web,403)
  hub.data.cloud.signedOut=false
  hub.data.cloud.localWork={chatIds:[chatId]}
  await denied(web,409)
  delete hub.data.cloud.localWork
  row.historyCleared=true
  await denied(web,409)
  delete row.historyCleared
  row.goalSelection={paired:true}
  await denied(web,409)
  delete row.goalSelection
  sessions.active.delete(row)
  row.jobId=randomUUID()
  assert(!page(web).rows[0].linkedControl)
  await denied(web,409)
  delete row.jobId
  sessions.active.set(row,controller)
  for(const self of [web,'mac']){
    sessions.rows.unshift(stored(self,{chatId}))
    assert(!page(web).rows.some(r=>r.linkedControl))
    await denied(web,409)
    sessions.rows.shift()
  }
  for(const stale of [stored(web,{chatId,turnId}),stored('mac',{chatId,state:'running'})]){
    sessions.rows.push(stale)
    await denied(web,409)
    sessions.rows.pop()
  }
  const other=Array.from({length:6},()=>stored(web,{state:'running'}))
  sessions.rows.push(...other)
  await assert.rejects(sessions.ask(web,update),{status:429})
  assert(!controller.signal.aborted)
  row.browserStart=true
  assert.equal(page(web).rows[0].linkedStopOnly,true)
  await assert.rejects(sessions.ask(web,update),{status:409})
  assert(!controller.signal.aborted)
  assert.deepEqual(sessions.handle(web,stop),{ok:true})
  assert(controller.signal.aborted)
})

test('a linked stop withdraws a pending device request without returning its job',async t=>{
  const {web,sessions,page,pair,hub}=fixture(t)
  const request=turn({text:'Set a 5 minute timer',target:pair({platform:'windows'})})
  const {chatId,turnId}=request
  await sessions.ask(web,request)
  assert.equal(page('mac').rows[0].linkedControl,true)
  assert.equal(hub.data.jobs[0].status,'pending')
  assert.deepEqual(sessions.handle('mac',{op:'stop',chatId,turnId,linked:true}),{ok:true})
  assert.equal(hub.data.jobs[0].status,'cancelled')
  assert.equal(page('mac').rows[0].state,'stopped')
})

async function ownerAgent(t){
  const f=await cloudFixture({hostPlatform:'macos'})
  t.after(f.close)
  const {hub,cloud}=f,{sessions}=hub
  hub.ai.agentModel=()=>({name:'Codex agent',provider:'ollama',local:true,enabled:true})
  sessions.grace=1
  const web=await f.pair('owner','web')
  hub.data.cloud.machineId=hex()
  assert.equal(cloud.workspace.run(hub.clipOwner(web.id),{op:'bind',pool:hex(),
    access:randomBytes(64).toString('base64url')}).status,200)
  const mac={id:'mac',call:async(op,input)=>{
    const response=await fetch(f.origin+'/v1/'+op,{headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},
      ...(input?{method:'POST',body:JSON.stringify(input)}:{})})
    if(!response.ok) throw Object.assign(Error('Desktop request rejected'),{status:response.status})
    return response.json()
  }}
  const history=async viewer=>{
    const {linkedChatRevision:revision}=await viewer.call('state')
    return viewer.call('sessions',{op:'history',revision,offset:0})
  }
  const prompts=[],responses=[]
  hub.agent.run=async(self,task,row)=>{
    prompts.push(task)
    const step={tool:'files.read',title:'hidden-title',detail:'hidden-result',target:'mac',state:'done'}
    const review={tool:'askUser',title:'hidden-question',state:'running'}
    row.agent={steps:[step,review],files:[{name:'hidden-file'}],provider:'Codex agent',rounds:1,execution:{model:'gpt-5'},
      usage:{calls:1,input:300,extra:'hidden-usage'},startedAt:new Date().toISOString(),recovery:'hidden-context'}
    sessions.mark(row,'running','Planning step 1')
    hub.save()
    if(task.text==='Replacement') return {reply:'Updated.'}
    const kind=task.text
    const tab={origin:'https://lnkd.in',liveTab:'b1',browserMode:'background',
      machine:hub.devices(self).find(d=>d.id==='mac').name}
    const input=kind==='connection'?{kind:'manual',nativeStep:true,
      message:'If your iPhone asks whether to trust this computer, review the request there.'}:
      kind==='question'?{kind,message:'Choose a hidden-colour.'}:
      kind==='manual'?{kind,nativeStep:true,message:'Check the open window on your Mac.'}:
      kind==='open browser'?{kind:'approval',origin:'https://lnkd.in',action:'Open https://lnkd.in/p/gFgf4YjD',
        machine:hub.devices(self).find(d=>d.id==='mac').name,browserMode:'background',canOpenWindow:true,
        message:'This site can run scripts and contact other sites. Review each change here.'}:
      kind==='review tab'?{...tab,kind:'approval',message:'Review this tab.',action:'Click the Next button',
        preview:async()=>({text:'Article',controls:[{label:'Next',manualRef:'next'}]})}:
      kind==='use tab'?{...tab,kind:'browser',message:'Use this tab.',action:'Use tab b1',
        surface:async()=>({text:'Article',controls:[]})}:
      kind==='browser'?{kind:'approval',origin:'https://example.org',message:'Review the hidden-page.',action:'Open hidden-page'}:
      {kind:'approval',nativeStep:true,message:'Confirm hidden-action.',action:'Choose hidden-action'}
    responses.push(await sessions.handoffs.request(row,input,sessions.signal()))
    review.state='done'
    return {reply:'Received.'}
  }
  return {hub,mac,web,history,prompts,responses}
}

for(const origin of ['mac','web']) test('only the linked owner reviews exact live requests from '+origin+' with bounded public activity',async t=>{
  const {hub,web,mac,history,responses}=await ownerAgent(t)
  const [sender,viewer]=origin==='mac'?[mac,web]:[web,mac]
  const req=turn({text:'question',background:true,agent:true})
  const {chatId,turnId}=req,ref={chatId,turnId,linked:true}
  const {session}=await sender.call('ask',req)
  const marker=session.agent.handoff
  const initial=await history(viewer)
  const snapshot=await viewer.call('state')
  const [live]=snapshot.linkedChatSessions
  assert.equal(live.linkedControl,true)
  assert.equal(live.detail,'Waiting for your input')
  assert.equal(live.agent.provider,'Codex agent')
  assert.deepEqual(live.agent.handoff,marker)
  assert.deepEqual(live.agent.steps,[{title:'Read text',state:'done',target:'mac'},{title:'Question',state:'running'}])
  assert.equal(live.agent.usage.input,300)
  const status={...ref,op:'status'}
  const summary=await viewer.call('sessions',status)
  assert.deepEqual(summary.session.agent.handoff,marker)
  assert.doesNotMatch(JSON.stringify([live,summary,initial]),/hidden-/)
  const row=hub.sessions.rows[0]
  row.agent.rounds=2
  row.agent.usage.calls=2
  hub.save()
  const refreshed=await viewer.call('state')
  assert.equal(refreshed.linkedChatRevision,initial.revision)
  assert.equal(refreshed.linkedChatSessions[0].agent.rounds,2)
  const handoffId=marker.id
  const full=await viewer.call('sessions',{...status,handoffId})
  assert.equal(full.session.agent.handoff.message,'Choose a hidden-colour.')
  const respond={...ref,op:'respond',handoffId,decision:'answer',answer:'Blue'}
  for(const change of [{handoffId:randomUUID()},{turnId:randomUUID()},{self:sender.id},{answer:'password: sample'}])
    await assert.rejects(viewer.call('sessions',{...respond,...change}))
  assert.deepEqual(responses,[])
  assert.deepEqual(await viewer.call('sessions',respond),{ok:true})
  await assert.rejects(viewer.call('sessions',respond))
  assert.deepEqual(responses,[{decision:'answer',answer:'Blue'}])
  assert.deepEqual((await viewer.call('state')).linkedChatSessions,[])
  const final=await history(viewer)
  assert.notEqual(final.revision,initial.revision)
  const receipt=final.rows[0]
  assert.equal(receipt.state,'complete')
  assert.equal(receipt.agent.steps.at(-1).state,'done')
  assert.equal(receipt.agent.usage.calls,2)
  assert.doesNotMatch(JSON.stringify(final),/hidden-|Blue|handoff/)
})

test('linked steering rechecks the exact manual step and carries verified mixed history without private details',async t=>{
  const {hub,web,mac,prompts,responses}=await ownerAgent(t)
  const req=turn({text:'manual',background:true,agent:true}),{chatId}=req
  hub.sessions.rows.push(stored(web.id,{chatId,text:'Earlier web turn',reply:'Earlier reply'}),
    stored(mac.id,{chatId,text:'Prior @Note[Trip]\n\nLuma references\n@Note[Trip] →\nhidden-note',reply:'First answer'}))
  const {session}=await mac.call('ask',req)
  const ref={linked:true,chatId,turnId:req.turnId,op:'status',handoffId:session.agent.handoff.id}
  const read=await web.call('sessions',ref)
  const machine=(await web.call('state')).devices.find(d=>d.id==='mac')
  assert.equal(read.session.agent.handoff.machine,machine.name)
  const replacement=turn({...req,turnId:randomUUID(),text:'Replacement',steer:true,linked:true,
    previousTurnId:req.turnId,previousHandoffId:ref.handoffId,context:'hidden-injected'})
  await assert.rejects(web.call('ask',{...replacement,previousHandoffId:randomUUID()}),{status:409})
  await assert.rejects(web.call('ask',{...replacement,target:web.id}))
  assert.equal((await web.call('sessions',ref)).session.agent.handoff.id,ref.handoffId)
  const result=await web.call('ask',replacement)
  assert.equal(result.reply,'Updated.')
  assert.match(prompts[1].context,/First answer[\s\S]*Earlier web turn[\s\S]*Earlier reply[\s\S]*manual[\s\S]*Check the open window/)
  assert.match(prompts[1].context,/No approval or completion was recorded/)
  assert.doesNotMatch(prompts[1].context,/hidden-/)
  assert.deepEqual(responses,[])
  assert.equal((await web.call('ask',replacement)).reply,'Updated.')
  assert.equal(prompts.length,2)
})

test('a linked USB review can open only an exact current manual desktop',async t=>{
  const {mac,web,hub}=await ownerAgent(t)
  const {session}=await mac.call('ask',turn({text:'connection',background:true,agent:true}))
  const {chatId,turnId}=session,handoffId=session.agent.handoff.id
  const current=()=>hub.sessions.handoffs.manualScreen(web.id,'mac',handoffId)
  assert(current())
  assert(!hub.sessions.handoffs.manualScreen(web.id,'mac',randomUUID()))
  assert(!hub.sessions.handoffs.manualScreen(web.id,web.id,handoffId))
  const result=await web.call('sessions',{linked:true,op:'status',chatId,turnId,handoffId})
  assert.equal(result.session.agent.handoff.canRequestScreen,true)
  await web.call('sessions',{linked:true,op:'respond',chatId,turnId,handoffId,decision:'continue'})
  assert(!current())
})

test('an owner can respond to a linked native approval while an unverified browser request stays private',async t=>{
  const {mac,web,responses}=await ownerAgent(t)
  for(const text of ['approval','browser']){
    const {session}=await mac.call('ask',turn({text,background:true,agent:true}))
    const {chatId,turnId}=session,ref={linked:true,chatId,turnId,handoffId:session.agent.handoff.id}
    const [live]=(await web.call('state')).linkedChatSessions
    const response={...ref,op:'respond',decision:'approve'}
    if(text==='approval'){
      assert.equal(live.agent.handoff.id,ref.handoffId)
      const {session:review}=await web.call('sessions',{...ref,op:'status'})
      assert.equal(review.agent.handoff.action,'Choose hidden-action')
      assert.deepEqual(await web.call('sessions',response),{ok:true})
    }else{
      assert.equal(live.linkedReview,true)
      assert.equal(live.agent.handoff,undefined)
      await assert.rejects(web.call('sessions',{...ref,op:'status'}),{status:409})
      await assert.rejects(web.call('sessions',response),{status:409})
      await mac.call('sessions',{chatId,turnId,op:'stop'})
    }
  }
  assert.deepEqual(responses,[{decision:'approve'}])
})

test('linked review uses the original tab preview and control handlers',async t=>{
  const {mac,web,responses}=await ownerAgent(t)
  const start=async text=>{
    const {session}=await mac.call('ask',turn({text,background:true,agent:true}))
    const {chatId,turnId}=session
    return {chatId,turnId,handoffId:session.agent.handoff.id,linked:true}
  }
  const approval=await start('review tab')
  const {session}=await web.call('sessions',{...approval,op:'status'})
  assert.equal(session.agent.handoff.liveTab,'b1')
  assert.equal(session.agent.handoff.canPreview,true)
  const {preview,previewId}=await web.call('sessions',{...approval,op:'browserPreview'})
  assert.equal(preview.text,'Article')
  const click={...approval,op:'respond',decision:'click',previewId,controlId:preview.controls[0].controlId}
  await assert.rejects(web.call('sessions',{...click,previewId:randomUUID()}),{status:409})
  assert.deepEqual(await web.call('sessions',click),{ok:true})
  await assert.rejects(web.call('sessions',click),{status:409})
  const control=await start('use tab')
  const inspect={...control,op:'browserSurface',input:{op:'inspect'}}
  const view=await web.call('sessions',inspect)
  assert.equal(view.view.text,'Article')
  await assert.rejects(web.call('sessions',{...inspect,input:{op:'scroll',viewId:randomUUID(),direction:'down'}}),{status:409})
  assert.deepEqual(await web.call('sessions',{...control,op:'respond',decision:'continue'}),{ok:true})
  await assert.rejects(web.call('sessions',inspect),{status:409})
  assert.deepEqual(responses,[{decision:'click',ref:'next'},{decision:'continue'}])
})

for(const origin of ['mac','web']) test('the same browser open review can be decided from either owner surface ('+origin+')',async t=>{
  const {mac,web,responses}=await ownerAgent(t)
  const [sender,viewer]=origin==='mac'?[mac,web]:[web,mac]
  for(const decision of ['decline','approve']){
    const {session}=await sender.call('ask',turn({text:'open browser',background:true,agent:true}))
    const {chatId,turnId}=session,{id:handoffId}=session.agent.handoff
    const {linkedChatSessions}=await viewer.call('state')
    const live=linkedChatSessions.find(row=>row.turnId===turnId)
    assert.equal(live.detail,'Waiting for your input')
    assert.deepEqual(live.agent.handoff,{id:handoffId,kind:'approval'})
    const ref={linked:true,chatId,turnId,handoffId}
    const {session:review}=await viewer.call('sessions',{...ref,op:'status'})
    assert.equal(review.agent.handoff.action,'Open https://lnkd.in/p/gFgf4YjD')
    assert.equal(review.agent.handoff.origin,'https://lnkd.in')
    assert.equal(review.agent.handoff.browserMode,'background')
    assert.equal(review.agent.handoff.canOpenWindow,true)
    const response={...ref,op:'respond',decision,...(decision==='approve'?{browserMode:'visible'}:{})}
    await assert.rejects(viewer.call('sessions',{...response,handoffId:randomUUID()}),{status:409})
    assert.deepEqual(await viewer.call('sessions',response),{ok:true})
    await assert.rejects(viewer.call('sessions',response),{status:409})
  }
  assert.deepEqual(responses,[{decision:'approve',browserMode:'visible'}])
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

test('archive and restore persist across linked owners without rewriting history or transferring control',t=>{
  const {hub,sessions,web,pair,start,page}=fixture(t)
  const member=pair({accountId:hub.manage({op:'create',name:'Guest'}).account.id})
  const peer=pair({platform:'windows'}),direct=pair({direct:true})
  const chatId=randomUUID(),other=stored(web)
  sessions.rows.push(stored('mac',{chatId}),stored(web,{chatId}),other)
  const initial=page('mac'),original=structuredClone(sessions.rows)
  const archive={op:'archive',chatId,archived:true}
  assert.deepEqual(hub.state(web).archivedChatIds,[])
  assert.deepEqual(sessions.handle(web,archive),{ok:true,archivedChatIds:[chatId]})
  assert.deepEqual(sessions.handle(web,archive),{ok:true,archivedChatIds:[chatId]})
  assert.deepEqual(hub.state('mac').archivedChatIds,[chatId])
  assert.deepEqual(sessions.rows,original)
  assert.deepEqual(page('mac'),initial)
  for(const stranger of [member,peer,direct]){
    assert.deepEqual(hub.state(stranger).archivedChatIds,[])
    assert.deepEqual(sessions.handle(stranger,{...archive,archived:false}).archivedChatIds,[])
  }
  const restored=start()
  for(const sender of [web,'mac']) assert.deepEqual(restored.hub.state(sender).archivedChatIds,[chatId])
  assert.deepEqual(restored.sessions.handle('mac',{...archive,archived:false}),{ok:true,archivedChatIds:[]})
  assert.deepEqual(restored.hub.state(web).archivedChatIds,[])
  restored.sessions.handle('mac',{...archive,chatId:other.chatId})
  assert.deepEqual(restored.hub.state(web).archivedChatIds,[other.chatId])
  assert.throws(()=>restored.sessions.handle('mac',{op:'status',chatId:other.chatId}),{status:404})
  restored.hub.unpair(web)
  assert.deepEqual(restored.hub.state('mac').archivedChatIds,[])
  assert.throws(()=>restored.sessions.handle(web,archive),{status:401})
  assert.equal(restored.hub.data.chatArchives,undefined)
})

test('held, non-interactive and cleared conversations cannot expose or change archive flags across the link',t=>{
  const {hub,sessions,web,pair}=fixture(t)
  const shared=stored('mac'),hidden=[stored('mac'),stored('mac',{scheduleId:randomUUID()}),
    stored('mac',{historyCleared:true}),stored('mac',{parentChatId:randomUUID()}),stored('mac',{text:''})]
  sessions.rows.push(shared,...hidden)
  const archive=(self,chatId,archived=true)=>sessions.handle(self,{op:'archive',chatId,archived})
  hub.data.cloud.localWork={chatIds:[hidden[0].chatId]}
  for(const row of hidden) archive('mac',row.chatId)
  assert.deepEqual(hub.state(web).archivedChatIds,[])
  for(const row of hidden) archive(web,row.chatId,false)
  assert.deepEqual(hub.state('mac').archivedChatIds,hidden.map(row=>row.chatId))
  archive(web,shared.chatId)
  assert.deepEqual(hub.state(web).archivedChatIds,[shared.chatId])
  hub.data.cloud.signedOut=true
  assert.deepEqual(hub.state(web).archivedChatIds,[])
  archive(web,shared.chatId,false)
  assert(hub.state('mac').archivedChatIds.includes(shared.chatId))
  hub.data.cloud.signedOut=false
  const second=pair()
  for(const id of [web,second]) assert.deepEqual(hub.state(id).archivedChatIds,[])
  hub.unpair(second)
  assert.deepEqual(hub.state(web).archivedChatIds,[shared.chatId])
  sessions.handle('mac',{op:'forget',chatId:shared.chatId})
  assert.deepEqual(hub.state(web).archivedChatIds,[])
  hub.edit({kind:'history'})
  assert.deepEqual(hub.state('mac').archivedChatIds,[])
})

test('retired and legacy IDs are sender-only, validated and bounded',t=>{
  const {hub,sessions,web,start}=fixture(t)
  const archive={op:'archive',archived:true,chatId:'old_1-2'}
  for(const chatId of ['',false,null,{},'a b','../archive','x'.repeat(129)])
    assert.throws(()=>sessions.handle(web,{...archive,chatId}),{status:400})
  for(const extra of [{self:'mac'},{turnId:randomUUID()},{archived:1},{archived:'true'}])
    assert.throws(()=>sessions.handle(web,{...archive,...extra}),{status:400})
  const retired=stored('mac')
  sessions.rows.push(...Array.from({length:79},()=>stored('mac')),retired)
  sessions.remember(stored('mac'))
  assert(!sessions.rows.includes(retired))
  sessions.handle('mac',{...archive,chatId:retired.chatId})
  assert.deepEqual(hub.state(web).archivedChatIds,[])
  assert.deepEqual(sessions.handle(web,archive),{ok:true,archivedChatIds:['old_1-2']})
  const restored=start()
  assert.deepEqual(restored.hub.state('mac').archivedChatIds,[retired.chatId])
  assert.deepEqual(restored.hub.state(web).archivedChatIds,['old_1-2'])
  restored.sessions.handle(web,{op:'forget',chatId:'old_1-2'})
  assert.deepEqual(restored.hub.state(web).archivedChatIds,[])
  restored.hub.data.chatArchives[web]=Array.from({length:512},(_,i)=>'item-'+i)
  const retained=stored(web)
  restored.sessions.rows.push(retained)
  restored.hub.data.chatArchives[web][0]=retained.chatId
  const result=restored.sessions.handle(web,archive)
  assert(result.archivedChatIds.includes(retained.chatId))
  assert(!result.archivedChatIds.includes('item-1'))
  assert(result.archivedChatIds.includes(archive.chatId))
  assert.equal(restored.hub.state(web).archivedChatIds.length,512)
  restored.sessions.handle(web,{...archive,chatId:'item-3',archived:false})
  assert(restored.sessions.handle(web,archive).archivedChatIds.includes(archive.chatId))
})

test('archiving an active chat preserves the session, usage and ability to stop it',async t=>{
  const model=Promise.withResolvers()
  const {web,sessions,hub,page}=fixture(t,{think:()=>model.promise})
  const req=turn({background:true})
  try{
    const {session}=await sessions.ask('mac',req)
    const before=page(web),metrics=structuredClone(sessions.metrics.view('mac'))
    sessions.handle(web,{op:'archive',chatId:req.chatId,archived:true})
    assert.deepEqual(hub.state('mac').archivedChatIds,[req.chatId])
    assert.equal(sessions.active.size,1)
    assert.deepEqual(hub.state('mac').chatSessions,[session])
    assert.deepEqual(sessions.metrics.view('mac'),metrics)
    assert.deepEqual(page(web),before)
    assert.throws(()=>sessions.handle(web,{op:'stop',chatId:req.chatId,turnId:req.turnId}),{status:404})
    assert.throws(()=>sessions.handle('mac',{op:'forget',chatId:req.chatId}),{status:409})
    assert.deepEqual(hub.state(web).archivedChatIds,[req.chatId])
    const result=sessions.handle('mac',{op:'stop',chatId:req.chatId,turnId:req.turnId})
    assert.equal(result.session.state,'stopped')
    assert.deepEqual(hub.state(web).archivedChatIds,[req.chatId])
  }finally{model.resolve({action:'chat',reply:'Done'})}
})

test('a failed save leaves both sides of a shared archive intact',t=>{
  const {hub,sessions,web}=fixture(t)
  const chatId=randomUUID()
  sessions.rows.push(stored('mac',{chatId}),stored(web,{chatId}))
  const save=hub.save
  for(const archived of [true,false]){
    const request={op:'archive',chatId,archived}
    hub.save=()=>{throw Error('disk full')}
    assert.throws(()=>sessions.handle(web,request),/disk full/)
    for(const id of ['mac',web]) assert.deepEqual(hub.state(id).archivedChatIds,archived?[]:[chatId])
    hub.save=save
    assert.deepEqual(sessions.handle(web,request),{ok:true,archivedChatIds:archived?[chatId]:[]})
  }
})
