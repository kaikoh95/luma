// The three surfaces of Contract V: the app, the portal and an agent with no screen. Each has the same functions, so
// that one case script drives all of them. They take the contract, stamp, toolCall, a clock and the fault rows, and
// no world. A lost message or reply resolves as {lost:true}, and the kept message stays for resend().
import {randomUUID} from 'node:crypto'
import {PassThrough} from 'node:stream'
import {refusal} from '../../hub/engine-contract.js'
import {registry} from '../../hub/action-registry.js'
import * as shippedTools from '../../hub/connector-tools.js'
import {fixture} from './fixture.js'

const LOST=Object.freeze({lost:true})
// The hops of Contract P that a surface plays.
const HOPS={owner:['surface-hub'],agent:['client-launcher','launcher-hub']}
const READS=['describe','inspect']
const MCP='2025-11-25'

// One schedule is shared by every surface that was given it, so nth counts over all of them.
const ledgers=new WeakMap()
const ledger=faults=>{
  if(!ledgers.has(faults)) ledgers.set(faults,{counts:new Map(),fired:new Set()})
  return ledgers.get(faults)
}
const playedHere=row=>Object.values(HOPS).flat().includes(row.hop)

// faults is the rows themselves, or a player that every hop of a world shares: {play(hop,message) -> row|null, used()}.
const isPlayer=faults=>typeof faults.play==='function'

// The rows that never fired: of these hops, or all that a shared player knows.
export const used=faults=>isPlayer(faults)?faults.used()
  :faults.filter(row=>playedHere(row) && !ledger(faults).fired.has(row))

// The rows that fire for one message at one hop. A player counts by itself.
function rowsFor(side,faults,hop,entry){
  if(isPlayer(faults)) return [faults.play(hop,entry)].filter(Boolean)
  const {counts,fired}=ledger(faults), name=hop+' '+entry
  const nth=(counts.get(name)??0)+1
  counts.set(name,nth)
  const rows=faults.filter(row=>row.hop===hop && row.message===entry && row.nth===nth && ['all',side].includes(row.for))
  for(const row of rows) fired.add(row)
  return rows
}

// What the schedule and lose() say for one message of one surface, in the order of the hops. A request dropped at one
// hop never reaches the next one, so that hop is not asked and its rows stay for a later send.
function lossesOf(side,faults,asked){
  return function losses(entry){
    const rows=[]
    for(const hop of HOPS[side]){
      rows.push(...rowsFor(side,faults,hop,entry))
      if(rows.some(row=>row.what==='drop-request')) break
    }
    const at=asked.findIndex(one=>one.entry===entry)
    if(at>=0) rows.push({what:'drop-'+asked.splice(at,1)[0].what})
    return rows
  }
}

// The class that Contract W, line 1, names for each door, and the screen of each owner surface.
const DEVICE={app:'desktop',portal:'web',local:'hub',paired:'desktop',hosted:'worker'}

const channelOf=(via,over)=>{
  const [coordinator]=fixture.machines
  return {via,account:fixture.accounts[0],constellation:fixture.constellation,workspace:fixture.workspaces[0].id,
    machine:coordinator.id,deviceClass:DEVICE[via],shares:0,label:null,handle:null,capability:null,peer:null,
    insideRun:false,proof:null,...over}
}

const itemsOf=(result,kind)=>(result.data??[]).filter(item=>item.kind===kind).map(item=>item.value)
const given=fields=>Object.fromEntries(Object.entries(fields).filter(([,value])=>value!==undefined))

// What every surface does with a message: keep it, lose it or deliver it.
function sender({side,clock,faults,deliver}){
  const asked=[], kept=new Map(), losses=lossesOf(side,faults,asked)
  let last=null
  async function play(message){
    const what=new Set()
    for(const row of losses(message.entry)){
      what.add(row.what)
      if(row.what==='delay') await clock.sleep(row.ms)
      else if(!['drop-request','drop-reply','repeat','cut'].includes(row.what)) throw new Error('fault not played: '+row.what)
    }
    if(what.has('drop-request')) return LOST
    try{
      let result=await deliver(message)
      if(what.has('repeat')) result=await deliver(message)
      return what.has('drop-reply') || what.has('cut')?LOST:result
    }catch(error){
      if(error.message==='restarted') return LOST
      throw error
    }
  }
  return {
    send(entry,input){
      const message=Object.freeze({id:input.key??randomUUID(),entry,input})
      // A client keeps what it sends under its ID before it sends it. A read changes nothing and is not kept.
      if(!READS.includes(entry)){ kept.set(message.id,message); last=message }
      return play(message)
    },
    resend(){
      if(!last) throw new Error('nothing was sent')
      return play(last)
    },
    kept:id=>kept.get(id)??null,
    lose(what,entry){ asked.push({what,entry}) }
  }
}

