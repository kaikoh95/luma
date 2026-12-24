// Today's side of the provider machine run (Contract Z): today's started coordinator, booted by Contract G, with
// the paired host of today-pins for each machine the case names. The owner starts the run from the app or a linked
// portal page, answers what today asks, and the outcome says what happened. No real provider, program or network.
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mock} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {cloudExchange} from '../../hub/cloud.js'
import {changeWorkflow} from '../../hub/agent-goals.js'
import {limits} from '../../hub/engine-contract.js'
import {bootCoordinator} from '../baseline/coordinator.js'
import {createTodayHost} from './today-host.js'
import {fixture} from './fixture.js'
import {executorSha,fixtureSha,forToday,scriptSha} from './fixture-scripts.js'

// The one provider the paired host advertises.
const provider='worker:claude'
// Rounds of 10 ms without any change after which the run is taken to be standing still.
const still=60
// One step of the scripted clock, inside the 35 s for which a machine's poll holds its place.
const beat=30000

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const bytesOf=value=>Buffer.byteLength(typeof value==='string'?value:JSON.stringify(value))

// today-host.js keeps the hub it was paired with. A restart makes a new one, so the host is given this in its place.
const facade=coordinator=>({app:{hub:{
  createInvite:(...args)=>coordinator.app.hub.createInvite(...args),
  pair:(...args)=>coordinator.app.hub.pair(...args),
  authenticate:(...args)=>coordinator.app.hub.authenticate(...args),
  state:(...args)=>coordinator.app.hub.state(...args),
  resolve:(...args)=>coordinator.app.hub.resolve(...args),
  get agent(){return coordinator.app.hub.agent}
}}})

// The relay of a linked portal page, in memory, in the manner of tests/today-lost-replies.test.js.
function portalRelay(){
  const key=randomBytes(32).toString('base64url'),deliveries=new Map()
  let coordinator
  const relay=async message=>{
    if(message.op==='register') return {key,expires:Date.now()+86400000}
    if(message.op==='send'){
      const id=randomUUID()
      await coordinator.app.cloud.process({id,pinHash:createHash('sha256').update(message.pin).digest('hex'),box:message.box},key)
      return deliveries.get(id)
    }
    if(message.op==='result') deliveries.set(message.id,{box:message.box})
    return message.op==='receive'?{tasks:[]}:{ok:true}
  }
  // Who the owner is on this surface: the id of the page's device and what keeps it online.
  async function page(booted){
    coordinator=booted
    const link=new URL(await booted.invite(randomBytes(32).toString('base64url'))).searchParams
    const {token,deviceId}=await cloudExchange({pin:link.get('pin')},'pair',Buffer.from(JSON.stringify({
      code:link.get('code'),name:'Made-up page',platform:'web',capabilities:['note','timer']})),relay)
    return {self:deviceId,heard:()=>booted.app.hub.authenticate(token,true,link.get('pin'))}
  }
  return {relay,page}
}

// The machines of the case: one, or one for each machine step of the workflow. Each replays its own launches and
// goes into list as soon as it is paired, so that the caller closes it also where a later one fails.
async function machines(coordinator,runs,clock,seen,list){
  for(const [index,script] of runs.entries()){
    const host=createTodayHost({script,clock})
    const link=await host.pair(facade(coordinator))
    const {agent}=link.hostHub
    const {worker,taskRunner}=agent
    // Only lengths of what Luma sends are kept.
    agent.worker=async(id,prompt,...rest)=>{
      seen.planned(prompt)
      const at=performance.now()
      try{return await worker(id,prompt,...rest)}
      finally{seen.planning+=performance.now()-at}
    }
    agent.taskRunner=async(id,prompt,...rest)=>{
      seen.launched(index,prompt)
      const result=await taskRunner(id,prompt,...rest)
      seen.log.push({what:'report',host:index})
      return result
    }
    list.push({host,link})
    await link.poll()
  }
}

// today's drawing with the paired machines in the place of the fixture's two
function saveWorkflow(hub,self,drawing,list){
  const graph=structuredClone(drawing.graph)
  let at=0
  for(const node of graph.nodes) if(node.kind==='machine'){
    node.machineId=list[at++].link.id
    node.choice={id:provider}
  }
  return changeWorkflow(hub,self,{name:drawing.name,prompt:'',graph}).workflows[0]
}

// sending() is called as the caller's first message leaves, after the set-up.
async function start(coordinator,self,today,list,turn,sending){
  const {hub}=coordinator.app
  const ask={...turn,agent:true,luma:true,modelFirst:true,background:true}
  if(list.length>1){
    const saved=saveWorkflow(hub,self,today.workflow,list)
    sending()
    return hub.sessions.ask(self,{...ask,target:'mac',text:'Run workflow · '+saved.name,
      workflow:{id:saved.id,version:saved.version,input:''}})
  }
  const [{link}]=list
  const view=await hub.agent.handle(self,{op:'chatProviders',target:link.id})
  sending()
  return hub.sessions.ask(self,{...ask,target:link.id,text:today.prompt,
    agentChoice:{id:view.defaultProvider,revision:view.revision}})
}

