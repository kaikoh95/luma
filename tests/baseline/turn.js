// What a first turn sends, calls and writes (step 1, piece turn). Every case is the reference greeting with one factor
// changed. It takes counts, lengths and times only: request bodies hold model instructions, so nothing of them is
// kept, stored or printed. Uses Contract G and exports the module Contract A describes.
import {execFile} from 'node:child_process'
import {mkdtempSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {bootCoordinator} from './coordinator.js'
import {scriptedAgent,finishDecision,nativeDecision,madeUpUsage} from './scripted-agent.js'

const route={'greeting-desktop':'desktop-agent','greeting-direct':'portal-direct','greeting-worker':'portal-worker',
  'greeting-agent-report':'portal-worker','machine-task':'portal-worker','notes-writing':'notes-writing','scheduled-greeting':'schedule'}
export const cases=['greeting-native','greeting-in-text','greeting-desktop','greeting-direct','greeting-worker','greeting-long-history',
  'greeting-few-tools','greeting-all-tools','greeting-actions','greeting-universe-empty','greeting-universe-guided',
  'greeting-universe-always','greeting-connector-tools','greeting-feature-routes','greeting-tool-rounds','greeting-agent-report',
  'greeting-learning','greeting-busy-slot','greeting-rate-limited','greeting-invalid-decision','diagram-reference-short',
  'diagram-reference-long','diagram-picker','recording-accepted','recording-refused','machine-task','delegated-chat',
  'notes-writing','scheduled-greeting']
const references=['greeting-native','greeting-in-text']
export const sized=['greeting-universe-always','greeting-tool-rounds']
export const parts=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media',
  'wrapper','other','unsplit','provider-context']
const warmups=3
// A turn still running after this long is over the limit. It is counted and the measure goes on.
export const limits={turnMs:60000}
class OverLimit extends Error{}
const bytes=value=>Buffer.byteLength(value)
const sum=list=>list.reduce((total,n)=>total+n,0)
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
// Set by measure() for the cases it ran: tool ids offered, the number of actions listed and the like.
export const evidence=new Map()

// ---- splitting one request ----------------------------------------------------------------------------------------

// Bytes of a piece of text as it stands inside a JSON string. Escaping is per character, so pieces add up.
const inside=text=>bytes(JSON.stringify(text))-2
const keyPart=key=>['availableTools','interactive','routes'].includes(key)?'tool-schemas':
  key==='previousMessages'?'history':['files','references'].includes(key)?'references':
  /universe|knowledge/i.test(key)?'knowledge':'other'

// The leading JSON object of a text, and what follows it.
function leading(text){
  if(!text.startsWith('{')) return {object:undefined,tail:text}
  for(let end=text.lastIndexOf('}');end>0;end=text.lastIndexOf('}',end-1)){
    try{return {object:JSON.parse(text.slice(0,end+1)),tail:text.slice(end+1)}}catch{}
  }
  return {object:undefined,tail:text}
}

// Parts of the user message. escape turns a piece of the message into the bytes it takes in the request.
function splitUser(user,escape,add){
  const {object,tail}=leading(user)
  if(!object){add('other',escape(user));return {}}
  for(const [key,value] of Object.entries(object)){
    const encoded=JSON.stringify(value)
    if(encoded===undefined) continue
    // What the composer appended for a mention (web/workflows.js:678) is references, not the message.
    const at=key==='goal' && typeof value==='string'?value.indexOf('\n\nLuma references\n'):-1
    if(at>0){
      const appended=escape(JSON.stringify(value.slice(at)).slice(1,-1))
      add('references',appended)
      add('other',escape(JSON.stringify(key)+':'+encoded)-appended)
    }else add(keyPart(key),escape(JSON.stringify(key)+':'+encoded))
  }
  if(tail) add('knowledge',escape(tail))
  return object
}

// Every part of one request body, so that the parts add up to the body. What no part claims is the wrapper.
export function splitBody(body,{native=false,instruction}={}){
  const total=bytes(body),out=Object.fromEntries(parts.map(part=>[part,0]))
  const add=(part,n)=>{out[part]+=n}
  let data
  try{data=JSON.parse(body)}catch{}
  let goal={}
  if(native || !data){
    add('unsplit',total)
  }else if(typeof data.instructions==='string' && typeof data.user==='string'){
    // The JSON a worker reads on standard input (hub/agent-workers.js:485).
    add('guidance',inside(data.instructions))
    if(data.schema) add('output-schema',bytes(JSON.stringify(data.schema)))
    goal=splitUser(data.user,inside,add)
  }else if(data.contents){
    add('guidance',inside(data.systemInstruction?.parts?.[0]?.text??''))
    for(const part of data.contents[0]?.parts??[]){
      if(part.inlineData) add('media',bytes(JSON.stringify(part)))
      else goal=splitUser(part.text??'',inside,add)
    }
    const schema=data.generationConfig?.responseJsonSchema
    if(schema) add('output-schema',bytes(JSON.stringify(schema)))
  }else{
    let system=data.instructions??data.system??''
    let user=data.input??data.messages?.at(-1)?.content??''
    if(typeof system!=='string') system=''
    if(data.system!==undefined){
      // hub/providers.js:284-288 puts the schema on the last line of the system text.
      const at=system.lastIndexOf('\n')
      if(at>0){
        add('output-schema',inside(system.slice(at)))
        system=system.slice(0,at)
      }
    }
    add('guidance',inside(system))
    if(typeof user==='string') goal=splitUser(user,inside,add)
    else for(const item of user.flatMap(row=>row.content??row)){
      if(item.type==='input_text' || item.type==='text') goal=splitUser(item.text,inside,add)
      else add('media',bytes(JSON.stringify(item)))
    }
    const schema=data.text?.format?.schema
    if(schema) add('output-schema',bytes(JSON.stringify(data.text.format)))
  }
  // The made-up always-on rule is the one owner instruction. It is plain words, so it stands as it is in the body.
  if(instruction && body.includes(instruction)){
    add('owner-instructions',bytes(instruction))
    add('knowledge',-bytes(instruction))
  }
  const claimed=sum(Object.values(out))
  if(claimed>total) throw new Error('The parts of a request are larger than the request.')
  out.wrapper+=total-claimed
  return {parts:out,total,goal}
}