// The functions that the app, the portal and the agent share. What differs stands in `own`.
function surface({post,own}){
  let key=null, operation=null
  const noted=result=>{
    if(result.ids?.operation) operation=result.ids.operation
    return result
  }
  const start=async(action,input,options)=>{
    key=randomUUID()
    return noted(await own.start(action,input,key,options))
  }
  return Object.freeze({
    ask:({text,chat,references,review,localOnly,answerOnly,wait})=>
      start('luma.ask',given({text,chat,references,local_only:localOnly,answer_only:answerOnly}),{review,wait}),
    command:({action,input,review,wait})=>start(action,input,{review,wait}),
    read:own.read,
    lastKey:()=>key,
    waiting:own.waiting,
    choose:own.choose,
    stop:(at={})=>own.stop(at.operation??operation),
    pause:(at={})=>post.send('pause',own.control('pause',at.operation??operation)),
    continue:(at={})=>post.send('continue',own.control('continue',at.operation??operation)),
    resend:async()=>noted(await post.resend()),
    lose:post.lose,
    kept:post.kept,
    ...own.more
  })
}

// The app and the portal: they call the contract over their own channel.
function ownerSurface(channel,{contract,stamp,clock,faults=[]}){
  // The door stamps the channel before it calls.
  const call=(entry,input)=>{
    const who=stamp(channel)
    if(!who.ok) return Promise.resolve(refusal(who.code))
    return contract[entry]({channel,requester:who.requester,input,signal:new AbortController().signal})
  }
  const post=sender({side:'owner',clock,faults,deliver:message=>call(message.entry,message.input)})
  const waiting=async()=>{
    const result=await post.send('describe',{})
    return result.lost?result:itemsOf(result,'card')
  }
  async function press({handoff,decision,choice=null,text=null}){
    const open=await waiting()
    if(open.lost) return open
    let card=open.find(value=>value.handoff===handoff)
    if(!card){
      // A card that was answered is no longer open, and the read of its handoff still shows it.
      const result=await post.send('inspect',{handoff,wait:0})
      if(result.lost) return result
      card=itemsOf(result,'card')[0]
      if(!card) return result
    }
    return post.send('answer',{handoff,digest:card.digest,decision,choice,text,
      shown:card.card.files.map(file=>file.sha)})
  }
  return surface({post,own:{
    start:(action,input,key,{review,wait})=>post.send('start',given({action,input,key,separateFrom:null,wait,
      base:null,deadline:null,minted:false,review:!!review,tell:'client'})),
    read:({operation,key,handoff,cursor,wait,includeText})=>
      post.send('inspect',given({operation,key,handoff,cursor,wait,includeText})),
    waiting,
    choose:({handoff,choice})=>press({handoff,decision:'choose',choice}),
    control:(entry,operation)=>({operation}),
    // What still waits is withdrawn. A run that waits on a provider's prompt has a launch and is stopped.
    async stop(operation){
      let now
      try{ now=await call('inspect',{operation,includeText:false,wait:0}) }catch(error){
        if(error.message==='restarted') return LOST
        throw error
      }
      const entry=now.state==='waiting' && now.waiting?.for!=='provider-prompt'?'withdraw':'stop'
      return post.send(entry,{operation})
    },
    more:{press}
  }})
}

export const app=({channel,...deps})=>ownerSurface(channelOf('app',{proof:'os-prompt',...channel}),deps)
export const portal=({channel,...deps})=>
  ownerSurface(channelOf('portal',{machine:'none',proof:'passport-session',...channel}),deps)