const dropOf=faults=>{
  const row=faults.find(fault=>fault.hop==='hub-executor')
  if(!row) return null
  if(row.message==='poll') return 'result'
  return row.what==='drop-request'?'packet':'reply'
}
const final=state=>['complete','failed','stopped'].includes(state)

// A SIDE of Contract Z. The last four options are for this piece's own tests: log receives what happened in order,
// provider takes the place of the case's provider script, answer what the owner says to its prompt, and think how
// long the owner takes over a card.
export async function side(value,{requester='app',route='agent-route',clock='scripted',log=[],provider:script,answer,
  think=0}={}){
  const name=value.name
  if(!/^machine-run(-|$)/.test(name)) throw new RangeError('Today\'s machine side has no case '+name+'.')
  if(!['app','portal'].includes(requester)) throw new RangeError('Today\'s side is asked for app and portal only.')
  if(route!=='agent-route') throw new RangeError('A machine run today takes the agent route.')
  const today=forToday(name)
  const prompt=today.provider.flatMap(run=>run.events).find(event=>event.type==='prompt')
  const late=name==='machine-run-prompt-expired'?prompt.expires-fixture.at+1:0
  const says=answer??(name==='machine-run-prompt-denied'?'decline':'allow')

  const launches=[]
  let planned=0,assembled=0,gate=null,release=()=>{},dated=false
  // The provider's scripted time that has passed, and whether it is still passing.
  let played=0,sleeping=0
  const seen={log,planning:0,
    planned(input){planned++;assembled+=bytesOf(input)},
    launched(host,input){launches.push(host);assembled+=bytesOf(input);log.push({what:'launch',host})}}
  if(name==='machine-run-restart') gate=new Promise(resolve=>{release=resolve})
  // On the scripted clock the provider waits for nothing. A restart has to fall inside its run on either clock.
  const hostClock={sleep:async(ms,signal)=>{
    if(gate) await new Promise((resolve,reject)=>{
      const stop=()=>reject(signal.reason)
      signal?.addEventListener('abort',stop,{once:true})
      gate.then(()=>{signal?.removeEventListener('abort',stop);resolve()})
    })
    if(clock!=='real') return
    sleeping++
    try{
      await delay(ms,undefined,{signal})
      played+=ms
    }finally{sleeping--}
  }}
  const later=ms=>{
    if(!dated){mock.timers.enable({apis:['Date'],now:Date.now()});dated=true}
    mock.timers.tick(ms)
  }

  const portal=requester==='portal'?portalRelay():null
  const coordinator=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-today-machine-')),
    model:today.model.script.length?{times:[0],script:[]}:undefined,relay:portal?.relay??null})
  const list=[]
  try{
    const who=portal?await portal.page(coordinator):{self:'mac',heard:()=>{}}
    const runs=today.provider.length>1?today.provider.map((run,i)=>[script?.[i]??run]):[script??today.provider]
    await machines(coordinator,runs,hostClock,seen,list)
    const counted=()=>list.reduce((sum,{host})=>{
      const counts=host.counts()
      return {launches:sum.launches+counts.launches,effects:sum.effects+counts.effects}
    },{launches:0,effects:0})

    const before=await coordinator.counts()
    const earlier=new Set(coordinator.app.hub.data.chatRuns.map(row=>row.turnId))
    await coordinator.marks()
    const marks=[]
    const turn={chatId:randomUUID(),turnId:randomUUID()}
    const states=[],cards=new Set()
    const drop=dropOf(today.faults)
    let lost=false,answered=false,restarted=false,state,handoff
    // THE TIMES of Contract Z: from the first message to the save of the final state, without the time between a
    // card and the owner's press.
    let began,storedAt=null,openedAt=null,waited=0
    const {hub}=coordinator.app,{events}=hub.sessions
    const save=hub.save,card=events.handoff
    hub.save=function(...args){
      const result=save.apply(this,args)
      if(storedAt===null && final(hub.data.chatRuns.find(row=>row.turnId===turn.turnId)?.state)) storedAt=performance.now()
      return result
    }
    events.handoff=function(row,open,...rest){
      if(open && row.turnId===turn.turnId) openedAt=performance.now()
      return card.call(this,row,open,...rest)
    }
    const read=async()=>{
      who.heard()
      const {session}=await coordinator.app.hub.sessions.handle(who.self,{op:'status',...turn})
      state=session.state
      handoff=session.agent?.handoff
      const word=handoff?'waiting':state==='complete'?'done':state==='queued'?'running':state
      if(states.at(-1)!==word) states.push(word)
    }
    const poll=async()=>{
      for(const {link} of list){
        const round=await link.poll(drop && !lost?{drop}:{})
        if(round.lost){
          lost=true
          log.push({what:'lost',message:round.lost})
        }
      }
    }
    const respond=async()=>{
      if(!handoff) return
      cards.add(handoff.id)
      if(answered && handoff.nativeStep) return
      const reply=!handoff.nativeStep?{decision:'answer',answer:'Go on.'}:
        says==='decline'?{decision:'decline'}:{decision:'answer',answer:'allow'}
      if(handoff.nativeStep){
        answered=true
        // Past the time the provider gave its prompt.
        if(late) later(late)
      }
      if(think) await wait(think)
      who.heard()
      if(openedAt!==null){
        waited+=performance.now()-openedAt
        openedAt=null
      }
      await coordinator.app.hub.sessions.handle(who.self,{op:'respond',...turn,handoffId:handoff.id,...reply})
      if(late) log.push({what:'late answer',message:'taken'})
    }

    await start(coordinator,who.self,today,list,turn,()=>{began=performance.now()})
    await read()
    let same=0,last=''
    while(!final(state) && same<still){
      await poll()
      if(gate && !restarted && counted().launches){
        // A restart empties the marks, while the counts go on.
        marks.push(...await coordinator.marks())
        await coordinator.restart()
        restarted=true
        log.push({what:'restart'})
        release()
        // The machine finishes before it next speaks to the coordinator.
        for(let i=0;i<still && !log.some(row=>row.what==='report');i++) await wait(10)
        await poll()
      }
      await read()
      await respond()
      await wait(10)
      const now=JSON.stringify([state,handoff?.id,counted(),log.length])
      same=now===last && !sleeping?same+1:0
      last=now
    }
    // Nothing moves any more. The simulator lets the longest time a run may take go by, then stops waiting.
    for(let passed=0;!final(state) && passed<limits.dispatch.wallMs;passed+=beat){
      later(beat)
      await poll()
      coordinator.app.hub.maintain()
      await wait(10)
      await read()
    }
    const completed=final(state)
    const after=await coordinator.counts()
    marks.push(...await coordinator.marks())
    const saves=marks.filter(mark=>mark.kind==='save-end' && mark.stateBytes!==undefined)
    const rows=coordinator.app.hub.data.chatRuns.filter(row=>!earlier.has(row.turnId))
    const counts=counted()
    // No model call of the coordinator is timed here, because this path makes none.
    if(after.modelCalls!==before.modelCalls) throw new Error('The coordinator called a model during a machine run.')

    const not=[
      {what:'receipts',why:'Today keeps no receipt for a run on a machine.'},
      {what:'start approval',why:'Today the owner\'s own turn starts a machine run with no card, so there is nothing to deny or let expire before the launch.'},
      {what:'provider model calls',why:'The scripted provider makes none that can be counted.'},
      {what:'reads',why:'Today counts no reads of its own.'},
      {what:'writes of the machines',why:'Writes and run state are those of the coordinator alone, written with no flush.'},
      {what:'second provider',why:'The paired host of today\'s side offers one scripted provider on every machine.'}
    ]
    if(!completed) not.push({what:'an end',why:'Today never ends this run by itself, so the simulator stopped waiting.'})
    if(drop==='reply') not.push({what:'claim of a launch',why:'Today a machine does not claim a run: a lost reply is a lost task packet.'})
    if(late) not.push({what:'an expiry',why:'Today a provider prompt has no time limit, so a late answer is taken.'})
    if(restarted) not.push({what:'the run after a restart',why:'Today marks the turn failed and takes no later report from the machine.'},
      {what:'saves of the new start',why:'Saves are counted once a start has returned, so one made while the new coordinator starts is in neither appends nor bytes.'})
    if(name==='machine-run-bridge-draft') not.push({what:'bridge',why:'Today a provider cannot call a Luma tool inside its run.'})

    // A run that has no time of its own says so on both clocks: compare asks on the scripted one.
    let ms='not-timed'
    if(restarted) not.push({what:'ms',why:'A restart is measured by resume-ms.'})
    else if(storedAt===null) not.push({what:'ms',why:'No final state of the run was stored, so it has no total.'})
    else if(clock==='real'){
      const total=storedAt-began-waited,model=seen.planning+played
      ms={total,model,added:total-model}
    }

    return {side:'today',case:name,requester,route,
      fixtureSha,scriptSha:scriptSha(name),executorSha:executorSha(name),
      completed,endedBy:completed?'itself':'simulator',limitMs:completed?null:limits.dispatch.wallMs,
      states,receipts:[],
      effects:name==='machine-run-bridge-draft'?'unknown':counts.effects,
      wrongTargets:launches.filter((host,i)=>host!==i).length,
      duplicates:list.reduce((sum,{host})=>sum+Math.max(0,host.counts().launches-1),0),
      modelCalls:{luma:planned,provider:'unknown',retry:0,background:0},
      reads:'unknown',probes:after.probes-before.probes,launches:counts.launches,cards:cards.size,
      input:{parts:{unsplit:assembled},assembledBytes:assembled,transportBytes:'unknown',
        estimatedInput:Math.ceil(assembled/4)},
      writes:{appends:after.stateWrites-before.stateWrites,flushes:0,
        bytes:saves.reduce((sum,mark)=>sum+mark.stateBytes,0)},
      runBytes:rows.reduce((sum,row)=>sum+bytesOf(row),0),
      ms,evidence:null,not}
  }finally{
    release()
    for(const {link} of list) await link.close()
    await coordinator.close()
    if(dated) mock.timers.reset()
  }
}
