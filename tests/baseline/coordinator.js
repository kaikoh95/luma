// Today's coordinator with nothing live behind it, for the baseline measurements: no home folder, key store,
// network, installed agent or live portal. Every fixture is made up and the instruments record no content.
//
// What the measured coordinator is not. This is the one list of everything that is replaced or set on it.
//
// Given to start(), all 23 options by name (startOptions):
//   dir                the caller's empty folder, in place of the Luma home folder
//   hostPlatform       'macos' on every machine
//   sample             one fixed reading, in place of the machine's load
//   cloudSend          the caller's relay or one that refuses every send, in place of the live portal
//   discoverOnLaunch   false: no scan and no model warm-up at launch
//   providerKey        a key store in memory, in place of the Keychain helper
//   providerFetch      the scripted model. Anything but a completion request is refused as a dead network refuses
//   port, lanPort      0: any free port, in place of the installed app's two
//   browserOrigin      undefined: no browser server
//   releaseDir         an empty folder: no installer to offer
//   token              random for each boot
//   instance           null
//   permissionsProof   undefined
//   linkKey            null: no key of a link file
//   open               only answers no: no opener is started
//   hosts              none: no network interface is read
//   execute, assistAdapter, think   null: no native helper
//   catalog            no installed app and no browser
//   engine             null: no host of the engine
// Given to the Agent as agentOptions, under whatever the caller gives (agentFakes):
//   the four scans     find nothing
//   worker, taskRunner, cli, fetcher   refuse
//   browser            the product's own discovery with a made-up home folder, a file check that finds nothing
//                      and a default-browser command that refuses
// Set on the running coordinator after start() (boot):
//   speech to text     hub.noteFiles.transcribe is cleared
//   Beam               its two application folders are one empty folder and its platform is 'baseline': the state
//                      holds beamSetup false, and Beam's list shows no browser and no default browser
//   tmux               hub.readTmux is the product's own reader with a file check that finds nothing: every
//                      machine answers as one without tmux, and POST /v1/inventory answers 503
//   the owner          a made-up name
//   held work          only for invite(ticket, {share: true}): what the ticket set-up held back from web devices is shared
//   connections        three saved API connections with made-up keys, the chosen one saved last
//   Agent              on, with the chosen connection. Set-up has scanned once, as the installed app does at launch
//   the store          made-up notes, and in the large store 80 finished chats and filler notes
//   the browser files  due for a new check when boot returns, so a first turn checks them as after a launch
//   shortcuts.list     stays offered and answers as on a Mac with no shortcut: the Shortcuts program is not run
//   linked pair route  POST /v1/linked/pair answers 503 for every link: this coordinator joins no other one
//   hosted Universe    the product's own runtime with a fetch that fails as a dead network fails
// Wrapped, with no change to any result (modelFunction, keyStore, relaySend, agentFakes, instrument):
//   the model function, the key function, the relay send and the four scans, each counted
//   hub.sessions.ask, hub.save, hub.state and the transcript store's run, each marked or counted
//   hub.sessions.ask  also kept, so that restart() can wait for it
// restart() first replaces the old coordinator's hub.save with one that writes nothing and counts lateSaves.
//
// A process that loads this file may have one argument after its script name and no more. With two,
// hub/beam-host.js:33-35 ends the process when the product is loaded, and prints nothing.
import {mkdirSync,readdirSync,rmSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes,randomUUID} from 'node:crypto'
import {isIPv4} from 'node:net'
import http from 'node:http'
import {start} from '../../hub/server.js'
import {browserDiscovery} from '../../hub/agent-browser.js'
import {tmuxSnapshot} from '../../hub/observations.js'
import {handleOrganizer} from '../../hub/organizer.js'
import {universeRuntime} from '../../hub/universe.js'
import {resultPage} from '../../hub/agent-results.js'
import {Problem} from '../../hub/core.js'
import {site} from '../../hub/cloud.js'
import {scriptedProvider} from './scripted-provider.js'

