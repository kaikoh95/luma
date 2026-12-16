import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {BrowserControls} from '../hub/browser-controls.js'
import {fixture} from './cloud-fixture.js'
import {pairedBrowser} from './paired-browser-fixture.js'

const url='https://example.org/garden',answer='Summarize the plants in this tab.'
const task={agent:true,luma:true,modelFirst:true,background:true,text:'Browse '+url,browserStart:url}
const plan=()=>({tool:'finish',input:{},answer:'The garden has roses.'})
const choice=({defaultProvider:id,revision})=>({id,revision})

function synthetic(t){
  const state={opened:[],text:'Initial untrusted page',closed:0,private:false}
  t.mock.method(BrowserControls.prototype,'inspect',async()=>({text:state.text,controls:[],private:state.private}))
  const closed=new AbortController()
  const browser={detect:()=>'/fixture',canOpenWindow:()=>true,
    async live(path,signal,mode){
      return {
        async create(address){
          state.opened.push([address.href,mode])
          return {signal:AbortSignal.any([signal,closed.signal]),serial:0,readable:true,
            check(){this.signal.throwIfAborted()},page:{async bringToFront(){}},
            setHuman(on){state.human=on},async close(){closed.abort()}}
        },
        async close(){state.closed++;closed.abort()}
      }
    }}
  return {state,browser,close:()=>closed.abort()}
}

async function local(t,{portal=false}={}){
  const {state,browser,close}=synthetic(t),f=await fixture()
  t.after(()=>f.close())
  const {hub}=f,calls=[],none=async()=>[]
  const actor=portal?await f.pair('owner','web','Workspace'):{id:'mac',call:async(path,data)=>
    path==='sessions'?hub.sessions.handle('mac',data):path==='ask'?hub.sessions.ask('mac',data):hub.agent.handle('mac',data)}
  Object.assign(hub.agent,{scanCLI:none,scanWorkers:none,scanApps:none,scanInstalled:none,browser})
  const model={name:'Test model',enabled:true,provider:'ollama',local:true}
  Object.assign(hub.ai,{info:()=>model,agentModel:()=>model,settings:async()=>({configs:{}}),
    discoverServers:async()=>({providers:[],servers:[]}),agentCompletion:async(_,prompt)=>{
      calls.push(JSON.parse(prompt.user))
      return {text:JSON.stringify(plan()),usage:{input:4,output:3}}
    }})
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  const view=await actor.call('agent',{op:'chatProviders',target:'mac'})
  assert.equal(view.host,'mac')
  assert.equal(view.browserStart,true)
  const start=extra=>actor.call('ask',{...task,...ids,target:'mac',agentChoice:choice(view),...extra})
  const read=(op,fields)=>actor.call('sessions',{op,...ids,...fields})
  const wait=async kind=>{
    for(let i=0;i<100;i++){
      const {session,result}=await read('status')
      if(kind===session.agent?.handoff?.kind && kind) return session.agent.handoff
      if(result && !kind) return result
      if(result) assert.fail('Stopped before '+kind+' · '+result.reply)
      await delay(10)
    }
    assert.fail('No browser response')
  }
  const respond=(item,decision,extra)=>read('respond',{handoffId:item.id,decision,...extra})
  return {...f,actor,state,closeTab:close,calls,ids,view,start,read,respond,wait}
}

function checkPrompt(calls){
  assert.equal(calls.length,1)
  const [input]=calls
  assert.equal(input.goal,answer)
  assert.equal(input.previousMessages,'')
  assert.equal(input.accountMachines,undefined)
  assert.equal(input.destination,undefined)
  assert.match(input.observations,/visible website content/)
  assert.match(input.observations,/Fresh roses/)
  assert.doesNotMatch(input.observations,/Initial untrusted page/)
  assert.deepEqual(input.interactive.map(([id])=>id),['liveBrowser'])
  assert(!input.availableTools.some(([id])=>/^(native|machines|luma|sessions|notes)\./.test(id)))
}

test('owner starts a visible tab without a planner, then supplies the task on the same tab',async t=>{
  const f=await local(t)
  const connectors=t.mock.method(f.hub.agent,'servicesFor',async()=>[])
  const {session}=await f.start({context:'Injected context'})
  assert.equal(session.browserStart,true)
  const approval=await f.wait('approval')
  assert.deepEqual(f.state.opened,[])
  await f.respond(approval,'approve',{browserMode:'visible'})
  const takeover=await f.wait('browser')
  assert.equal(f.state.human,true)
  assert.equal(takeover.liveTab,'b1')
  assert.deepEqual(f.state.opened,[[url,'visible']])
  await f.respond(takeover,'continue')
  const instruction=await f.wait('question')
  assert.equal(f.state.human,false)
  assert.deepEqual(f.calls,[])
  f.state.text='Fresh roses'
  await f.respond(instruction,'answer',{answer})
  assert.equal((await f.wait()).reply,plan().answer)
  checkPrompt(f.calls)
  assert.equal(f.state.closed,1)
  assert.equal(connectors.mock.callCount(),0)
  assert.doesNotMatch(JSON.stringify(f.hub.data),/Fresh roses|Initial untrusted page|Summarize the plants/)
})