// ---- the finding (Contract A) -------------------------------------------------------------------------------------

export function findingOf(casesRun,series,paths=[]){
  const order=name=>cases.indexOf(name)
  const inputs=new Map()
  for(const row of series) if(row.measure==='meter-fallback-input' && row.attempt==='first' && row.call===undefined &&
    row.samples.length) inputs.set(row.case,Math.max(inputs.get(row.case)??0,...row.samples))
  const greetings=[...casesRun].filter(name=>name.startsWith('greeting-')).sort((a,b)=>order(a)-order(b))
  const rows=greetings.filter(name=>inputs.has(name)).map(name=>({case:name,input:inputs.get(name)}))
  const rest=rows.filter(row=>!sized.includes(row.case))
  const reached=rest.filter(row=>row.input>=12500)
  const largest=rest.reduce((best,row)=>!best || row.input>best.input?row:best,null)
  return {key:'greeting-13k',result:reached.length?'named':'not-reproduced',
    cases:[...casesRun].sort((a,b)=>order(a)-order(b)),largest,reached,sized:rows.filter(row=>sized.includes(row.case)),
    paths:[...paths].sort((a,b)=>order(a)-order(b))}
}

// ---- one booted coordinator and its instruments -------------------------------------------------------------------

const connectionOf=name=>name==='greeting-in-text'?'anthropic':name==='recording-accepted'?'gemini':'openai'
const usesWorker=name=>['greeting-worker','greeting-agent-report','machine-task'].includes(name)
const universeCases=['greeting-universe-empty','greeting-universe-guided','greeting-universe-always','greeting-learning']

// Made-up plain words with no sensitive shape, exactly n characters.
const vocabulary=['river','lantern','maple','orbit','meadow','pebble','harbor','cedar','violet','summit','breeze','willow']
function plain(n,offset=0){
  let text=''
  for(let i=offset;text.length<n;i++) text+=(text?' ':'')+vocabulary[(i*7+Math.floor(i/11))%vocabulary.length]
  return text.slice(0,n).replace(/ $/,'s')
}
function diagram(boxes){
  const lines=['```luma-diagram','canvas 960 600']
  for(let i=0;i<boxes;i++){
    const id='n'+i
    lines.push(id+' box '+(40+(i%5)*180)+' '+(40+Math.floor(i/5)%6*90)+' 140 60 "'+plain(20,i)+'"')
  }
  lines.push('```')
  return lines.join('\n')
}
export const diagramNotes={short:'# Plan\n\n'+diagram(12),long:'# Plan\n\n'+diagram(240)}

const connectorName='Baseline'
function connectorFetcher(){
  const tools=Array.from({length:24},(_,i)=>({name:'tool_'+String(i).padStart(2,'0'),
    description:plain(130,i),annotations:{readOnlyHint:true},
    inputSchema:{type:'object',properties:Object.fromEntries(Array.from({length:12},(_,f)=>
      [('field_'+String(f).padStart(2,'0')+'_'+'x'.repeat(64)).slice(0,64),{type:['boolean','integer','number','string'][f%4]}]))}}))
  return async(url,options)=>{
    if(options.method==='DELETE') return new Response(null,{status:200})
    const {method,id}=JSON.parse(options.body)
    if(method==='notifications/initialized') return new Response(null,{status:202})
    const result=method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}}}:{tools}
    return Response.json({jsonrpc:'2.0',id,result})
  }
}

function relayFor(holder){
  const key=randomBytes(32).toString('base64url'),deliveries=new Map()
  const send=async r=>{
    if(r.op==='register') return {key,expires:Date.now()+86400000}
    if(r.op==='send' || r.op==='chatMessage'){
      const id=randomUUID()
      await holder.coordinator.app.cloud.process({id,pinHash:createHash('sha256').update(r.pin).digest('hex'),box:r.box,
        ...(r.op==='chatMessage'?{chatMessage:true}:{})},key)
      if(!deliveries.has(id)) throw new Error('Undelivered')
      return deliveries.get(id)
    }
    if(r.op==='result') deliveries.set(r.id,{box:r.box})
    if(r.op==='receive') return {tasks:[]}
    return {ok:true}
  }
  send.key=key
  return send
}

