import {complete} from '../hub/providers.js'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {Hub} from '../hub/core.js'
import {Metrics} from '../hub/metrics.js'
import {AgentRuntime} from '../hub/agent.js'
import {ChatSessions} from '../hub/sessions.js'
import {fixture} from './cloud-fixture.js'

const model={local:true,provider:'ollama',enabled:true,name:'Fixture'}
const ids=()=>({turnId:randomUUID(),chatId:randomUUID()})
const watch=({chatId,turnId},after=0)=>({op:'watch',chatId,turnId,after})
const pair=(hub,account='owner')=>hub.pair({code:hub.createInvite(account).code,name:'Private device',
  platform:'macos',capabilities:['note','timer']}).deviceId
const completed={tool:'finish',answer:'Private model response',input:{}}
const ask=(target='mac')=>({...ids(),target,agent:true,text:'Help with my private task'})

function open(t,dir=mkdtempSync(join(tmpdir(),'luma-agent-stream-'))){
  const hub=new Hub(dir,{hostPlatform:'macos'})
  const metrics=new Metrics(hub)
  hub.ai={agentModel:()=>model,info:()=>model,ready:()=>true,enabled:()=>true,settings:async()=>({configs:{}})}
  hub.agent=new AgentRuntime(hub,metrics,{scanCLI:async()=>[]})
  const sessions=hub.sessions=new ChatSessions(hub,metrics,{grace:10})
  t.after(()=>{sessions.close();rmSync(dir,{recursive:true,force:true})})
  return {hub,sessions,dir,read:(row,after=0,signal)=>sessions.handle(row.self||'mac',watch(row,after),{signal})}
}

// Simulate a worker at a committed boundary to exercise races and quotas
// without depending on a particular provider's timing.
function seed(hub,self='mac',target='mac'){
  const row={...ids(),self,account:'owner',target,requestedTarget:target,state:'running',
    agent:{steps:[],files:[],provider:'Fixture',rounds:1,startedAt:new Date().toISOString()}}
  hub.sessions.rows.unshift(row)
  hub.sessions.active.set(row,new AbortController())
  hub.sessions.mark(row,'running','Planning step 1')
  hub.save()
  return row
}
function check(packet){
  const {events,session,cursor,ended}=packet
  assert.equal(session.agent.live,true)
  assert.equal(session.agent.serial,cursor)
  assert.equal(ended,!['running','queued'].includes(session.state))
  if(events.length) assert.equal(events.at(-1).seq,cursor)
  let last=cursor-events.length
  for(const event of events){
    assert.equal(event.seq,++last)
    assert(['tool','progress','job','terminal'].includes(event.kind))
    assert(['running','queued','waiting','review','stopped','failed','complete'].includes(event.state))
    assert(event.text && event.text.length<=220 && !/\p{C}/u.test(event.text))
    assert(Object.keys(event).every(k=>['seq','kind','text','state','target'].includes(k)))
  }
  assert.doesNotMatch(JSON.stringify(events),/private|secret|password|draft\.md|provider|frame/i)
  return events.map(e=>e.text)
}

test('parent summaries use recorded providers and fixed activity labels without copying child content',async t=>{
  const {hub,sessions,read}=open(t)
  const parent=Object.assign(seed(hub),{luma:true,delegating:true})
  const child=Object.assign(seed(hub),{parentChatId:parent.chatId,parentTurnId:parent.turnId,
    text:'Private instructions',reply:'Private reply',detail:'Private detail'})
  const active=()=>sessions.publicTurn(parent).delegates[0]
  for(const [tool,browserOp,expected] of [
    ['files.read',undefined,'Reading a file'],
    ['liveBrowser','read','Reading page text'],
    ['browser','private link','Using the browser'],
    ['private connector',undefined,undefined]
  ]){
    child.agent.steps=[{tool,browserOp,state:'running',title:'Private name',detail:'Private receipt'}]
    hub.save()
    const packet=await read(parent)
    check(packet)
    const [task]=packet.session.delegates
    assert.equal(task.activity,expected)
    assert.deepEqual(task,active())
    assert.doesNotMatch(JSON.stringify(packet),/private/i)
  }
  child.agent.steps=[]
  child.detail='Checking the result'
  assert.equal(active().activity,'Checking the result')
  child.detail='Planning step 3 with private instructions'
  assert.equal(active().activity,'Planning step 1')
  child.chatSelection={host:randomUUID()}
  assert.equal(active().host,undefined)
  assert.equal(active().provider,undefined)
  delete child.chatSelection
  delete child.agent.provider
  assert.equal(active().host,undefined)
  assert.equal(active().provider,undefined)
})

