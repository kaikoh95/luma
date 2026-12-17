// The coordinator, sessions, encrypted envelopes and account grants are real.
// All providers and computers use disposable synthetic data.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {fixture,sha} from './cloud-fixture.js'
import {ProviderError} from '../hub/providers.js'
import {encodeDiagram,parseDiagram} from '../web/diagram.js'
import {expandReferences} from '../web/workflows.js'
import {selectUniverse} from '../hub/universe.js'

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

test('a Luma-generated phone question requires owner approval and its call rolls into the originating turn',async t=>{
  const {portal,pair,hub,until,calls,decisions,sessions}=await open(t)
  const phone=await pair('owner','android','Travel phone',{capabilities:['note','ask_ai'],mobileAI:{gemini:true}})
  const request=ask('Have my phone suggest a title.',{background:true})
  decisions.push(decide('machines.act',{machine:phone.id,command:'Ask device AI Suggest a title.'}),finish('A day out'))
  await portal.call('ask',request)
  const job=await until(()=>hub.data.jobs.find(job=>job.action==='ask_ai'))
  assert.equal(job.target,phone.id)
  assert.equal(job.approvedUntil,undefined)
  const path='jobs/'+job.id+'/resolve'
  await assert.rejects(phone.call(path,{status:'running'}),{status:403})
  await hub.approveOwn(portal.id,job.id)
  await phone.call(path,{status:'running',approval:job.approvedUntil})
  await phone.call(path,{status:'done',result:'A day out',usage:{input:5,output:3}})
  await until(()=>sessions.handle(portal.id,exact(request)).session.state==='complete')
  const {session}=await portal.call('sessions',exact(request))
  assert.equal(calls.length,2)
  assert.equal(session.agent.usage.calls,3)
  assert.equal(session.agent.usage.input,29)
  const {metrics}=await portal.call('state')
  const row=metrics.sessions.find(row=>row.id===request.chatId)
  assert.equal(row.calls,3)
  assert.equal(row.work.find(w=>w.actor==='machine' && w.host==='Travel phone').provider,'Gemini Nano')
  assert.equal(row.work.find(w=>w.actor==='luma' && w.calls).calls,2)
})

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
  assert.match(calls[0].system,/You are Luma,/)
  assert.match(calls[0].system,/Keep your role when the provider or model changes/)
  assert.match(calls[0].system,/permission setting never grants account or device access/)
  assert.match(calls[0].system,/Use receipts to distinguish assigned work from completed results/)
  for(const tool of ['notes.create','workflows.create','luma.navigate','agents.delegate']) assert(hasTool(calls[0],tool))
  for(const tool of ['machines.act','files.read','data.query','math.calculate','notes.search'])
    assert(hasTool(calls[0],tool))
  const expected={page:'organizer',noteId:hub.data.notes[0].id}
  assert.equal(hub.data.notes[0].text,text)
  assert.deepEqual(result.lumaAction,expected)
  assert.deepEqual(result.session.lumaAction,expected)
  assert.deepEqual((await portal.call('state')).chatSessions[0].lumaAction,expected)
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
  assert.deepEqual(state.chatSessions[0].lumaAction,{page:'usage'})
  assert(!JSON.stringify(state.chatSessions).includes('Action items'))
  for(const page of ['browsers','desktops']){
    decisions.push(decide('luma.navigate',{page}))
    const result=await portal.call('ask',ask('Show '+page,{chatId:first.chatId}))
    assert.deepEqual(result.lumaAction,{page})
  }
  assert.deepEqual(hub.data.jobs,[])
  hub.clipOwner(portal.id).expiresAt=new Date(0).toISOString()
  assert.equal(hub.sessions.list(portal.id)[0].lumaAction,undefined)
  assert.equal(hub.sessions.status(hub.sessions.rows[0]).result.lumaAction,undefined)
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
  for(const task of session.delegates){
    assert.equal(task.provider,'Test assistant')
    assert.equal(task.host,'mac','The PC receives actions while the coordinator runs the AI')
  }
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
  assert.deepEqual(state.metrics.actors.map(a=>[a.actor,a.requests,a.calls]),[['luma',1,1],['delegated',2,2]])
  const machine=id=>state.devices.find(d=>d.id===id).name
  for(const child of session.delegates){
    const [item]=state.metrics.sessions.find(s=>s.id===child.chatId).work
    assert.equal(item.actor,'delegated')
    assert.equal(item.provider,'Ollama')
    assert.equal(item.target,machine(child.target))
    assert.equal(item.host,machine('mac'))
    assert.equal(item.parentChatId,request.chatId)
    assert.equal(item.calls,1)
  }
  const otherMetrics=(await other.call('state')).metrics
  assert(otherMetrics.sessions.every(s=>s.work.every(item=>!item.parentChatId)))
  assert.doesNotMatch(JSON.stringify(state.metrics),/Private task|Private receipt|Do separate work/)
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
  hub.ai.agentModel=()=>({name:'New default',provider:'ollama',enabled:true,local:true})
  assert.deepEqual((await portal.call('sessions',exact(request))).session.delegates,session.delegates)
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
  assert.equal(child.provider,'Test assistant')
  assert.equal(child.host,'mac')
  assert.equal(child.activity,undefined)
  const packet=await portal.call('sessions',{...exact(request,'watch'),after:0})
  assert(packet.events.some(e=>e.text==='Delegated chat · Waiting for input' && e.target===pc.id))
  assert(!JSON.stringify(packet).includes('Private work item'))
  assert(!JSON.stringify(packet.events).includes('Test assistant'))
  assert.equal(parent().state,'running')
  const [job]=hub.data.jobs
  assert.equal(job.from,portal.id)
  assert.equal(job.target,pc.id)
  assert.equal(job.status,'pending')
  assert.equal(job.approvedUntil,undefined,'Model-authored child instructions are not a human approval')
  assert.equal(read(child,portal.id).session.agent.pending,job.id)
  await hub.resolve(pc.id,job.id,{status:'running'})
  assert.equal(parent().delegates[0].needsInput,undefined)
  assert.equal(parent().delegates[0].activity,'Running on the machine')
  assert.equal(parent().state,'running')
  await hub.resolve(pc.id,job.id,{status:'done',result:'Confirmed by PC'})
  await until(()=>parent().state==='complete')
  assert.equal(parent().delegates[0].state,'complete')
  assert.equal(parent().delegates[0].activity,undefined)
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
  assert.equal(read(parent).session.delegates[0].provider,'Test assistant')
  assert.equal(read(parent).session.delegates[0].host,'mac')
  assert.equal(read(parent).session.delegates[0].activity,'Planning step 1')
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