// Boots the coordinator for one case and returns what one attempt needs.
async function session(name,attempts){
  const {cloudExchange}=await import('../../hub/cloud.js')
  const dir=mkdtempSync(join(tmpdir(),'luma-turn-')),home=mkdtempSync(join(tmpdir(),'luma-turn-home-'))
  const holder={},turns=warmups+attempts
  const state={observed:[],begun:undefined,saves:[],reviews:[],children:[],prepares:0,waits:[],processes:0,events:0,
    offered:undefined,actions:undefined}

  const script=[]
  const each=entries=>{for(let i=0;i<turns;i++) script.push(...entries)}
  const tool=(id,input)=>({kind:'json',value:{tool:id,input:JSON.stringify(input),answer:''}})
  if(name==='greeting-rate-limited') each([{kind:'limited',retryAfter:1},{}])
  if(name==='greeting-invalid-decision') each([{kind:'invalid'},{}])
  // Five calls reach 12,500. Four do not: no browser is detected here, so a call's interactive entries are
  // 457 characters and not the 1,916 of the plan's static count.
  if(name==='greeting-tool-rounds') for(let i=0;i<turns;i++)
    script.push(...[0,1,2,3].map(j=>tool('math.calculate',{expression:(i+1)+'+'+(j+1)})),{})
  if(name==='delegated-chat') each([tool('agents.delegate',{tasks:[{machine:'mac',prompt:'Say hello.'}]}),{}])
  const times=name==='greeting-busy-slot'?[1000,0]:[0]

  // Worker cases: the planner and the native run are the made-up program.
  let worker,agentOptions={}
  const observeBody=(body,extra)=>{
    const row=holder.coordinator.app.hub.sessions.liveRows.find(item=>item.parentChatId && item.state==='running')
    const entry={...splitBody(body,{...extra,instruction:state.instruction}),child:!!row,review:state.reviews.some(review=>!review.done)}
    const goal=entry.goal
    if(!state.offered && goal.availableTools){
      state.offered=goal.availableTools.map(item=>Array.isArray(item)?item[0]:item.id)
      state.actions=goal.destination?.actions?.length
      // Whether an action only the made-up desktop has stands anywhere in the input.
      state.desktopActions=JSON.stringify(goal).includes('"launch"')
    }
    delete entry.goal
    state.observed.push(entry)
    // Each call's figure is the difference of the row's input read before each answer (hub/metrics.js:314,327-328).
    const measured=state.row && holder.coordinator.app.hub.data.chatRuns.find(item=>item.turnId===state.row)
    entry.inputBefore=measured?.agent?.usage?.input??measured?.usage?.input??0
    state.begun?.()
  }
  if(usesWorker(name)){
    const {nativeWorkers}=await import('../../hub/agent-workers.js')
    const report=name==='greeting-agent-report'
    const agent=scriptedAgent({home,usage:report?madeUpUsage:undefined,
      planner:()=>name==='machine-task'?nativeDecision:finishDecision,
      observe:({kind,input})=>{
        state.processes++
        observeBody(input,{native:kind==='task'})
        const entry=state.observed.at(-1),started=performance.now()
        return ()=>{entry.ms=performance.now()-started}
      }})
    worker=nativeWorkers({find:agent.find,start:agent.start})
    agentOptions={scanWorkers:worker.discoverWorkers,worker:worker.workerComplete,
      taskRunner:(id,prompt,signal,choice,progress,review)=>worker.nativeTask(id,prompt,signal,choice,
        step=>{state.events++;progress?.(step)},review)}
  }
  if(name==='greeting-connector-tools') agentOptions.fetcher=connectorFetcher()

  const notes=name.startsWith('diagram-')?[{text:name==='diagram-reference-long'?diagramNotes.long:diagramNotes.short}]:
    name.startsWith('recording-')?[{text:'A short meeting.',recording:true}]:
    name==='notes-writing'?[{text:'# Plans\n\n'+plain(600)}]:[]
  const relay=relayFor(holder)
  const c=await bootCoordinator({dir,connection:connectionOf(name),notes,relay,agentOptions,
    model:{times,script,observe:({body})=>observeBody(body)}})
  holder.coordinator=c
  const {hub,cloud}=c.app
  const close=async()=>{
    await c.close()
    rmSync(home,{recursive:true,force:true})
  }
  try{
    const api=async(path,data)=>{
      const response=await fetch(c.url+path,{method:'POST',body:JSON.stringify(data),
        headers:{authorization:'Bearer '+c.token,'content-type':'application/json'}})
      const result=await response.json()
      if(!response.ok) throw new Error(path+' returned '+response.status+': '+result.error)
      return result
    }
    // The product's own pairing: the portal is the owner's signed-in web page.
    const link=new URL(await c.invite(randomBytes(32).toString('base64url'))).searchParams
    hub.data.cloud.machineId=randomUUID()
    const pin=link.get('pin')
    const paired=await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({code:link.get('code'),name:'Portal page',
      platform:'web',capabilities:['note','timer']})),relay)
    const peer={pin,token:paired.token}
    state.peer=paired.deviceId
    const portal=(op,data)=>cloudExchange(peer,op,Buffer.from(JSON.stringify(data)),relay)
    // The portal binds its own workspace, which is what makes it the owner's linked portal session.
    await cloud.process({id:randomBytes(16).toString('hex'),pinHash:createHash('sha256').update(pin).digest('hex'),
      storage:{op:'bind',pool:randomBytes(16).toString('hex'),access:randomBytes(48).toString('base64url')}},relay.key)
    // The owner shares this computer's earlier work, so the portal sees the made-up notes.
    const local=cloud.status.localWork
    if(local) await cloud.setup({op:'localWork',action:'share',revision:local.revision,machineId:hub.data.cloud.machineId})
    await setUp(name,{c,hub,api,state,worker,home})

    // ---- instruments on the running objects, with no change to any result ----
    const sessions=hub.sessions
    const save=hub.save
    hub.save=function(...args){
      const row=sessions.scope.getStore()?.row
      // The product line that asked for the save: file and line only.
      const site=/\/(hub\/[\w.-]+\.js:\d+)/.exec(new Error().stack.split('\n').slice(2).join('\n'))?.[1]
      const started=performance.now()
      try{return save.apply(this,args)}
      finally{
        const terminal=row && row.state!=='running' && row.state!=='queued'
        const previews=hub.data.notePreviews
        const written=previews?.length && !previews.some(item=>item.state==='running')
        state.saves.push({row,site,terminal,written,at:performance.now(),ms:performance.now()-started,review:state.reviews.some(review=>!review.done),
          bytes:statSync(hub.file).size})
      }
    }
    const wait=sessions.waitForModel
    sessions.waitForModel=function(...args){
      const started=performance.now()
      return wait.apply(this,args).then(value=>{state.waits.push(performance.now()-started);return value})
    }
    const ask=sessions.ask
    sessions.ask=async function(...args){
      if(!args[4]) return ask.apply(this,args)
      const before=await c.counts()
      try{return await ask.apply(this,args)}
      finally{state.children.push({before,after:await c.counts(),turnId:args[1].turnId})}
    }
    const prepare=hub.universe.prepare
    hub.universe.prepare=function(...args){state.prepares++;return prepare.apply(this,args)}
    const review=hub.universe.review
    hub.universe.review=function(...args){
      const entry={done:false}
      state.reviews.push(entry)
      entry.before=c.counts()
      entry.promise=Promise.resolve(review.apply(this,args)).catch(()=>{}).then(async()=>{
        entry.after=await c.counts()
        entry.done=true
      })
      return entry.promise
    }

    const runner=turnRunner(name,{c,hub,api,portal,state})
    if(name==='greeting-long-history'){
      for(let i=0;i<40;i++) await runner.send()
    }
    return {c,hub,state,runner,dir,home,close,worker}
  }catch(error){
    await close().catch(()=>{})
    throw error
  }
}

