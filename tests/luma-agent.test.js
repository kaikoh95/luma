// The coordinator, sessions, encrypted envelopes and account grants are real.
// All providers and computers use disposable synthetic data.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {fixture} from './cloud-fixture.js'

const ask=(text,extra={})=>({agent:true,luma:true,modelFirst:true,text,chatId:randomUUID(),turnId:randomUUID(),...extra})
const decide=(tool,input={},answer='')=>({text:JSON.stringify({tool,input:JSON.stringify(input),answer}),usage:{input:12,output:7}})
const finish=answer=>decide('finish',{},answer)
const dispatch=(...tasks)=>decide('agents.delegate',{tasks})
const exact=({chatId,turnId},op='status')=>({op,chatId,turnId})
const hasTool=(p,key)=>p.availableTools.some(([id])=>id===key)

async function open(t){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f,{sessions}=hub
  const model={name:'Test assistant',provider:'ollama',enabled:true,local:true}
  const calls=[],decisions=[]
  hub.ai.agentModel=()=>model
  hub.agent.browser.detect=()=>false
  hub.ai.agentCompletion=async(id,prompt,signal,self)=>{
    const request=JSON.parse(prompt.user)
    calls.push({...request,system:prompt.system,self})
    const decision=decisions.shift()
    if(!decision) throw Error('Unexpected provider request')
    return typeof decision==='function'?decision(request,signal):decision
  }
  const portal=await f.pair('owner','web','Workspace')
  const send=request=>sessions.ask('mac',request)
  const read=(request,self='mac')=>sessions.handle(self,exact(request))
  const until=async verify=>{
    for(let i=0;i<200;i++){
      const result=verify()
      if(result) return result
      await delay(10)
    }
    assert.fail('Timed out waiting for a synthetic session transition.')
  }
  return {...f,portal,calls,decisions,send,read,until,sessions}
}

test('owner voice text creates exactly one inert note, workflow and bounded page receipt across repeated turns',async t=>{
  const {hub,portal,decisions,calls}=await open(t)
  assert.equal((await portal.call('state')).agent.lumaAgent,true)
  const text='Action items\n\nOpen Calendar\n- [ ] Review tomorrow 🌤'
  const first=ask('Please remember this for tomorrow. '+text)
  decisions.push(decide('notes.create',{text}),decide('workflows.create',{name:'Review',prompt:'Check current items.'}),
    decide('luma.navigate',{page:'usage'}))
  const result=await portal.call('ask',first)
  assert.equal(result.session.state,'complete',result.reply)
  assert.equal(result.session.luma,true)
  assert.equal(calls[0].goal,first.text)
  assert.match(calls[0].system,/You are Luma Agent/)
  for(const tool of ['notes.create','workflows.create','luma.navigate','agents.delegate']) assert(hasTool(calls[0],tool))
  assert(!hasTool(calls[0],'machines.act'))
  const expected={page:'organizer',noteId:hub.data.notes[0].id}
  assert.equal(hub.data.notes[0].text,text)
  assert.deepEqual(result.lumaAction,expected)
  assert.deepEqual((await portal.call('ask',first)).lumaAction,expected)
  assert.deepEqual((await portal.call('sessions',exact(first))).result.lumaAction,expected)
  assert.equal(hub.data.notes.length,1)
  await assert.rejects(portal.call('ask',{...first,luma:false}),{status:409})
  const second=await portal.call('ask',ask('Make it reusable',{chatId:first.chatId}))
  assert.deepEqual(second.lumaAction,{page:'workflows',workflowId:hub.data.workflows[0].id})
  assert.match(calls[1].previousMessages,/remember this/)
  const third=await portal.call('ask',ask('Show usage',{chatId:first.chatId}))
  assert.deepEqual(third.lumaAction,{page:'usage'})
  assert.equal(calls.length,3)
  assert.deepEqual(hub.data.jobs,[])
  const state=await portal.call('state')
  assert.equal(state.chatSessions.length,1)
  assert.equal(state.chatSessions[0].luma,true)
  assert(!Object.hasOwn(state.chatSessions[0],'lumaAction'))
  assert(!JSON.stringify(state.chatSessions).includes('Action items'))
})