const ownerName='Rowan Vale'
// Browser discovery only builds paths from this. Its file check is replaced, so nothing is read there.
const madeUpHome='/Users/luma-baseline'
// The shape of tests/cloud-fixture.js:9, with a calm machine.
const reading={cpuPercent:10,cores:8,memoryTotalBytes:16*2**30,memoryAvailableBytes:8*2**30,diskTotalBytes:512*2**30,diskAvailableBytes:256*2**30}
const connections={
  openai:{provider:'openai',model:'gpt-baseline',apiKey:['synthetic','openai','key'].join('_')},
  anthropic:{provider:'anthropic',model:'claude-baseline',apiKey:['synthetic','anthropic','key'].join('_')},
  gemini:{provider:'gemini',model:'gemini-baseline',apiKey:['synthetic','gemini','key'].join('_')}
}
const now=()=>performance.timeOrigin+performance.now()
// hub/sessions.js:30
const busy=state=>state==='queued' || state==='running'

// For this piece's own files only. No other piece may use it.
// Every option of start() by name (hub/server.js:138-141). One left out falls back to something live, so the
// seven that carry a value must be given.
export function startOptions({dir,releaseDir,token,cloudSend,providerKey,providerFetch,agentOptions}={}){
  for(const [name,value] of Object.entries({dir,releaseDir,token,cloudSend,providerKey,providerFetch,agentOptions}))
    if(value===undefined || value===null) throw new TypeError('The baseline coordinator needs '+name+'.')
  return {dir,hostPlatform:'macos',sample:()=>reading,cloudSend,discoverOnLaunch:false,providerKey,providerFetch,agentOptions,
    port:0,lanPort:0,browserOrigin:undefined,releaseDir,token,instance:null,permissionsProof:undefined,linkKey:null,open:async()=>false,
    hosts:()=>[],execute:null,assistAdapter:null,think:null,catalog:{apps:[],browsers:[]},engine:null}
}

function keyStore(counts){
  const keys=new Map()
  return async({id,create})=>{
    counts.keyOpens++
    if(create && !keys.has(id)) keys.set(id,randomBytes(32).toString('base64'))
    if(!keys.has(id)) throw new Error('The baseline key store holds no key for this store.')
    return {key:keys.get(id)}
  }
}

const refusal=name=>async()=>{throw new Error(name+' is not available in the baseline coordinator.')}
const scans=['scanInstalled','scanCLI','scanApps','scanWorkers']
function agentFakes(counts,clock,own){
  const browser=browserDiscovery({platform:'darwin',env:{HOME:madeUpHome},
    exists:()=>{counts.probes++;return false},
    exec:async()=>{counts.probes++;throw new Error('The baseline coordinator runs no browser command.')},
    now:()=>performance.now()+clock.offset})
  const merged={scanInstalled:async()=>[],scanCLI:async()=>[],scanApps:async()=>[],scanWorkers:async()=>[],
    worker:refusal('worker'),taskRunner:refusal('taskRunner'),cli:refusal('cli'),fetcher:refusal('fetcher'),browser,...own}
  // Counted on the merged functions, so a caller's own scan counts too.
  for(const name of scans){
    const scan=merged[name]
    merged[name]=function(...args){
      counts.probes++
      return scan.apply(this,args)
    }
  }
  return merged
}

// hub/agent.js:906-912 runs the Shortcuts program itself, and no option covers it. Every call of the tool ends
// here, with the product's limits on its input.
function noShortcuts(input,budget){
  if(Object.keys(input).some(key=>!['query','offset'].includes(key)) || typeof input.query!=='string' || input.query.length>120)
    throw new Problem(400,'The baseline coordinator takes a query of at most 120 characters for shortcuts.list.')
  return resultPage('shortcuts',[],input.offset,budget)
}
function closeOtherPaths(app,providerKey){
  const {hub}=app
  const perform=hub.agent.perform
  hub.agent.perform=async function(row,step,tool,input,check,signal,services,required,budget){
    if(tool==='shortcuts.list') return noShortcuts(input,budget)
    return perform.call(this,row,step,tool,input,check,signal,services,required,budget)
  }
  // The link behind the route (hub/linked.js:114). It would send to the live portal, or connect to the address
  // the link names, without the caller's relay (hub/mac-link.js:56-59).
  hub.assistance.link.link.pair=async()=>{throw new Problem(503,'The baseline coordinator joins no other coordinator.')}
  // start() gives this runtime no fetch of its own (hub/server.js:210, hub/universe.js:145).
  hub.universe=universeRuntime(hub,app.cloud,{keychain:providerKey,fetcher:async()=>{throw new TypeError('fetch failed')}})
}

