// The times of both runtimes on the real clock (Contract Z, SERIES): what Luma adds to a greeting, a cold start,
// a resume and the owner's time with and without load and beside a burst of reads, on both stores.
//   node tests/simulator/timed.js smoke|record <file>
// Every series runs in a child process of its own with a time limit, and is ended by its process ID. Today's
// runtime is booted through Contract G only. Everything is synthetic.
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {loadavg,tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {rank} from '../baseline/record.js'
import {forkCoordinator} from '../baseline/coordinator-process.js'
import {realClock} from './clock.js'
import {createStore} from './store.js'
import {createWorld} from './world.js'
import {forEngine} from './fixture-scripts.js'
import {problems} from './outcome.js'

const role='luma-timed-child'
const self=fileURLToPath(import.meta.url)

// The flush that the simulated store waits for, which has no disk of its own (Contract Z).
const FLUSH_WAY='sqlite-fullfsync'
function flushMs(){
  const file=new URL('../baseline/results/step-2/flush.json',import.meta.url)
  const {passes}=JSON.parse(readFileSync(file,'utf8'))
  const p50=passes.flatMap(pass=>pass.ways).filter(way=>way.way===FLUSH_WAY).map(way=>way.append.p50)
  return rank(p50).p50
}

const ATTEMPTS={
  record:{'cold-start-ms':10,'resume-ms':40,'luma-added-ms':40,load:40},
  // load keeps its 40, because a p95 is refused below 40 and each attempt is short
  smoke:{'cold-start-ms':2,'resume-ms':2,'luma-added-ms':2,load:40}}
const MEASURES=['cold-start-ms','resume-ms','luma-added-ms','load','burst']
// A burst: so many reads of one connection stand queued when the owner's greeting is sent. A minute allows one
// connection 60 calls, so the clock of the burst's world is moved a minute ahead before each round.
const BURST={rounds:20,reads:40,windowMs:60001}
const STORES=['small','large']
// one attempt that is thrown away before the counted ones
const WARM={'resume-ms':1,'luma-added-ms':1}
// how long one series may take, for each attempt and at the least
const LIMIT={attemptMs:30000,leastMs:60000}
const now=()=>performance.timeOrigin+performance.now()
// The owner's greetings of the load series stand 20 to 50 ms apart, so that the connections' reads run beside them.
const pause=i=>new Promise(done=>setTimeout(done,20+(i*7)%31))

// ---- the child

// Runs one job in a new process of this file. Its one argument is the role (hub/beam-host.js:33-35), so the job
// goes over the channel. A child that passes its limit is ended by its process ID.
export function inChild(job,{timeoutMs}){
  // Every folder of a job is made under this one, which the parent removes: a child that is killed cleans up nothing.
  const root=mkdtempSync(join(tmpdir(),'luma-timed-'))
  const child=fork(self,[role],{execArgv:[],stdio:['ignore','ignore','pipe','ipc']})
  const {pid}=child
  return new Promise((done,fail)=>{
    let answer, at, late=false, said=''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data',text=>{ said=(said+text).slice(-2000) })
    const timer=setTimeout(()=>{ late=true; child.kill('SIGKILL') },timeoutMs)
    child.on('message',message=>{ answer=message; at=performance.now() })
    child.on('exit',()=>{
      clearTimeout(timer)
      rmSync(root,{recursive:true,force:true,maxRetries:5})
      if(answer && !answer.error) return done({pid,value:answer.value,at})
      const why=late?'passed its time limit of '+timeoutMs+' ms':answer?.error??'ended without an answer\n'+said
      fail(Object.assign(new Error('The timed child '+job.job+' '+why),{pid,root}))
    })
    child.send({...job,root},()=>{})
  })
}

// ---- the engine's side

// Made-up rows that bring the engine's store to about the size of today's large one: 80 chats and notes.
function fixtureFor(store,lines=1){
  const built=forEngine('greeting','app')
  const [line]=built.model
  built.model=Array.from({length:lines},(_,i)=>({...line,for:{...line.for,nth:i+1},ms:0}))
  if(store==='large'){
    const text='A made-up line of filler for the large store. '.repeat(1000)
    const copies=(table,count,body)=>{
      const [row]=built.rows[table]
      for(let i=0;i<count;i++) built.rows[table].push({...structuredClone(row),
        id:'f1110000-0000-4000-8000-'+String(built.rows[table].length).padStart(12,'0'),title:'Filler '+i,body})
    }
    copies('notes',106,{text,diagrams:[],published:null})
    copies('chats',80,{rows:[]})
  }
  return built
}

const channelOf=(built,via,extra)=>({via,account:built.accounts[0],constellation:built.constellation,
  workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,
  capability:null,peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt',...extra})

async function engineWorld(built,clock=realClock()){
  const ms=flushMs()
  const world=await createWorld({fixture:built,clock,store:createStore({clock,flushMs:ms})})
  if(world.open().length) throw new Error('a timed run takes no stand-in: '+world.open().join(', '))
  return world
}

// The owner's greeting from the app: from the call to the stored final state.
async function greet(world,built,wait=20){
  const channel=channelOf(built,'app'), signal=new AbortController().signal
  const {requester}=world.stamp(channel)
  const from=performance.now()
  const result=await world.contract.start({channel,requester,signal,input:{action:'luma.ask',input:{text:'hello'},
    key:randomUUID(),separateFrom:null,wait,base:null,deadline:null,minted:false,review:false,tell:'client'}})
  const total=performance.now()-from
  if(wait && result.state!=='done') throw new Error('the greeting ended as '+result.state)
  return {total,result}
}

const engineJobs={
  async added({store,attempts}){
    const samples=[]
    let stateBytes
    for(let i=0;i<attempts;i++){
      const built=fixtureFor(store)
      const world=await engineWorld(built)
      stateBytes??=world.store.bytes().length
      // the script answers at once, so the model's share of the time is nothing
      samples.push((await greet(world,built)).total)
      await world.close()
    }
    return {samples,stateBytes}
  },
  // A restart while the model call of one greeting is open, until the state of that run is known again.
  async resume({store,attempts}){
    const samples=[]
    let stateBytes
    for(let i=0;i<attempts;i++){
      const built=fixtureFor(store,2)
      built.model=built.model.map(line=>({...line,ms:600000}))
      const world=await engineWorld(built)
      const {result}=await greet(world,built,0)
      while(!world.models.seen().length) await new Promise(setImmediate)
      stateBytes??=world.store.bytes().length
      const from=performance.now()
      await world.restart({crash:true})
      const state=world.parts.journal.view.run(result.ids.run)?.state
      samples.push(performance.now()-from)
      if(!state) throw new Error('the open run was lost')
      await world.close()
    }
    return {samples,stateBytes}
  },
  // What a new process does until it is ready.
  async ready({store}){
    const world=await engineWorld(fixtureFor(store))
    await world.engine.recover()
    return {stateBytes:world.store.bytes().length}
  },
  // The owner's greeting alone, then beside every connection that may read notes, and three more like the first of
  // them, each with eight loops of reads. What comes beyond a limit is refused, and that loop waits for the next
  // second. deviceClass is the class of the local door; a test hands in another, which the gate turns away.
  async load({store='small',attempts,deviceClass='hub'}){
    const built=fixtureFor(store,2*attempts)
    const readers=built.connections.filter(record=>record.scopes.some(held=>held.scope==='notes:read'))
    const more=['cedar','dahlia','elder'].map((label,i)=>({...structuredClone(readers[0]),label,
      id:'conn_'+label.padEnd(30,'x')+'0'+i,reportedName:label+' agent'}))
    built.connections.push(...more)
    const world=await engineWorld(built)
    const stateBytes=world.store.bytes().length
    const owner=async()=>{
      const times=[]
      for(let i=0;i<attempts;i++){
        if(i) await pause(i)
        times.push((await greet(world,built)).total)
      }
      return rank(times)
    }
    const unloaded=await owner()
    const signal=new AbortController().signal
    let stop=false, done=0, refused=0
    const connections=[...readers,...more]
    const started=performance.now()
    const loops=connections.flatMap(({label})=>{
      const channel=channelOf(built,'local',{label,deviceClass,proof:null})
      const {requester}=world.stamp(channel)
      return Array.from({length:8},async()=>{
        while(!stop){
          const result=await world.toolCall({channel,requester,tool:'notes_search',input:{text:'release'},signal})
          if(result.state==='done') done++
          else refused++
          // to the next second, and not on and on against a limit
          await new Promise(next=>setTimeout(next,result.state==='done'?0:1000-Date.now()%1000))
        }
      })
    })
    const loaded=await owner()
    stop=true
    await Promise.all(loops)
    const seconds=(performance.now()-started)/1000
    await world.close()
    if(!done) throw new Error('no read ended as done, so there was no load')
    // the record takes the three figures of times and no more
    return {times:{unloadedP95:unloaded.p95,loadedP95:loaded.p95,attempts},
      load:{connections:connections.length,loops:loops.length,done,refused,seconds,stateBytes,
        unloadedSlowest:unloaded.max,loadedSlowest:loaded.max}}
  },
  // The owner's greeting sent while a burst of reads stands queued, round by round. The first round is thrown away.
  async burst({store,deviceClass='hub'}){
    let ahead=0
    const clock={...realClock(),now:()=>Date.now()+ahead}
    const built=fixtureFor(store,BURST.rounds+1)
    const reader=built.connections.find(record=>record.scopes.some(held=>held.scope==='notes:read'))
    const world=await engineWorld(built,clock)
    const channel=channelOf(built,'local',{label:reader.label,deviceClass,proof:null})
    const {requester}=world.stamp(channel)
    const signal=new AbortController().signal
    const times=[]
    let done=0, refused=0
    for(let round=0;round<=BURST.rounds;round++){
      ahead+=BURST.windowMs
      // queued and not awaited: the greeting is sent at once, behind them
      const reads=Array.from({length:BURST.reads},()=>
        world.toolCall({channel,requester,tool:'notes_search',input:{text:'release'},signal}))
      const [{total},results]=await Promise.all([greet(world,built),Promise.all(reads)])
      const ran=results.filter(result=>result.state==='done').length
      if(ran<BURST.reads) throw new Error(`round ${round}: ${BURST.reads-ran} of ${BURST.reads} reads did not end as done`)
      if(!round) continue
      times.push(total)
      done+=ran
      refused+=results.length-ran
    }
    await world.close()
    // Twenty rounds are under the 40 that rank() asks of a p95, so the nearest rank is taken here.
    const ordered=times.toSorted((a,b)=>a-b)
    return {rounds:BURST.rounds,reads:BURST.rounds*BURST.reads,done,refused,ownerP50:rank(times).p50,
      ownerP95:ordered[Math.ceil(ordered.length*0.95)-1],slowest:ordered.at(-1)}
  }
}

// ---- today's side

// Loaded in a child only. The product ends a process that has two arguments after the script name
// (hub/beam-host.js:33-35), and the command of this file has two.
const bootCoordinator=async options=>(await import('../baseline/coordinator.js')).bootCoordinator(options)

const folderIn=root=>mkdtempSync(join(root,'c-'))

const ask=route=>({chatId:randomUUID(),turnId:randomUUID(),target:'mac',text:'hello',modelFirst:true,background:true,
  ...(route==='agent-route'?{agent:true,luma:true}:{})})

const todayJobs={
  async cold({store,attempts,root}){
    const samples=[]
    let stateBytes
    for(let i=0;i<attempts;i++){
      const dir=folderIn(root)
      const from=performance.now()
      const coordinator=await forkCoordinator({dir,store})
      samples.push(performance.now()-from)
      stateBytes??=(await coordinator.sizes()).stateBytes
      await coordinator.close()
    }
    return {samples,stateBytes}
  },
  async resume({store,attempts,root}){
    const samples=[]
    // the model holds every call, so a restart finds the run open
    const c=await bootCoordinator({dir:folderIn(root),store,model:{times:[600000],script:[]}})
    const {stateBytes}=await c.sizes()
    for(let i=0;i<attempts;i++){
      const fields=ask('agent-route'), calls=(await c.counts()).modelCalls
      await c.app.hub.sessions.ask('mac',fields)
      while((await c.counts()).modelCalls===calls) await new Promise(done=>setTimeout(done,2))
      const from=performance.now()
      await c.restart()
      const {session}=await c.app.hub.sessions.handle('mac',{op:'status',chatId:fields.chatId,turnId:fields.turnId})
      samples.push(performance.now()-from)
      if(!session.state) throw new Error('the open turn was lost')
    }
    await c.close()
    return {samples,stateBytes}
  },
  async added({store,attempts,route,root}){
    const samples=[]
    const c=await bootCoordinator({dir:folderIn(root),store,model:{times:[0],script:[]}})
    if(route==='direct-chat'){
      const {revision}=await c.app.hub.agent.handle('mac',{op:'describe'})
      await c.app.hub.agent.handle('mac',{op:'set',revision,enabled:false,provider:'saved:openai'})
    }
    const {stateBytes}=await c.sizes()
    for(let i=0;i<attempts;i++){
      await c.marks()
      const marks=[], from=now()
      const response=await fetch(c.url+'/v1/ask',{method:'POST',body:JSON.stringify(ask(route)),
        headers:{authorization:'Bearer '+c.token,'content-type':'application/json'}})
      if(response.status!==200) throw new Error('today refused the greeting with '+response.status)
      await response.arrayBuffer()
      while(!marks.some(mark=>mark.kind==='turn-stored')){
        marks.push(...await c.marks())
        await new Promise(done=>setImmediate(done))
      }
      const total=marks.find(mark=>mark.kind==='turn-stored').at-from
      let model=0, began
      for(const mark of marks){
        if(mark.kind==='model-start') began=mark.at
        else if(mark.kind==='model-end') model+=mark.at-began
      }
      samples.push(total-model)
    }
    await c.close()
    return {samples,stateBytes}
  }
}

// ---- the series

// A series in which a measure, a case or a store has one side only says nothing, so it is refused.
export function paired(series){
  const sides=new Map()
  for(const {measure,case:name,conditions,side} of series){
    const key=measure+' '+name+' '+conditions.store
    sides.set(key,(sides.get(key)??new Set()).add(side))
  }
  for(const [key,held] of sides) if(held.size!==2) throw new Error(key+' has one side only')
  return series
}

// A smoke run is too short to be the record.
export function asRecord(result){
  if(result.smoke || !result.run.passes) throw new Error('a smoke run is not the record')
  return result
}

export async function timed({mode,attempts=ATTEMPTS[mode],measures=MEASURES,stores=STORES}){
  if(!Object.hasOwn(ATTEMPTS,mode)) throw new RangeError('A timed run is smoke or record.')
  const loadBefore=loadavg(), date=new Date().toISOString()
  const figures=[]
  const run=(job,count)=>inChild(job,{timeoutMs:Math.max(LIMIT.leastMs,count*LIMIT.attemptMs)})
  const added={added:FLUSH_WAY,ms:flushMs()}, none={added:'none',ms:0}

  async function series(measure,name,side,store,route){
    const warm=WARM[measure]??0, count=attempts[measure]+warm
    const job={'cold-start-ms':'cold','resume-ms':'resume','luma-added-ms':'added'}[measure]
    let held
    if(side==='engine' && job==='cold'){
      // from the start of a new process to its word that it is ready
      held={samples:[]}
      for(let i=0;i<count;i++){
        const from=performance.now()
        const {value,at}=await run({side,job:'ready',store},1)
        held.samples.push(at-from)
        held.stateBytes??=value.stateBytes
      }
    } else held=(await run({side,job,store,attempts:count,route},count)).value
    figures.push({measure,unit:'ms',side,case:name,clock:'real',attempts:attempts[measure],discarded:warm,
      samples:held.samples.slice(warm),
      conditions:{store,stateBytes:held.stateBytes,flush:side==='engine'?added:none}})
  }

  // one series at a time, so that none is timed beside another
  for(const store of stores) for(const measure of measures){
    // a start that first fills its store is no cold start, so the large one has none
    if(measure==='load' || measure==='burst' || (measure==='cold-start-ms' && store!=='small')) continue
    const name=measure==='luma-added-ms'?'greeting':'none'
    await series(measure,name,'engine',store)
    if(measure==='luma-added-ms') for(const route of ['direct-chat','agent-route'])
      await series(measure,name,'today',store,route)
    else await series(measure,name,'today',store)
  }
  const loads={}, bursts={}
  if(measures.includes('load')) for(const store of stores)
    loads[store]=(await run({side:'engine',job:'load',store,attempts:attempts.load},4*attempts.load)).value
  if(measures.includes('burst')) for(const store of stores)
    bursts[store]=(await run({side:'engine',job:'burst',store},BURST.rounds)).value

  for(const figure of paired(figures)){
    const found=problems(figure,'SERIES')
    if(found.length) throw new Error('SERIES: '+found.map(p=>p.at+' '+p.problem).join(', '))
  }
  const smoke=mode==='smoke'
  // load stands beside ownerUnderLoad: the record of Contract Z has no field for it, nor for the large store
  const {small,large}=loads
  return {version:1,kind:'timed',smoke,run:{date,passes:smoke?0:1,loadBefore,loadAfter:loadavg()},figures,
    ownerUnderLoad:small?.times??null,load:small?.load??null,
    burst:bursts.small??null,
    largeStore:large || bursts.large
      ?{ownerUnderLoad:large?.times??null,load:large?.load??null,burst:bursts.large??null}:null}
}

// ---- the two entries of this file

if(process.argv[2]===role && process.send){
  // a parent that leaves takes its child with it, and a coordinator below closes itself the same way
  process.on('disconnect',()=>process.exit(0))
  process.once('message',async({job,side,...given})=>{
    const answer=message=>process.send(message,()=>process.exit(message.error?1:0))
    try{
      if(job==='hang') return setInterval(()=>{},1000)
      const jobs=side==='today'?todayJobs:engineJobs
      answer({value:await jobs[job](given)})
    }catch(error){ answer({error:String(error?.stack??error)}) }
  })
}else if(process.argv[1] && resolve(process.argv[1])===self){
  const [mode,file,...more]=process.argv.slice(2)
  if(!Object.hasOwn(ATTEMPTS,mode??'') || !file || more.length){
    console.error('node tests/simulator/timed.js smoke|record <file>')
    process.exit(2)
  }
  const result=await timed({mode})
  if(mode==='record') asRecord(result)
  mkdirSync(dirname(resolve(file)),{recursive:true})
  writeFileSync(file,JSON.stringify(result,null,1)+'\n')
  for(const {measure,side,case:name,conditions,samples} of result.figures)
    console.log(measure,name,side,conditions.store,JSON.stringify(rank(samples)))
  console.log('owner under load',JSON.stringify(result.ownerUnderLoad))
  console.log('the load',JSON.stringify(result.load))
  console.log('the burst',JSON.stringify(result.burst))
  console.log('on the large store',JSON.stringify(result.largeStore))
  if(result.smoke) console.log('This is a smoke run. It is not the record.')
}
