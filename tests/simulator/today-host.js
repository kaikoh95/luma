// Today's paired desktop with a scripted provider: the far side of today's runtime, for the tests of what today
// does and for the baseline's machine run. The desktop is a second coordinator booted by Contract G's boot, and it
// talks to the first through the product's own LinkedMac and GoalHost. No network and no program.
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {LinkedMac} from '../../hub/linked.js'
import {desktop} from '../../hub/planner.js'
import {bootCoordinator} from '../baseline/coordinator.js'

const provider='worker:claude'
const found={id:provider,kind:'worker',available:true,name:'Scripted agent',external:true,path:'/synthetic/bin/agent',
  options:{models:[],efforts:[],byModel:{}}}
const decision=JSON.stringify({tool:'native.run',input:'{}',answer:''})

// JSON with keys sorted by code unit, no spaces, strings in NFC (Contract I).
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
  value && typeof value==='object'?'{'+Object.keys(value).sort().map(key=>canonical(key)+':'+canonical(value[key])).join(',')+'}':
  JSON.stringify(typeof value==='string'?value.normalize('NFC'):value)

const realClock={sleep:(ms,signal)=>new Promise((resolve,reject)=>{
  if(signal?.aborted) return reject(signal.reason)
  const stop=()=>{clearTimeout(timer);reject(signal.reason)}
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve()},ms)
  signal?.addEventListener('abort',stop,{once:true})
})}
const untilAborted=signal=>new Promise((resolve,reject)=>{
  if(signal?.aborted) return reject(signal.reason)
  signal?.addEventListener('abort',()=>reject(signal.reason),{once:true})
})

// script is the providerScript of Contract P: one entry for one launch, in order.
export function createTodayHost({script,clock=realClock}){
  const counts={launches:0,prompts:0,effects:0}

  const worker=async()=>({text:decision})
  async function taskRunner(id,prompt,signal,choice,onProgress,onReview){
    const run=script[counts.launches++]
    if(!run) throw new Error('The script holds no launch '+counts.launches+'.')
    let report
    for(const event of run.events){
      await clock.sleep(event.afterMs,signal)
      if(event.type==='progress') onProgress?.(event.text)
      else if(event.type==='tool') counts.effects++
      else if(event.type==='report') report=event
      else if(event.type==='prompt'){
        counts.prompts++
        if(!onReview) throw new Error('This run has nobody to ask.')
        await onReview({kind:'question',message:event.text},signal)
      }
    }
    if(run.outcome==='silent') return untilAborted(signal)
    if(run.outcome==='failed' || !report) throw new Error('The scripted provider failed.')
    return {text:report.text+'\nLUMA_OUTCOME '+JSON.stringify({status:'verified',observed:report.text})}
  }

  async function pair(coordinator){
    const {hub}=coordinator.app
    const invite=hub.createInvite('owner')
    const {token,deviceId}=hub.pair({platform:'macos',code:invite.code,name:'Made-up desk',capabilities:desktop,
      catalog:{apps:[],browsers:[]}})
    const far=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-today-host-')),
      agentOptions:{scanWorkers:async()=>[found],worker,taskRunner}})
    const farHub=far.app.hub
    try{
      await farHub.agent.scan()
      const {revision}=await farHub.agent.handle('mac',{op:'describe'})
      await farHub.agent.handle('mac',{op:'set',revision,enabled:true,consent:true,provider,workerConsent:true})
    }catch(error){
      await far.close()
      throw error
    }

    const linked=new LinkedMac(mkdtempSync(join(dirname(farHub.file),'link-')),farHub)
    // Every round is the caller's own, so nothing polls by itself.
    linked.wake=()=>{}
    let drop=null,lost=null,response
    const lose=what=>{
      lost=what
      drop=null
      throw new Error('The scripted link lost this '+what+'.')
    }
    async function call(path,data){
      // As the server does for every request of a paired device.
      hub.authenticate(token)
      if(path==='state') return structuredClone(hub.state(deviceId))
      const resolve=/^jobs\/([^/]+)\/resolve$/.exec(path)
      if(resolve){
        const reply=structuredClone(await hub.resolve(deviceId,resolve[1],data))
        if(drop==='reply' && data.status==='running') lose('reply')
        return reply
      }
      if(path!=='agent') throw new Error('The scripted link knows no '+path+'.')
      // An idle watch waits for a cue. The caller polls, so the cue never comes.
      if(data.op==='machineWatch') return new Promise(()=>{})
      if(drop==='result' && data.done) lose('result')
      response=structuredClone(await hub.agent.handle(deviceId,structuredClone(data)))
      if(drop==='reply' || drop==='packet' && response.task) lose(drop)
      return response
    }
    linked.link={connected:true,info:{id:deviceId,hostGoals:true},call}

    return {
      id:deviceId,
      hostHub:farHub,
      // One round of the paired host: it reports and takes what the coordinator has for it.
      async poll({drop:what=null}={}){
        drop=what
        lost=null
        response=undefined
        try{await linked.goals.poll(linked.link,await call('state'))}
        catch(error){if(!lost) throw error}
        finally{drop=null}
        return lost?{lost}:{lost,response}
      },
      // The person at the desktop takes the oldest pending job of this desktop.
      async claim({drop:what=null}={}){
        const state=await call('state')
        const job=state.jobs.findLast(row=>row.target===deviceId && row.status==='pending')
        if(!job) return {claimed:null,lost:false}
        drop=what
        lost=null
        try{await linked.handle('jobs/'+job.id+'/resolve',{status:'running',action:job.action,value:job.value,id:randomUUID()})}
        catch(error){if(!lost) throw error}
        finally{drop=null}
        return {claimed:job.id,lost:!!lost}
      },
      async close(){
        clearTimeout(linked.goals.timer)
        linked.goals.disconnect()
        await far.close()
      }
    }
  }

  return {taskRunner,worker,pair,counts:()=>({...counts}),
    sha:'sha256:'+createHash('sha256').update(canonical(script)).digest('hex')}
}
