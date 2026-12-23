// Today's side of the comparison for the chat cases (Contract Z): the greeting, the diagram read, the draft edit
// and the lost acknowledgements on today's started coordinator. It boots only through Contract G, so the model is
// scripted, every fixture is made up and nothing leaves this process.
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,readdirSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {cloudExchange,seal,unseal} from '../../hub/cloud.js'
import {limits} from '../../hub/engine-contract.js'
import {universeClient,universeRelay} from '../../web/universe-client.js'
import {encodeDiagram} from '../../web/diagram.js'
import {expandReferences} from '../../web/workflows.js'
import {bootCoordinator} from '../baseline/coordinator.js'
import {splitBody} from '../baseline/turn.js'
import {fixture} from './fixture.js'
import {forToday,fixtureSha,scriptSha,executorSha} from './fixture-scripts.js'

// ---- a note in today's form

// Today keeps a diagram as a block of text inside the note. A node ID is a letter and at most two digits, numbered
// within its own diagram, so that a new node changes no other line.
function block(diagram,d){
  const at=new Map(diagram.nodes.map((node,i)=>[node.id,'N'+d+i]))
  return encodeDiagram([
    ...diagram.nodes.map((node,i)=>({id:at.get(node.id),kind:node.shape,x:40+i*180,y:40+d*120,w:140,h:60,
      label:node.label})),
    ...diagram.edges.map((edge,i)=>({id:'E'+d+i,kind:'arrow',a:at.get(edge.from),b:at.get(edge.to),label:edge.label}))])
}
// The one function that makes the text of a note, before a change and after it.
export const noteText=(title,text,diagrams=[])=>[title+'\n'+text,...diagrams.map(block)].join('\n\n')

const [owner]=fixture.accounts
const held=fixture.rows.notes.filter(row=>row.account===owner.id)
const todayNotes=()=>held.map(row=>({text:noteText(row.title,row.body.text,row.body.diagrams)}))
const modelLine=line=>line.kind==='note'?{kind:'text',value:noteText(line.title,line.text,line.diagrams)}:line
const changedNote=()=>modelLine(forToday('draft-edit').model.script.find(line=>line.kind==='note')).value

// ---- the two clients of the owner

const sha=text=>'sha256:'+createHash('sha256').update(text).digest('hex')

// The portal's service, in memory: what a page sends reaches the coordinator, and its answer comes back.
function relayFor(holder){
  const key=randomBytes(32).toString('base64url'),deliveries=new Map()
  const send=async message=>{
    if(message.op==='register') return {key,expires:Date.now()+86400000}
    if(message.op==='send' || message.op==='chatMessage'){
      const id=randomUUID()
      await holder.c.app.cloud.process({id,pinHash:createHash('sha256').update(message.pin).digest('hex'),
        box:message.box,...(message.op==='chatMessage'?{chatMessage:true}:{})},key)
      return deliveries.get(id)
    }
    if(message.op==='result') deliveries.set(message.id,{box:message.box})
    return message.op==='receive'?{tasks:[]}:{ok:true}
  }
  return {send,key}
}

