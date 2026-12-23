// What the races share: a case on the real world, a client that goes on to the end of it, a fault at one named point,
// and a store that stops the engine at one append. Every effect and launch is counted where it happens.
import {createWorld,answered} from './world.js'
import {createStore} from './store.js'
import {clock as simulatedClock} from './clock.js'
import * as surfaces from './surfaces.js'
import {forEngine} from './fixture-scripts.js'

const FINAL=['done','reported','blocked','denied','unavailable','stopped','failed','unknown']
const DECISION={press:'approve','save-discard':'save',answer:'answer',choose:'choose'}
export const tick=()=>new Promise(setImmediate)

// The kinds of run that the faults are tried on. review makes the owner's draft wait for its Save.
export const RUNS={
  command:{name:'draft-edit',requester:'app',review:true},
  // a command that another machine performs: the only kind that sends 'do'
  'device command':{name:'machine-run',requester:'app',request:{action:'devices.run.volume',
    input:{machine:'a11ce000-0000-4000-8000-000000000002',action:'volume',level:20}}},
  'connected command':{name:'draft-edit',requester:'agent'},
  turn:{name:'greeting',requester:'app'},
  'machine run':{name:'machine-run',requester:'app'},
  'connected machine run':{name:'machine-run',requester:'agent'},
  workflow:{name:'machine-run-workflow',requester:'app'}
}

// A player that writes down each point of a schedule and, with a point, drops what comes back there once.
export function pointPlayer(wanted=null,what='drop-reply'){
  const counts=new Map(), seen=[]
  let fired=false
  return {
    seen,
    fired:()=>fired,
    play(hop,message){
      const key=hop+' '+message, nth=(counts.get(key)??0)+1
      counts.set(key,nth)
      seen.push({hop,message,nth})
      if(!wanted || hop!==wanted.hop || message!==wanted.message || nth!==wanted.nth) return null
      fired=true
      return {hop,message,nth,what,ms:0,for:'all',holds:null}
    },
    used:()=>[]
  }
}

// A store that counts its appends once armed, and calls a hook at each: before it is written or after.
export function hookedStore(clock){
  const real=createStore({clock})
  let hook=null, count=0
  const wrapped=Object.create(null)
  for(const key of Object.keys(real)) wrapped[key]=real[key]
  wrapped.append=async batch=>{
    if(!hook) return real.append(batch)
    return hook(++count,batch,()=>real.append(batch))
  }
  return {store:wrapped,arm:next=>{ hook=next; count=0 },count:()=>count}
}

export async function scene(kind,{faults,store,clock}={}){
  const {name,requester,review,request}=RUNS[kind]
  const fixture=forEngine(name,requester)
  const world=await createWorld({fixture,faults:faults??fixture.faults,store,clock})
  const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock,
    faults:faults??[]}
  const owner=surfaces.app(deps)
  const client=requester==='agent'
    ?surfaces.agent({...deps,label:'atlas',ownerPress:owner,channel:{deviceClass:'hub'}},
      {codec:world.parts.codec&&(await import('../../hub/connector-mcp.js')),
        launcher:await import('../../hub/luma-mcp.js'),channel:await import('../../hub/connector-channel.js')})
    :owner
  const {action,input}=request??fixture.request
  const begin=()=>name==='greeting'?client.ask({text:input.text,wait:0})
    :client.command({action,input,review,wait:0})
  return {fixture,world,client,owner,begin,requester}
}

// The hub asks on the clock port for its answer, so a call that may wait is carried there.
const carried=(world,reply)=>typeof reply?.then==='function'?answered(world.clock,reply):reply

// Goes on as a person and a client would: a lost reply is asked for again under the same ID, an open card is
// pressed, and the operation is read until nothing goes on by itself.
export async function finish({world,client,owner},first){
  let shown=await carried(world,first)
  for(let turn=0;turn<500;turn++){
    if(shown.lost){ shown=await carried(world,client.resend()); continue }
    if(shown.state==='waiting'){
      const cards=await owner.waiting()
      if(cards.lost) continue
      if(cards.length){
        const [card]=cards
        const pressed=await carried(world,owner.press({handoff:card.handoff,decision:DECISION[card.card.control],
          text:card.card.control==='answer'?'Yes.':null}))
        // a lost press reply is read again below, as a surface does
        if(!pressed.lost && pressed.problem==='card_changed') continue
      }
    }else if(FINAL.includes(shown.state) && !(shown.state==='blocked' && !shown.problem)){
      // A connection's draft is done when it is staged, and its card still waits for the owner's Save.
      const open=await owner.waiting()
      if(open.lost) continue
      const save=open.find(card=>card.card.control==='save-discard')
      if(!save) return shown
      await carried(world,owner.press({handoff:save.handoff,decision:'save'}))
    }
    await tick()
    await world.clock.advance(2000)
    const read=await carried(world,client.read({operation:shown.ids.operation,wait:0}))
    if(!read.lost) shown=read
  }
  return shown
}

// What was done, counted where it happens: a changed note row, and the machines' own effects and launches.
export function done(world){
  const {effects,launches,duplicates,wrongTargets,modelCalls}=world.report()
  return {effects,launches,duplicates,wrongTargets,modelCalls}
}

// The launch of one run, on the machine that the row names, and what each machine of the fixture knows of it.
export async function knownBy(world,operation){
  const found={}
  for(const {id} of world.machines.list())
    found[id]=(await world.machines.machine(id).executor.receive({id:'msg_probe',op:'lookup',body:{operation}})).found
  return found
}

export const newClock=at=>simulatedClock({at})
