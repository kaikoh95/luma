// The simulator's world (Contract V): the engine over every part and port that has its file, and a stand-in of
// Contract D for each that has none yet. open() names the stand-ins, so the list gets shorter with each merge.
// restart() is a new engine over the same store, and copy() a new world over a copy of it. All of it is synthetic.
import {existsSync} from 'node:fs'
import {doubles} from './doubles.js'
import {createStore} from './store.js'
import * as contractWords from '../../hub/engine-contract.js'
import * as identity from '../../hub/engine-identity.js'
import * as operationsModule from '../../hub/engine-operations.js'
import * as registryModule from '../../hub/action-registry.js'
import {openJournal} from '../../hub/engine-journal.js'
import {createExecutor} from '../../hub/engine-executor.js'

const {contractVersion,limits,moves,entries:entryPoints,refusal}=contractWords

// The parts of Contract D that a file brings, with what it must export. journal, registry and operations are merged
// and imported above.
const PARTS={
  access:['hub/connections.js','createAccess'],isolation:['hub/engine-isolation.js','createIsolation'],
  limits:['hub/engine-limits.js','createLimits'],activity:['hub/engine-activity.js','createActivity'],
  gate:['hub/engine-gate.js','createGate'],cards:['hub/engine-cards.js','createCards'],
  handoffs:['hub/engine-handoffs.js','createHandoffs'],context:['hub/engine-context.js','createContext'],
  routes:['hub/engine-routes.js','createRoutes'],turns:['hub/engine-turns.js','createTurns'],
  machine:['hub/engine-machine.js','createMachine'],bridge:['hub/engine-bridge.js','createBridge'],
  scheduler:['hub/engine-workflow.js','linearScheduler'],control:['hub/engine-control.js','createControl'],
  reconcile:['hub/engine-reconcile.js','createReconcile'],engine:['hub/engine.js','createEngine'],
  contract:['hub/connector.js','createContract','createStamp','createToolCall'],
  channel:['hub/connector-channel.js','serve','connect','pair'],launcher:['hub/luma-mcp.js','run'],
  codec:['hub/connector-mcp.js','createCodec']
}
// The ports of Contract P that a file brings: the files that may export the function, the first being its own.
const PORTS={
  clock:['clock'],random:['clock'],link:['machines'],catalogue:['machines'],models:['models'],products:['products'],
  web:['web'],presence:['web','stubs'],authority:['web','stubs']
}
const MADE_BY={link:'machines',catalogue:'machines'}
// The link messages that are no probe.
const NO_PROBE=new Set(['do','launch','poll','answer','stop','acknowledge'])
const HOW={'drop-request':'before','drop-reply':'after-flush'}

const root=new URL('../../',import.meta.url)

// modules stands in the place of a file, for this piece's own tests: a module, or null for a file that is not there.
async function load(modules){
  const read=async file=>{
    if(Object.hasOwn(modules,file)) return modules[file]
    const url=new URL(file,root)
    return existsSync(url)?import(url.href):null
  }
  const open=[], parts={}, ports={}
  for(const [key,[file,...names]] of Object.entries(PARTS)){
    const module=await read(file)
    if(!module){ open.push(key); continue }
    const missing=names.find(name=>typeof module[name]!=='function')
    if(missing) throw new Error(file+' has no '+missing)
    parts[key]=module
  }
  for(const [port,[own,...others]] of Object.entries(PORTS)){
    const name=MADE_BY[port]??port
    let found=null
    for(const file of [own,...others]){
      found=(await read('tests/simulator/'+file+'.js'))?.[name]??null
      if(found) break
    }
    if(found) ports[port]=found
    else if(await read('tests/simulator/'+own+'.js')) throw new Error('tests/simulator/'+own+'.js has no '+name)
    else open.push(port)
  }
  // What plays a fault schedule. It is no port, so open() does not name it.
  const evidence=await read('tests/simulator/evidence.js')
  if(evidence && typeof evidence.player!=='function') throw new Error('tests/simulator/evidence.js has no player')
  const today=await read('hub/action-rows-today.js')
  const tools=await read('hub/connector-tools.js')
  return {open,parts,ports,player:evidence?.player,rows:[...registryModule.toolRows,...today?.todayRows??[]],tools}
}