// An answer is {status, body}. A refusal of the product is an answer and not an error.
function appClient(c){
  return async(op,data)=>{
    const response=await fetch(c.url+'/v1/'+op,{method:'POST',body:JSON.stringify(data),
      headers:{authorization:'Bearer '+c.token,'content-type':'application/json'}})
    return {status:response.status,body:await response.json()}
  }
}
// The owner's signed-in web page, paired by the product's own steps. A case that restarts the coordinator links no
// workspace (Contract G).
async function portalClient(c,relay,{workspace}){
  const {hub,cloud}=c.app
  const link=new URL(await c.invite(randomBytes(32).toString('base64url'))).searchParams
  hub.data.cloud.machineId=randomUUID()
  const pin=link.get('pin')
  const paired=await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({code:link.get('code'),name:'Portal page',
    platform:'web',capabilities:['note','timer']})),relay.send)
  if(workspace){
    await cloud.process({id:randomBytes(16).toString('hex'),pinHash:createHash('sha256').update(pin).digest('hex'),
      storage:{op:'bind',pool:randomBytes(16).toString('hex'),access:randomBytes(48).toString('base64url')}},relay.key)
    const local=cloud.status.localWork
    if(local) await cloud.setup({op:'localWork',action:'share',revision:local.revision,machineId:hub.data.cloud.machineId})
  }
  // The page's own seal (hub/cloud.js:80-101). The test client beside it sends no note operation, so it is not used.
  const key=createHash('sha256').update(paired.token).digest('hex')
  return async(op,data)=>{
    const request=randomUUID(),box=seal({op,data,request,at:Date.now(),token:paired.token},key,pin,'request')
    const reply=unseal((await relay.send({op:'send',pin,box})).box,key,pin,'response')
    if(reply.request!==request) throw new Error('The page received the answer to another request.')
    return {status:reply.status,body:reply.data}
  }
}
const ok=answer=>{
  if(answer.status!==200) throw new Error('Today refused a step of the case with '+answer.status+': '+answer.body.error)
  return answer.body
}

// The owner's Universe, unlocked on the coordinator and filled through the product's own client.
async function fillUniverse(hub,graph){
  const call=data=>hub.universe.transferLocal('mac',data)
  const client=universeClient(universeRelay(call))
  await client.unlockWithDataKey(()=>call({op:'key'}))
  await client.change(kept=>{Object.assign(kept,{entries:graph.entries,edges:graph.edges})})
}

// ---- what is counted and timed

// The clock of the coordinator's marks.
const now=()=>performance.timeOrigin+performance.now()

// The harness counts the transcript writes and not their bytes: each run that changed a file wrote that file.
export function transcriptBytes(workspace,dir){
  const folder=join(dir,'web-workspaces'),written={bytes:0,count:0}
  const files=()=>{
    try{return new Map(readdirSync(folder).map(name=>[name,statSync(join(folder,name),{bigint:true})]))}
    catch(error){
      if(error.code!=='ENOENT') throw error
      return new Map()
    }
  }
  const run=workspace.run
  workspace.run=function(...args){
    const before=files()
    try{return run.apply(this,args)}
    finally{
      const changed=[...files()].filter(([name,file])=>before.get(name)?.mtimeNs!==file.mtimeNs)
      if(changed.length) written.count++
      for(const [,file] of changed) written.bytes+=Number(file.size)
    }
  }
  return written
}

// What today added: from the caller's first message to the moment the final state was stored, less the waits of the
// script and of a person and the learning calls. model is the time the turn's own calls were with the model, and a
// call that a stop ended counts up to that stop.
export function timing(calls,marks,{from,end,waits}){
  const starts=marks.filter(mark=>mark.kind==='model-start'),ends=marks.filter(mark=>mark.kind==='model-end')
  const within=([a,b])=>Math.max(0,Math.min(b,end)-Math.max(a,from))
  const span=i=>[starts[i].at,ends[i]?.at??end]
  const of=background=>calls.flatMap((call,i)=>call.background===background && starts[i]?[span(i)]:[])
  const total=end-from-sum([...waits,...of(true)].map(within)),model=sum(of(false).map(within))
  return {total,model,added:total-model}
}

// ---- one coordinator for one case

const nearest={queued:'running',running:'running',waiting:'waiting',review:'waiting',complete:'done',failed:'failed',
  stopped:'stopped'}
const busy=state=>state==='queued' || state==='running'
const greeting=name=>name.startsWith('greeting') || name.startsWith('lost-turn')
const restarts=name=>name==='lost-turn-restart'
// The cases that run with a Universe present.
const withUniverse=name=>!restarts(name) && (greeting(name) || name.startsWith('diagram-read'))
// A real limit under the test's own. What the outcome names is the limit of the contract.
const waitMs=20000
class Unended extends Error{}
// The longest wait a timer takes. A reply scripted so late does not come before the coordinator is cut.
const heldMs=2**31-1
async function until(done){
  const end=performance.now()+waitMs
  for(;;){
    const value=await done()
    if(value) return value
    if(performance.now()>end) throw new Unended('Today did not end the case.')
    await delay(5)
  }
}

