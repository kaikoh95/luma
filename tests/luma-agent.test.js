// The coordinator, sessions, encrypted envelopes and account grants are real.
// All providers and computers use disposable synthetic data.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {fixture,sha} from './cloud-fixture.js'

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
  decisions.push(decide('luma.navigate',{page:'browsers'}))
  const browsers=await portal.call('ask',ask('Show Browsers',{chatId:first.chatId}))
  assert.deepEqual(browsers.lumaAction,{page:'browsers'})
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
    return {text:'Verified.'}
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