// The agent's side of MCP: JSON-RPC lines into the launcher, which speaks to the hub over the channel. A restart of
// the world ends the session, and the next call opens a new one.
function mcpClient({launcher,channel:messages},{contract,stamp,toolCall,clock,channel,label}){
  let session=null
  function open(){
    const stdin=new PassThrough(), stdout=new PassThrough(), pending=new Map()
    const [near,far]=messages.pair({peerA:null,peerB:null})
    let sent=0
    const write=message=>stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
    const ask=(method,params)=>new Promise((resolve,reject)=>{
      pending.set(++sent,{resolve,reject})
      write({id:sent,method,params})
    })
    const restarted=error=>{
      session=null
      for(const waiting of pending.values()) waiting.reject(error)
      pending.clear()
      stdin.end()
    }
    const hubCall=async call=>{
      try{ return await toolCall(call) }catch(error){
        if(error.message==='restarted') restarted(error)
        throw error
      }
    }
    messages.serve({contract,stamp,toolCall:hubCall},{channel,stream:far,clock})
    const receive=line=>{
      const {id,result,error}=JSON.parse(line)
      const waiting=pending.get(id)
      pending.delete(id)
      if(error) waiting?.reject(new Error(error.message))
      else waiting?.resolve(result)
    }
    // Only a line feed ends a message. U+2028 and U+2029 are legal inside one, and node:readline splits on them too.
    let held=''
    stdout.setEncoding('utf8').on('data',chunk=>{
      const lines=(held+chunk).split('\n')
      held=lines.pop()
      lines.forEach(receive)
    })
    launcher.run({argv:['--as',label],env:{},stdin,stdout,clock,tools:shippedTools,connect:async()=>near,
      readFile:()=>'',readDescriptor:()=>'',unlink(){}})
    const ready=ask('initialize',{protocolVersion:MCP,capabilities:{},clientInfo:{name:'simulator',version:'1'}})
      .then(()=>write({method:'notifications/initialized'}))
    return {ask,ready}
  }
  return async(tool,input)=>{
    const {ask,ready}=session??=open()
    await ready
    return (await ask('tools/call',{name:tool,arguments:input})).structuredContent
  }
}

// A tool is named after its family, or after its one action.
const toolOf=action=>{
  const family=registry.action(action)?.family ?? 'none'
  return family!=='none'?family:action.replaceAll('.','_')
}

export function agent({contract,stamp,toolCall,clock,faults=[],label='agent',door='local',scopes=[],ownerPress=null,
  channel:over},{codec,launcher,channel:messages}={}){
  const channel=channelOf(door,{label:door==='local'?label:null,handle:door==='hosted'?label:null,
    ...(door==='hosted'?{machine:'none'}:{}),...over})
  const missing=Object.entries({codec,launcher,channel:messages}).filter(([,file])=>!file).map(([name])=>name)
  const mcp=missing.length?null:mcpClient({launcher,channel:messages},{contract,stamp,toolCall,clock,channel,label})
  const direct=(tool,input)=>{
    const who=stamp(channel)
    if(!who.ok) return Promise.resolve(refusal(who.code))
    return toolCall({channel,requester:who.requester,tool,input,signal:new AbortController().signal})
  }
  const post=sender({side:'agent',clock,faults,
    deliver:({input:{tool,input}})=>(mcp??direct)(tool,input)})
  // A fault row names the entry that the tool maps to, and the key stands where the sender looks for it.
  const call=(entry,tool,input)=>post.send(entry,{tool,input,...(input.key?{key:input.key}:{})})

  return surface({
    post:{...post,send:(entry,{operation})=>call(entry,'luma_'+entry,{operation})},
    own:{
      // A connection's draft always has its card, so no review can be asked for.
      start:(action,input,key,{review,wait})=>review?Promise.resolve(refusal('invalid_input'))
        :call('start',toolOf(action),given({...input,key,wait})),
      read:({operation,key,handoff,cursor,wait,includeText})=>handoff?Promise.resolve(refusal('invalid_input'))
        :call('inspect','luma_check',given({operation,key,cursor,wait,include_text:includeText})),
      // A connection is shown no card.
      waiting:async()=>[],
      choose:({operation,handoff,choice})=>
        call('answer','luma_steer',{operation,question:handoff,choice,key:randomUUID()}),
      control:(entry,operation)=>({operation}),
      stop:operation=>call('stop','luma_stop',{operation}),
      more:{ownerPress,label,door,scopes,open:()=>[...missing]}
    }
  })
}