test('Reader streams use only trusted operation labels in events and watch summaries',async t=>{
  const {hub,read}=open(t)
  const row=seed(hub)
  let cursor=(await read(row)).cursor
  const labels=[],ops=['open','read','links','follow','handoff','tabs','switch','close','back','find']
  for(const op of [...ops,undefined,'constructor','__proto__','private prompt',{private:'payload'},['find']]){
    const known=ops.includes(op)
    const stage=[]
    for(const terminal of ['done','failed']){
      const step={tool:'browser',browserOp:op,title:'Private title',detail:'https://private.example/',
        input:{query:'private prompt'},jobId:'private payload',target:'mac'}
      row.agent.steps=[step]
      row.detail='Private receipt'
      for(const state of ['running',terminal]){
        step.state=state
        hub.save()
        hub.save()
        const packet=await read(row,cursor)
        const [label]=check(packet)
        assert.equal(packet.cursor,++cursor)
        assert.equal(packet.events[0].state,state==='done'?'complete':state)
        assert.equal(packet.events[0].target,'mac')
        assert.equal(packet.session.agent.steps[0].detail,label)
        assert.equal(packet.session.detail,label)
        assert.doesNotMatch(JSON.stringify(packet),/private|prompt|payload|https:|constructor|__proto__/i)
        assert.equal(step.title,'Private title')
        if(known) assert.match(label,/^Luma Browser · /)
        else assert.equal(label,'Browser task '+({running:'started',done:'completed',failed:'stopped'})[state])
        stage.push(label)
      }
    }
    assert.equal(new Set(stage).size,3)
    if(known) labels.push(stage)
  }
  for(const i of [0,1,3]) assert.equal(new Set(labels.map(group=>group[i])).size,ops.length)
})

test('Reader progress preserves a pending human review and generic terminal label',async t=>{
  const {hub,sessions,read}=open(t)
  const row=seed(hub)
  const step={tool:'browser',browserOp:'open',state:'running',title:'Private page',detail:'Private action'}
  row.agent.steps=[step]
  hub.save()
  const before=await read(row)
  assert.equal(check(before).at(-1),'Luma Browser · Preparing to open a page')
  sessions.handoffs.bind(row,hub.agent.state('mac'))
  const waiting=read(row,before.cursor)
  const result=sessions.handoffs.request(row,{kind:'approval',message:'Private question',origin:'https://private.example'})
  const review=await waiting
  assert.deepEqual(check(review),['Waiting for your input'])
  assert.equal(review.session.detail,'Waiting for your input')
  assert.doesNotMatch(JSON.stringify(review),/private/i)
  const closed=read(row,review.cursor)
  sessions.handle('mac',{op:'respond',chatId:row.chatId,turnId:row.turnId,
    handoffId:review.session.agent.handoff.id,decision:'approve'})
  assert.equal((await result).decision,'approve')
  assert.deepEqual(check(await closed),['Review closed'])
  step.state='done'
  sessions.mark(row,'complete','Finished')
  hub.save()
  const done=await read(row)
  assert.deepEqual(check(done).slice(-2),['Luma Browser · Page opened','Agent finished'])
  assert.doesNotMatch(JSON.stringify(done),/private/i)
})

test('real Agent progress replays verified work without copying model, file or tool content',async t=>{
  const {hub,sessions,read}=open(t)
  const input=ask(),waiting=Promise.withResolvers(),finish=Promise.withResolvers()
  let calls=0
  hub.ai.agentCompletion=async()=>{
    if(++calls===1) return {text:JSON.stringify({tool:'files.write',input:{name:'draft.md',text:'Private document'}})}
    waiting.resolve()
    return finish.promise
  }
  const worker=sessions.ask('mac',input)
  await Promise.race([waiting.promise,worker.then(()=>assert.fail('Expected a second decision'))])
  const first=await read(input)
  const text=check(first)
  assert.ok(text.includes('Planning step 2'))
  assert.ok(text.includes('Save text completed'))
  assert.equal(first.session.agent.files[0].name,'draft.md')
  assert.deepEqual(first.session,sessions.handle('mac',{...watch(input),op:'status'}).session)
  assert.equal(sessions.summary(sessions.rows[0],true).agent.serial,first.cursor)
  assert.equal(first.session.agent.startedAt,sessions.rows[0].agent.startedAt)
  const next=read(input,first.cursor)
  finish.resolve({text:JSON.stringify(completed)})
  await worker
  const packet=await next
  check(packet)
  assert.equal(packet.events[0].seq,first.cursor+1)
  const done=await read(input)
  assert.ok(check(done).includes('Agent finished'))
  assert.equal(done.ended,true)
  assert.deepEqual((await read(input,done.cursor)).events,[])
  assert.equal(calls,2)
})