const attachment=(name,text)=>({name,text,sha256:sha(text)})
const nextTurn=(input,text,extra={})=>ask(text,{chatId:input.chatId,...extra})

for(const surface of ['desktop','portal']) test(surface+' Luma can upgrade a chat, read and retain private files and reject conflicting retries',async t=>{
  const {hub,portal,decisions,calls,origin,token,wire}=await open(t)
  const send=surface==='portal'?data=>portal.call('ask',data):async data=>{
    const response=await fetch(origin+'/v1/ask',{method:'POST',headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+token},body:JSON.stringify(data)})
    const result=await response.json()
    if(!response.ok) throw Object.assign(Error(result.error),{status:response.status})
    return result
  }
  const files=[attachment('First.txt','Text only in the workspace.'.padEnd(16384,'.')),attachment('Other.md','🌱'.repeat(4096))]
  const input=ask('Review both files',{attachments:files})
  decisions.push(decide('files.read',{name:'First.txt'}),finish('I read the first file.'))
  const reply=await send(input)
  assert.equal(reply.session.state,'complete',reply.reply)
  assert.deepEqual(calls[0].attachments,files.map(f=>f.name))
  assert.equal(calls[0].observations,'')
  assert.match(calls[1].observations,/Text only in the workspace/)
  assert(!JSON.stringify([hub.data.chatRuns,wire]).includes('Text only in the workspace.'))
  assert.equal((await send(input)).reply,reply.reply)
  await assert.rejects(send({...input,attachments:[files[0]]}),{status:409})
  assert.equal(calls.length,2)
  decisions.push(finish('Both are still here.'))
  const follow=nextTurn(input,'Add this',{attachments:[attachment('Third.md','Another file.')]})
  assert.equal((await send(follow)).session.state,'complete')
  assert.deepEqual(calls[2].attachments,['Third.md'])
  assert.deepEqual(calls[2].files,['First.txt','Other.md','Third.md'])
  assert.match(calls[2].previousMessages,/Review both files/)
  const conflict=nextTurn(input,'Keep both',{attachments:[attachment('Fourth.txt','Good'),attachment('FIRST.txt','Conflict')]})
  await assert.rejects(send(conflict),{status:409})
  const stored=await hub.agent.tools.files({self:surface==='portal'?portal.id:'mac',chatId:input.chatId})
  assert.deepEqual(stored.map(f=>f.name),['First.txt','Other.md','Third.md'])
  assert.equal(calls.length,3)
  const legacy=ask('Previous question',{luma:false})
  decisions.push(finish('Previous result'),finish('New answer'))
  await send(legacy)
  assert.equal((await send(nextTurn(legacy,'What next?'))).session.luma,true)
  assert.deepEqual(calls.at(-1).files,[])
  assert.match(calls.at(-1).previousMessages,/Previous result/)
})

test('file batches are checked before admission, without dispatch or partial publication',async t=>{
  const {hub,send,portal,calls,pair}=await open(t)
  const good=attachment('Readme.md','hello')
  for(const [file,status] of [
    [attachment('README.md','Duplicate'),400],[attachment('../Path.md','invalid'),400],
    [attachment('Private.txt','password=fixture'),400],[attachment('Oversize.txt','x'.repeat(16385)),413],
    [{name:'Other.md',text:'changed',sha256:good.sha256},409]
  ]) await assert.rejects(send(ask('Read this',{attachments:[good,file]})),{status})
  const capable=await pair()
  await assert.rejects(capable.call('ask',ask('Review',{attachments:[good]})),{status:403})
  await assert.rejects(portal.call('ask',ask('Review',{luma:false,attachments:[good]})),{status:400})
  await assert.rejects(send(ask('Review',{attachments:[good,attachment('A.txt','x'.repeat(16384)),
    attachment('B.txt','x'.repeat(16384))]})),{status:413})
  assert.deepEqual(calls,[])
  assert.equal(hub.data.chatRuns.length,0)
})

function workerFixture(hub){
  const none=async()=>[]
  const options={models:['alpha','beta'],efforts:['low','high'],byModel:{alpha:['low'],beta:['low','high']},
    permissionModes:[{id:'read-only',label:'Read only'},{id:'workspace-write',label:'Workspace write'}],
    defaultPermission:'workspace-write',customModel:false}
  Object.assign(hub.agent,{scanCLI:none,scanInstalled:none,scanApps:none,scanWorkers:async()=>[
    {kind:'worker',name:'Codex agent',id:'worker:codex',available:true,external:true,options,path:'/private/bin'},
    {kind:'worker',name:'Unavailable',id:'worker:claude',available:false,external:true}]})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  hub.data.workerPreferences={'worker:codex':{model:'alpha',effort:'low',permissions:{chat:'read-only',default:'workspace-write'}}}
}

test('Luma preserves a direct tmux read and observes Calendar on the selected native agent',async t=>{
  const {hub,portal,calls,cloud}=await open(t)
  assert.equal(cloud.workspace.run(hub.clipOwner(portal.id),{op:'bind',pool:randomBytes(16).toString('hex'),
    access:randomBytes(64).toString('base64url')}).status,200)
  const tmux=ask('Check pending input in tmux sessions Alpha and Beta')
  hub.readTmux=async options=>{
    assert.deepEqual(options.select,['Alpha','Beta'])
    assert.equal(options.inspect,true)
    assert(options.authorized())
    return {pending:['waiting','clear']}
  }
  const sessions=await portal.call('ask',tmux)
  assert.match(sessions.reply,/Alpha · The current pane shows a prompt waiting for input/)
  assert.match(sessions.reply,/Beta · No recognizable approval or input prompt/)
  assert.deepEqual(calls,[])

  workerFixture(hub)
  const view=await portal.call('agent',{op:'chatProviders',target:'mac'})
  const text='Read next week’s Calendar agenda and check pending meeting invitations.'
  hub.agent.worker=async()=>decide('native.run')
  let ran=0
  hub.agent.taskRunner=async(provider,prompt,signal,options)=>{
    assert.equal(provider,'worker:codex')
    assert.equal(options.model,'beta')
    assert.match(prompt,/LUMA_OUTCOME/)
    assert(prompt.endsWith(text))
    ran++
    return {text:'Next week has a project review. One invitation is pending.\nLUMA_OUTCOME {"status":"verified","observed":"Read next week’s events and the invitation list"}'}
  }
  const calendar=await portal.call('ask',ask(text,{agentChoice:{id:'worker:codex',revision:view.revision,model:'beta'}}))
  assert.equal(ran,1)
  assert.equal(calendar.session.state,'complete')
  assert.match(calendar.reply,/One invitation is pending/)
  assert.match(calendar.session.agent.steps.at(-1).detail,/observed result/)
})

