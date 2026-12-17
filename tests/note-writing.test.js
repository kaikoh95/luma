import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
globalThis.location={origin:'https://fixture.test'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location
import {fixture} from './cloud-fixture.js'
import {handleOrganizer} from '../hub/organizer.js'
import {localModels} from '../hub/intelligence.js'
import {noteWriter,selectNoteWriter} from '../hub/note-writing.js'
import {Hub} from '../hub/core.js'
import {GoalHost} from '../hub/paired-agents.js'

const thought='Team violet chose Tuesday. [02:12] The map needs a new caption.'
const instructions='Rewrite as a friendly three-line invitation.'
const select=(provider,extra)=>({op:'insights',mode:'custom',text:thought,instructions,consent:true,
  provider:provider.id,revision:provider.revision,...extra})
async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const {hub,cloud,wire}=f
  const {metrics}=cloud.services
  const owner=await f.pair('owner','web','Owner')
  const calls=[]
  let next
  hub.ai.info=()=>({name:'House writer',enabled:true,local:true,provider:'apple'})
  const install=()=>metrics.install(async(input,args,job,self)=>{
    calls.push({input,args,job,self})
    return next?next():{reply:'Draft from the model',usage:{input:23,output:12}}
  })
  install()
  const send=async(data,target=owner)=>(await exchange(target.peer,'organizer',data,undefined,f.send)).data
  const local=async data=>{
    const r=await fetch(f.origin+'/v1/organizer',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+f.token},body:JSON.stringify(data)})
    assert.equal(r.status,200)
    return r.json()
  }
  const profile=(await send({op:'list'})).writing
  const preview={op:'insights',mode:'brief',text:thought,consent:true,revision:profile.revision}
  return {f,hub,owner,calls,send,local,wire,metrics,profile,preview,install,setNext:value=>next=value}
}
test('note insights travel privately over the owner link and remain drafts until an explicit save',async t=>{
  const {hub,send,local,owner,wire,metrics,calls,preview}=await setup(t)
  const note=(await local({op:'create',kind:'notes',text:'Unrelated text'})).notes[0]
  assert.deepEqual((await local({op:'draft',id:note.id})).note,note)
  for(const mode of ['brief','actions','decisions','tidy']){
    const draft=await send({...preview,mode})
    assert.deepEqual(draft,{text:'Draft from the model',model:'House writer'})
    const call=calls.at(-1)
    assert.equal(call.self,owner.id)
    assert.deepEqual(call.args,['--write'])
    assert.deepEqual(call.input.capabilities,[])
    assert.equal(call.job,undefined)
    assert.equal(call.input.context,'')
    assert.match(call.input.text,/Team violet/)
    assert.doesNotMatch(call.input.text,/Unrelated text/)
  }
  assert.equal(new Set(calls.map(c=>c.input.text)).size,4)
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.chatRuns.length,0)
  assert.equal(hub.data.goals.length,0)
  assert.equal(hub.data.jobs.length,0)
  assert.doesNotMatch(JSON.stringify(wire),/Team violet|House writer|Unrelated text|Draft from the model/)
  assert.doesNotMatch(JSON.stringify(hub.data),/Team violet|Draft from the model/)
  const usage=metrics.view(owner.id)
  assert.equal(usage.total.calls,4)
  assert.equal(usage.total.input,92)
  assert.equal(usage.total.output,48)
  assert.ok(usage.sessions.every(s=>s.category==='Notes'))
  const updated=await send({op:'edit',id:note.id,kind:'notes',version:note.version,text:thought})
  assert.equal(updated.notes[0].text,thought)
  await assert.rejects(send({op:'edit',id:note.id,kind:'notes',version:note.version,text:'Old draft'}),{status:409})
  assert.equal((await local({op:'draft',id:note.id})).note.text,thought)
})
test('checklist previews ask for open commitments and leave ambiguous output for human review',async t=>{
  const {hub,local,send,calls,preview,setNext}=await setup(t)
  const text='[03:12] Mira will print the map by Friday.\n- [x] Call Alex\nCould we visit again?'
  const note=(await local({op:'create',kind:'notes',text})).notes[0]
  for(const [mode,reply] of [
    ['brief','Next steps\n- [ ] Mira will print the map by Friday. [03:12]\nOpen questions\nCould we visit again?'],
    ['actions','- Mira will print the map by Friday. [03:12]\n- Could we visit again?'],
    ['actions','No confirmed open actions.']
  ]){
    setNext(()=>({reply}))
    const result=await send({...preview,mode,text:reply.startsWith('No confirmed')?'No decisions yet.':text})
    assert.equal(result.text,reply)
    const instruction=calls.at(-1).input.text
    assert.match(instruction,/confirmed, still-open/)
    assert.match(instruction,/marked \[x\] or \[X\]/)
    assert.match(instruction,/"- \[ \] "/)
    if(mode==='actions') assert.match(instruction,/plain sentence without a list marker/)
  }
  assert.deepEqual((await local({op:'draft',id:note.id})).note,note)
  assert.equal(hub.data.jobs.length,0)
})
test('note preview rejects members, stale consent, incompatible options and missing consent before dispatch',async t=>{
  const {f,hub,send,preview,calls,install}=await setup(t)
  const member=await f.pair(hub.manage({op:'create',name:'Member'}).account.id,'web')
  await assert.rejects(send({...preview,accountId:'owner'},member),{status:403})
  const client=await f.pair('owner','windows')
  await assert.rejects(send(preview,client),{status:403})
  for(const data of [{consent:false},{consent:'true'},{mode:'run'},{text:''},{mode:'__proto__'}])
    await assert.rejects(send({...preview,...data}),{status:400})
  install()
  await assert.rejects(send(preview),{status:409})
  assert.equal(calls.length,0)
  assert.equal(hub.data.notes.length,0)
})
test('revocation during a generation discards its output and still counts the attempt',async t=>{
  const {hub,metrics,owner,setNext,preview}=await setup(t)
  const release=Promise.withResolvers(),started=Promise.withResolvers()
  t.after(()=>release.resolve({}))
  setNext(()=>{started.resolve();return release.promise})
  const pending=handleOrganizer(hub,owner.id,preview,metrics)
  await started.promise
  hub.unpair(owner.id,false)
  release.resolve({reply:'A private response'})
  await assert.rejects(pending,{status:403})
  assert.equal(metrics.view('mac').total.calls,1)
  assert.doesNotMatch(JSON.stringify(hub.data),/A private response/)
})
test('local AI previews ignore action-shaped results and never expose internal provider errors',async t=>{
  const {local,send,preview,calls,hub,setNext}=await setup(t)
  setNext(()=>({reply:'Choose a date',action:'timer',value:'100'}))
  const draft=await local(preview)
  assert.deepEqual(draft,{text:'Choose a date',model:'House writer'})
  assert.equal(calls[0].self,'mac')
  assert.equal(hub.data.timers.length,0)
  setNext(()=>({error:'Do not display this fixture'}))
  await assert.rejects(send(preview),e=>e.status===422 && !e.message.includes('fixture'))
  setNext(()=>{throw Error('Private failure')})
  await assert.rejects(send(preview),e=>e.status===503 && !e.message.includes('Private'))
  assert.equal(hub.data.notes.length,0)
})