async function setUp(name,{c,hub,api,state,worker}){
  const agent=hub.agent
  const settings=async extra=>{
    const {revision}=await agent.handle('mac',{op:'describe'})
    return agent.handle('mac',{op:'set',revision,enabled:true,consent:true,provider:'saved:'+connectionOf(name),...extra})
  }
  if(usesWorker(name)){
    await agent.scan()
    await settings({provider:'worker:claude',workerConsent:true})
  }
  if(name==='greeting-direct'){
    const {revision}=await agent.handle('mac',{op:'describe'})
    await agent.handle('mac',{op:'set',revision,enabled:false,provider:'saved:openai'})
  }
  if(name==='greeting-few-tools') await settings({tools:[]})
  if(name==='greeting-all-tools'){
    const view=await agent.handle('mac',{op:'describe'})
    await settings({tools:view.catalog.filter(tool=>tool.available).map(tool=>tool.id)})
  }
  if(name==='greeting-connector-tools'){
    await agent.handle('mac',{op:'add',name:connectorName,endpoint:'http://127.0.0.1:8100/mcp',consent:true})
    const view=await agent.handle('mac',{op:'describe'})
    const ids=view.catalog.filter(tool=>tool.available).map(tool=>tool.id)
    await settings({tools:ids})
    state.connectorTools=ids.filter(id=>id.startsWith('mcp.')).length
  }
  if(name==='greeting-feature-routes') for(let i=0;i<24;i++){
    const {revision}=await agent.handle('mac',{op:'describe'})
    const tag=String(i).padStart(2,'0')
    await agent.handle('mac',{op:'routes',revision,routeRevision:agent.featureRoutes.revision,action:'add',kind:'connector',
      name:('Route '+tag+' '+plain(64,i)).slice(0,64).trim(),via:('Service '+tag+' '+plain(64,i+3)).slice(0,64).trim(),
      detail:plain(200,i+5),consent:true})
  }
  if(name==='greeting-actions'){
    const desktop=['note','timer','launch']
    const {token}=hub.pair({code:hub.createInvite('owner').code,name:'Studio',platform:'macos',capabilities:desktop,
      catalog:{apps:['Canvas'],browsers:[]},clipSync:false})
    hub.authenticate(token,false)
  }
  if(universeCases.includes(name)) await universe(name,hub,state)
}