test('owner portal uses the selected paired browser and waits for an exact typed handback',async t=>{
  const {state,browser}=synthetic(t),f=await pairedBrowser(t,{browser,plan})
  const target=f.machine.id
  const view=await f.actor.call('agent',{op:'chatProviders',target})
  assert.equal(view.browserStart,true)
  const {session}=await f.actor.call('ask',{...task,...f.ids,target,agentChoice:choice(view)})
  assert.equal(session.browserStart,true)
  const approval=await f.wait('approval')
  assert.equal(approval.machineId,target)
  assert.deepEqual(state.opened,[])
  await f.respond(approval,'approve')
  const takeover=await f.wait('browser')
  assert.equal(takeover.canControl,true)
  assert.equal((await f.surface(takeover,{op:'inspect'})).view.text,state.text)
  await f.respond(takeover,'continue')
  const instruction=await f.wait('question')
  assert.deepEqual(f.calls,[])
  state.text='Fresh roses'
  await f.respond(instruction,'answer',{answer})
  assert.equal((await f.finish()).reply,plan().answer)
  checkPrompt(f.calls)
  assert.deepEqual(state.opened,[[url,'background']])
  assert.equal(state.closed,1)
  assert.doesNotMatch(JSON.stringify(f.source.wire),/example\.org|roses|Summarize/)
})

test('a browser task is a fresh owner-only request with a canonical public address',async t=>{
  const f=await local(t)
  for(const browserStart of [null,123,'','http://example.org/','https://example.org',
    'https://example.org/?x','https://example.org/login','https://127.0.0.1/','https://a.local/']){
    await assert.rejects(f.start({browserStart,text:'Browse '+browserStart}),{status:400})
  }
  for(const options of [{luma:false},{modelFirst:false},{background:false},{text:'Other task'},
    {attachments:[]},{steer:true},{previousTurnId:randomUUID()}]){
    await assert.rejects(f.start(options),{status:400})
  }
  const machine=await f.pair('owner','linux','Other machine')
  await assert.rejects(machine.call('ask',{...f.ids,...task,target:'mac'}),{status:403})
  await assert.rejects(f.start({target:machine.id}),{status:409})
  await assert.rejects(f.start({agentChoice:{id:f.view.defaultProvider,revision:'old'}}),{status:409})
  assert.equal(f.hub.sessions.rows.length,0)
  await f.start()
  const request=await f.wait('approval')
  await f.start()
  assert.equal((await f.wait('approval')).id,request.id)
  await assert.rejects(f.start({browserStart:undefined}),{status:409})
  await assert.rejects(f.start({turnId:randomUUID()}),{status:409})
  await assert.rejects(f.start({turnId:randomUUID(),browserStart:undefined,steer:true,previousTurnId:f.ids.turnId}),{status:409})
  await f.respond(request,'decline')
  assert.match((await f.wait()).reply,/declin/)
  assert.deepEqual(f.state.opened,[])
  assert.deepEqual(f.calls,[])
})

test('a linked owner can stop a background tab and stale handbacks cannot launch planning',async t=>{
  const f=await local(t,{portal:true})
  await f.start({agentChoice:undefined})
  await f.respond(await f.wait('approval'),'approve')
  const tab=await f.wait('browser')
  assert.equal(tab.canControl,true)
  await f.read('stop')
  await assert.rejects(f.respond(tab,'continue'),{status:409})
  assert.equal((await f.read('status')).session.state,'stopped')
  assert.equal(f.state.closed,1)
  assert.deepEqual(f.calls,[])
})

test('closing the tab while the task question is waiting cancels the request',async t=>{
  const f=await local(t)
  await f.start()
  await f.respond(await f.wait('approval'),'approve',{browserMode:'visible'})
  await f.respond(await f.wait('browser'),'continue')
  const question=await f.wait('question')
  f.closeTab()
  await f.wait()
  assert.equal((await f.read('status')).session.state,'failed')
  await assert.rejects(f.respond(question,'answer',{answer}),{status:409})
  assert.deepEqual(f.calls,[])
})

test('a private landing page stays separate and cannot stand in for a public tab',async t=>{
  const f=await local(t)
  f.state.private=true
  await f.start()
  await f.respond(await f.wait('approval'),'approve')
  const step=await f.wait('browser')
  assert.equal(step.website,url)
  assert.equal(step.canControl,undefined)
  await f.respond(step,'continue')
  assert.match((await f.wait()).reply,/separate private step/)
  assert.deepEqual(f.calls,[])
})

test('legacy hosts are unavailable and revocation before approval prevents model fallback',async t=>{
  for(const legacy of [true,false]){
    const {state,browser}=synthetic(t),f=await pairedBrowser(t,{browser,plan,legacy})
    const target=f.machine.id
    const view=await f.actor.call('agent',{op:'chatProviders',target})
    const start=()=>f.actor.call('ask',{...task,...f.ids,target})
    if(legacy){
      assert.equal(view.browserStart,undefined)
      await assert.rejects(start(),{status:409})
    }else{
      await start()
      const request=await f.wait('approval')
      f.link.info.hostGoals=false
      await f.poll()
      await assert.rejects(f.respond(request,'approve'),{status:409})
      assert.equal(f.host.tasks.size,0)
      await assert.rejects(f.actor.call('ask',{...task,chatId:randomUUID(),turnId:randomUUID(),target,
        agentChoice:choice(view)}),{status:409})
    }
    assert.deepEqual(state.opened,[])
    assert.deepEqual(f.calls,[])
  }
})