const never=()=>new Promise(()=>{})
// What a port of an engine that was shut answers, where the call expects something to wait for.
const DEAD={'clock.sleep':never,'clock.every':()=>()=>{},'link.send':never,'web.fetch':never,
  'catalogue.refresh':never,'models.call':()=>({[Symbol.asyncIterator]:()=>({next:never})})}

// An object seen through wrap, function by function. The proxy stands over an empty object and not over the port:
// a port may be frozen, and a proxy may not answer anything else for a frozen property of its own target.
const view=(object,wrap)=>new Proxy({},{get(empty,key){
  const value=object[key]
  return typeof value==='function'?wrap(value,key):value
}})

// A port as one engine sees it. Once the engine's door is shut it answers nothing and counts nothing, and so does a
// call that was still on its way.
function guard(name,port,door,count){
  const held=value=>{
    if(typeof value?.then==='function')
      return value.then(done=>door.shut?never():done,error=>door.shut?never():Promise.reject(error))
    if(typeof value?.[Symbol.asyncIterator]!=='function') return value
    return {[Symbol.asyncIterator](){
      const from=value[Symbol.asyncIterator]()
      return {next:()=>door.shut?never():held(from.next()),return:async given=>await from.return?.(given)??{done:true}}
    }}
  }
  return view(port,(fn,key)=>(...args)=>{
    if(door.shut) return DEAD[name+'.'+key]?.()
    count(name+'.'+key,args)
    return held(fn.apply(port,args))
  })
}

export async function createWorld({fixture,faults=fixture.faults,epoch=fixture.epoch,connections=true,store,clock,
  effects={},presence=null,may=null,modules={}}){
  return build({fixture,faults,epoch,connections,store,clock,effects,presence,may,modules},await load(modules),null)
}

// Contract C: answer is held like a start, until the run it lets go on is final or waits again, or the usual wait has
// passed on the clock port. A script that presses passes the reply through here, which moves the clock until it is there.
export async function answered(clock,reply){
  let there=false
  const done=()=>{ there=true }
  reply.then(done,done)
  for(let moved=0;clock.advance && moved<=60000;moved+=100){
    await new Promise(resolve=>setImmediate(resolve))
    if(there) return reply
    await clock.advance(100)
  }
  if(clock.advance) throw new Error('no reply in 60 s of the clock')
  return reply
}