test('library search and draft reads keep write receipts available, pin and checklist changes retain them',async t=>{
  const {hub,owner,send}=await setup(t)
  const note=(await send({op:'create',kind:'notes',text:'- [ ] Draft map #field'})).notes[0]
  const peer=hub.clipOwner(owner.id),writes=peer.history?.length||0
  for(let i=0;i<125;i++){
    const result=await send({op:'list',noteQuery:i%2?'#field':'map'})
    assert.equal(result.notes[0].id,note.id)
  }
  assert.equal((await send({op:'draft',id:note.id})).note.version,note.version)
  assert.equal(peer.history?.length||0,writes)
  const target={kind:'notes',id:note.id}
  const pinned=(await send({...target,op:'pin',version:note.version,pinned:true})).notes[0]
  const next=await send({...target,op:'toggle',line:0,checked:true,version:pinned.version,noteFilter:'tasks'})
  assert.equal(peer.history?.length||0,writes+2)
  assert.equal(next.totalNotes,0)
  assert.equal(next.pinnedCount,1)
  assert.equal(next.openTaskCount,0)
})

test('exact writer consent covers custom directions and preserves the original plain text transport',async t=>{
  const {hub,send,local,profile,calls,preview}=await setup(t)
  const [provider]=profile.providers
  assert.equal(profile.provider,'current')
  assert.equal(profile.canCustomize,true)
  assert.equal(provider.revision,profile.revision)
  assert.equal((await local({op:'draft'})).writing.revision,profile.revision)
  for(const instructions of [undefined,null,'','  ','x'.repeat(2001),'\u0000','\ud800'])
    await assert.rejects(send(select(provider,{instructions})),{status:400})
  for(const invalid of [{consent:false},{endpoint:'https://example.invalid/'},{tools:['files.read']},{key:'fixture'}])
    await assert.rejects(send(select(provider,invalid)),{status:400})
  for(const id of ['__proto__','local:unknown','worker:codex','saved:openai',null])
    await assert.rejects(send({...preview,provider:id}),{status:409})
  assert.deepEqual(calls,[])
  await send(select(provider))
  await send({...preview,instructions})
  assert.match(calls[0].input.text,/friendly three-line invitation/)
  assert.match(calls[1].input.text,/overview/)
  assert.match(calls[1].input.text,/friendly three-line invitation/)
  assert.deepEqual(calls[0].args,['--write'])
  assert.deepEqual(calls[0].input.capabilities,[])
  const long='文'.repeat(2000)
  await send(select(provider,{instructions:long}))
  assert.ok(calls.at(-1).input.text.includes(long))
  const excerpt='漢'.repeat(5000)
  const expanded=('See @Note[Brief] and @Note[Draft].\n\nLuma references\n@Note[Brief] →\n'+excerpt+
    '\n\n@Note[Draft] →\n').padEnd(10000,'z')
  await send(select(provider,{instructions:expanded}))
  assert.ok(calls.at(-1).input.text.includes(JSON.stringify(expanded)))
  await send(select(provider,{instructions:expanded+'!'}))
  assert.ok(calls.at(-1).input.text.includes(JSON.stringify(expanded+'!')))
  assert.equal(calls.length,5)
  const diagram='\x60\x60\x60luma-diagram\ncanvas 960 600\nA human 0 0 60 60 "Lead"\nB result 140 0 60 60 "Summary"\nC arrow A -> B "writes"\n\x60\x60\x60'
  await send(select(provider,{instructions:'Who writes the summary?',text:diagram}))
  const {input}=calls.at(-1)
  assert.match(input.text,/Answer the user’s question/)
  assert.match(input.text,/Arrows point from the first endpoint/)
  assert(input.text.endsWith(JSON.stringify(diagram)))
  assert.deepEqual(input.capabilities,[])
  assert.doesNotMatch(JSON.stringify(hub.data),/friendly three-line|Team violet/)
})