async function universe(name,hub,state){
  const {universeClient,universeRelay}=await import('../../web/universe-client.js')
  const call=data=>hub.universe.transferLocal('mac',data)
  const client=universeClient(universeRelay(call))
  await client.unlockWithDataKey(()=>call({op:'key'}))
  if(!['greeting-universe-guided','greeting-universe-always'].includes(name)) return
  const total=name==='greeting-universe-always'?40000:600
  const instruction=plain(Math.min(400,Math.floor(total/3)),1),original=plain(total-instruction.length,7)
  const rule=await client.add({title:'Tone',kind:'Note',text:instruction,tags:[],related:[],themes:[],use:'instruction',
    apply:'always',scope:'',global:true})
  const entry=await client.add({title:'Facts',kind:'File',text:'',tags:[],related:[],themes:[],use:'reference',apply:'mention',scope:''},
    new File([original],'facts.txt',{type:'text/plain'}))
  await client.change(graph=>{graph.edges=[{from:entry.id,to:rule.id,kind:'arrow'}]})
  state.universeCharacters=instruction.length+original.length
  state.instruction=instruction
}

// ---- one attempt --------------------------------------------------------------------------------------------------

function turnRunner(name,{c,hub,api,portal,state}){
  const chatId=randomUUID(),log=[]
  const prompts={}
  async function reference(){
    if(prompts.text!==undefined) return prompts.text
    if(!name.startsWith('diagram-') && !name.startsWith('recording-')) return prompts.text='hi'
    const {expandReferences}=await import('../../web/workflows.js')
    const {handleOrganizer}=await import('../../hub/organizer.js')
    // The version the portal's own note list gives, which is what its picker binds a mention to.
    const [note]=hub.data.notes
    const {version}=(await handleOrganizer(hub,state.peer,{kind:'notes',op:'list'},hub.sessions.metrics)).notes.find(row=>row.id===note.id)
    const byRevision=note.text.length>10000 || note.attachments?.length
    let key='@Note[Plan]',entry={id:note.id,kind:'Note',name:'Plan',text:note.text,version,attachments:note.attachments}
    let question='Explain '
    if(name==='diagram-picker'){
      key='@Diagram[Plan · Diagram 1]'
      entry={id:note.id,kind:'Diagram',name:'Plan · Diagram 1',text:note.text.slice(note.text.indexOf('```'))}
    }else if(byRevision){
      key='@Note[Plan;v='+version+']'
    }
    if(name.startsWith('recording-')) question='Summarize '
    return prompts.text=expandReferences(question+key,new Map([[key,entry]]),false)
  }
  const chatContext=()=>log.slice(-8).map(row=>row.role+': '+row.text).join('\n').slice(-1300)
  const row=turnId=>hub.data.chatRuns.find(turn=>turn.turnId===turnId)
  const busy=turn=>!turn || turn.state==='running' || turn.state==='queued'
  async function settle(turnId){
    const end=performance.now()+limits.turnMs
    while(busy(row(turnId))){
      if(performance.now()>end) throw new OverLimit()
      await delay(5)
    }
    for(let i=0;i<state.reviews.length;i++) await state.reviews[i].promise
    return row(turnId)
  }
  async function send({turnId=randomUUID(),chat}={}){
    const text=await reference()
    const same=name==='greeting-long-history'
    const id=chat??(same?chatId:randomUUID())
    if(!same) log.length=0
    const fields={advise:true,chatId:id,turnId,target:'mac',text,modelFirst:true,background:true}
    state.row=turnId
    if(name==='greeting-desktop') await api('/v1/ask',{...fields,agent:true,luma:true,context:chatContext()})
    else if(name==='greeting-direct') await portal('ask',{...fields,context:chatContext()})
    else await portal('ask',{...fields,agent:true,luma:true,context:chatContext()})
    const turn=await settle(turnId)
    if(same) log.push({role:'user',text},{role:'assistant',text:turn.reply??''})
    return turn
  }
  async function schedule(){
    const view=await api('/v1/agent',{op:'describe'})
    const before=new Set(hub.data.chatRuns.map(turn=>turn.turnId))
    await api('/v1/schedules',{op:'createAgent',name:'Greeting '+hub.data.schedules.length,prompt:'hi',target:'mac',
      revision:view.revision,consent:true,cadence:'once',minutes:0,firstAt:new Date(Date.now()+3600000).toISOString(),timeZone:'UTC'})
    const s=hub.data.schedules[0]
    const started=performance.now()
    await api('/v1/schedules',{op:'run',id:s.id})
    const turnId=s.history[0].id
    if(before.has(turnId)) throw new Error('The schedule did not start a turn.')
    state.row=turnId
    return {turn:await settle(turnId),started,dispose:()=>api('/v1/schedules',{op:'remove',id:s.id})}
  }
  async function writing(){
    const note=hub.data.notes[0]
    const {item}=await import('../../hub/note-item.js')
    const {version}=item('notes',note)
    const {writing:writer}=await api('/v1/organizer',{kind:'notes',op:'draft',id:note.id})
    const requestId=randomUUID()
    const started=performance.now()
    await api('/v1/organizer',{op:'previewStart',id:note.id,version,requestId,provider:writer.provider,
      revision:writer.revision,consent:true,mode:'brief',text:note.text})
    const end=performance.now()+limits.turnMs
    let preview
    do{
      await delay(5)
      preview=hub.data.notePreviews.find(item=>item.requestId===requestId)
    }while(preview.state==='running' && performance.now()<end)
    if(preview.state==='running') throw new OverLimit()
    // The last save follows the state change in the same task.
    await delay(5)
    return {preview,started,note}
  }
  return {send,schedule,writing}
}