// The same error service() throws in hub/cloud.js:55-77.
function unavailable(relayStatus){
  const error=new Problem(503,'Luma sync is unavailable. Check connectivity and the coordinator before retrying.')
  if(relayStatus) error.relayStatus=relayStatus
  return error
}
const loopback=host=>typeof host==='string' && (host==='::1' || (isIPv4(host) && host.startsWith('127.')))
function relaySend(relay,counts){
  let send,agent
  if(relay===null) send=async()=>{throw unavailable()}
  else if(typeof relay==='function') send=(payload,options)=>relay(payload,options)
  else{
    const {host,port}=relay||{}
    if(!loopback(host) || !Number.isInteger(port) || port<1 || port>65535)
      throw new TypeError('relay is null, a function, or {host, port} with a loopback address written as numbers.')
    // hub/cloud.js:43-45
    agent=new http.Agent({keepAlive:true,maxFreeSockets:8,timeout:60000,autoSelectFamily:true,autoSelectFamilyAttemptTimeout:2400})
    const post=(payload,signal)=>new Promise((resolve,reject)=>{
      const body=Buffer.from(JSON.stringify(payload))
      const req=http.request({host,port,path:'/api/tasks',method:'POST',agent,signal,
        headers:{host:new URL(site).host,'content-type':'application/json','content-length':body.length}},resolve)
      req.on('error',reject)
      req.end(body)
    })
    send=async(payload,{signal,timeout=50000}={})=>{
      let relayStatus
      try{
        const deadline=AbortSignal.timeout(timeout)
        const response=await post(payload,signal?AbortSignal.any([signal,deadline]):deadline)
        if(response.statusCode!==200){
          relayStatus=response.statusCode
          response.destroy()
          throw new Error()
        }
        const chunks=[]
        let total=0
        for await(const chunk of response){
          total+=chunk.length
          if(total>1048576) throw new Error()
          chunks.push(chunk)
        }
        return JSON.parse(Buffer.concat(chunks).toString())
      }catch{throw unavailable(relayStatus)}
    }
  }
  return {
    async send(payload,options){
      counts.relayRequests++
      try{return await send(payload,options)}
      catch(error){
        // The caller's own abort is no refusal. The null relay refuses whatever the signal says.
        if(relay===null || !options?.signal?.aborted) counts.relayRefused++
        throw error
      }
    },
    close(){agent?.destroy()}
  }
}