test('only saved or discovered text routes can be chosen per preview, with exact metrics and no global change',async t=>{
  const {hub,send,metrics,wire,local}=await setup(t)
  const calls=[],secret='synthetic-key-not-a-real-credential',url='https://unlisted.invalid/api/'
  const configs={openai:{model:'writer-4',sealed:'private-wrapper',rates:{input:2,output:4}},
    'ollama-custom':{model:'remote-2',endpoint:url}}
  const store={all:()=>configs,open:async()=>secret}
  const fetcher=async(path,{body})=>{
    calls.push({path,body:body && JSON.parse(body)})
    if(path==='http://127.0.0.1:11434/api/tags')
      return Response.json({models:[{name:'small:1b',size:4000000}]})
    if(path==='http://127.0.0.1:11434/api/chat')
      return Response.json({done:true,message:{content:'Local edit'},prompt_eval_count:17,eval_count:4})
    if(path==='http://127.0.0.1:1234/v1/models')
      return Response.json({object:'list',data:[{id:'study',object:'model'}]})
    if(path==='http://127.0.0.1:1234/v1/chat/completions')
      return Response.json({choices:[{message:{content:'Studio edit'}}]})
    if(path==='https://api.openai.com/v1/responses')
      return Response.json({output_text:'External edit',usage:{input_tokens:10,output_tokens:4}})
    assert.fail('unexpected endpoint')
  }
  hub.ai=localModels(hub,null,{store,fetcher})
  metrics.install(hub.ai.engine())
  const before=structuredClone(hub.data.profile),initial=hub.think
  hub.agent.cache={clients:[],workers:[],models:[
    {id:'local:small:1b',available:true},{id:'lmstudio:study',available:true},
    {id:'local:hidden',available:false},{id:'http://wrong.invalid',available:true}]}
  const {writing}=await send({op:'list'})
  const [model,external,custom,studio]=writing.providers
  assert.deepEqual(writing.providers.map(row=>row.id),['local:small:1b','saved:openai','saved:ollama-custom','lmstudio:study'])
  assert.equal(writing.provider,model.id)
  assert(!model.external && external.external && studio.external && custom.external)
  assert.equal(new Set(writing.providers.map(row=>row.revision)).size,4)
  const desktop=(await local({op:'draft'})).writing
  assert.deepEqual(desktop,{...writing,coordinator:'This Linux host',
    machines:[{...writing.machines[0],name:'This Linux host'}]})
  assert.doesNotMatch(JSON.stringify(writing),/private-wrapper|synthetic-key|unlisted\.invalid|rates|endpoint":/)
  await assert.rejects(send(select(model,{provider:external.id})),{status:409})
  await assert.rejects(send(select(external,{consent:false})),{status:400})
  await assert.rejects(send(select(external,{provider:undefined})),{status:409})
  assert.equal(calls.length,0)
  assert.equal((await send(select(external))).text,'External edit')
  assert.equal((await send(select(model))).text,'Local edit')
  assert.equal((await send(select(studio))).text,'Studio edit')
  for(const {body} of calls.filter(row=>row.body)){
    assert.match(JSON.stringify(body),/friendly three-line invitation/)
    assert.equal(body.tools,undefined)
    assert.equal(body.capabilities,undefined)
  }
  const {total,sessions}=metrics.view('mac')
  assert.equal(total.calls,3)
  assert.equal(total.measured,2)
  assert.equal(total.external,2)
  assert.equal(total.cost,36/1e6)
  assert.equal(total.unpriced,1)
  assert.deepEqual(total.models.map(m=>m.provider).sort(),['lmstudio','ollama','openai'])
  assert(sessions.every(row=>row.category==='Notes'))
  assert.deepEqual(hub.data.profile,before)
  assert.equal(hub.think,initial)
  assert.doesNotMatch(JSON.stringify([wire,hub.data]),/private-wrapper|synthetic-key|unlisted\.invalid|friendly three-line|Team violet|External edit/)
  const count=calls.length
  hub.agent.providerChanged('openai',false)
  await assert.rejects(send(select(external)),{status:409})
  const again=(await send({op:'draft'})).writing.providers[0]
  hub.agent.cache.models=[]
  await assert.rejects(send(select(again)),{status:409})
  assert.equal(calls.length,count)
})

test('native planners require fresh dedicated consent and may return only a strictly shaped preview',async t=>{
  const {hub,send,owner,metrics,calls,wire}=await setup(t)
  const id='worker:codex',invocations=[]
  const cache=hub.agent.cache={models:[],clients:[{id:'claude',available:true},{id:'codex',available:false}],
    workers:[{id,available:true},{id:'worker:claude',available:false},{id:'unknown',available:true}]}
  hub.data.agentSettings={enabled:true,provider:id,name:'Codex agent',workerConsent:true,tools:[]}
  let value='{"text":"Preview in Markdown"}'
  hub.agent.worker=async(key,prompt)=>{
    invocations.push({key,prompt})
    return {text:value,usage:{input:22,output:8}}
  }
  hub.agent.cli=async(key,prompt)=>{
    invocations.push({key,prompt})
    return {text:'Text-only edit',usage:{input:4,output:1}}
  }
  const {writing}=await send({op:'draft'})
  const [native,cli,apple]=writing.providers
  assert.deepEqual(writing.providers.map(item=>item.id),[id,'claude','current'])
  assert.equal(writing.provider,id)
  assert(native.external && cli.external && !apple.external)
  assert.equal(native.kind,'worker')
  assert.equal(cli.kind,'cli')
  for(const workerConsent of [false,'true',undefined]) await assert.rejects(send(select(native,{workerConsent})),{status:400})
  const request=select(native,{workerConsent:true})
  await assert.rejects(send({...request,provider:cli.id}),{status:409})
  await assert.rejects(send({...request,consent:false}),{status:400})
  assert.equal(invocations.length,0)
  assert.deepEqual(await send(request),{text:'Preview in Markdown',model:'Codex agent'})
  const {key,prompt}=invocations[0]
  assert.equal(key,id)
  assert.equal(prompt.format.additionalProperties,false)
  assert.deepEqual(prompt.format.required,['text'])
  assert.deepEqual(Object.keys(prompt.format.properties),['text'])
  assert.deepEqual(Object.keys(prompt).sort(),['format','system','user'])
  assert.match(prompt.user,/friendly three-line/)
  for(value of ['plain text','{}','["text"]','{"text":""}','{"text":"no","tool":"timer"}','{"text":42}'])
    await assert.rejects(send(request),{status:422})
  value=JSON.stringify({text:'x'.repeat(5001)})
  assert.equal((await send({...request,text:'文'.repeat(12000)})).text.length,5001)
  assert.equal((await send(select(cli))).text,'Text-only edit')
  assert.equal(invocations.at(-1).key,'claude')
  assert.equal(invocations.at(-1).prompt.format,undefined)
  assert.equal(calls.length,0)
  const usage=metrics.view(owner.id)
  assert.equal(usage.total.calls,9)
  assert.equal(usage.total.external,9)
  assert.equal(usage.total.failed,6)
  assert.equal(usage.total.measured,9)
  assert.equal(usage.total.models.find(m=>m.provider==='codex').input,176)
  assert.doesNotMatch(JSON.stringify([wire,hub.data]),/friendly three-line|Team violet|Preview in Markdown|Text-only edit/)
  assert.equal(hub.data.chatRuns.length+hub.data.jobs.length+hub.data.notes.length,0)
  hub.agent.cache={...cache}
  await assert.rejects(send(request),{status:409})
  assert.equal(invocations.length,9)
})

function installWriters(hub){
  const id='worker:codex',name='Codex agent',calls=[]
  const options={models:['maple','cedar'],efforts:['low','high'],byModel:{maple:['low'],cedar:['low','high']},
    cliDefaults:{model:'cedar',effort:'low'},permissionModes:[{id:'read-only',label:'Read only'}]}
  hub.data.agentSettings={enabled:true,provider:id,name,workerConsent:true,tools:[]}
  hub.data.workerPreferences={[id]:{model:'maple',effort:'low',permissions:{notes:'read-only'}}}
  hub.ai.settings=async()=>({configs:{}})
  hub.agent.cache={models:[],services:[],discovery:{},clients:[{id:'claude',name:'Claude Code',available:true}],
    workers:[{id,kind:'worker',name,available:true,external:true,options}]}
  hub.agent.worker=async(id,prompt,signal,feature,permission,options)=>{
    calls.push({id,prompt,feature,permission,options})
    return {text:'{"text":"Edited preview"}',usage:{input:19,output:3},
      execution:options.model?undefined:{...hub.agent.cache.workers[0].options.cliDefaults,cliDefault:{model:true,effort:true}}}
  }
  hub.agent.cli=async()=>assert.fail('Must not fall back to another writer')
  return calls
}

test('Notes previews inherit the machine settings and support one-time overrides and CLI defaults',async t=>{
  const {hub,local,send,owner,metrics}=await setup(t)
  const calls=installWriters(hub),before=structuredClone(hub.data.workerPreferences)
  const {writing}=await local({op:'draft'})
  const [machine]=writing.machines,[native]=machine.providers
  assert.equal(machine.id,'mac')
  assert.equal(machine.name,hub.device('mac').name)
  assert.equal(writing.coordinator,machine.name)
  assert.equal(machine.provider,native.id)
  assert.equal(native.options.model,'maple')
  assert.deepEqual(native.options.cliDefaults,{model:'cedar',effort:'low'})
  const generate=(extra,run=send)=>run(select(native,{workerConsent:true,...extra}))
  for(const extra of [{model:'oak'},{effort:'high'},{model:null},{effort:null},{permission:'read-only'}])
    await assert.rejects(generate(extra),{status:400})
  assert.equal(calls.length,0)
  await generate({},local)
  await generate({model:'cedar',effort:'high'})
  await generate({model:'',effort:''})
  assert.deepEqual(calls.map(c=>c.options),[
    {model:'maple',effort:'low',permissions:{default:'read-only'}},
    {model:'cedar',effort:'high',permissions:{default:'read-only'}},
    {model:'',effort:'',permissions:{default:'read-only'}}
  ])
  assert.ok(calls.every(c=>c.id===native.id && c.feature==='notes' && !c.permission))
  assert.deepEqual(hub.data.workerPreferences,before)
  const {sessions,total}=metrics.view(owner.id)
  assert.equal(total.calls,3)
  assert.equal(sessions[0].execution.model,'cedar')
  assert.equal(sessions[0].execution.cliDefault.model,true)
  assert.equal(sessions[1].execution.effort,'high')
})

test('owner Notes preview uses the exact linked writer, returns usage and never creates a chat or switches machines',async t=>{
  const {hub,f,send,owner,metrics,wire}=await setup(t)
  const here=installWriters(hub)
  const studio=(await setup(t)).hub,there=installWriters(studio)
  const peer=await f.pair('owner','linux','Studio'),target=peer.id
  const host=new GoalHost(studio)
  t.after(()=>host.disconnect())
  const tasks=[]
  const link={info:{hostGoals:true,id:target},call:async(op,data)=>{
    const reply=await peer.call(op,data)
    if(reply.task) tasks.push(reply.task)
    return reply
  }}
  const poll=()=>host.poll(link,{self:target,account:{id:'owner',role:'owner'},
    devices:[{id:target,platform:'linux',accountId:'owner'}]})
  const remote=async()=>(await send({op:'draft'})).writing.machines.find(m=>m.id===target)
  assert.deepEqual((await remote()).providers,[])
  await poll()
  const machine=await remote(),[native,cli]=machine.providers
  assert.equal(machine.name,'Studio')
  assert.equal(machine.provider,'worker:codex')
  assert.equal(native.id,machine.provider)
  assert.equal(native.options.model,'maple')
  assert.equal(native.options.cliDefaults.model,'cedar')
  assert.equal(cli.id,'claude')
  const wholeNote=thought+'\n'+'Long note context. '.repeat(1100)
  const request=select(native,{target,model:'cedar',effort:'high',workerConsent:true,text:wholeNote})
  for(const patch of [{workerConsent:false},{model:'maple'},{effort:'unsupported'},{permission:'read-only'}])
    await assert.rejects(send({...request,...patch}),{status:400})
  for(const patch of [{provider:cli.id},{target:'mac'},{target:'unknown'}])
    await assert.rejects(send({...request,...patch}),{status:409})
  assert.equal(metrics.view(owner.id).total.requests,0)
  let done=false
  const generating=send(request).finally(()=>{done=true})
  generating.catch(()=>{})
  for(let i=0;i<80 && !done;i++){
    await poll()
    if(!done) await delay(5)
  }
  assert.ok(done,'The paired preview must return a receipt')
  assert.deepEqual(await generating,{text:'Edited preview',model:'Codex agent'})
  assert.equal(tasks.length,1)
  const [task]=tasks
  assert.equal(task.provider,native.id)
  assert.equal(task.brief,'')
  assert.equal(task.chat,undefined)
  assert.equal(task.context,undefined)
  assert.equal(task.notesV1.text,wholeNote)
  assert.equal(task.notesV1.target,undefined)
  assert.equal(there.length,1)
  assert.equal(there[0].feature,'notes')
  assert.deepEqual(there[0].options,{model:'cedar',effort:'high',permissions:{default:'read-only'}})
  assert.equal(there[0].prompt.tools,undefined)
  assert.match(there[0].prompt.user,/friendly three-line invitation/)
  assert.equal(here.length,0)
  const {sessions,total}=metrics.view(owner.id),[row]=sessions
  assert.equal(total.calls,1)
  assert.equal(total.requests,1)
  assert.equal(total.input,19)
  assert.equal(total.output,3)
  assert.equal(row.category,'Notes')
  assert.deepEqual(row.execution,{model:'cedar',effort:'high',permission:'read-only'})
  assert.equal(row.work[0].host,'Studio')
  assert.equal(row.work[0].provider,native.name)
  for(const machine of [hub,studio]){
    assert.equal(machine.data.chatRuns.length+machine.data.jobs.length+machine.data.notes.length,0)
    assert.doesNotMatch(JSON.stringify(machine.data),/Team violet|friendly three-line invitation|Edited preview/)
  }
  assert.doesNotMatch(JSON.stringify(wire),/Team violet|friendly three-line invitation|Edited preview/)
  const chat=await owner.call('agent',{op:'chatProviders',target})
  assert.ok(chat.providers.every(p=>!p.noteRevision))
  studio.agent.cache={...studio.agent.cache}
  await poll()
  assert.deepEqual(await owner.call('agent',{op:'chatProviders',target}),chat)
  assert.notEqual((await remote()).providers[0].revision,native.revision)
  await assert.rejects(send(request),{status:409})
  link.info.hostGoals=false
  await poll()
  assert.deepEqual((await remote()).providers,[])
  await assert.rejects(send(request),{status:409})
  assert.equal(here.length,0)
  assert.equal(there.length,1)
})

test('disabled settings hide choices unless an enabled Agent remains, and revoked in-flight tools cannot deliver',async t=>{
  const {hub,send,metrics}=await setup(t)
  const started=Promise.withResolvers(),done=Promise.withResolvers()
  hub.agent.cache={clients:[{id:'claude',available:true}],workers:[],models:[]}
  hub.agent.cli=async()=>{started.resolve();return done.promise}
  hub.data.profile.intelligence=false
  assert.equal((await send({op:'list'})).writing.enabled,false)
  hub.data.agentSettings={enabled:true,provider:'claude',name:'Claude Code'}
  const {writing}=await send({op:'draft'})
  assert.equal(writing.provider,'claude')
  const pending=send(select(writing.providers[0]))
  await started.promise
  hub.agent.cache.clients=[]
  done.resolve({text:'Private in-flight answer'})
  await assert.rejects(pending,{status:409})
  assert.equal(metrics.view('mac').total.calls,1)
  assert.doesNotMatch(JSON.stringify(hub.data),/Private in-flight/)
})

test('pinning an exact writer persists only the display identity, grants no consent and never substitutes a replacement',async t=>{
  const {f,hub,send,owner,calls,profile,preview,metrics}=await setup(t)
  hub.data.pool={name:'Art studio'}
  const member=await f.pair(hub.manage({op:'create',name:'Member'}).account.id,'web')
  const device=await f.pair('owner','windows')
  const worker={id:'worker:codex',available:true}
  hub.agent.cache={models:[],clients:[],workers:[worker]}
  hub.agent.worker=async()=>assert.fail('Preference must never start a provider.')
  const before=structuredClone(hub.data.profile)
  const list=async()=>(await send({op:'draft'})).writing
  const info=await list(),native=info.providers.find(item=>item.kind==='worker')
  assert.equal(info.coordinator,'Art studio')
  assert.equal(info.preferred,'auto')
  const pin={op:'selectWriter',provider:native.id,revision:native.revision}
  const choose=(data,self=owner.id)=>selectNoteWriter(hub,self,data).writing
  for(const other of [member.id,device.id]) assert.throws(()=>choose(pin,other),{status:403})
  for(const bad of [{provider:'unknown'},{revision:undefined},{revision:profile.revision}])
    assert.throws(()=>choose({...pin,...bad}),{status:409})
  assert.throws(()=>choose({...pin,instructions}),{status:400})
  assert.throws(()=>choose({...pin,consent:true}),{status:400})
  const selected=choose(pin)
  assert.equal(selected.provider,native.id)
  assert.equal(selected.preferred,native.id)
  assert.equal(selected.preferredName,native.name)
  assert.equal(selected.unavailable,false)
  assert.deepEqual(hub.data.noteWriterPreference,{provider:native.id,name:native.name,external:true})
  const loaded=new Hub(f.dir)
  assert.deepEqual(loaded.data.noteWriterPreference,hub.data.noteWriterPreference)
  assert.deepEqual(hub.data.profile,before)
  assert.deepEqual(selected,noteWriter(hub,'mac'))
  await assert.rejects(send(select(native)),{status:400})
  await assert.rejects(send(preview),{status:409})
  worker.available=false
  const missing=await list()
  assert(missing.unavailable && missing.enabled)
  assert.equal(missing.preferred,native.id)
  assert.equal(missing.provider,undefined)
  assert.equal(missing.revision,undefined)
  assert.equal(missing.name,undefined)
  await assert.rejects(send(select(native,{workerConsent:true})),{status:409})
  assert.equal(metrics.view('mac').total.requests,0)
  assert.equal(calls.length,0)
  const reset=choose({op:'selectWriter',provider:'auto'},'mac')
  assert.equal(reset.provider,'current')
  assert.equal(reset.preferred,'auto')
  assert.equal(reset.unavailable,false)
  assert.equal(hub.data.noteWriterPreference,undefined)
  assert.equal((new Hub(f.dir)).data.noteWriterPreference,undefined)
  choose({provider:'current',revision:reset.revision})
  hub.ai.info=()=>({enabled:true,local:false,provider:'openai',name:'Different provider'})
  assert.equal((await list()).unavailable,true)
  assert.equal((await list()).provider,undefined)
  assert.equal((await list()).preferredName,'House writer')
})

test('Apple is a distinct optional text-only writer. Auto never opts in or requires a chat engine',async t=>{
  const {hub,send,metrics,calls,owner}=await setup(t)
  const original=hub.ai.agentModel
  const apple={enabled:true,local:true,provider:'apple',name:'Apple Intelligence'}
  const invocations=[]
  hub.ai.info=()=>({enabled:false,provider:'commands',local:true})
  metrics.install(null)
  const empty=(await send({op:'list'})).writing
  assert.equal(empty.enabled,false)
  assert.equal(empty.canCustomize,true)
  hub.ai.agentModel=id=>id==='apple'?apple:original(id)
  hub.ai.agentCompletion=async(id,prompt,signal,self)=>{
    invocations.push({id,prompt,self})
    return {text:'Local-only result',usage:{input:4,output:3}}
  }
  const info=(await send({op:'draft'})).writing
  assert.equal(info.preferred,'auto')
  assert.equal(info.provider,undefined)
  assert.equal(info.revision,undefined)
  const [option]=info.providers
  assert.equal(option.id,'apple')
  assert.equal(option.external,false)
  await assert.rejects(send(select(option,{provider:undefined})),{status:409})
  const selected=selectNoteWriter(hub,'mac',{provider:'apple',revision:option.revision})
  assert.equal(selected.writing.name,apple.name)
  await assert.rejects(send(select(option,{consent:false})),{status:400})
  assert(!invocations.length)
  const result=await send(select(option))
  assert.equal(result.text,'Local-only result')
  assert.equal(invocations.length,1)
  assert.equal(invocations[0].id,'apple')
  assert.equal(invocations[0].self,owner.id)
  assert.equal(invocations[0].prompt.write,true)
  assert.equal(invocations[0].prompt.format,undefined)
  assert.equal(calls.length,0)
  const usage=metrics.view(owner.id)
  assert.deepEqual(usage.sessions.map(({category,here,external,model})=>({category,here,external,model})),
    [{category:'Notes',here:true,external:0,model:apple.name}])
  assert.equal(metrics.view('mac').sessions[0].here,false)
  assert.equal(hub.think,null)
})