// Runs one attempt and returns its figures.
async function attempt(name,{c,hub,state,runner},index){
  const before=await c.counts()
  await c.marks()
  state.observed.length=state.saves.length=state.reviews.length=state.children.length=state.waits.length=0
  state.prepares=state.processes=state.events=0
  state.row=undefined
  let turn,holder,started,dispose,preview
  const turnId=randomUUID()
  try{
  if(name==='greeting-busy-slot'){
    const begun=new Promise(resolve=>{state.begun=resolve})
    holder=runner.send({chat:randomUUID()})
    holder.catch(()=>{})
    await begun
    state.begun=undefined
    // What the holder did so far is not the greeting's.
    state.observed.length=state.saves.length=0
    await c.marks()
    Object.assign(before,await c.counts())
  }
  if(name==='scheduled-greeting'){
    ({turn,started,dispose}=await runner.schedule())
  }else if(name==='notes-writing'){
    ({preview,started}=await runner.writing())
  }else{
    started=performance.now()
    turn=await runner.send({turnId})
  }
  await holder
  }catch(error){
    if(!(error instanceof OverLimit)) throw error
    return {over:true}
  }
  const after=await c.counts()
  const marks=await c.marks()
  const id=turn?.turnId
  const childIds=new Set(state.children.map(child=>child.turnId))
  const review=state.reviews[0]
  const reviewBefore=review && await review.before
  // Where the first attempt ends: at the learning call, which is background (hub/sessions.js:996).
  const end=reviewBefore??after
  const delta=(from,to)=>Object.fromEntries(Object.keys(to).map(key=>[key,to[key]-from[key]]))
  const child=state.children.reduce((total,item)=>{
    const d=delta(item.before,item.after)
    for(const key of Object.keys(d)) total[key]=(total[key]??0)+d[key]
    return total
  },{})
  const all=delta(before,end)
  const less=key=>all[key]-(child[key]??0)
  const own=save=>!save.review && (!save.row || save.row.turnId===id || name==='notes-writing')
  const childSave=save=>childIds.has(save.row?.turnId)
  const saves=state.saves.filter(own)
  const calls=state.observed.filter(call=>!call.child && !call.review)
  // The row is live and changes under a save, so its state was noted when each save happened.
  const finished=saves.find(save=>turn?save.row===turn && save.terminal:save.written)
  const usage=turn?(await c.usage(id)):lastUsage(hub)

  // Marks come in pairs. One model slot, so an end belongs to the start before it.
  const windows=[]
  let open
  for(const mark of marks) if(mark.kind==='model-start') open=mark.at
  else if(mark.kind==='model-end' && open!==undefined){windows.push({start:open,end:mark.at});open=undefined}
  const ownWindows=windows.filter((_,i)=>state.observed[i] && !state.observed[i].child && !state.observed[i].review)
  // A worker call makes no model mark. Its time is the made-up program's, from start to close.
  const model=sum(ownWindows.map(w=>w.end-w.start))+sum(calls.map(call=>call.ms??0))
  let retryWait=0
  if(name==='greeting-rate-limited' && windows.length>1) retryWait=windows[1].start-windows[0].end

  const assembled=Object.fromEntries(parts.map(part=>[part,sum(calls.map(call=>call.parts[part]))]))
  const reply=turn?.reply??preview?.text??''
  const figures={
    calls:calls.length,'tool-steps':turn?.agent?.stepCount??0,'provider-processes':state.processes,
    'provider-tool-events':state.events,'optional-reads':state.prepares,probes:less('probes'),
    'state-writes':saves.length-(childIds.size?saves.filter(childSave).length:0),'key-opens':less('keyOpens'),
    'transport-bytes':sum(calls.map(call=>call.total)),'assembled-bytes':assembled,'output-bytes':bytes(reply),
    'state-bytes':saves.at(-1)?.bytes??statSync(hub.file).size,
    'estimated-input':Math.ceil(sum(Object.values(assembled))/4),'estimated-output':Math.ceil(bytes(reply)/4),
    'turn-ms':(finished?.at??performance.now())-started,'model-ms':model,'queue-ms':sum(state.waits),
    'retry-wait-ms':retryWait,'state-write-ms':sum(saves.map(save=>save.ms))
  }
  const measured={state:turn?.state??preview?.state,row:usage,calls:calls.map(call=>({total:call.total,inputBefore:call.inputBefore})),
    observedCalls:state.observed.length,saves:state.saves.map(save=>({own:own(save),review:save.review,site:save.site})),
    detail:turn?.detail,prepares:state.prepares,
    offered:state.offered,actions:state.actions,desktopActions:state.desktopActions}
  measured.chatRows=(hub.data.usage.owner?.sessions??[]).map(row=>({category:row.category,calls:row.calls,input:row.input,
    thisChat:row.id===turn?.chatId}))
  let background,childFigures
  if(review){
    const back=state.observed.filter(call=>call.review)
    const d=delta(reviewBefore,await review.after)
    background={calls:back.length,'transport-bytes':sum(back.map(call=>call.total)),
      'estimated-input':Math.ceil(sum(back.map(call=>call.total))/4),
      'state-writes':state.saves.filter(save=>save.review).length,'key-opens':d.keyOpens}
  }
  if(childIds.size){
    const calls=state.observed.filter(call=>call.child)
    const row=hub.data.chatRuns.find(item=>childIds.has(item.turnId))
    childFigures={calls:calls.length,'transport-bytes':sum(calls.map(call=>call.total)),
      'estimated-input':Math.ceil(sum(calls.map(call=>call.total))/4),'tool-steps':row?.agent?.stepCount??0,
      'state-writes':state.saves.filter(childSave).length,'key-opens':child.keyOpens??0}
  }
  await dispose?.()
  return {figures,background,child:childFigures,measured,id}
}