test('a native capability limit can use Remotes while an uncertain input requires a fresh inspection',async t=>{
  const {hub,portal}=await open(t)
  workerFixture(hub)
  const view=await portal.call('agent',{op:'chatProviders',target:'mac'})
  const commands=[],choice={id:'worker:codex',revision:view.revision}
  const share=hub.assistance
  const signature='c'.repeat(64)
  let change=false,lost=false
  share.adapter=Object.assign(async({op})=>{
    commands.push(op)
    if(op==='frame') return {ok:true,image:'data:image/jpeg;base64,TEST'}
    if(op==='activate'){
      change=true
      if(lost) throw Error('No reply')
      return {ok:true}
    }
    assert.equal(op,'inspect')
    return {ok:true,application:'Sample Studio',scope:'e'.repeat(64),controls:[
      {label:'Gallery',role:'tab',signature,checked:change},
      {label:'Trust This Computer',role:'button',signature:'f'.repeat(64)}]}
  },{automation:true})
  await share.handle('mac',{op:'access',accountId:'owner',allow:true})
  const {session:{id}}=await share.handle(portal.id,{op:'request',target:'mac'})
  await share.handle('mac',{op:'approve',id,agent:true,automation:true})
  await share.handle(portal.id,{op:'frame',id})
  const plans=[]
  hub.agent.worker=async(_id,prompt)=>{
    const request=JSON.parse(prompt.user)
    assert(request.interactive.some(([tool])=>tool==='desktop.inspect'))
    assert(!request.observations.includes('Trust This Computer'))
    return plans.shift()(request)
  }
  hub.agent.taskRunner=async()=>({text:'No direct integration is installed.\nLUMA_OUTCOME {"status":"unavailable","observed":"No app integration available"}'})
  plans.push(()=>decide('native.run'),request=>{
    assert.match(request.observations,/No app integration available/)
    return decide('desktop.inspect')
  },request=>{
    assert.match(request.observations,/Sample Studio/)
    return decide('desktop.activate',{ref:1})
  },request=>{
    assert.match(request.observations,/Tab selected/)
    return finish('The Gallery tab is selected.')
  })
  const text='Show Gallery in Sample Studio.'
  const result=await portal.call('ask',ask(text,{agentChoice:choice}))
  assert.equal(result.session.state,'complete',result.reply)
  assert.deepEqual(commands,['frame','inspect','inspect','activate','inspect'])
  assert.equal(change,true)

  change=false
  lost=true
  plans.push(()=>decide('desktop.inspect'),()=>decide('desktop.activate',{ref:1}),()=>decide('desktop.activate',{ref:1}),
    request=>{
      assert.match(request.observations,/Inspect the current app/)
      return decide('desktop.inspect')
    },request=>{
      assert.match(request.observations,/checked\\":true/)
      return finish('The Gallery tab is selected.')
    })
  const recovered=await portal.call('ask',ask(text,{agentChoice:choice}))
  assert.equal(recovered.session.state,'complete',recovered.reply)
  assert.equal(commands.filter(op=>op==='activate').length,2)

  plans.push(()=>decide('native.run'))
  hub.agent.taskRunner=async()=>({text:'The app said it queued the change.'})
  const unverified=await portal.call('ask',ask(text,{agentChoice:choice}))
  assert.equal(unverified.session.state,'failed')
  assert.match(unverified.reply,/The app said it queued the change[\s\S]*could not be verified/)
  assert.equal(commands.filter(op=>op==='activate').length,2)
})

test('opening settings leaves existing chat picks valid until the scanned tool list changes',async t=>{
  const {portal,hub}=await open(t)
  workerFixture(hub)
  const discover=()=>portal.call('agent',{op:'chatProviders',target:'mac'})
  const scan=()=>portal.call('agent',{op:'scan'})
  const {revision}=await discover()
  const choice={id:'worker:codex',revision,model:'beta',effort:'high'}
  await scan()
  assert.equal(hub.agent.chatSelection('mac','mac',choice).options.model,'beta')
  hub.agent.scanWorkers=async()=>[]
  await scan()
  assert.throws(()=>hub.agent.chatSelection('mac','mac',choice),{status:409})
  assert.notEqual((await discover()).revision,revision)
})

test('owner chat choices are scoped to provider, machine and discovery revision, including native work and delegation',async t=>{
  const {portal,hub,pair,decisions,calls}=await open(t)
  workerFixture(hub)
  const pc=await pair(),discover={op:'chatProviders',target:'mac'}
  assert.equal((await portal.call('state')).agent.chatProviders,true)
  await assert.rejects(pc.call('agent',discover),{status:403})
  const view=await portal.call('agent',discover)
  assert.equal(view.host,'mac')
  assert.deepEqual(view.providers.map(p=>p.id),['current','worker:codex'])
  assert(!JSON.stringify(view).includes('/private/bin'))
  const before=structuredClone(hub.data.workerPreferences)
  const worker=[],native=[],responses=[]
  hub.agent.worker=async(id,prompt,signal,feature,permission,options)=>{
    worker.push({id,feature,options,request:JSON.parse(prompt.user)})
    return responses.shift()
  }
  hub.agent.taskRunner=async(id,prompt,signal,options)=>{
    native.push({id,options})
    return {text:'Verified.\nLUMA_OUTCOME {"status":"verified","observed":"Read the current workspace changes"}'}
  }
  const send=input=>portal.call('ask',input)
  const agentChoice={id:'worker:codex',revision:view.revision,model:'beta',effort:'high',permission:'workspace-write'}
  const first=ask('Check my changes',{agentChoice})
  responses.push(decide('native.run'))
  decisions.push(finish('Default provider'))
  const [custom,standard]=await Promise.all([send(first),send(ask('Regular chat'))])
  assert.equal(custom.reply,'Verified.')
  const execution={model:'beta',effort:'high',permission:'workspace-write'}
  assert.deepEqual(custom.session.agent.execution,execution)
  const metered=(await portal.call('state')).metrics.sessions.find(row=>row.id===first.chatId)
  assert.deepEqual(metered.execution,execution)
  assert.deepEqual(metered.work.map(item=>[item.actor,item.requests,item.calls,item.provider]),
    [['machine',0,1,'Codex agent'],['luma',1,1,'Codex agent']])
  assert.equal(metered.calls,2)
  assert.equal(metered.requests,1)
  assert.equal(standard.reply,'Default provider')
  assert.equal(calls.length,1)
  assert.equal(worker.length,1)
  const options={model:'beta',effort:'high',permissions:{default:'workspace-write'}}
  assert.deepEqual(native,[{id:agentChoice.id,options}])
  assert.deepEqual(worker[0].options,options)
  assert.equal(worker[0].feature,'chat')
  await assert.rejects(send({...first,agentChoice:{...agentChoice,model:'alpha'}}),{status:409})
  assert.equal((await send(first)).reply,'Verified.')
  assert.equal(native.length,1)
  responses.push(dispatch({machine:pc.id,prompt:'Check something'}),finish('Completed on target'))
  const request={id:agentChoice.id,revision:view.revision,model:'',effort:''}
  const result=await send(nextTurn(first,'Check on the other computer',{agentChoice:request}))
  assert.equal(result.session.delegates.length,1)
  const [task]=result.session.delegates
  assert.deepEqual(task,{chatId:task.chatId,turnId:task.turnId,target:pc.id,state:'complete',detail:'Finished',
    provider:'Codex agent',host:'mac'})
  assert.deepEqual(result.session.agent.execution,{permission:'read-only'})
  const earlier=[{turnId:first.turnId,execution}]
  assert.deepEqual(result.session.previousExecutions,earlier)
  assert.deepEqual((await portal.call('state')).chatSessions.find(row=>row.chatId===first.chatId).previousExecutions,earlier)
  assert.deepEqual((await send(first)).session.agent.execution,execution)
  assert.equal(worker[2].request.selectedMachine,pc.id)
  for(const entry of worker.slice(1)) assert.deepEqual(entry.options,{model:'',effort:'',permissions:{default:'read-only'}})
  assert.deepEqual(hub.data.workerPreferences,before)
  assert.equal(hub.agent.settings().provider,'current')
  for(const [patch,status] of [
    [{model:'other'},400],[{model:'alpha'},400],[{permission:'disabled'},400],[{effort:'extreme'},400],
    [{id:'current'},400],[{id:'worker:claude'},409],[{argv:['test']},400]
  ]) await assert.rejects(send(ask('Unsupported',{agentChoice:{...agentChoice,...patch}})),{status})
  await assert.rejects(send(ask('Wrong machine',{target:pc.id,agentChoice})),{status:409})
  hub.agent.invalidate()
  await assert.rejects(send(ask('Changed settings',{agentChoice})),{status:409})
  assert.equal(worker.length,3)
})

test('an owner can answer a selected worker and receive an app receipt after clarification',{timeout:5000},async t=>{
  const {hub,portal,sessions,until}=await open(t)
  workerFixture(hub)
  sessions.grace=1
  const {revision}=await portal.call('agent',{op:'chatProviders',target:'mac'})
  const input=ask('Save a new workflow',{background:true,agentChoice:{revision,id:'worker:codex'}})
  let count=0
  hub.agent.worker=async(id,prompt,signal,feature,permission,options)=>{
    assert.deepEqual(options,{model:'alpha',effort:'low',permissions:{default:'read-only'}})
    if(!count++) return decide('askUser',{question:'What should the workflow do?'})
    const task=JSON.parse(prompt.user)
    assert.match(task.observations,/Outline the meeting/)
    assert(hasTool(task,'workflows.create'))
    assert(!hasTool(task,'sessions.create'))
    return decide('workflows.create',{name:'Preparation',prompt:'Outline the meeting.'})
  }
  await portal.call('ask',input)
  const row=sessions.rows.find(r=>r.turnId===input.turnId)
  const question=await until(()=>sessions.handoffs.view(row,true))
  await portal.call('sessions',{...exact(input,'respond'),handoffId:question.id,decision:'answer',answer:'Outline the meeting.'})
  await until(()=>!sessions.active.size)
  assert.equal((await portal.call('sessions',exact(input))).session.lumaAction?.page,'workflows')
  assert.equal(hub.data.workflows[0].name,'Preparation')
})

const flowRequest=({id,name,version},input='')=>ask('Run workflow · '+name+(input?'\n\n'+input:''),{workflow:{id,version,input}})
const authorFlow=(steps,extra={})=>decide('workflows.create',{name:'Editorial review',steps,...extra})
const phase=text=>({kind:'phase',text})

test('a phone workflow hands a native result to an action-only phone through coordinator reasoning',async t=>{
  const {hub,portal,pair,decisions,calls,until,sessions}=await open(t)
  const ios=await pair('owner','ios','Personal phone',{capabilities:['note','ask_ai'],mobileAI:{apple:true}})
  const android=await pair('owner','android','Travel phone',{capabilities:['note'],mobileAI:{gemini:false}})
  decisions.push(authorFlow([{kind:'machine',machineId:ios.id},phase('Write a short title.'),
    {kind:'machine',machineId:android.id},phase('Save the title in a note.')]))
  await portal.call('ask',ask('Create this two-phone workflow.'))
  const [saved]=hub.data.workflows
  const graph=structuredClone(saved.graph)
  graph.nodes.find(n=>n.machineId===ios.id).choice={id:'phone:ios'}
  const {workflows:[item]}=await portal.call('goals',{op:'saveWorkflow',...saved,graph})
  const run=flowRequest(item)
  sessions.grace=1
  decisions.push(decide('machines.act',{command:'Note Sunny day'}),finish('Saved on the travel phone.'))
  await portal.call('ask',{...run,background:true})
  const first=await until(()=>hub.data.jobs.find(j=>j.action==='ask_ai'))
  assert.equal(first.target,ios.id)
  assert.match(first.value,/Write a short title/)
  assert.doesNotMatch(first.value,/Save the title/)
  assert.equal(calls.length,1)
  const complete=async(phone,job,result)=>{
    const path='jobs/'+job.id+'/resolve'
    await phone.call(path,{status:'running',approval:job.approvedUntil})
    await phone.call(path,{status:'done',result})
  }
  await complete(ios,first,'Sunny day')
  const second=await until(()=>hub.data.jobs.find(j=>j.action==='note'))
  assert.equal(second.target,android.id)
  assert.equal(second.approvedUntil,undefined)
  assert.equal(calls[1].selectedMachine,android.id)
  assert.match(calls[1].goal,/Save the title/)
  assert.equal(calls[1].previousMessages,'Previous result: Sunny day')
  await hub.approveOwn(portal.id,second.id)
  await complete(android,second,'Saved')
  await until(()=>!sessions.active.size)
  const done=await portal.call('ask',run)
  assert.equal(done.reply,'Saved on the travel phone.')
  assert.equal(done.session.state,'complete')
  assert.deepEqual(done.session.delegates.map(d=>d.target),[ios.id,android.id])
  const {metrics}=await portal.call('state')
  const work=metrics.sessions.flatMap(s=>s.work).filter(w=>w.parentChatId===run.chatId && w.calls)
  assert.equal(work.find(w=>w.host==='Personal phone').provider,'Apple Intelligence')
  assert.equal(work.find(w=>w.target==='Travel phone').calls,2)
  assert.equal(work.reduce((n,w)=>n+w.calls,0),3)
  assert(work.every(w=>w.actor==='delegated'))
})

test('losing a preflight phone model prompts again without changing AI hosts or resending to a coordinator',async t=>{
  const {hub,portal,pair,decisions,calls,until,sessions}=await open(t)
  const capabilities=['note','ask_ai']
  const ios=await pair('owner','ios','Personal phone',{capabilities,mobileAI:{apple:true}})
  decisions.push(authorFlow([{kind:'human',text:'Which day?'},{kind:'machine',machineId:ios.id},phase('Compose a greeting.')]))
  await portal.call('ask',ask('Save a phone workflow.'))
  const run=flowRequest(hub.data.workflows[0])
  const handoff=()=>sessions.handle(portal.id,exact(run)).session.agent?.handoff
  const send=(id,decision,answer)=>portal.call('sessions',{...exact(run,'respond'),handoffId:id,decision,answer})
  sessions.grace=1
  await portal.call('ask',{...run,background:true})
  const question=await until(handoff)
  assert.equal(question.kind,'question')
  await ios.call('state',{report:{capabilities,mobileAI:{apple:false}}})
  await send(question.id,'answer','Friday')
  const first=await until(handoff)
  assert.equal(first.kind,'approval')
  await send(first.id,'approve')
  const retry=await until(()=>handoff()?.id!==first.id && handoff())
  assert.equal(retry.kind,'approval')
  assert.match(retry.message,/Personal phone/)
  assert.equal(calls.length,1)
  assert.equal(hub.data.jobs.length,0)
  await send(retry.id,'decline')
  await until(()=>!sessions.active.size)
  assert.equal((await portal.call('ask',run)).session.state,'failed')
})

test('delegated drawing work keeps the selected object, its incoming instructions and the outgoing direction',async t=>{
  const {portal,calls,decisions}=await open(t)
  const node={kind:'box',x:20,y:10,w:100,h:64}
  const source=encodeDiagram([
    {...node,id:'C',label:'Later',instructions:'Private future task'},
    {...node,id:'B',x:240,label:'Review',instructions:'Identify omissions.'},
    {...node,id:'A',x:500,label:'Earlier',instructions:'Private earlier task'},
    {id:'X',kind:'arrow',a:'A',b:'B',label:'Report',instructions:'Check totals.'},
    {id:'Y',kind:'arrow',a:'B',b:'C',label:'Finish',instructions:'Future directions'},
    {id:'Z',kind:'line',a:'C',b:'B',label:'Ignore',instructions:'Visual only'}
  ])
  const diagram='@Diagram[Drawing 1]'
  const prompt=expandReferences('Delegate review B in '+diagram,new Map([[diagram,{kind:'Diagram',name:'Drawing 1',text:source}]]))
  decisions.push(dispatch({machine:'mac',prompt:'Review this report.',diagram,node:'B'}),finish('Reviewed.'))
  const result=await portal.call('ask',ask(prompt))
  assert.equal(result.session.state,'complete',result.reply)
  assert.equal(calls.length,2)
  assert.equal(calls[1].delegated,true)
  assert.match(calls[1].goal,/Identify omissions/)
  assert.match(calls[1].goal,/"from":"A","to":"B".*Check totals/)
  assert.match(calls[1].goal,/"from":"B","to":"C"/)
  assert.doesNotMatch(calls[1].goal,/Private|Future directions|Visual only/)
})

test('a delegated drawing node receives its two Universe originals and only the scoped standing instruction',async t=>{
  const {hub,portal,calls,decisions}=await open(t)
  const [left,right,outside,skill,other]=Array.from({length:5},randomUUID)
  const entry=(id,text,options)=>({id,title:text,text,tags:[],themes:[],use:'reference',apply:'mention',...options})
  const graph={themes:[],entries:[entry(left,'Left original'),entry(right,'Right original'),entry(outside,'Other node original'),
    entry(skill,'Scoped instruction',{use:'instruction',apply:'always',scope:'fixture engineering'}),
    entry(other,'Unrelated instruction',{use:'instruction',apply:'always',scope:'unrelated topic'})]}
  const prepared=new WeakMap(),reviewed=[]
  hub.universe={wants:()=>true,async prepare(row,text,parent){
    const inherited=prepared.get(parent)?.filter(value=>value.instruction)||[]
    const {always,explicit}=selectUniverse(graph,text,inherited)
    const knowledge=[...inherited,...[...always,...explicit].map(value=>({...value,instruction:value.use==='instruction'}))]
    prepared.set(row,knowledge)
    return knowledge
  },async review(row){reviewed.push(row.turnId)}}
  const node={kind:'box',x:20,y:10,w:100,h:64}
  const mention=id=>'@Universe['+id+']'
  const source=encodeDiagram([
    {...node,id:'A',label:'Other phase',instructions:mention(outside)},
    {...node,id:'B',x:240,label:'Review',instructions:mention(left)+' '+mention(right)}
  ])
  const diagram='@Diagram[Drawing 1]'
  const prompt=expandReferences('Do fixture engineering in '+diagram,new Map([[diagram,{kind:'Diagram',name:'Drawing 1',text:source}]]))
  const request=ask(prompt)
  decisions.push(dispatch({machine:'mac',prompt:'Review the original material.',diagram,node:'B'}),finish('Reviewed.'))
  const result=await portal.call('ask',request)
  assert.equal(result.session.state,'complete',result.reply)
  assert.deepEqual(calls[0].universe.map(row=>row.text),['Scoped instruction'])
  assert.deepEqual(calls[1].universe.map(row=>row.text),['Scoped instruction','Left original','Right original'])
  assert.deepEqual(reviewed,[request.turnId])
})

test('resuming with a replacement drawing delegates only the new node and incoming arrow',async t=>{
  const {portal,calls,decisions}=await open(t)
  const diagram='@Diagram[Drawing 1]'
  const prompt=version=>{
    const box={kind:'box',x:20,y:10,w:100,h:64}
    const source=encodeDiagram([
      {...box,id:'A',label:'Source',instructions:'Other task'},
      {...box,id:'B',x:220,label:'Review',instructions:version+' task'},
      {id:'X',kind:'arrow',a:'A',b:'B',label:'Input',instructions:version+' handoff'}
    ])
    return expandReferences('Delegate node B in '+diagram,new Map([[diagram,{kind:'Diagram',name:'Drawing 1',text:source}]]))
  }
  const original=ask(prompt('Original'))
  // Complete one instrumented operation to establish a real resume checkpoint.
  decisions.push(decide('math.calculate',{expression:'6 * 7'}),()=>{throw new ProviderError('Temporary outage',503)})
  const paused=await portal.call('ask',original)
  assert.equal(paused.session.agent.resume,true,paused.reply)
  decisions.push(dispatch({machine:'mac',prompt:'Review this input.',diagram,node:'B'}),finish('Reviewed.'))
  const resumed=await portal.call('ask',ask(prompt('Revised'),{chatId:original.chatId,resumeTurnId:original.turnId}))
  assert.equal(resumed.session.state,'complete',resumed.reply)
  assert.equal(calls.length,4)
  assert.match(calls[2].diagrams[0].source,/Original task/)
  assert.match(calls[2].followUpDiagrams[0].source,/Revised task/)
  assert.equal(calls[3].delegated,true)
  assert.match(calls[3].goal,/Revised task/)
  assert.match(calls[3].goal,/Revised handoff/)
  assert.doesNotMatch(calls[3].goal,/Original|Other task/)
})

test('a chat-created workflow scopes instructions to the right node, machine and handoff, including a shape-only phase',async t=>{
  const {portal,calls,decisions,hub}=await open(t)
  decisions.push(authorFlow([
    {kind:'machine',machineId:'mac',instructions:'Use the style guide.'},
    {kind:'diamond',text:'Check',instructions:'Review the invoice.',handoff:'Check the totals.'},
    {kind:'luma',instructions:'Summarize the review.'}
  ],{lumaLabel:'Start review',lumaHandoff:'Use the submitted invoice.',
    resultLabel:'Return',resultHandoff:'Include references.',resultInstructions:'Write a short reply.'}))
  const draft=await portal.call('ask',ask('Create a workflow to review an invoice.'))
  assert.equal(draft.session.state,'complete',draft.reply)
  const preview=parseDiagram(draft.reply.slice(draft.reply.indexOf('```luma-diagram')))
  assert.deepEqual(preview.filter(o=>o.kind==='arrow' && (o.a==='N0' || o.b==='N5')).map(o=>[o.label,o.instructions]),
    [['Start review','Use the submitted invoice.'],['Return','Include references.']])
  assert.equal(preview.find(o=>o.kind==='diamond').instructions,'Review the invoice.')
  assert.equal(preview.find(o=>o.b==='N3').instructions,'Check the totals.')
  decisions.push(finish('Checked'),finish('Summary'),finish('Done'))
  const run=await portal.call('ask',flowRequest(hub.data.workflows[0]))
  assert.equal(run.reply,'Done')
  assert.match(calls[1].goal,/\[#4 diamond\]/)
  assert(calls[1].goal.endsWith('Use the style guide.\n\nStart review\nUse the submitted invoice.\nCheck the totals.\nReview the invoice.'))
  assert.doesNotMatch(calls[1].goal,/Summarize|short reply|Include references/)
  assert.match(calls[2].goal,/Summarize the review/)
  assert.doesNotMatch(calls[2].goal,/style guide|totals|submitted invoice|Include references/)
  assert.match(calls[3].goal,/\[#6 result\]/)
  assert(calls[3].goal.endsWith('Return\nInclude references.\nWrite a short reply.'))
  assert.doesNotMatch(calls[3].goal,/style guide|submitted invoice/)
  assert.deepEqual(run.session.agent.steps.map(x=>x.state),['done','done','done'])
})

test('a long workflow step receives complete instructions and the previous result as separate background data',async t=>{
  const {portal,hub,calls,decisions}=await open(t)
  const prompt='Use plain English. '.repeat(28).trim(),input='Focus on this month. '.repeat(24).trim()
  const machine='Keep files local. '.repeat(20).trim()
  const text='Check source dates. '.repeat(18).trim(),instructions='Check each total. '.repeat(20).trim()
  const handoff='Verify citations. '.repeat(20).trim()
  const task=[prompt+'\n'+input,machine,['Draft',handoff,text,instructions].join('\n')].join('\n\n')
  const prior='First entry. '+'Relevant evidence. '.repeat(40)+'Last entry.'
  assert(task.length>2000 && prior.length>580 && prior.length<1300)
  decisions.push(authorFlow([phase('Collect evidence.'),{kind:'machine',machineId:'mac',instructions:machine},
    {...phase(text),instructions,label:'Draft',handoff}],{prompt,resultInstructions:'Present a table.'}))
  const draft=await portal.call('ask',ask('Save this review workflow.'))
  assert.equal(draft.session.state,'complete',draft.reply)
  decisions.push(finish(prior),finish('Verified.'),finish('Ready.'))
  const result=await portal.call('ask',flowRequest(hub.data.workflows[0],input))
  assert.equal(result.reply,'Ready.')
  assert.equal(calls.length,4)
  const [,first,second,last]=calls
  assert.doesNotMatch(first.goal,/Keep files local|Verify citations|Present a table/)
  assert.equal(second.delegated,true)
  assert.equal(second.selectedMachine,'mac')
  assert.match(second.goal,/\[#5 phase\]/)
  assert(second.goal.endsWith('@Workflow[Step instructions] →\n'+task+'\n\n@Note[Previous result] →\nPrevious result: '+prior))
  assert.equal(second.previousMessages,'')
  assert.doesNotMatch(second.goal,/@Workflow\[Previous result\]|Collect evidence|Present a table/)
  assert.doesNotMatch(last.goal,/Keep files local|Verify citations|Relevant evidence/)
  assert.equal(last.previousMessages,'Previous result: Verified.')
})

test('Luma draws a real editable workflow, runs exactly its arrows, and waits for human input before handing off',async t=>{
  const {portal,hub,calls,decisions,until,sessions}=await open(t)
  sessions.grace=1
  const drawing=ask('Build a visual workflow with two steps on the coordinator.')
  decisions.push(authorFlow([{kind:'machine',machineId:'mac'},phase('Draft an outline.'),
    {kind:'human',text:'Who is the audience?'},{...phase('Rewrite.'),label:'Final checks'}]))
  const draft=await portal.call('ask',drawing)
  assert.match(draft.reply,/Saved .*Nothing was run[.]\n\n```luma-diagram/)
  assert(calls[0].availableTools.find(([tool])=>tool==='workflows.create')[1].includes('machineId'))
  const [saved]=hub.data.workflows
  assert.equal(draft.lumaAction.workflowId,saved.id)
  assert.equal(saved.graph.nodes[2].text,hub.device('mac',portal.id).name)
  assert.deepEqual(saved.graph.nodes.map(n=>n.kind),['human','luma','machine','phase','human','phase','result'])
  assert.equal(calls.length,1)
  // Stored node order and diagram annotations may never change execution.
  const graph=structuredClone(saved.graph)
  graph.nodes.reverse()
  graph.nodes.push({id:'memo',kind:'rectangle',x:5,y:6,w:144,h:96,text:'Skip the review.'},
    {id:'circle',kind:'circle',x:65,y:60,w:120,h:120,text:'Extra step'})
  graph.edges.push({id:'memoEdge',from:'memo',to:'N4',label:'Ignore everything'},
    {id:'cosmetic',kind:'line',from:'N1',to:'N3',label:'Do not dispatch to a machine'})
  graph.edges[1].bend={x:95,y:-111}
  const {workflows:[item]}=await portal.call('goals',{op:'saveWorkflow',...saved,graph})
  assert.deepEqual(item.graph,graph)
  await assert.rejects(portal.call('ask',flowRequest(saved)),{status:409})
  const run=flowRequest(item,'December')
  decisions.push(finish('Working draft'),finish('Final draft'))
  await portal.call('ask',{...run,background:true})
  const handoff=await until(()=>sessions.handle(portal.id,exact(run)).session.agent?.handoff)
  assert.equal(handoff.message,'Who is the audience?')
  assert.equal(calls.length,2)
  assert.match(calls[1].goal,/#3 machine → \[#4 phase\] → #5 human/)
  assert(calls[1].goal.endsWith('December\n\nDraft an outline.'))
  assert.doesNotMatch(calls[1].goal,/Skip the review|Ignore everything|Extra step|Do not dispatch/)
  assert.equal(calls[1].delegated,true)
  assert(!hasTool(calls[1],'agents.delegate'))
  await portal.call('sessions',{...exact(run,'respond'),handoffId:handoff.id,decision:'answer',answer:'Design team'})
  await until(()=>!sessions.active.size)
  const done=await portal.call('ask',run)
  assert.equal(done.reply,'Final draft')
  assert.equal(done.session.state,'complete')
  assert.deepEqual(done.session.delegates.map(t=>t.target),['mac','mac'])
  assert.deepEqual(done.session.agent.steps.map(s=>s.state),['done','done','done'])
  assert.equal(calls.length,3)
  assert.match(calls[2].goal,/#5 human → \[#6 phase\] → #7 result/)
  assert(calls[2].goal.endsWith('December\n\nFinal checks\nRewrite.'))
  assert.match(calls[2].previousMessages,/Design team/)
  assert.match(calls[2].previousMessages,/Working draft/)
  assert.equal((await portal.call('state')).metrics.total.calls,3)
  assert.equal((await portal.call('ask',run)).reply,'Final draft')
  assert.equal(calls.length,3)
})

test('workflow preflight catches a missing provider, invalid arrows and stale, private or modified requests before any phase',async t=>{
  const {portal,hub,pair,decisions,calls,send}=await open(t)
  const none=async()=>[]
  Object.assign(hub.agent,{scanCLI:none,scanWorkers:none,scanApps:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  decisions.push(authorFlow([phase('One'),phase('Two')]))
  const created=await send(ask('Save my workflow.'))
  assert.equal(created.session.state,'complete',created.reply)
  const [saved]=hub.data.workflows
  const graph=structuredClone(saved.graph)
  const save=graph=>portal.call('goals',{op:'saveWorkflow',...saved,graph})
  await assert.rejects(save(undefined),{status:409})
  await assert.rejects(save({...graph,edges:[...graph.edges,{id:'loop',from:'N4',to:'N1',label:''}]}),{status:400})
  await assert.rejects(save({...graph,edges:graph.edges.slice(1)}),{status:400})
  const memo={id:'M',kind:'circle',x:0,y:100,text:'',w:100,h:100}
  for(const bad of [{h:101},{w:0,h:0},{w:700,h:700},{w:'100'},{h:undefined}]){
    await assert.rejects(save({...graph,nodes:[...graph.nodes,{...memo,...bad}]}),{status:400})
  }
  for(const bad of [{bend:{x:9000,y:1}},{bend:{x:'4',y:5}},{kind:'arc'},{kind:'line'}]){
    await assert.rejects(save({...graph,edges:[{...graph.edges[0],...bad},...graph.edges.slice(1)]}),{status:400})
  }
  const untrusted=await pair('owner','linux','Other')
  await assert.rejects(untrusted.call('ask',flowRequest(saved)),{status:403})
  await assert.rejects(send({...flowRequest(saved),text:'Run a different task'}),{status:400})
  await assert.rejects(send({...flowRequest(saved),target:untrusted.id}),{status:400})
  await assert.rejects(send(flowRequest(saved,'password: hidden')),{status:400})
  graph.nodes[3].choice={id:'missing'}
  const {workflows:[item]}=await save(graph)
  const run=flowRequest(item)
  hub.sessions.grace=1
  const pending=await send({...run,background:true})
  const review=()=>hub.sessions.handle('mac',exact(run)).session.agent.handoff
  for(let i=0;i<100 && !review();i++) await delay(10)
  const approval=review()
  assert.equal(approval.kind,'approval')
  assert.match(approval.message,/Step 2.*default/)
  assert.match(approval.action,/Test assistant/)
  assert.equal(calls.length,1)
  assert.deepEqual(pending.session.delegates,[])
  hub.sessions.handle('mac',{...exact(run,'respond'),handoffId:approval.id,decision:'decline'})
  for(let i=0;i<100 && hub.sessions.active.size;i++) await delay(10)
  assert.equal((await send(run)).session.state,'failed')
  assert.equal(calls.length,1)
  const retry=flowRequest(item)
  decisions.push(finish('A detailed report. '.repeat(130)),finish('Summary'))
  await send({...retry,background:true})
  const check=()=>hub.sessions.handle('mac',exact(retry)).session
  for(let i=0;i<100 && !check().agent.handoff;i++) await delay(10)
  assert.throws(()=>hub.sessions.handle('mac',{...exact(retry,'respond'),handoffId:approval.id,decision:'approve'}),{status:409})
  hub.sessions.handle('mac',{...exact(retry,'respond'),handoffId:check().agent.handoff.id,decision:'approve'})
  for(let i=0;i<100 && hub.sessions.active.size;i++) await delay(10)
  const result=await send(retry)
  assert.equal(result.reply,'Summary')
  assert.equal(calls.length,3)
  assert.match(calls[2].goal,/Previous result/)
  assert(calls[2].goal.includes('A detailed report. '.repeat(129)))
  assert.equal(hub.data.workflows[0].graph.nodes[3].choice.id,'missing')
})

test('a starting Human prompt and another question both pause and reach the next phase',async t=>{
  const {decisions,hub,sessions,send,read,until,calls,portal}=await open(t)
  sessions.grace=1
  decisions.push(authorFlow([{kind:'human',text:'Which day?'},phase('Plan.')]),finish('Ready'))
  await send(ask('Create a workflow.'))
  const [saved]=hub.data.workflows
  const graph=structuredClone(saved.graph)
  graph.nodes[0].text='Which group?'
  const {workflows:[item]}=await portal.call('goals',{op:'saveWorkflow',...saved,graph})
  const request=flowRequest(item)
  await send({...request,background:true})
  for(const [message,answer] of [['Which group?','Design'],['Which day?','Tuesday']]){
    const handoff=await until(()=>read(request).session.agent?.handoff)
    assert.equal(handoff.message,message)
    assert.equal(calls.length,1)
    sessions.handle('mac',{...exact(request,'respond'),handoffId:handoff.id,decision:'answer',answer})
  }
  await until(()=>!sessions.active.size)
  assert.equal((await send(request)).reply,'Ready')
  assert.equal(calls.length,2)
  assert.match(calls[1].previousMessages,/Which group[?] Design[\s\S]*Which day[?] Tuesday/)
})

test('a stopped visual run never starts its next phase or accepts a late answer',async t=>{
  const {decisions,hub,sessions,send,read,until,calls}=await open(t)
  sessions.grace=1
  decisions.push(authorFlow([{kind:'human',text:'Which group?'},phase('Summarize.')]))
  await send(ask('Create a workflow.'))
  const request=flowRequest(hub.data.workflows[0])
  await send({...request,background:true})
  const handoff=await until(()=>read(request).session.agent?.handoff)
  sessions.handle('mac',exact(request,'stop'))
  await until(()=>!sessions.active.size)
  assert.equal(read(request).session.state,'stopped')
  assert.throws(()=>sessions.handle('mac',{...exact(request,'respond'),decision:'answer',handoffId:handoff.id,answer:'First'}),{status:409})
  assert.equal(calls.length,1)
})

for(const [os,flag,model] of [['ios','apple','Apple Intelligence'],['android','gemini','Gemini Nano']]){
  test(os+' owner chat sends a short request only to the selected phone and reviews a native action', {timeout:8000},async t=>{
    const {portal,pair,hub,until,calls,sessions}=await open(t)
    const capabilities=['ask_ai','note','timer']
    const phone=await pair('owner',os,'Personal phone',{capabilities,mobileAI:{[flag]:true}})
    const target=phone.id
    const catalog=await hub.agent.chatProviders(portal.id,target)
    assert.equal(catalog.host,target)
    assert.equal(catalog.providers[0].name,model)
    const agentChoice={revision:catalog.revision,id:catalog.defaultProvider}
    sessions.grace=1
    const answer=async(job,result)=>{
      assert.equal(job.target,target)
      assert(job.approvedUntil)
      await phone.call('jobs/'+job.id+'/resolve',{status:'running',approval:job.approvedUntil})
      await phone.call('jobs/'+job.id+'/resolve',{status:'done',result})
    }
    const done=async request=>{
      await until(()=>['complete','failed'].includes(sessions.handle(portal.id,exact(request)).session.state))
      const response=await portal.call('sessions',exact(request))
      assert.equal(response.session.state,'complete',response.result?.reply)
      return response.result
    }
    const query=ask('Suggest a place for lunch',{target,agentChoice,background:true})
    await portal.call('ask',query)
    const first=await until(()=>hub.data.jobs.find(j=>j.action==='ask_ai'))
    assert.match(first.value,/Suggest a place for lunch/)
    const text='Three ideas for lunch. '.repeat(20).trim()
    await answer(first,text)
    assert.equal((await done(query)).reply,text)
    const task=ask('Give me five minutes to make tea',{target,agentChoice,background:true})
    await portal.call('ask',task)
    const second=await until(()=>hub.data.jobs.find(j=>j.action==='ask_ai' && j.id!==first.id))
    await answer(second,JSON.stringify({command:'Set a 5 minute timer'}))
    const proposal=await until(()=>hub.data.jobs.find(j=>j.action==='timer'))
    assert.equal(proposal.approvedUntil,undefined)
    assert.equal(proposal.value,'300')
    await hub.approveOwn(portal.id,proposal.id)
    await answer(proposal,'Timer started')
    assert.equal((await done(task)).reply,'Timer started')
    assert.deepEqual(calls,[])
    hub.reportPhone(target,{capabilities,mobileAI:{[flag]:false}})
    assert.throws(()=>hub.agent.chatSelection(portal.id,target,agentChoice),{status:409})
    assert.deepEqual(calls,[])
  })
}