// hub/providers.js:15-20 and 278-321, and the fixed local services of hub/agent-discovery.js:8-14.
const completion=(url,init)=>init?.method==='POST' && (url==='https://api.openai.com/v1/responses' ||
  url==='https://api.anthropic.com/v1/messages' ||
  /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/[^/?#]+:generateContent$/.test(url))
const discovery=url=>/^http:\/\/127\.0\.0\.1:(?:11434|1234|8080)\//.test(url)
function modelFunction(counts,marks,instruments){
  let model=scriptedProvider(),observe,live=false
  function fetcher(url,init){
    const address=String(url)
    if(!completion(address,init)){
      if(discovery(address)) counts.probes++
      return Promise.reject(new TypeError('fetch failed'))
    }
    if(!live) return model(url,init)
    counts.modelCalls++
    // The body holds model instructions. Nothing of the request is kept here after this call.
    if(observe) try{observe({url,method:init.method,headers:init.headers,body:init.body})}catch(error){return Promise.reject(error)}
    if(!instruments) return model(url,init)
    const mark={at:0,kind:'model-start'}
    marks.push(mark)
    const end=()=>{marks.push({at:now(),kind:'model-end'})}
    mark.at=now()
    const answer=model(url,init)
    answer.then(end,end)
    return answer
  }
  return {fetcher,use(next){
    model=scriptedProvider({times:next.times,script:next.script})
    observe=next.observe
    live=true
  },next(script,times){
    model=scriptedProvider({times,script})
  }}
}

// Made-up text from a small generator with a stored seed, so two boots hold the same filler bytes.
const fillerSeed=5000000
// JSON bytes of all filler rows together. With the 80 chats and the rest the state file is about 5,000,000 bytes.
const fillerBytes=4829000
const finishedChats=80
const fillerStart=Date.UTC(2026,0,1)
const syllables=['ka','lo','mi','ren','tsu','va','dor','eli','fen','gra','hul','isk','jor','kel','lum','mer','nev','ost','pra','quo',
  'rin','sel','tav','ume','vek','wes','yal','zor']
function generator(seed){
  let a=seed>>>0
  const next=()=>{
    a=a+0x6d2b79f5|0
    let t=Math.imul(a^a>>>15,1|a)
    t=t+Math.imul(t^t>>>7,61|t)^t
    return ((t^t>>>14)>>>0)/4294967296
  }
  const whole=(from,to)=>from+Math.floor(next()*(to-from+1))
  const word=()=>Array.from({length:whole(1,3)},()=>syllables[whole(0,syllables.length-1)]).join('')
  const words=(from,to)=>Array.from({length:whole(from,to)},word).join(' ')
  const sentence=()=>{
    const text=words(4,12)
    return text[0].toUpperCase()+text.slice(1)+'.'
  }
  const hex=length=>Array.from({length},()=>whole(0,15).toString(16)).join('')
  const id=()=>hex(8)+'-'+hex(4)+'-4'+hex(3)+'-'+'89ab'[whole(0,3)]+hex(3)+'-'+hex(12)
  function block(){
    const kind=next()
    if(kind<0.12) return '## '+words(2,5)
    if(kind<0.26) return Array.from({length:whole(2,6)},()=>'- ['+(next()<0.4?'x':' ')+'] '+words(2,7)).join('\n')
    if(kind<0.32) return '```\n'+Array.from({length:whole(2,8)},()=>word()+' = '+word()+'('+whole(0,99)+')').join('\n')+'\n```'
    return Array.from({length:whole(2,5)},sentence).join(' ')
  }
  // Many short, some medium, a few long. The longest stays far below web/note-lines.js:2-10.
  const size=()=>{
    const kind=next()
    return kind<0.8?whole(200,2000):kind<0.97?whole(4000,20000):whole(60000,200000)
  }
  function note(length){
    let text='# '+words(2,5)
    while(text.length<length) text+='\n\n'+block()
    return text.slice(0,length)
  }
  return {next,whole,sentence,id,size,note}
}
const rowBytes=row=>Buffer.byteLength(JSON.stringify(row))+1
function fillerNotes(){
  const make=generator(fillerSeed),rows=[]
  let left=fillerBytes
  for(let i=0;left>0;i++){
    const row={id:make.id(),text:'',createdAt:new Date(fillerStart-i*3600000).toISOString()}
    row.text=make.note(Math.min(make.size(),left-rowBytes(row)))
    // The text is plain ASCII and a line break takes two bytes in JSON. Cut the last note, then pad it, to land exactly.
    while(rowBytes(row)>left) row.text=row.text.slice(0,left-rowBytes(row))
    left-=rowBytes(row)
    if(left<200){
      row.text+=' '.repeat(left)
      left=0
    }
    rows.push(row)
  }
  return rows
}
async function fillLarge(hub){
  const make=generator(fillerSeed+1)
  for(let i=0;i<finishedChats;i++)
    await hub.sessions.ask('mac',{chatId:randomUUID(),turnId:randomUUID(),text:make.sentence(),target:'mac',agent:true,luma:true,modelFirst:true})
  hub.data.notes.push(...fillerNotes())
  hub.save()
}

// A small WAV file of silence: 44 bytes of header and 16 of sound.
function recording(){
  const sound=Buffer.alloc(16,128),head=Buffer.alloc(44)
  head.write('RIFF',0)
  head.writeUInt32LE(36+sound.length,4)
  head.write('WAVEfmt ',8)
  head.writeUInt32LE(16,16)
  head.writeUInt16LE(1,20)
  head.writeUInt16LE(1,22)
  head.writeUInt32LE(8000,24)
  head.writeUInt32LE(8000,28)
  head.writeUInt16LE(1,32)
  head.writeUInt16LE(8,34)
  head.write('data',36)
  head.writeUInt32LE(sound.length,40)
  return Buffer.concat([head,sound])
}
async function addNote(hub,metrics,{text,recording:recorded}){
  const id=randomUUID()
  const {saved}=await handleOrganizer(hub,'mac',{kind:'notes',op:'create',text,checkpoint:true,draftId:id},metrics)
  if(recorded){
    const bytes=recording()
    await handleOrganizer(hub,'mac',{kind:'notes',op:'attachment',id,action:'write',fileId:randomUUID(),version:saved.version,
      name:'recording.wav',mime:'audio/wav',size:bytes.length,offset:0,bytes:bytes.toString('base64url'),
      recording:{sound:true,duration:1}},metrics)
  }
  return id
}

function instrument(app,dir,counts,marks){
  const {hub}=app,{sessions}=hub
  let refuse=false,held=new Map(hub.data.notes.map(note=>[note.id,note.text]))
  const stored=new WeakSet(hub.data.chatRuns)
  const ask=sessions.ask
  sessions.ask=function(...args){
    const mark={at:0,kind:'ask'}
    marks.push(mark)
    mark.at=now()
    return ask.apply(this,args)
  }
  // Text is compared by reference first, so an unchanged store costs almost nothing. It is never copied or hashed.
  function notesChanged(){
    const notes=hub.data.notes
    let changed=notes.length!==held.size
    if(!changed) for(const note of notes) if(held.get(note.id)!==note.text){changed=true;break}
    if(changed) held=new Map(notes.map(note=>[note.id,note.text]))
    return changed
  }
  const save=hub.save
  hub.save=function(...args){
    const mark={at:0,kind:'save-start'}
    marks.push(mark)
    mark.at=now()
    let result
    try{
      if(refuse){
        refuse=false
        throw new Error('The baseline coordinator refused this save.')
      }
      result=save.apply(this,args)
    }catch(error){
      marks.push({at:now(),kind:'save-end'})
      throw error
    }
    const end={at:now(),kind:'save-end'}
    end.stateBytes=statSync(hub.file).size
    if(notesChanged()) end.note=true
    marks.push(end)
    counts.stateWrites++
    // A turn that stops to wait is no longer busy, so it is marked here and not again when it goes on.
    for(const row of hub.data.chatRuns) if(!stored.has(row) && !busy(row.state)){
      stored.add(row)
      marks.push({at:end.at,kind:'turn-stored'})
    }
    return result
  }
  const state=hub.state
  hub.state=function(...args){
    const mark={at:0,kind:'state-start'}
    marks.push(mark)
    mark.at=now()
    try{return state.apply(this,args)}
    finally{marks.push({at:now(),kind:'state-end'})}
  }
  // hub/workspace-store.js:44-54 writes through a new file in this folder, which moves the folder's time.
  // Linking a workspace writes its record the same way, so it counts as a transcript write too. The store's
  // restore() writes without run() and is not counted: only the migration of an older store calls it.
  const folder=join(dir,'web-workspaces'),workspace=app.cloud.workspace
  const written=()=>statSync(folder,{bigint:true,throwIfNoEntry:false})?.mtimeNs??0n
  const run=workspace.run
  workspace.run=function(...args){
    const before=written()
    try{return run.apply(this,args)}
    finally{if(written()!==before) counts.transcriptWrites++}
  }
  return {refuseNextSave(){refuse=true}}
}

// Taken as the module loads, so a caller's mock timers cannot stop restart()'s limit.
const realTimeout=setTimeout,askLimit=5000
// An ask can start another while it ends, so the list is waited for until it stops growing.
async function settled(asks){
  let timer
  const all=(async()=>{
    for(let seen=-1;seen!==asks.length;){
      seen=asks.length
      await Promise.allSettled(asks)
    }
  })()
  const late=new Promise((_,reject)=>{
    timer=realTimeout(()=>reject(new Error('An ask of the old coordinator had not settled after 5,000 ms.')),askLimit)
  })
  try{await Promise.race([all,late])}
  finally{clearTimeout(timer)}
}

const zero=()=>({stateWrites:0,transcriptWrites:0,keyOpens:0,probes:0,modelCalls:0,relayRequests:0,relayRefused:0})
// For this piece's own files only. No other piece may use it.
// instruments:false is the same boot without any instrument. started(app) runs as soon as start() has returned.
// again is restart()'s own: what the old coordinator hands on. The store is then read as it stands, not made.
export async function boot({dir,store='small',notes=[],connection='openai',model={times:[0],script:[]},relay=null,agentOptions={}}={},
  {instruments=true,started,again}={}){
  // close() removes dir with everything in it, so a folder that already holds something is refused and left alone.
  if(!again && (typeof dir!=='string' || !statSync(dir,{throwIfNoEntry:false})?.isDirectory() || readdirSync(dir).length))
    throw new TypeError('dir is an empty folder the caller made.')
  const counts=again?.counts??zero(),marks=again?.marks??[],clock={offset:0}
  let app,sender,closed=false
  function stop(){
    const old=app
    app=undefined
    old?.close()
    sender?.close()
  }
  function shut(){
    if(closed) return
    closed=true
    const errors=[]
    for(const step of [()=>app?.close(),()=>sender?.close(),()=>rmSync(dir,{recursive:true,force:true})])
      try{step()}catch(error){errors.push(error)}
    if(errors.length) throw errors[0]
  }
  try{
    if(!['small','large'].includes(store)) throw new TypeError('store is small or large.')
    if(!Object.hasOwn(connections,connection)) throw new TypeError('connection is openai, anthropic or gemini.')
    if(!Array.isArray(notes) || notes.some(note=>typeof note?.text!=='string')) throw new TypeError('notes is a list of {text, recording}.')
    sender=relaySend(relay,counts)
    const scripted=again?.scripted??modelFunction(counts,marks,instruments)
    const releaseDir=join(dir,'empty-releases'),nothing=join(dir,'empty-home'),token=again?.token??randomBytes(32).toString('base64url')
    mkdirSync(releaseDir,{recursive:true})
    mkdirSync(nothing,{recursive:true})
    const providerKey=again?.providerKey??keyStore(counts)
    app=await start(startOptions({dir,releaseDir,token,cloudSend:sender.send,providerKey,providerFetch:scripted.fetcher,
      agentOptions:agentFakes(counts,clock,agentOptions)}))
    started?.(app)
    const {hub}=app,metrics=hub.sessions.metrics
    closeOtherPaths(app,providerKey)
    hub.noteFiles.transcribe=null
    hub.beams.location=nothing
    hub.beams.home=nothing
    // Beam's list would otherwise ask the real machine for its default browser (hub/beam.js:311).
    hub.beams.platform='baseline'
    // The session list would otherwise find and run the real machine's tmux (hub/observations.js:31-47). The
    // product's own reader with a file check that finds none answers as on a machine without tmux.
    hub.readTmux=options=>tmuxSnapshot({...options,installed:()=>false})
    if(!again){
      hub.data.profile.name=ownerName
      hub.manage({op:'rename',accountId:'owner',name:ownerName})
      for(const name of [...Object.keys(connections).filter(name=>name!==connection),connection])
        await hub.ai.settings({op:'set',...connections[name],consent:true},metrics)
      await hub.agent.handle('mac',{op:'set',enabled:true,provider:'saved:'+connection,consent:true})
      if(store==='large') await fillLarge(hub)
    }
    const ids=again?.ids??[]
    if(!again) for(const note of notes) ids.push(await addNote(hub,metrics,note))
    const held=i=>{
      const note=hub.data.notes.find(row=>row.id===ids[i])
      if(!note) throw new RangeError('The coordinator holds no note '+i+'.')
      return note
    }
    const faults=instruments?instrument(app,dir,counts,marks):null
    const asks=[]
    if(instruments){
      const ask=hub.sessions.ask
      hub.sessions.ask=function(...args){
        const asked=ask.apply(this,args)
        asks.push(asked)
        return asked
      }
    }
    // Last: the caller's model, a stale browser inventory, and empty marks and counts. The agent's scan result
    // stays as set-up left it: the product scans and refreshes the browser at launch (hub/server.js:623-624), so
    // a first turn on a coordinator that has just started finds it there and checks only the browser files.
    if(!again) scripted.use(model)
    clock.offset+=31000
    if(!again) Object.assign(counts,zero())
    marks.length=0
    const url='http://127.0.0.1:'+app.port
    async function invite(ticket,{share=false}={}){
      await app.cloud.setup({ticket})
      // A ticket set-up holds what the coordinator already has back from web devices (hub/local-work.js:63-72).
      // share does what the owner's share choice does (hub/cloud.js:295).
      if(share){
        hub.data.cloud.localWork={chatIds:[],noteIds:[],workflowIds:[],goalIds:[],scheduleIds:[],reviewed:true}
        hub.save()
      }
      hub.account('owner')
      return (await app.cloud.invite('owner',true)).link
    }
    async function usage(turnId){
      const row=turnId===undefined?hub.data.chatRuns[0]:hub.data.chatRuns.find(turn=>turn.turnId===turnId)
      if(!row) throw new RangeError('The coordinator holds no such turn.')
      const {calls=0,input=0,output=0,cached=0,measured=0}=row.agent?.usage||row.usage||{}
      return {calls,input,output,cached,measured}
    }
    async function sizes(){
      return {stateBytes:statSync(hub.file).size,notes:ids.map((id,i)=>{
        const {text}=held(i)
        return {id,characters:text.length,lines:text.split(/\r\n?|\n/).length}
      })}
    }
    const noteText=async i=>held(i).text
    const close=async()=>shut()
    if(!instruments) return {app,url,token,invite,usage,sizes,noteText,close}
    const handle={app,url,token,invite,
      async marks(){return marks.splice(0)},
      async counts(){return {...counts}},
      usage,sizes,noteText,
      async refuseNextSave(){faults.refuseNextSave()},
      close}
    // Step 2's addition to Contract G, in the contract's order.
    async function cut(){
      if(closed || !app) throw new Error('The baseline coordinator is not running.')
      counts.lateSaves??=0
      app.hub.save=()=>{counts.lateSaves++}
      stop()
      await settled(asks)
      return boot({dir,store,notes,connection,model,relay,agentOptions},
        {again:{counts,marks,scripted,token,providerKey,ids}})
    }
    if(again) return {handle,cut}
    // Not enumerable: the handle's listed keys stay those of step 1's Contract G.
    let next=cut
    return Object.defineProperties(handle,{
      restart:{value:async()=>{
        const fresh=await next()
        Object.assign(handle,fresh.handle)
        next=fresh.cut
      }},
      model:{value:{next:script=>scripted.next(script,model.times)}}
    })
  }catch(error){
    // A restart that fails leaves the folder to close().
    try{again?stop():shut()}catch{}
    throw error
  }
}
export const bootCoordinator=options=>boot(options)