const lastUsage=hub=>{
  const row=hub.data.usage?.owner?.sessions?.[0]
  return {calls:row?.calls??0,input:row?.input??0,output:row?.output??0,cached:row?.cached??0,measured:row?.measured??0}
}

// Attempts, warm in one process or cold in a new one.
async function warm(name,count){
  let s=await session(name,count)
  const results=[]
  try{
    for(let i=0;i<warmups;i++) await attempt(name,s,i)
    const startBytes=statSync(s.hub.file).size
    for(let i=0;i<count;i++){
      results.push(await attempt(name,s,warmups+i))
      // A turn past the limit is still running in this coordinator, so what follows gets a new one.
      if(results.at(-1).over && i+1<count){
        await s.close()
        s=await session(name,count)
        for(let j=0;j<warmups;j++) await attempt(name,s,j)
      }
    }
    return {results,sizes:{stateBytesStart:startBytes,stateBytesEnd:statSync(s.hub.file).size},state:s.state}
  }finally{await s.close()}
}

export async function sample(name){
  const s=await session(name,1)
  try{
    const startBytes=statSync(s.hub.file).size
    const result=await attempt(name,s,0)
    return {result,sizes:{stateBytesStart:startBytes,stateBytesEnd:statSync(s.hub.file).size}}
  }finally{await s.close()}
}

// A cold sample is this file run in a new process, with one argument after its name. The rest is in the environment.
const coldRole='turn-cold'
function cold(name){
  return new Promise((resolve,reject)=>{
    execFile(process.execPath,[fileURLToPath(import.meta.url),coldRole],{env:{...process.env,LUMA_TURN_CASE:name},
      timeout:90000,maxBuffer:4*1024*1024},(error,stdout,stderr)=>{
      const line=stdout.split('\n').find(row=>row.startsWith('SAMPLE '))
      if(line) return resolve(JSON.parse(line.slice(7)))
      reject(new Error('The cold sample of '+name+' failed. '+(error?.message??'')+' '+stderr.slice(-2000)))
    })
  })
}

// ---- series ------------------------------------------------------------------------------------------------------

const byteMeasures=['assembled-bytes','transport-bytes','output-bytes','state-bytes']
const msMeasures=['turn-ms','model-ms','queue-ms','retry-wait-ms','state-write-ms']
const unit=measure=>byteMeasures.includes(measure)?'bytes':msMeasures.includes(measure)?'ms':'count'

function fixtureFor(name,sizes,state){
  const fixture=name==='greeting-long-history'?'history-long':name==='greeting-universe-always'?'universe-always':
    name==='diagram-reference-short' || name==='diagram-picker'?'diagram-short':name==='diagram-reference-long'?'diagram-long':
    name.startsWith('recording-')?'recording':'greeting'
  const extra=fixture==='history-long'?{turns:40}:fixture==='universe-always'?{characters:state.universeCharacters}:
    fixture==='diagram-short'?{characters:diagramNotes.short.length}:fixture==='diagram-long'?{characters:diagramNotes.long.length}:
    fixture==='recording'?{mediaBytes:60}:{}
  return {name:fixture,store:'small',sizes:{...extra,...sizes}}
}

// How one attempt ended, from what the product did. A refused recording is turned away before any model call.
function outcomeOf(name,{over,measured}){
  if(over) return 'over'
  if(measured.state!=='failed') return 'complete'
  return name==='recording-refused' && !measured.observedCalls?'refused':'failed'
}