// kit is what a world shares with its copies, so that no ID is made twice.
async function build(options,loaded,kit){
  const {fixture,faults,epoch,connections}=options
  const {ports:makers,parts:made}=loaded
  // The store plays its own rows, one at a time, and only the world that seeds its own store can arm one. A player
  // that was handed in names no rows, so they are the fixture's then. A copy plays none again.
  const rows=Array.isArray(faults)?faults:fixture.faults
  const stored=kit?[]:rows.filter(row=>row.hop==='hub-store')
  if(stored.length>1) throw new Error('a schedule may hold one hub-store row: the store keeps one fault')
  if(stored.length && options.store) throw new Error('a hub-store row is not played on a store that was handed in')

  if(!kit){
    const stand=doubles({lib:{contract:contractWords,identity,operations:operationsModule,registry:registryModule}})
    for(let at=1;at<epoch;at++) stand.ports.authority.raise()
    // One player for the machines and the models, or the one that was handed in as faults.
    const schedule=Array.isArray(faults)?loaded.player?.(faults)??faults:faults
    kit={stand,random:makers.random?.(1)??stand.ports.random,schedule}
  }
  const {stand,random,schedule}=kit
  const clock=options.clock??makers.clock?.({at:fixture.at})??stand.ports.clock.skew(fixture.at-stand.ports.clock.now())
  const newId=prefix=>identity.newId(prefix,random)
  const secret=Buffer.from(fixture.secret,'utf8')
  const store=options.store??createStore({clock})
  let toolCall, stamp   // the stable ones, which a provider inside a run calls too

  const bridgeCall=async(channel,{tool,input})=>{
    const stamped=stamp(channel)
    return stamped.ok?toolCall({channel,requester:stamped.requester,tool,input,signal:new AbortController().signal})
      :refusal(stamped.code)
  }
  const script={provider:fixture.provider,effects:fixture.effects}
  // What a machine asks before each input: the newest engine, where it can be asked.
  const may=operation=>options.may?options.may(operation)
    :current.engine.may?.(operation)??{ok:false,state:'blocked',code:'not_found'}
  const machines=makers.link?makers.link(
    fixture.machines.map(machine=>({...machine,script:{...machine.script,...script}})),
    {clock,schedule,executor:createExecutor,limits,epoch,bridgeCall,may,effects:options.effects}):null
  const models=makers.models?.(fixture.model,{clock,schedule})??stand.ports.models
  const products=makers.products?.({clock,flushes:false})??stand.ports.products
  const web=makers.web?.(fixture.pages,{clock})??stand.ports.web
  const presence=options.presence??makers.presence?.()??stand.ports.presence
  const authority=makers.authority?.({epoch,revocations:[]})??stand.ports.authority
  const link=machines?.link??stand.ports.link
  const catalogue=machines?.catalogue??stand.ports.catalogue

  await seed(store,clock,fixture,connections,epoch)
  const since={...store.counts(),length:store.bytes().length}
  for(const row of stored) store.fault({at:row.nth,holds:row.holds,when:HOW[row.what]})

  const counted={modelCalls:0,reads:0,probes:0}
  const count=(name,args)=>{
    if(name==='models.call') counted.modelCalls++
    if(name==='products.read') counted.reads++
    if(name==='catalogue.refresh' || (name==='link.send' && !NO_PROBE.has(args[1].op))) counted.probes++
  }

  // One engine and all that is its own: its door to the store, its ports and its parts.
  function start(){
    const door={shut:false}
    const shut=()=>{ if(door.shut) throw new Error('writer_held') }
    const ownStore={
      open(){ shut(); return store.open() },
      async append(append){ shut(); return store.append(append) },
      close(){ shut(); store.close() },
      copy:()=>store.copy()
    }
    const see=(name,port)=>guard(name,port,door,count)
    const ports={store:ownStore,clock:see('clock',clock),random,newId,secret,machineId:fixture.coordinator,
      link:see('link',link),models:see('models',models),products:see('products',products),web:see('web',web),
      catalogue:see('catalogue',catalogue),presence:see('presence',presence),authority:see('authority',authority)}
    const {clock:time}=ports
    // What context takes from products is a read, but for a Universe row, which holds the standing guidance.
    const forContext=view(ports.products,(fn,key)=>key!=='item'?fn:(held,wanted)=>{
      const row=fn(held,wanted)
      if(!door.shut && row && row.kind!=='universe') counted.reads++
      return row
    })

    const parts={}
    const part=(key,make)=>{
      parts[key]=made[key]?make(made[key]):{...stand.parts[key]}
    }
    parts.journal=openJournal({store:ownStore,clock:time,moves,versions:[contractVersion,contractVersion-1]})
    const registry=parts.registry=registryModule.createRegistry(loaded.rows)
    part('bridge',m=>m.createBridge({random,clock:time}))
    part('access',m=>m.createAccess({clock:time,random,registry,authority:ports.authority,bridge:parts.bridge,machineId:ports.machineId}))
    const {access}=parts
    part('isolation',m=>m.createIsolation({access}))
    const {isolation}=parts
    parts.operations=operationsModule.createOperations({clock:time,secret,limits})
    const {operations}=parts
    part('limits',m=>m.createLimits({clock:time,limits,newId}))
    part('activity',m=>m.createActivity({clock:time,secret}))
    part('cards',m=>m.createCards({registry,limits}))
    const {cards,activity}=parts
    part('routes',m=>m.createRoutes({clock:time}))
    const {routes}=parts
    part('context',m=>m.createContext({isolation,access,registry,products:forContext,clock:time}))
    part('handoffs',m=>m.createHandoffs({clock:time,access,operations,cards,presence:ports.presence,newId,limits}))
    const {handoffs}=parts
    part('gate',m=>m.createGate({access,isolation,registry,operations,limits:parts.limits,activity,cards,routes,
      catalogue:ports.catalogue,products:ports.products,authority:ports.authority,clock:time,
      machineId:ports.machineId}))
    part('turns',m=>m.createTurns({context:parts.context,routes,limits:parts.limits,models:ports.models,
      catalogue:ports.catalogue,registry,newId,clock:time}))
    part('machine',m=>m.createMachine({access,isolation,products:ports.products,handoffs,cards,routes,
      bridge:parts.bridge,link:ports.link,catalogue:ports.catalogue,clock:time,newId,limits}))
    part('scheduler',m=>m.linearScheduler())
    part('control',m=>m.createControl({clock:time,operations,handoffs,limits}))
    part('reconcile',m=>m.createReconcile({link:ports.link,models:ports.models,products:ports.products,clock:time,newId}))
    part('engine',m=>m.createEngine({ports,parts}))
    const {engine}=parts
    part('contract',m=>m.createContract({engine,parts,ports}))
    parts.stamp=made.contract?made.contract.createStamp({parts}):stand.parts.stamp
    parts.toolCall=made.contract?made.contract.createToolCall({contract:parts.contract,parts}):stand.parts.toolCall
    part('channel',m=>({...m}))
    part('launcher',m=>({...m}))
    part('codec',m=>m.createCodec({tools:loaded.tools.tools,instructions:loaded.tools.instructions,
      call:(tool,input,signal)=>parts.toolCall({channel:null,requester:null,tool,input,signal}),
      list:async()=>loaded.tools.tools.map(tool=>tool.name)}))

    let lose
    const gone=new Promise((resolve,reject)=>{ lose=reject })
    gone.catch(()=>{})
    return {door,parts,engine,gone,lose}
  }
  let current=start()

  // One object each for the life of the world. A call that is open at a restart is lost.
  const through=async call=>{
    const at=current
    return Promise.race([at.gone,call(at.parts)])
  }
  const contract=Object.freeze(Object.fromEntries(entryPoints.map(name=>[name,
    request=>through(parts=>parts.contract[name](request))])))
  stamp=channel=>current.parts.stamp(channel)
  toolCall=call=>through(parts=>parts.toolCall(call))

  async function restart({crash=true}={}){
    current.door.shut=true
    current.lose(new Error('restarted'))
    if(crash) store.crash()
    else store.close()
    current=start()
    const {engine}=current
    await engine.recover()
    return engine
  }

  async function copy(as){
    if(!['restore','upgrade','backup'].includes(as)) throw new Error('a copy is a restore, upgrade or backup')
    const reached=authority.epoch()
    const next=await build({...options,store:store.copy(),clock,epoch:reached},loaded,kit)
    await leftBehind(next.parts,as,headOf(fixture,reached))
    await next.engine.recover()
    return next
  }

  // From the counters of the ports, and from what the store was given since the world was seeded.
  function report(){
    const lines=text=>text.toString().split('\n').filter(Boolean).map(line=>JSON.parse(line))
    const all=store.bytes()
    const revisions=new Map(), targets=new Map(), writes=new Map()
    for(const {changes} of lines(all.subarray(0,since.length)))
      for(const {table,id,value} of changes) if(table==='notes') revisions.set(id,value?.revision)
    let saved=0, wrongTargets=0, cards=0, runBytes=0
    for(const {entries,changes} of lines(all.subarray(since.length))){
      for(const entry of entries){
        if(entry.type==='operation.reserved') targets.set(entry.operation,entry.target)
        if(entry.type==='handoff.raised') cards++
        if(entry.run!==null) runBytes+=Buffer.byteLength(identity.canonical(entry))
      }
      for(const {table,id,value} of changes){
        if(table!=='notes' || !value?.operation || revisions.get(id)===value.revision) continue
        revisions.set(id,value.revision)
        saved++
        writes.set(value.operation,(writes.get(value.operation)??0)+1)
        const target=targets.get(value.operation)
        if(target?.kind==='note' && target.id!=='new' && target.id!==id) wrongTargets++
      }
    }
    const executed=machines?.counts()
    const again=count=>Math.max(0,count-1)
    const duplicates=[...writes.values()].reduce((sum,count)=>sum+again(count),0)
      +Object.values(executed?.byOperation??{}).reduce((sum,done)=>sum+(typeof done==='number'?again(done)
        :again(done.effects??0)+again(done.launches??0)),0)
    const now=store.counts()
    return {...counted,effects:saved+(executed?.effects??0),duplicates,wrongTargets,launches:executed?.launches??0,cards,
      writes:{appends:now.appends-since.appends,flushes:now.flushes-since.flushes,bytes:now.bytes-since.bytes},runBytes}
  }

  async function close(){
    current.engine.close()
    await current.parts.journal.close()
  }

  return {
    get engine(){ return current.engine },
    get parts(){ return current.parts },
    contract,stamp,toolCall,clock,store,machines,models,web,authority,presence,restart,copy,close,report,
    open:()=>[...loaded.open]
  }
}