test('normal chat and non-owner devices cannot enter the account context or forge navigation and note writes',async t=>{
  const {hub,sessions,send,calls,decisions,pair}=await open(t)
  const computer=await pair(),account=hub.manage({op:'create',name:'Other'}).account
  const other=await pair(account.id,'web')
  for(const sender of [computer,other]){
    assert(!(await sender.call('state')).agent?.lumaAgent)
    await assert.rejects(sender.call('ask',ask('Create note')),{status:403})
  }
  await assert.rejects(send(ask('Bad mode',{luma:1})),{status:400})
  await assert.rejects(send(ask('Bad mode',{modelFirst:false})),{status:400})
  assert.equal(calls.length,0)
  const create=decide('notes.create',{text:'unapproved'})
  decisions.push(create)
  const normal=await send(ask('A normal task',{luma:false}))
  assert.equal(normal.session.state,'failed')
  assert(!hasTool(calls[0],'notes.create'))
  assert.equal(normal.lumaAction,undefined)
  decisions.push(decide('luma.navigate',{page:'https://example.org'}),
    decide('luma.navigate',{page:'organizer',noteId:randomUUID()}),
    decide('notes.create',{text:'Edited',id:randomUUID(),op:'edit'}))
  const result=await send(ask('Test page selection'))
  assert.equal(result.lumaAction,undefined)
  assert.equal(result.session.state,'failed')
  assert.equal(sessions.rows.length,2)
  assert.deepEqual(hub.data.notes,[])
})

test('a parent starts two distinct authorized agent chats with verified results and independent metering',async t=>{
  const {hub,portal,pair,calls,decisions}=await open(t)
  const pc=await pair(),other=await pair('owner','web','Different sender')
  const request=ask('Do separate work on the two computers')
  decisions.push(dispatch({machine:'mac',prompt:'Private task A'},{machine:pc.id,prompt:'Private task B'}),
    finish('Private receipt A'),finish('Private receipt B'))
  const {session,reply}=await portal.call('ask',request)
  assert.match(reply,/2 tasks finished across 2 computers/)
  assert.doesNotMatch(reply,/Private/)
  assert.equal(session.state,'complete',session.detail)
  assert.equal(session.delegates.length,2)
  assert.equal(new Set(session.delegates.map(d=>d.chatId)).size,2)
  assert.deepEqual(session.delegates.map(d=>d.target),['mac',pc.id])
  assert.deepEqual(calls[0].accountMachines.map(d=>d.id),['mac',pc.id])
  const state=await portal.call('state')
  assert.equal(state.chatSessions.length,3)
  assert.deepEqual(state.chatSessions.find(c=>c.luma).delegates,session.delegates)
  assert(!JSON.stringify(state.chatSessions).includes('Private'))
  for(const child of session.delegates){
    const status=await portal.call('sessions',exact(child))
    assert.equal(status.session.parentChatId,request.chatId)
    assert.equal(status.session.parentTurnId,request.turnId)
    assert.equal(status.session.state,'complete')
    assert.equal(status.session.agent.usage.calls,1)
    assert.match(status.delegatedPrompt,/^Private task/)
    assert.match(status.result.reply,/^Private receipt/)
    assert(!(await portal.call('sessions',{op:'status',chatId:child.chatId})).delegatedPrompt)
    await assert.rejects(other.call('sessions',exact(child)),{status:404})
  }
  assert.equal(session.agent.usage.calls,1)
  assert.equal(state.metrics.total.calls,3)
  for(const task of calls.slice(1)){
    assert.equal(task.self,portal.id)
    assert(task.delegated)
    assert(!hasTool(task,'agents.delegate') && !hasTool(task,'workflows.create'))
    assert.equal(task.previousMessages,'')
    assert.match(task.destination.scope,/only selectedMachine/)
  }
  assert.equal((await portal.call('ask',request)).reply,reply)
  assert.equal(calls.length,3)
  assert.equal(hub.data.chatRuns.length,3)
})