async function open(name,requester,route){
  const given=forToday(name),holder={},relay=requester==='portal' || withUniverse(name)?relayFor(holder):null
  const calls=[],reviews=[],states=[]
  let reviewing=0,turnId
  // Lengths and two yes or no facts are kept of a request. Its text is not (Contract G).
  const observe=({body})=>{
    const {parts,total}=splitBody(body)
    calls.push({parts,total,background:reviewing>0,diagram:body.includes('arrow N01 -> N02')})
  }
  const dir=mkdtempSync(join(tmpdir(),'luma-today-chat-'))
  const c=await bootCoordinator({dir,notes:todayNotes(),
    relay:relay?.send??null,model:{times:restarts(name)?[heldMs]:given.model.times,script:given.model.script.map(modelLine),observe}})
  holder.c=c
  try{
    // Today opens the Universe only once the owner's linked portal page holds the workspace, for the app's runs too.
    const page=relay?await portalClient(c,relay,{workspace:!restarts(name)}):null
    const client=requester==='portal'?page:appClient(c)
    const {hub}=c.app
    if(withUniverse(name)) await fillUniverse(hub,given.universe)
    // Both routes count probes from here: the describe below finds the browser inventory as stale as a turn does.
    const probesFrom=(await c.counts()).probes
    if(route==='direct-chat'){
      const {revision}=await hub.agent.handle('mac',{op:'describe'})
      await hub.agent.handle('mac',{op:'set',revision,enabled:false,provider:'saved:openai'})
    }
    const see=state=>{
      const next=nearest[state]
      if(next && states.at(-1)!==next) states.push(next)
    }
    // Today creates the turn's row already running, with no call of mark().
    const remember=hub.sessions.remember
    hub.sessions.remember=function(row,...rest){
      if(row.turnId===turnId) see(row.state)
      return remember.call(this,row,...rest)
    }
    // When the turn's card was raised, and when its final state, a finished preview and the last change were first on
    // disk. Today holds a card in memory, so the moment it is raised is the moment it is kept.
    const stored={}
    const save=hub.save
    hub.save=function(...args){
      const result=save.apply(this,args),at=now()
      const turn=hub.data.chatRuns.find(row=>row.turnId===turnId)
      if(turn && ['done','failed','stopped'].includes(nearest[turn.state])) stored.turn??=at
      if(hub.data.notePreviews?.some(row=>row.state==='complete')) stored.preview??=at
      stored.last=at
      return result
    }
    const handoff=hub.sessions.events.handoff
    hub.sessions.events.handoff=function(row,raised,...rest){
      if(raised && row.turnId===turnId) stored.card??=now()
      return handoff.call(this,row,raised,...rest)
    }
    let reads=0
    const prepare=hub.universe.prepare
    hub.universe.prepare=function(...args){reads++;return prepare.apply(this,args)}
    const transcripts=transcriptBytes(c.app.cloud.workspace,dir)
    const mark=hub.sessions.mark
    hub.sessions.mark=function(row,state,...rest){
      if(row.turnId===turnId) see(state)
      return mark.call(this,row,state,...rest)
    }
    const review=hub.universe.review
    hub.universe.review=function(...args){
      reviewing++
      const done=Promise.resolve(review.apply(this,args)).finally(()=>reviewing--)
      reviews.push(done.catch(()=>{}))
      return done
    }
    return {c,client,given,calls,reviews,states,see,follow:id=>{turnId=id},stored,waits:[],probesFrom,transcripts,
      reads:()=>reads}
  }catch(error){
    await c.close()
    throw error
  }
}

// ---- the steps of the cases