test('review, approval, claim, receipt and completion wake a real remote Agent turn in order',{timeout:3000},async t=>{
  const {hub,sessions,read}=open(t)
  const target=pair(hub),input={...ask(target),background:true}
  const steps=[{tool:'machines.act',input:{command:'Note private contents'}},completed]
  hub.ai.agentCompletion=async()=>({text:JSON.stringify(steps.shift())})
  const initial=await sessions.ask('mac',input)
  assert(initial.background)
  let first=await read(input)
  while(!first.session.agent.pending && !first.ended) first=await read(input,first.cursor)
  const job=hub.data.jobs[0]
  assert.ok(check(first).includes('Waiting for approval'))
  assert.equal(first.ended,false)
  let after=first.cursor
  for(const [change,label] of [
    [()=>hub.approveOwn('mac',job.id),'Approved. Waiting for the machine'],
    [()=>hub.resolve(target,job.id,{status:'running'}),'Running on the machine'],
    [()=>hub.resolve(target,job.id,{status:'done',result:'Private device result'}),'Receipt received']
  ]){
    const pending=read(input,after)
    await change()
    const before=performance.now()
    const next=await pending
    assert(performance.now()-before<150,'Watch did not wake promptly after a committed receipt change')
    assert(check(next).includes(label))
    assert.equal(next.events.find(e=>e.text===label).target,target)
    after=next.cursor
  }
  let last=await read(input)
  while(!last.ended) last=await read(input,last.cursor)
  assert.equal(last.session.state,'complete')
  assert.equal(hub.data.jobs.length,1)
})

test('an authorized direct action skips review and disabling Agent delivers a final Stop',async t=>{
  const {hub,sessions,read}=open(t)
  const input={...ask(pair(hub)),text:'Note private proposal',background:true}
  await sessions.ask('mac',input)
  let first=await read(input)
  while(!first.session.agent.pending && !first.ended) first=await read(input,first.cursor)
  const events=check(await read(input))
  assert.ok(events.includes('Approved. Waiting for the machine'))
  assert.ok(!events.includes('Waiting for approval'))
  const pending=read(input,first.cursor)
  await hub.agent.handle('mac',{op:'set',enabled:false})
  const result=await pending
  assert(result.ended)
  assert.equal(check(result).at(-1),'Agent stopped')
  assert.equal(hub.data.jobs[0].status,'cancelled')
})

test('bounded per-turn replay coalesces unchanged saves and a restart retains no stream',async t=>{
  const {hub,sessions,dir,read}=open(t)
  const row=seed(hub)
  const first=await read(row)
  hub.save()
  assert.equal(sessions.summary(row).agent.serial,first.cursor)
  for(let i=2;i<=42;i++){
    row.agent.rounds=i
    sessions.mark(row,'running','Planning step '+i+' · private')
    hub.save()
  }
  const packet=await read(row)
  assert.equal(packet.events.length,32)
  assert.equal(check(packet).at(-1),'Planning step 42')
  assert.deepEqual((await read(row,packet.cursor-2)).events,packet.events.slice(-2))
  packet.events[0].text='Private mutation'
  check(await read(row))
  const other=seed(hub)
  assert.equal((await read(other)).cursor,1)
  row.agent.steps.push({tool:'mcp.private',title:'Private connector',detail:'Private frame',state:'running'})
  hub.save()
  assert.equal(check(await read(row)).at(-1),'Tool started')
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/"serial"|"live"|Tool started/)
  sessions.close()
  const restored=open(t,dir)
  const after=await restored.read(row,packet.cursor)
  assert.equal(after.session.state,'failed')
  assert.equal(after.cursor,0)
  assert.deepEqual(after.events,[])
  assert(after.ended)
})

