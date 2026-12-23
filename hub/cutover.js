// Contract 5.1: the host of the engine beside today's hub, behind one start option, and the one door for a page. Only
// node's own modules are imported here: the files of the engine are loaded inside openEngine, so that a hub without
// the option loads none of them.
import {createHash} from 'node:crypto'
import {chmod,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'

export const classes=Object.freeze(['references','chat','notes','media','diagrams','workflows','knowledge','clipboard',
  'storage','providers','browser'])

export function switches(given={}){
  const known=Object.entries(given).every(([name,value])=>classes.includes(name) && ['today','v1'].includes(value))
  if(!known) throw new Error('invalid_switch')
  return Object.freeze(Object.fromEntries(classes.map(name=>[name,given[name]??'today'])))
}

const reads=['describe','inspect']
const unqueued=['stop','pause','withdraw','answer']
const ofRun=['steer','continue','reconcile']

const refused=(code,status)=>Object.assign(Error(code),{code,status})
const isObject=value=>value!==null && typeof value==='object' && !Array.isArray(value)

// The entries beside the ten. An entry that writes names its way: check() and the receipts stand behind contract and
// submit, notes counts a repeat once in its own rows, and a setting is a choice of the owner that the door appends.
function table(entries,taken,given,added){
  for(const name of Object.keys(given)) if(taken.includes(name) || Object.hasOwn(added,name)) throw new Error('kind_taken')
  const all={...given,...added}
  for(const {read,through} of Object.values(all))
    if(read?through!==null:!['contract','submit','notes','setting'].includes(through)) throw refused('invalid_input',400)
  return Object.freeze(all)
}

export async function openEngine({dir,engine,made,log=()=>{}}){
  if(!engine) return null
  const on=switches(engine.classes)
  if(Object.values(on).every(value=>value==='today')) return null

  const {actor,contractVersion,entries,refusal}=await import('./engine-contract.js')
  const {doorEntries}=await import('./references.js')
  const doors=table({},entries,engine.doors??{},doorEntries({more:engine.more}))
  const {startHost}=await import('./engine-host.js')
  const {createPresence,createPressDoor}=await import('./engine-press.js')
  const {hostSecrets}=await import('./host-secrets.js')
  const {canonical}=await import('./engine-identity.js')

  const {account,workspace,program}=engine
  // Contract Q asks for two distinct IDs. A hub that has no Constellation of its own gets one in the form of an ID,
  // the same after every restart.
  const constellation=engine.constellation??
    createHash('sha256').update(canonical(['luma.constellation.v1',workspace])).digest('hex').slice(0,32)
  const channelOf=(host,surface,peer)=>{
    const app=surface==='app'
    if(!app && (surface!=='portal' || !peer?.id)) throw refused('invalid_input',400)
    return {via:surface,account:{id:account,standing:'owner'},constellation,workspace,
      machine:app?host.machine:'none',deviceClass:app?'hub':'web',shares:0,label:null,handle:app?null:peer.id,
      capability:null,peer:null,insideRun:null,proof:null}
  }

  // A start that fails does not stop today's hub.
  let host=null, press=null, attached=null, fault=null
  try{
    const folder=join(dir,'engine')
    await mkdir(folder,{recursive:true,mode:0o700})
    await chmod(folder,0o700)
    const presence=engine.ports.presence??createPresence()
    host=await startHost({dir:folder,secrets:engine.secrets??hostSecrets({dir:folder}),portal:null,fence:false,
      root:null,program,account,workspace,ports:{...engine.ports,presence}})
    press=createPressDoor({contract:host.contract,stamp:host.stamp,channel:channelOf(host,'app',null),presence,
      input:engine.press??new PassThrough()})
    // For ports that need the host and what today's hub has made.
    attached=await engine.attach?.({host,made})
  }catch(error){
    press?.close()
    await host?.close()
    host=press=null
    fault=error.message
    log(/^[a-z][a-z0-9_]{0,39}$/.test(fault)?fault:error.code??'host_failed')
  }

  // The way of today's clients for each class at v1. With a fault it is made too, with no host.
  const today=Object.freeze(Object.fromEntries(Object.entries(engine.today??{}).filter(([name])=>on[name]==='v1')
    .map(([name,make])=>[name,make({host})])))

  // The way 'setting': the entry writes nothing itself, and its write is pure. What it gives is appended here, and only
  // while the doors of the host stand open.
  async function choose(channel,requester,{write}){
    const head={epoch:host.epoch(),workspace,account,run:null,step:null,operation:null,requester:actor(requester)}
    const done=await host.parts.journal.transact(view=>{
      const open=host.stamp(channel)
      if(!open.ok) return {value:open}
      const found=write(view)
      if(!found.ok) return {value:found}
      const {entries:given=[],changes=[],value}=found
      if(!given.every(entry=>entry.type==='setting') || !changes.every(change=>change.table==='texts'))
        return {value:{ok:false,code:'invalid_input'}}
      return {entries:given.map(entry=>({...entry,...head})),changes,value:{ok:true,value}}
    },{flush:true,lane:'owner'})
    if(!done.ok) throw refused(done.code,done.code==='invalid_input'?400:done.code==='coordinator_offline'?503:409)
    return done.value
  }

  // Ends every held read at close.
  const stop=new AbortController()

  const parsed=body=>{
    if(!isObject(body) || Object.keys(body).length!==2 || !Object.hasOwn(body,'entry') || !Object.hasOwn(body,'input') ||
      !(entries.includes(body.entry) || Object.hasOwn(doors,body.entry))) throw refused('invalid_input',400)
    return body
  }

  const door=Object.freeze({
    async handle({surface,peer=null,body,signal}){
      const {entry,input}=parsed(body)
      if(!host) return {result:refusal('coordinator_offline')}
      const channel=channelOf(host,surface,peer)
      const own=!entries.includes(entry)
      const who=host.stamp(channel)
      if(!who.ok){
        if(own) throw refused(who.code,who.code==='coordinator_offline'?503:403)
        return {result:refusal(who.code)}
      }
      const {requester}=who
      const ends=signal?AbortSignal.any([signal,stop.signal]):stop.signal
      if(!own) return {result:await host.contract[entry]({channel,requester,input,signal:ends})}
      const ran=await doors[entry].run({view:host.view,host,products:engine.ports.products,channel,requester,input,
        signal:ends})
      return {value:doors[entry].through==='setting'?await choose(channel,requester,ran):ran}
    },
    // They decide the relay's handling and nothing about rights. hub/cloud.js puts its self+':' before a lane.
    traits(body){
      const {entry,input}=body??{}
      if(Object.hasOwn(doors,entry)){
        const {read,lane,long}=doors[entry]
        // hub/cloud.js may ask before handle has looked at the body: an entry's lane never reads a missing input.
        return {read,lane:read || !isObject(input)?null:lane(input)??null,long}
      }
      if(!entries.includes(entry)) return {read:false,lane:null,long:false}
      const read=reads.includes(entry)
      const asked=entry==='start' && input?.action==='luma.ask'
      const chat=asked?input.input?.chat:undefined
      const lane=read || unqueued.includes(entry)?null
        :ofRun.includes(entry)?'run:'+input?.operation
        :chat?'chat:'+chat:'engine'
      return {read,lane,long:asked}
    },
    info:()=>({contract:contractVersion,classes:on})
  })

  let closing=null
  return {
    fault,host,door,constellation,today,
    card:async handoff=>press?press.card(handoff):null,
    close(){
      closing??=(async()=>{
        press?.close()
        stop.abort()
        try{ await attached?.close() }
        finally{ await host?.close() }
      })()
      return closing
    }
  }
}