const rowOf=(run,ids)=>run.c.app.hub.data.chatRuns.find(row=>row.turnId===ids.turnId)
function turnFields(run,route,text){
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  run.follow(ids.turnId)
  return {ids,fields:{...ids,target:'mac',text,modelFirst:true,background:true,
    ...(route==='agent-route'?{agent:true,luma:true}:{})}}
}
const statusOf=async(run,ids)=>ok(await run.client('sessions',{op:'status',...ids}))
async function settle(run,ids){
  await until(()=>{const row=rowOf(run,ids);return row && !busy(row.state)})
  await Promise.all(run.reviews)
}
// The answer of the script's last line, in the field each route reads.
const scripted=run=>run.given.model.script.at(-1)?.value?.answer
function answered(run,seen,status){
  seen.push({step:'answer',delivered:status.result?.reply===scripted(run)})
}

async function notesList(run){
  return ok(await run.client('organizer',{kind:'notes',op:'list'})).notes
}
// The case's note is the first of the fixture: the one that holds both diagrams.
async function planNote(run){
  const text=todayNotes()[0].text
  return (await notesList(run)).find(note=>note.text===text)
}

// What a person's picker adds for a mention. Today follows no chain from an entry, so the prompt names all three.
async function readPrompt(run){
  const note=await planNote(run),{given}=run
  const entry=given.universe.entries.find(row=>row.title===held[0].title)
  const key='@Note['+held[0].title+']'
  const text=given.prompt+' Universe entry: '+entry.title+'. Workflow: '+given.workflow.name+'. Note: '+key
  return expandReferences(text,new Map([[key,{id:note.id,kind:'Note',name:held[0].title,text:note.text,
    version:note.version}]]),false)
}

async function chat(run,{name,route,seen}){
  const read=name.startsWith('diagram-read')
  const text=read?await readPrompt(run):run.given.prompt
  const {ids,fields}=turnFields(run,route,text)
  ok(await run.client('ask',fields))
  await settle(run,ids)
  answered(run,seen,await statusOf(run,ids))
  if(read) seen.push({step:'prompt',
    names:[held[0].title,run.given.workflow.name].every(word=>text.includes(word)),
    diagram:!!run.calls[0]?.diagram})
  return ids
}

async function cancelled(run,{route,seen}){
  const {ids,fields}=turnFields(run,route,run.given.prompt)
  ok(await run.client('ask',fields))
  await until(()=>run.calls.length)
  ok(await run.client('sessions',{op:'stop',...ids}))
  // Past the time at which the model would have answered.
  await delay(Math.max(...run.given.model.times)+500)
  const status=await statusOf(run,ids)
  seen.push({step:'late',state:status.session.state,answered:status.result?.reply===scripted(run)})
  return ids
}

// The reply to the ask is lost, so the client reads the turn by the IDs it made itself.
async function lostTurn(run,{route,seen}){
  const {ids,fields}=turnFields(run,route,run.given.prompt)
  await run.client('ask',fields)
  await settle(run,ids)
  const status=await statusOf(run,ids)
  seen.push({step:'status',state:status.session.state})
  answered(run,seen,status)
  return ids
}

async function restarted(run,{route,seen,drain}){
  const {ids,fields}=turnFields(run,route,run.given.prompt)
  ok(await run.client('ask',fields))
  await until(()=>run.calls.length)
  await drain()
  await run.c.restart()
  // The client reads from the new coordinator. A portal page keeps its pairing.
  const status=await statusOf(run,ids)
  run.see(status.session.state)
  seen.push({step:'status',state:status.session.state,answered:status.result?.reply===scripted(run)})
  return ids
}

async function lostReview(run,{route,seen}){
  const {ids,fields}=turnFields(run,route,run.given.prompt)
  ok(await run.client('ask',fields))
  const handoff=await until(async()=>(await statusOf(run,ids)).session.agent?.handoff)
  run.see('waiting')
  const sighted=now()
  const reply={op:'respond',...ids,handoffId:handoff.id,decision:'answer',answer:'The next one'}
  const pressed=now()
  run.waits.push([run.stored.card,pressed])
  seen.push({step:'card',stored:run.stored.card,seen:sighted,pressed})
  // The reply to this one is lost.
  await run.client('sessions',reply)
  seen.push({step:'repeat-answer',status:(await run.client('sessions',reply)).status})
  await settle(run,ids)
  answered(run,seen,await statusOf(run,ids))
  return ids
}