test('a watch rechecks the exact turn, sender and device grants before delivery',async t=>{
  const {hub,sessions,read}=open(t)
  const sender=pair(hub),other=pair(hub)
  const row=seed(hub,sender)
  for(const input of [{...row,chatId:randomUUID()},{...row,turnId:randomUUID()},{...row,self:other}])
    await assert.rejects(read(input),{status:404})
  for(const changes of [{after:-1},{after:0.5},{after:'0'},{after:Number.MAX_SAFE_INTEGER+1},{turnId:undefined}]){
    await assert.rejects(async()=>sessions.handle(sender,{...watch(row),...changes}),{status:400})
  }
  const ordinary=seed(hub)
  delete ordinary.agent
  await assert.rejects(read(ordinary),{status:404})
  const lost=read(row,1)
  hub.unpair(sender)
  await assert.rejects(lost,{status:403})
  const member=hub.manage({op:'create',name:'Private account'}).account.id
  const destination=pair(hub,member)
  const grant=capabilities=>hub.share(destination,{deviceId:destination,accountId:'owner',capabilities})
  grant(['timer','note'])
  const remote=seed(hub,other,destination)
  const {job}=hub.enqueue(other,hub.device(destination,other),'Private command',{action:'note',value:'Private value'})
  remote.agent.pending=job.id
  hub.save()
  const revoked=read(remote,(await read(remote)).cursor)
  grant(['timer'])
  grant(['timer','note'])
  await assert.rejects(revoked,{status:403})
  assert.equal(sessions.events.readers.size,0)
})

test('expired and replaced sender scopes cannot receive queued events',async t=>{
  const {hub,read}=open(t)
  const invite=hub.createInvite()
  invite.browser=true
  const {deviceId}=hub.pair({code:invite.code,name:'Private browser',platform:'web',capabilities:[]},true)
  const row=seed(hub,deviceId)
  const stale=read(row,1)
  hub.sessions.mark(row,'queued','Waiting for the model')
  hub.save()
  hub.clipOwner(deviceId).expiresAt=new Date(0).toISOString()
  await assert.rejects(stale,{status:403})
  const device=pair(hub),replaced=seed(hub,device)
  const pending=read(replaced,1)
  hub.data.devices=hub.data.devices.map(d=>d.id===device?{...d}:d)
  hub.save()
  await assert.rejects(pending,{status:403})
})

test('aborts, pruning, errors, sender limits, global limits and shutdown release waiting readers',async t=>{
  const {hub,sessions,read}=open(t)
  const controller=new AbortController()
  const first=seed(hub),second=seed(hub,pair(hub)),third=seed(hub,pair(hub))
  const abandoned=read(first,1,controller.signal)
  controller.abort()
  await assert.rejects(abandoned,{status:409})
  const watches=row=>Array.from({length:4},()=>read(row,1))
  const local=watches(first)
  await assert.rejects(read(first,1),{status:429})
  const paired=watches(second)
  await assert.rejects(read(third,1),{status:429})
  sessions.handle('mac',{...watch(first),op:'stop'})
  for(const result of await Promise.all(local)) assert.equal(check(result).at(-1),'Agent stopped')
  const failure=read(third,1)
  sessions.mark(third,'failed','Private provider error')
  hub.save()
  assert.equal(check(await failure).at(-1),'Agent needs attention')
  const old=seed(hub)
  const pruned=read(old,1)
  const before=sessions.rows
  hub.data.chatRuns=before.filter(r=>r!==old)
  sessions.prune(before)
  await assert.rejects(pruned,{status:404})
  sessions.close()
  await Promise.all(paired.map(p=>assert.rejects(p,{status:409})))
  assert.equal(sessions.events.readers.size,0)
})

test('a quiet stream sends one unchanged heartbeat after nine seconds',async t=>{
  const {hub,sessions,read}=open(t),row=seed(hub)
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=read(row,1)
  t.mock.timers.tick(8999)
  assert.equal(sessions.events.readers.size,1)
  t.mock.timers.tick(1)
  const next=await pending
  assert.equal(next.ended,false)
  assert.deepEqual(next.events,[])
  assert.equal(next.cursor,1)
  assert.equal(sessions.events.readers.size,0)
})