test('an agent-authored device payload waits for review and a real machine receipt in the delegated chat',
  {timeout:5000},async t=>{
  const {hub,sessions,portal,pair,decisions,until,read}=await open(t)
  const pc=await pair(),request=ask('Send the work to my PC',{background:true})
  const prompt='Note Private work item'
  decisions.push(dispatch({machine:pc.id,prompt}),decide('machines.act',{command:prompt}),finish('The note is saved.'))
  sessions.grace=1
  const result=await portal.call('ask',request)
  assert(result.background)
  const parent=()=>read(request,portal.id).session
  const child=await until(()=>parent().delegates.find(d=>d.needsInput))
  assert.equal(child.state,'waiting')
  const packet=await portal.call('sessions',{...exact(request,'watch'),after:0})
  assert(packet.events.some(e=>e.text==='Delegated chat · Waiting for input' && e.target===pc.id))
  assert(!JSON.stringify(packet).includes('Private work item'))
  assert.equal(parent().state,'running')
  const [job]=hub.data.jobs
  assert.equal(job.from,portal.id)
  assert.equal(job.target,pc.id)
  assert.equal(job.status,'pending')
  assert.equal(job.approvedUntil,undefined,'Model-authored child instructions are not a human approval')
  assert.equal(read(child,portal.id).session.agent.pending,job.id)
  await hub.resolve(pc.id,job.id,{status:'running'})
  assert.equal(parent().delegates[0].needsInput,undefined)
  assert.equal(parent().state,'running')
  await hub.resolve(pc.id,job.id,{status:'done',result:'Confirmed by PC'})
  await until(()=>parent().state==='complete')
  assert.equal(parent().delegates[0].state,'complete')
  assert.equal(read(child,portal.id).result.reply,'The note is saved.')
  assert(!JSON.stringify(parent()).includes('Confirmed by PC'))
})

test('the parent exposes a child question but only the exact child can answer and stopping the parent cancels the handoff',
  {timeout:5000},async t=>{
  const {hub,sessions,decisions,send,until,read}=await open(t)
  const request=ask('Delegate this task',{background:true})
  decisions.push(dispatch({machine:'mac',prompt:'Review the project'}),
    decide('askUser',{question:'Which project should I use?'}))
  sessions.grace=1
  await send(request)
  const child=await until(()=>read(request).session.delegates.find(d=>d.needsInput))
  const handoff=read(child).session.agent.handoff
  assert.equal(handoff.message,'Which project should I use?')
  const reply={...exact(request,'respond'),handoffId:handoff.id,decision:'answer',answer:'First'}
  assert.throws(()=>sessions.handle('mac',reply),{status:409})
  assert.equal(read(request).session.agent.handoff,undefined)
  assert(!JSON.stringify(hub.state('mac').chatSessions).includes('Which project'))
  sessions.handle('mac',exact(request,'stop'))
  await until(()=>!sessions.active.size)
  assert.equal(read(child).session.state,'stopped')
  assert.equal(read(request).session.state,'stopped')
  assert.equal(read(child).session.agent.handoff,undefined)
  assert.throws(()=>sessions.handle('mac',{...reply,...exact(child,'respond')}),{status:409})
  assert.deepEqual(hub.data.jobs,[])
})

test('steering a child keeps the parent active and follows only the replacement on the same machine',
  {timeout:5000},async t=>{
  const {sessions,decisions,send,read,until,pair}=await open(t)
  const parent=ask('Delegate my project review',{background:true})
  const pc=await pair()
  const pending=Promise.withResolvers()
  sessions.grace=1
  decisions.push(dispatch({machine:'mac',prompt:'Review my project'}),
    decide('askUser',{question:'Which project?'}),()=>pending.promise)
  await send(parent)
  const child=await until(()=>read(parent).session.delegates.find(d=>d.needsInput))
  const replacement=ask('Use the second project',{luma:false,chatId:child.chatId,steer:true,
    previousTurnId:child.turnId,target:'mac',background:true})
  await assert.rejects(send({...replacement,target:pc.id}),{status:409})
  const updated=await send(replacement)
  assert.equal(updated.session.state,'running')
  assert.equal(read(parent).session.state,'running')
  assert.equal(read(parent).session.delegates[0].turnId,replacement.turnId)
  pending.resolve(finish('Review finished.'))
  await until(()=>!sessions.active.size)
  assert.equal(read(parent).session.state,'complete')
  assert.deepEqual(read(parent).session.delegates.map(d=>d.turnId),[replacement.turnId])
  assert.equal(read(replacement).delegatedPrompt,replacement.text)
})

test('a parent explicitly assigned to a paired computer cannot dispatch to another machine',async t=>{
  const {pair,send,decisions,calls}=await open(t)
  const pc=await pair(),parent=ask('Work on this PC',{target:pc.id})
  decisions.push(dispatch({machine:'mac',prompt:'Work elsewhere'}),
    dispatch({machine:pc.id,prompt:'Work on this PC'}),finish('Completed on this PC.'))
  const failed=await send(parent)
  assert.equal(failed.session.state,'failed')
  assert.deepEqual(calls[0].accountMachines.map(d=>d.id),[pc.id])
  assert.deepEqual(failed.session.delegates,[])
  const next=await send(ask('Try again on this PC.',{chatId:parent.chatId,target:pc.id}))
  assert.equal(next.session.state,'complete')
  assert.deepEqual(next.session.delegates.map(d=>d.target),[pc.id])
})