const write=(run,note,text)=>run.client('organizer',
  {kind:'notes',op:'edit',id:note.id,text,version:note.version,checkpoint:true})

async function preview(run,note){
  const {writing}=ok(await run.client('organizer',{kind:'notes',op:'draft',id:note.id}))
  const writer=writing.providers.find(row=>row.id===writing.provider)??writing.providers[0]
  const ids={id:note.id,requestId:randomUUID()}
  ok(await run.client('organizer',{op:'previewStart',...ids,version:note.version,provider:writer.id,
    revision:writer.revision,mode:'custom',instructions:run.given.prompt,text:note.text,consent:true}))
  return until(async()=>{
    const {preview}=ok(await run.client('organizer',{op:'previewRead',...ids}))
    if(preview.state==='running') return
    if(preview.state!=='complete') throw new Error('The preview ended as '+preview.state+'.')
    return preview
  })
}

// The model proposes and the person's client writes, with the version it showed.
async function draftEdit(run,{name,seen}){
  const note=await planNote(run)
  run.see('running')
  const {text}=await preview(run,note)
  run.see('complete')
  // The person reads the preview before the write.
  run.waits.push([run.stored.preview,now()])
  if(name==='draft-edit-stale'){
    const moved=note.text.replace('"passed"','"passed checks"')
    ok(await write(run,note,moved))
    seen.push({step:'moved',text:moved})
    seen.push({step:'stale-write',status:(await write(run,note,text)).status})
  }else ok(await write(run,note,text))
  return null
}

async function lostWrite(run,{seen}){
  const note=await planNote(run),text=changedNote()
  // The reply to this one is lost.
  await write(run,note,text)
  run.see('complete')
  const again=await write(run,note,text)
  const now=(await notesList(run)).find(row=>row.id===note.id)
  seen.push({step:'repeat-write',status:again.status,sameVersion:again.body.saved?.version===now.version})
  seen.push({step:'other-write',status:(await write(run,note,note.text+'\nAnother line.')).status})
  return null
}

const steps=name=>
  name==='greeting-cancelled'?cancelled
  :name==='lost-turn-reply'?lostTurn
  :name==='lost-turn-restart'?restarted
  :name==='lost-save-reply'?lostReview
  :name==='lost-commit-reply'?lostWrite
  :name.startsWith('draft-edit')?draftEdit
  :greeting(name) || name.startsWith('diagram-read')?chat
  :null

// ---- the outcome

const lacks=(what,why)=>({what,why})
function cannot(name,clock){
  return [
    lacks('receipts','Today makes no receipt for a turn or a write.'),
    ...(name==='greeting-local-only'?[lacks('local-only','Today has no switch that keeps one turn on local models.')]:[]),
    ...(name.startsWith('diagram-read')?[
      lacks('entry-chain','Today follows no chain from a Universe entry to a note diagram to a workflow.'),
      lacks('revision','Today gives no source revision with an answer.')]:[]),
    ...(name.startsWith('draft-edit')?[lacks('who-writes','Today the model proposes and the client of a person writes.')]:[]),
    ...(name==='lost-turn-restart' && clock==='real'?[
      lacks('ms','A case that restarts the coordinator is not timed: resume-ms measures a restart.')]:[]),
    ...(name==='lost-turn-restart'?[
      lacks('answer-after-restart','After a restart today reads the turn as failed and does not make its answer.')]:[]),
    ...(name==='lost-save-reply'?[
      lacks('repeated-answer','Today refuses a repeated answer and does not give the first result again.')]:[]),
    ...(name==='lost-commit-reply'?[
      lacks('repeat-time','A repeated write today finds equal text and does not say when the first one was.')]:[])
  ]
}

const sum=list=>list.reduce((total,n)=>total+n,0)
function input(calls){
  const names=Object.keys(splitBody('{}').parts)
  const parts=Object.fromEntries(names.map(part=>[part,part==='provider-context'?'unknown':
    sum(calls.map(call=>call.parts[part]))]))
  const bytes=sum(calls.map(call=>call.total))
  return {parts,assembledBytes:bytes,transportBytes:bytes,estimatedInput:Math.ceil(bytes/4)}
}
const textsOf=hub=>new Map(hub.data.notes.map(note=>[note.id,note.text]))