// The world is the simulated restore and upgrade, so it writes what they leave behind (Contract V): the Connections
// setting is off after both, and each connection that had not ended is held by the backup. A backup is as taken.
async function leftBehind({journal,access},as,head){
  if(as==='backup') return
  await journal.transact(view=>{
    const restored=as==='restore'?view.connections().filter(record=>record.base!=='ended'):[]
    const answers=[
      access.set(view,{name:'connections',value:false,confirmed:null}),
      ...restored.map(({id})=>access.change(view,
        {op:'restore',id,record:null,by:'backup',reason:null,confirmed:null}))
    ]
    const refused=answers.find(answer=>!answer.ok)
    if(refused) throw new Error('a '+as+' was refused: '+refused.code)
    return {entries:answers.flatMap(answer=>answer.entries).map(entry=>({...head,...entry}))}
  },{flush:true,lane:'owner'})
}

// The head of an entry that the world writes itself, as the coordinator.
function headOf(fixture,epoch){
  const account=fixture.accounts[0].id
  return {epoch,workspace:fixture.workspaces[0].id,account,
    requester:{kind:'coordinator',id:fixture.coordinator,account,machine:fixture.coordinator,grant:'none',origin:'none'},
    run:null,step:null,operation:null}
}

// The fixture's rows, its connections and the Connections setting, written through the journal into an empty store.
async function seed(store,clock,fixture,connections,epoch){
  const held=store.open()
  store.close()
  if(held.entries.length || Object.values(held.tables).some(table=>table.size)) return
  const head=headOf(fixture,epoch)
  const entries=fixture.connections.map(record=>({...head,type:'connection',record}))
  if(connections) entries.push({...head,type:'setting',name:'connections',value:true})
  const changes=Object.entries(fixture.rows).flatMap(([table,rows])=>rows.map(value=>({table,id:value.id,value})))
  const journal=openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  await journal.transact(()=>({entries,changes}),{flush:true,lane:'owner'})
  await journal.close()
}