// A series takes its outcome from all its attempts. Where they ended alike they are all samples of it. Where
// they did not, the ones that finished well are the samples and the failed ones are counted over the limit.
function split(name,results){
  const ended=results.map(result=>outcomeOf(name,result))
  const finished=ended.filter(outcome=>outcome!=='over')
  const outcome=finished.includes('complete')?'complete':finished[0]??'failed'
  return {outcome,kept:results.filter((_,i)=>ended[i]===outcome),overLimit:ended.filter(item=>item!==outcome).length}
}

const measureNames=['calls','tool-steps','provider-processes','provider-tool-events','optional-reads','probes',
  'state-writes','key-opens','transport-bytes','assembled-bytes','output-bytes','state-bytes','estimated-input',
  'estimated-output','turn-ms','model-ms','queue-ms','retry-wait-ms','state-write-ms']

export function seriesFor(name,state,run){
  const retry=name==='greeting-rate-limited' || name==='greeting-invalid-decision'
  const base={surface:'coordinator',route:route[name]??'portal-agent',profile:'none',state,overlap:'none',case:name,
    fixture:fixtureFor(name,run.sizes,run.state),model:'scripted-0'}
  const rows=[]
  const {outcome,kept,overLimit}=split(name,run.results)
  const add=(measure,attempt,samples,extra={})=>rows.push({measure,unit:unit(measure),...base,attempt,
    outcome,discarded:state==='warm'?warmups:0,attempts:samples.length+(extra.overLimit??overLimit),
    samples,overLimit,harnessDrops:0,refused:0,...extra})
  const unknown=(measure,attempt,extra={})=>add(measure,attempt,[],{discarded:0,attempts:0,overLimit:0,unknown:true,...extra})
  const primary=retry?'retry':'first'
  const figures=kept.map(result=>result.figures)
  // With no attempt left to read, the series still stand, empty.
  for(const measure of figures.length?Object.keys(figures[0]):measureNames){
    if(measure==='assembled-bytes'){
      for(const part of parts){
        if(part==='provider-context' || part==='unsplit' && name!=='machine-task') unknown(measure,primary,{part})
        else add(measure,primary,figures.map(row=>row[measure][part]),{part})
      }
    }else add(measure,primary,figures.map(row=>row[measure]))
  }
  // A case with a made-up usage report has no meter-fallback-input series.
  if(name!=='greeting-agent-report'){
    const inputs=kept.map(result=>result.measured.row.input).filter(input=>input>0)
    if(inputs.length || !kept.length) add('meter-fallback-input',primary,inputs)
    else unknown('meter-fallback-input',primary)
  }
  for(const [attempt,key] of [['background','background'],['child','child']]){
    const extra=kept.map(result=>result[key]).filter(Boolean)
    if(!extra.some(row=>row.calls)) continue
    for(const measure of Object.keys(extra[0])) add(measure,attempt,extra.map(row=>row[measure]),{overLimit:0})
  }
  return rows
}

export async function measure({attempts={turns:50,cold:10,few:5},only}={}){
  const series=[],run=[],paths=[],missing=[]
  evidence.clear()
  for(const name of cases){
    if(only && !only.includes(name)) continue
    const reference=references.includes(name)
    const warmRun=await warm(name,reference?attempts.turns:attempts.few)
    const ran=warmRun.results.filter(result=>!result.over)
    const every=ran.length===warmRun.results.length && ran.every(({measured})=>measured.state!=='failed')
    // A paired desktop's actions that never reach the input cannot be offered without a real device: the case is cut.
    if(name==='greeting-actions' && !ran.some(({measured})=>measured.desktopActions)){
      missing.push({phrase:'first-turn-cost',part:'tool-schemas',need:'harness-limit',case:name})
      evidence.set(name,{results:ran.map(result=>({...result.measured,figures:result.figures})),state:warmRun.state})
      continue
    }
    series.push(...seriesFor(name,'warm',warmRun))
    let coldArgs
    if(reference && attempts.cold){
      const samples=[]
      for(let i=0;i<attempts.cold;i++) samples.push(await cold(name))
      series.push(...seriesFor(name,'cold',{results:samples.map(item=>item.result),state:warmRun.state,
        sizes:{stateBytesStart:samples[0].sizes.stateBytesStart,stateBytesEnd:samples.at(-1).sizes.stateBytesEnd}}))
      coldArgs=samples.map(item=>item.args)
    }
    run.push(name)
    // The report passed through as the adapter reads it: input plus cache read plus cache write, every call measured.
    const expected=madeUpUsage.input_tokens+madeUpUsage.cache_read_input_tokens+madeUpUsage.cache_creation_input_tokens
    if(name==='greeting-agent-report' && every && ran.every(({measured:{row}})=>row.input===expected*row.calls &&
      row.measured===row.calls)) paths.push(name)
    evidence.set(name,{results:ran.map(result=>result.measured),state:warmRun.state,coldArgs})
  }
  return {series,missing,findings:run.some(name=>name.startsWith('greeting-'))?[findingOf(run,series,paths)]:[],stages:[]}
}

if(process.argv[2]===coldRole && process.argv[1]===fileURLToPath(import.meta.url)){
  const result=await sample(process.env.LUMA_TURN_CASE)
  result.args=process.argv.length-2
  process.stdout.write('SAMPLE '+JSON.stringify(result)+'\n',()=>process.exit(0))
}