export async function side(of,{requester='app',route='agent-route',clock='scripted',seen=[]}={}){
  const name=typeof of==='string'?of:of.name,play=steps(name)
  if(!play) throw new RangeError("Today's chat side runs no case "+name+'.')
  if(!['app','portal'].includes(requester)) throw new RangeError("Today's side is asked for app and portal only.")
  if(!['direct-chat','agent-route'].includes(route) || route==='direct-chat' && !greeting(name))
    throw new RangeError('The case '+name+' has no route '+route+'.')
  const run=await open(name,requester,route)
  try{
    const {c}=run
    const counted=await c.counts(),notes=textsOf(c.app.hub),previews=c.app.hub.data.notePreviews?.length??0
    await c.marks()
    const marks=[]
    const drain=async()=>{marks.push(...await c.marks())}
    const plan=held[0],planText=noteText(plan.title,plan.body.text,plan.body.diagrams)
    const target=[...notes].find(([,text])=>text===planText)[0]
    // The case's note as each step left it, so that every change that took effect is counted once.
    let last=planText,effects=0
    const client=run.client,readsBefore=run.reads(),transcribed={...run.transcripts}
    let from
    run.client=async(op,data)=>{
      if(op==='ask' || ['previewStart','edit'].includes(data.op)) from??=now()
      const answer=await client(op,data)
      const held=c.app.hub.data.notes.find(note=>note.id===target).text
      if(held!==last){last=held;effects++}
      return answer
    }
    let ids=null,ended=true
    try{ids=await play(run,{name,route,seen,drain})}
    catch(error){
      if(!(error instanceof Unended)) throw error
      ended=false
    }
    await drain()
    const {hub}=c.app,after=await c.counts()
    const texts=textsOf(hub)
    const turns=ids?hub.data.chatRuns.filter(turn=>turn.turnId===ids.turnId):[]
    const made=(hub.data.notePreviews??[]).slice(0,(hub.data.notePreviews?.length??0)-previews)
    const turnCalls=run.calls.filter(call=>!call.background)
    const written={step:'writes',states:after.stateWrites-counted.stateWrites,
      transcripts:after.transcriptWrites-counted.transcriptWrites,
      stateBytes:sum(marks.map(mark=>mark.stateBytes??0)),transcriptBytes:run.transcripts.bytes-transcribed.bytes}
    seen.push(written)
    const end=(ids?run.stored.turn:run.stored.last)??now()
    const note=hub.data.notes.find(row=>row.id===target)
    return {side:'today',case:name,requester,route,fixtureSha,scriptSha:scriptSha(name),executorSha:executorSha(name),
      completed:ended,endedBy:ended?'itself':'simulator',limitMs:ended?null:limits.dispatch.wallMs,
      states:run.states,receipts:[],
      effects,
      wrongTargets:[...notes].filter(([id,text])=>id!==target && texts.get(id)!==text).length,
      duplicates:Math.max(0,texts.size-notes.size)+Math.max(0,turns.length-1),
      modelCalls:{luma:turnCalls.length,provider:0,retry:0,background:run.calls.length-turnCalls.length},
      reads:run.reads()-readsBefore,probes:after.probes-run.probesFrom,launches:0,
      cards:seen.filter(step=>step.step==='repeat-answer').length,
      input:input(turnCalls),
      writes:{appends:written.states+written.transcripts,flushes:0,bytes:written.stateBytes+written.transcriptBytes},
      runBytes:sum([...turns,...made].map(kept=>Buffer.byteLength(JSON.stringify(kept)))),
      ms:clock==='real' && !restarts(name)?timing(run.calls,marks,{from,end,waits:run.waits}):'not-timed',
      evidence:name.startsWith('draft-edit') || name==='lost-commit-reply'?
        {revision:(await notesList(run)).find(row=>row.id===target).version,sha:sha(note.text)}:null,
      not:cannot(name,clock)}
  }finally{await run.c.close()}
}