test('encrypted watch is a read, consumes no mutation history and never blocks Stop',async t=>{
  const {hub,pair,cloud,close}=await fixture()
  t.after(close)
  const owner=await pair('owner','web')
  const row=seed(hub,owner.id)
  const state=await owner.call('sessions',watch(row))
  check(state)
  const count=()=>hub.clipOwner(owner.id).history?.length||0
  const before=count()
  const waiting=Array.from({length:4},()=>owner.call('sessions',watch(row,state.cursor)))
  assert.equal(hub.sessions.events.readers.size,4)
  assert.equal(cloud.lanes.size,0)
  await assert.rejects(owner.call('sessions',watch(row,state.cursor)),{status:429})
  assert.equal(count(),before)
  await owner.call('sessions',{...watch(row),op:'stop'})
  for(const response of await Promise.all(waiting)){
    assert.equal(check(response).at(-1),'Agent stopped')
    assert(response.ended)
  }
  assert.equal(count(),before+1)
  assert.equal(hub.sessions.events.readers.size,0)
})

const limited=(prompt,seconds='1')=>complete({provider:'openai',apiKey:'fixture',model:'fixture'},prompt,
  async()=>Response.json({error:{message:'Private rate limit response'}},{status:429,headers:{'retry-after':seconds}}))

test('Auto defers a rejected decision, streams it and makes space for another chat without repeating the write',async t=>{
  const {hub,sessions,read}=open(t),task=ask(),other={...ask(),text:'Another private question'}
  const attempts=[]
  hub.ai.agentCompletion=async(_,prompt)=>{
    if(JSON.parse(prompt.user).goal===other.text) return {text:JSON.stringify(completed)}
    attempts.push(prompt.user)
    if(attempts.length===1) return {text:JSON.stringify({tool:'files.write',input:{name:'draft.md',text:'Private'}})}
    if(attempts.length===2) return limited(prompt)
    return {text:JSON.stringify(completed)}
  }
  await sessions.ask('mac',{...task,background:true})
  let packet=await read(task)
  while(!packet.ended && !packet.session.detail.startsWith('Rate limited')) packet=await read(task,packet.cursor)
  assert.equal(packet.ended,false)
  assert.equal(packet.session.agent.canPause,true)
  assert.equal(hub.thinking,false)
  assert.equal((await sessions.ask('mac',other)).session.state,'complete')
  while(!packet.ended) packet=await read(task,packet.cursor)
  const events=check(await read(task))
  assert.equal(events.filter(e=>e==='Save text completed').length,1)
  assert.ok(events.includes('Rate limited · waiting 1 second'))
  assert.equal(events.filter(e=>e==='Planning step 2').length,2)
  assert.equal(packet.session.state,'complete')
  assert.equal(packet.session.agent.rounds,2)
  assert.equal(packet.session.agent.usage.calls,3)
  assert.equal(attempts.length,3)
  assert.equal(attempts[1],attempts[2])
})

test('Stop during a server-requested wait prevents any further call', {timeout:2500},async t=>{
  const {hub,sessions,read}=open(t),task=ask()
  let calls=0
  hub.ai.agentCompletion=async(_,prompt)=>{calls++;return limited(prompt,'120')}
  const worker=sessions.ask('mac',task)
  let packet=await read(task)
  while(!packet.ended && !packet.session.detail.startsWith('Rate limited')) packet=await read(task,packet.cursor)
  assert.equal(packet.session.state,'running')
  sessions.handle('mac',{...watch(task),op:'stop'})
  await worker
  assert.equal((await read(task)).session.state,'stopped')
  assert.equal(hub.thinking,false)
  assert.equal(calls,1)
})

for(const autoSteps of [true,false]){
  test('repeated rejection is bounded and accounted for in '+(autoSteps?'Auto':'a migrated manual setting'),async t=>{
    const {hub,sessions}=open(t)
    hub.data.agentSettings={...hub.agent.settings(),autoSteps}
    hub.ai.agentCompletion=async(_,prompt)=>limited(prompt)
    const result=await sessions.ask('mac',ask())
    assert.equal(result.session.state,'failed')
    assert.equal(result.session.agent.usage.calls,3)
    assert.equal(hub.thinking,false)
    assert.equal(hub.data.jobs.length,0)
  })
}