test('the whole batch must be authorized, online and within capacity before any work starts',async t=>{
  const {hub,pair,decisions,send,calls}=await open(t)
  const other=hub.manage({op:'create',name:'Other'}).account
  const inaccessible=await pair(other.id),offline=await pair()
  hub.seen.delete(offline.id)
  const first={machine:'mac',prompt:'First'}
  for(const target of [inaccessible.id,offline.id]){
    decisions.push(dispatch(first,{machine:target,prompt:'Second'}))
    const result=await send(ask('Split this task.'))
    assert.equal(result.session.state,'failed')
    assert.deepEqual(result.session.delegates,[])
    assert(!calls.at(-1).accountMachines.some(d=>d.id===target))
  }
  const invalid=dispatch(first,{...first,agentPermission:'unexpected'})
  decisions.push(dispatch(first,first),invalid,dispatch(...Array.from({length:6},(_,i)=>({...first,prompt:'Task '+i}))))
  const result=await send(ask('Split this task.'))
  assert.equal(result.session.state,'failed')
  assert(!hub.data.chatRuns.some(row=>row.parentChatId))
  assert.equal(calls.length,5)
  assert.equal(hub.data.jobs.length,0)
})

test('delegated agents cannot recurse, create app resources or reroute device work to another machine',async t=>{
  const {hub,send,calls,decisions,pair}=await open(t)
  const pc=await pair()
  const original=dispatch({machine:'mac',prompt:'Review my desktop.'})
  decisions.push(original,dispatch({machine:pc.id,prompt:'Nested dispatch'}),
    original,decide('notes.create',{text:'New note'}),
    original,decide('machines.act',{machine:pc.id,command:'Note not allowed'}))
  for(let i=0;i<3;i++){
    const result=await send(ask('Review desktop'))
    assert.equal(result.session.state,'failed')
    assert.equal(result.session.delegates.length,1)
    assert.equal(result.session.delegates[0].state,'failed')
    assert.equal(result.session.delegates[0].target,'mac')
  }
  assert.equal(calls.length,6)
  assert.equal(hub.data.chatRuns.length,6)
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(hub.data.notes,[])
})

test('a child inherits the explicit owner permission and the model cannot supply its own or pass credentials',async t=>{
  const {hub,send,decisions}=await open(t)
  const state=hub.agent.state.bind(hub.agent)
  hub.agent.state=self=>({...state(self),permissionModes:[{id:'restricted',label:'Restricted'}]})
  const request=ask('Run this with restricted permissions',{agentPermission:'restricted',agentRevision:hub.agent.revision})
  const permitted={machine:'mac',prompt:'Organize the task'}
  decisions.push(dispatch({...permitted,agentPermission:'restricted'}),dispatch({...permitted,prompt:'Ask for an access token'}),
    dispatch(permitted),finish('Completed.'))
  const result=await send(request)
  assert.equal(result.session.state,'complete')
  assert.equal(result.session.delegates.length,1)
  const children=hub.data.chatRuns.filter(r=>r.parentChatId)
  assert.equal(children.length,1)
  assert.equal(children[0].agentPermission,'restricted')
  assert.equal(children[0].text,permitted.prompt)
})

test('a shared machine must be explicitly granted and revocation removes the child link and pending request',
  {timeout:5000},async t=>{
  const {hub,sessions,pair,send,calls,decisions,read,until}=await open(t)
  const other=hub.manage({op:'create',name:'Team member'}).account
  const pc=await pair(other.id)
  const share=capabilities=>hub.share(pc.id,{deviceId:pc.id,accountId:'owner',capabilities})
  share(['note'])
  const parent=ask('Use our shared workstation',{background:true})
  decisions.push(dispatch({machine:pc.id,prompt:'Note Shared item'}),decide('machines.act',{command:'Note Shared item'}))
  sessions.grace=1
  await send(parent)
  const child=await until(()=>read(parent).session.delegates.find(d=>d.needsInput))
  const device=calls[0].accountMachines.find(d=>d.id===pc.id)
  assert.equal(device.shared,true)
  assert.deepEqual(device.actions,['note'])
  assert.equal(hub.data.jobs[0].approvedUntil,undefined)
  share([])
  await until(()=>!sessions.active.size)
  assert.equal(hub.data.jobs[0].status,'cancelled')
  assert.equal(read(parent).session.state,'failed')
  assert.deepEqual(read(parent).session.delegates,[])
  assert.throws(()=>read(child),{status:404})
})
