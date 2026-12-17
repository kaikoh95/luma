// Two synthetic coordinators and a memory-only encrypted relay.
import {fixture} from './cloud-fixture.js'
import {GoalHost} from '../hub/paired-agents.js'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

export async function pairedBrowser(t,{browser,plan,desktop=false,legacy=false}){
  const source=await fixture(),destination=await fixture()
  const host=new GoalHost(destination.hub)
  t.after(()=>{host.disconnect();destination.close();source.close()})
  const machine=await source.pair('owner','linux','Study')
  const actor=desktop?{id:'mac',call:async(path,data)=>path==='sessions'?source.hub.sessions.handle('mac',data):
    path==='ask'?source.hub.sessions.ask('mac',data):source.hub.agent.handle('mac',data)}:
    await source.pair('owner','web','Workspace')
  const calls=[],packets=[]
  for(const side of [source,destination]){
    const {hub}=side,none=async()=>[]
    const model={name:side===source?'Coordinator':'Study model',enabled:true,provider:'ollama',local:true}
    Object.assign(hub.agent,{scanCLI:none,scanWorkers:none,scanApps:none,scanInstalled:none,
      browser:side===source?{detect:()=>false}:browser})
    Object.assign(hub.ai,{info:()=>model,agentModel:()=>model,settings:async()=>({configs:{}}),
      discoverServers:async()=>({providers:[],servers:[]}),agentCompletion:async(_,prompt)=>{
        assert.equal(side,destination)
        const request=JSON.parse(prompt.user)
        calls.push(request)
        return {text:JSON.stringify(await plan(request,calls.length)),usage:{input:4,output:3}}
      }})
  }
  const target=machine.id,state=await machine.call('state')
  const link={info:{id:target,hostGoals:true},call:async(path,data)=>{
    if(legacy) delete data.browserV1
    assert(Buffer.byteLength(JSON.stringify(data))<16384)
    const result=await machine.call(path,data)
    packets.push({data,result})
    return result
  }}
  const poll=()=>host.poll(link,state)
  await poll()
  const catalog=await actor.call('agent',{op:'chatProviders',target})
  assert.equal(catalog.host,target)
  if(browser.info && !legacy) assert.deepEqual(catalog.browserInfo,browser.info())
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  const run=()=>actor.call('ask',{target,...ids,text:'Review the garden',agent:true,modelFirst:true,luma:true,background:true,
    agentChoice:{id:catalog.defaultProvider,revision:catalog.revision}})
  const read=(op,fields={})=>actor.call('sessions',{op,...ids,...fields})
  const status=()=>source.hub.sessions.handle(actor.id,{op:'status',...ids})
  const advance=async check=>{
    for(let i=0;i<75;i++){
      const value=check()
      if(value) return value
      await poll()
      await delay(25)
    }
    assert.fail('Timed out waiting for the paired browser')
  }
  const wait=kind=>advance(()=>{
    const {session,result}=status()
    const handoff=session.agent?.handoff
    if(handoff?.kind===kind) return handoff
    if(result) assert.fail('Host finished before '+kind+' request: '+result.reply)
  })
  const respond=(item,decision,extra)=>read('respond',{handoffId:item.id,decision,...extra})
  const surface=async(item,input)=>{
    let done=false
    const task=read('browserSurface',{handoffId:item.id,input}).finally(()=>{done=true})
    task.catch(()=>{})
    await advance(()=>done)
    return task
  }
  const finish=()=>advance(()=>status().result)
  return {calls,packets,link,host,source,destination,machine,actor,ids,poll,run,wait,read,advance,respond,surface,finish}
}
