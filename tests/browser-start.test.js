import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {BrowserControls} from '../hub/browser-controls.js'
import {Problem} from '../hub/core.js'
import {fixture} from './cloud-fixture.js'
import {pairedBrowser} from './paired-browser-fixture.js'

const url='https://example.org/garden',answer='Summarize the plants in this tab.'
const task={agent:true,luma:true,modelFirst:true,background:true,text:'Browse '+url,browserStart:url}
const plan=()=>({tool:'finish',input:{},answer:'The garden has roses.'})
const choice=({defaultProvider:id,revision})=>({id,revision})

function synthetic(t){
  const state={opened:[],scans:[],text:'Initial untrusted page',closed:0,private:false}
  t.mock.method(BrowserControls.prototype,'inspect',async options=>{
    state.scans.push(options?.surface?'owner':'planner')
    state.inspect?.(state.window,state.scans.length)
    return {text:state.text,controls:[],private:state.private}
  })
  const closed=new AbortController()
  const browser={detect:()=>'/fixture',canOpenWindow:()=>true,
    async live(path,signal,mode){
      const process=new AbortController()
      return {
        async create(address){
          state.opened.push([address.href,mode])
          const tab=new AbortController(),target=state.opened.length===1 && state.redirect || address.href
          return state.window={signal:AbortSignal.any([signal,closed.signal,process.signal,tab.signal]),serial:0,readable:new URL(target).origin===address.origin,
            check(){this.signal.throwIfAborted()},page:{url:()=>target,async bringToFront(){}},
            setHuman(on){state.human=on},async close(){tab.abort()}}
        },
        async close(){state.closed++;process.abort()}
      }
    }}
  return {state,browser,close:()=>closed.abort()}
}

async function local(t,{portal=false,decision=plan}={}){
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
      return {text:JSON.stringify(decision(calls.length)),usage:{input:4,output:3}}
    }})
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  const view=await actor.call('agent',{op:'chatProviders',target:'mac'})
  assert.equal(view.host,'mac')
  assert.equal(view.browserStart,true)
  const start=extra=>actor.call('ask',{...task,...ids,target:'mac',agentChoice:choice(view),...extra})
  const read=(op,fields)=>actor.call('sessions',{op,...ids,...fields})
  const wait=async(kind,fields)=>{
    for(let i=0;i<100;i++){
      const {session,result}=await read('status',fields)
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
  assert.equal(state.closed,0)
  f.host.disconnect()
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

test('inline tabs belong to Browsers until a validated task becomes one chat',async t=>{
  const f=await local(t)
  assert.equal(f.view.browserInline,true)
  const manual={browserOnly:true,context:''}
  for(const extra of [{browserOnly:1},{browserOnly:false},{browserStart:undefined}]){
    await assert.rejects(f.start({...manual,...extra}),{status:400})
  }
  const {session}=await f.start(manual)
  assert.equal(session.browserOnly,true)
  const tab=await f.wait('browser')
  assert.equal(tab.canControl,true)
  assert.equal((await f.start(manual)).session.turnId,f.ids.turnId)
  assert.deepEqual(f.state.opened,[[url,'background']])
  assert.deepEqual(f.hub.state('mac').chatSessions,[])
  const [item]=f.hub.state('mac').browserSessions
  assert.equal(item.browserOrigin,new URL(url).origin)
  assert.equal(item.browserOnly,true)
  await assert.rejects(f.respond(tab,'answer',{answer}),{status:400})
  await f.respond(tab,'continue')
  const prompt=await f.wait('question')
  await assert.rejects(f.respond(prompt,'answer',{answer:'   '}),{status:400})
  assert.equal(f.hub.data.chatRuns.length,0)
  assert.deepEqual(f.calls,[])
  assert(!JSON.stringify(f.hub.data).includes(f.ids.chatId))
  assert(!JSON.stringify(f.hub.data).includes(url))
  f.state.text='Fresh roses'
  const reply=await f.respond(prompt,'answer',{answer})
  assert.equal(reply.session.browserPrompt,answer)
  assert.equal(reply.session.browserOnly,undefined)
  assert.equal(reply.session.browserDelegated,true)
  await assert.rejects(f.respond(prompt,'answer',{answer}),{status:409})
  assert.equal((await f.wait()).reply,plan().answer)
  checkPrompt(f.calls)
  const [returned]=f.hub.state('mac').browserSessions
  assert.equal(returned.browserChatId,f.ids.chatId)
  assert.equal(returned.browserTurnId,f.ids.turnId)
  assert.equal(returned.browserOrigin,new URL(url).origin)
  const next={chatId:returned.chatId,turnId:returned.turnId}
  assert.notEqual(next.chatId,f.ids.chatId)
  assert.notEqual(next.turnId,f.ids.turnId)
  const owner=await f.wait('browser',next)
  assert.notEqual(owner.id,tab.id)
  assert.equal(owner.canControl,true)
  await assert.rejects(f.read('browserSurface',{...next,handoffId:tab.id,input:{op:'inspect'}}),{status:409})
  const {view}=await f.read('browserSurface',{...next,handoffId:owner.id,input:{op:'inspect'}})
  assert.equal(view.text,'Fresh roses')
  assert.equal(f.state.closed,0)
  assert.equal(f.state.opened.length,1)
  assert.equal(f.hub.state('mac').chatSessions.length,1)
  assert.equal(f.hub.state('mac').chatSessions[0].browserPrompt,undefined)
  assert.equal((await f.read('status')).session.browserPrompt,answer)
  assert.equal(f.hub.data.chatRuns[0].text,answer)
  assert.equal(f.hub.data.usage.owner.total.requests,1)
  const {work}=f.hub.agent.metrics.view('mac').sessions[0]
  assert.deepEqual(work.map(item=>[item.actor,item.kind,item.requests,item.calls]),[['luma','browser',1,1]])
  assert(!JSON.stringify(f.hub.data).includes(url))
  assert(!JSON.stringify(f.hub.data).includes(next.chatId))
  await f.read('stop',next)
  assert.equal(f.state.closed,1)
  assert.deepEqual(f.hub.state('mac').browserSessions,[])
})

test('inline tabs coexist, remain sender-bound and close without chat or request history',async t=>{
  const f=await local(t,{portal:true})
  const second={chatId:randomUUID(),turnId:randomUUID()}
  await f.start({browserOnly:true})
  await f.start({...second,browserOnly:true})
  const {chatSessions,browserSessions}=await f.actor.call('state')
  assert.equal(browserSessions.length,2)
  assert.deepEqual(chatSessions,[])
  assert.deepEqual(f.hub.state('mac').browserSessions,[])
  assert.throws(()=>f.hub.sessions.handle('mac',{op:'status',...f.ids}),{status:404})
  await f.read('stop')
  await f.read('stop',second)
  assert.equal((await f.read('status')).session.state,'stopped')
  assert.equal((await f.start({browserOnly:true})).session.state,'stopped')
  assert.deepEqual((await f.actor.call('state')).browserSessions,[])
  assert.deepEqual(f.hub.data.chatRuns,[])
  assert.equal(f.hub.data.usage.owner.total.requests,0)
  assert.deepEqual(f.calls,[])
  assert.equal(f.state.opened.length,2)
})

test('a manual tab can join the exact idle owner chat with later reviews and usage in that chat',async t=>{
  const f=await local(t,{decision:n=>n===2?{tool:'liveBrowser',input:{op:'handoff'}}:plan()})
  const chat={chatId:randomUUID(),turnId:randomUUID()},turn={...chat,turnId:f.ids.turnId}
  await f.start({...chat,browserStart:undefined,text:'Private earlier request'})
  await f.wait(undefined,chat)
  await f.start({browserOnly:true})
  const tab=await f.wait('browser')
  await assert.rejects(f.respond(tab,'continue',{continueChat:chat}),{status:400})
  await f.respond(tab,'continue')
  const instruction=await f.wait('question')
  const send=continueChat=>f.respond(instruction,'answer',{answer,continueChat})
  for(const source of [null,{},chat.chatId,{...chat,extra:true}]) await assert.rejects(send(source),{status:400})
  for(const source of [f.ids,{...chat,turnId:randomUUID()},{...chat,chatId:randomUUID()}])
    await assert.rejects(send(source),{status:409})
  await f.actor.call('sessions',{op:'archive',chatId:chat.chatId,archived:true})
  await assert.rejects(send(chat),{status:409})
  await f.actor.call('sessions',{op:'archive',chatId:chat.chatId,archived:false})
  assert.equal(f.calls.length,1)
  const {session}=await send(chat)
  assert.equal(session.chatId,chat.chatId)
  assert.equal(session.turnId,f.ids.turnId)
  assert.equal(session.browserPrompt,answer)
  assert.equal(session.browserDelegated,true)
  await assert.rejects(f.read('status'),{status:404})
  const next=await f.wait('browser',turn)
  await assert.rejects(f.respond(next,'continue'),{status:404})
  await f.read('respond',{...turn,handoffId:next.id,decision:'continue'})
  assert.equal((await f.wait(undefined,turn)).reply,plan().answer)
  assert.equal(f.calls[1].previousMessages,'')
  assert.deepEqual(f.calls[1].files,[])
  assert(f.calls[1].availableTools.every(([id])=>id==='math.calculate'))
  assert.equal(f.state.opened.length,1)
  assert.equal(f.hub.state('mac').chatSessions.length,1)
  const [returned]=f.hub.state('mac').browserSessions
  assert.equal(returned.browserChatId,chat.chatId)
  assert.equal(returned.browserTurnId,turn.turnId)
  const {sessions}=f.hub.agent.metrics.view('mac')
  assert.deepEqual(sessions.map(s=>[s.id,s.requests]),[[chat.chatId,2]])
})

test('a tab cannot supersede an active, newer or deleted chat or attach to a different sender',async t=>{
  const f=await local(t,{portal:true,decision:()=>({tool:'askUser',input:{question:'Which garden?'}})})
  const chat={chatId:randomUUID(),turnId:randomUUID()}
  const prompt={...chat,browserStart:undefined,text:'Choose a garden'}
  await f.start(prompt)
  const question=await f.wait('question',chat)
  await f.start({browserOnly:true})
  await f.respond(await f.wait('browser'),'continue')
  const instruction=await f.wait('question')
  const send=continueChat=>f.respond(instruction,'answer',{answer,continueChat})
  await assert.rejects(send(chat),{status:409})
  await assert.rejects(f.read('respond',{...chat,handoffId:question.id,decision:'answer',answer,continueChat:chat}),{status:400})
  await f.read('stop',chat)
  const next={...chat,turnId:randomUUID()}
  await f.start({...prompt,...next})
  await f.wait('question',next)
  await f.read('stop',next)
  await assert.rejects(send(chat),{status:409})
  const other={chatId:randomUUID(),turnId:randomUUID()}
  await f.hub.sessions.ask('mac',{...task,...other,target:'mac',browserStart:undefined,text:'Another sender'})
  await assert.rejects(send(other),{status:409})
  await f.read('forget',next)
  await assert.rejects(send(next),{status:409})
  assert.equal((await f.wait('question')).id,instruction.id)
  await f.read('stop')
})

test('a paired browser handoff rejoins the owner chat without moving its history to the paired host',async t=>{
  const {state,browser}=synthetic(t),f=await pairedBrowser(t,{browser,plan})
  await f.run()
  await f.finish()
  const existing=structuredClone(f.destination.hub.data.chatRuns)
  const id={chatId:randomUUID(),turnId:randomUUID()}
  const host=f.machine.id
  const view=await f.actor.call('agent',{op:'chatProviders',target:host})
  await f.actor.call('ask',{...task,...id,target:host,agentChoice:choice(view),browserOnly:true})
  const status=ref=>f.source.hub.sessions.handle(f.actor.id,{op:'status',...ref})
  const wait=()=>f.advance(()=>status(id).session.agent?.handoff)
  const tab=await wait()
  await f.read('respond',{...id,handoffId:tab.id,decision:'continue'})
  const question=await wait()
  const reply=await f.read('respond',{...id,handoffId:question.id,decision:'answer',answer,continueChat:f.ids})
  const promoted={chatId:f.ids.chatId,turnId:id.turnId}
  assert.equal(reply.session.chatId,promoted.chatId)
  assert.equal((await f.advance(()=>status(promoted).result)).reply,plan().answer)
  assert.equal(f.calls.at(-1).previousMessages,'')
  assert.equal(f.source.hub.data.chatRuns.length,2)
  assert(f.source.hub.data.chatRuns.every(r=>r.chatId===f.ids.chatId))
  assert.deepEqual(f.destination.hub.data.chatRuns,existing)
  assert(!JSON.stringify(f.packets).includes(f.ids.chatId))
  assert.equal(state.opened.length,1)
})

test('a literal follow-up closes only the returned tab for that owner chat without a model call',async t=>{
  const f=await local(t,{portal:true,decision:i=>i===1?{tool:'liveBrowser',input:{op:'open',url}}:plan()})
  await f.start({browserStart:undefined,text:'Look at the garden.'})
  await f.respond(await f.wait('approval'),'approve')
  await f.wait()
  const [tab]=(await f.actor.call('state')).browserSessions
  await f.wait('browser',{chatId:tab.chatId,turnId:tab.turnId})
  const request={browserStart:undefined,text:'Can you close this tab?'}
  const other={turnId:randomUUID(),chatId:randomUUID()}
  await f.start({...other,...request})
  assert.match((await f.wait(undefined,other)).reply,/no open Luma tab/)
  assert.equal(f.state.closed,0)
  const next={...f.ids,turnId:randomUUID()}
  await f.start({...next,...request})
  assert.match((await f.wait(undefined,next)).reply,/Closed the Luma tab/)
  assert.deepEqual((await f.actor.call('state')).browserSessions,[])
  assert.equal(f.state.closed,1)
  assert.equal(f.calls.length,2)
})

test('a successful chat leaves its approved public tab with the sender and no stale grants',async t=>{
  const f=await local(t,{portal:true,decision:i=>i===1?{tool:'liveBrowser',input:{op:'open',url}}:plan()})
  await f.start({browserStart:undefined,text:'Tell me about the public garden.'})
  const approved=await f.wait('approval')
  await f.respond(approved,'approve')
  assert.equal((await f.wait()).reply,plan().answer)
  const [item]=(await f.actor.call('state')).browserSessions
  assert.equal(item.browserChatId,f.ids.chatId)
  assert.equal(item.browserTurnId,f.ids.turnId)
  assert.equal(item.browserOrigin,new URL(url).origin)
  assert.deepEqual(f.hub.state('mac').browserSessions,[])
  const next={turnId:item.turnId,chatId:item.chatId}
  const owner=await f.wait('browser',next)
  assert.equal(owner.canControl,true)
  await assert.rejects(f.respond(approved,'approve'),{status:409})
  await f.read('respond',{...next,handoffId:owner.id,decision:'continue'})
  const prompt=await f.wait('question',next)
  assert.equal(f.calls.length,2)
  assert.equal(f.hub.data.chatRuns.length,1)
  await f.read('respond',{...next,handoffId:prompt.id,decision:'answer',answer})
  assert.equal((await f.wait(undefined,next)).reply,plan().answer)
  const {browserSessions}=await f.actor.call('state')
  assert.equal(browserSessions.length,1)
  assert.equal(browserSessions[0].browserTurnId,next.turnId)
  assert.equal(f.hub.data.chatRuns.length,2)
  assert.equal(f.calls.length,3)
  assert.equal(f.state.opened.length,1)
  assert.equal(f.state.closed,0)
  assert(!JSON.stringify(f.hub.data).includes('browserChatId'))
  f.hub.sessions.close()
  assert.equal(f.state.closed,1)
})

test('a portal can browse on a paired machine and hand off without a second chat or browser',async t=>{
  const {state,browser}=synthetic(t),f=await pairedBrowser(t,{browser,plan})
  const target=f.machine.id
  const view=await f.actor.call('agent',{op:'chatProviders',target})
  assert.equal(view.browserInline,true)
  await f.actor.call('ask',{...task,...f.ids,target,agentChoice:choice(view),browserOnly:true})
  const tab=await f.wait('browser')
  assert.equal(tab.machineId,target)
  assert.equal((await f.surface(tab,{op:'inspect'})).view.text,state.text)
  await f.respond(tab,'continue')
  const instruction=await f.wait('question')
  for(const side of [f.source,f.destination]){
    assert.deepEqual(side.hub.data.chatRuns,[])
    assert(!JSON.stringify(side.hub.data).includes(url))
  }
  assert.deepEqual(f.calls,[])
  state.text='Fresh roses'
  const reply=await f.respond(instruction,'answer',{answer})
  assert.equal(reply.session.browserPrompt,answer)
  assert.equal((await f.finish()).reply,plan().answer)
  checkPrompt(f.calls)
  assert.deepEqual(state.opened,[[url,'background']])
  assert.equal(f.source.hub.data.chatRuns.length,1)
  assert.equal(f.source.hub.data.chatRuns[0].text,answer)
  assert.deepEqual(f.destination.hub.data.chatRuns,[])
  const [returned]=(await f.actor.call('state')).browserSessions
  assert.equal(returned.browserChatId,f.ids.chatId)
  assert.equal(returned.browserTurnId,f.ids.turnId)
  const next={chatId:returned.chatId,turnId:returned.turnId}
  const owner=await f.advance(()=>f.source.hub.sessions.handle(f.actor.id,{op:'status',...next}).session.agent?.handoff)
  assert.equal(owner.machineId,target)
  assert.equal(owner.canControl,true)
  assert.notEqual(owner.id,tab.id)
  assert.equal(state.closed,0)
  assert.deepEqual(state.opened,[[url,'background']])
  assert.equal(f.calls.length,1)
  assert.equal(f.source.hub.data.chatRuns.length,1)
  assert.deepEqual(f.source.hub.state('mac').browserSessions,[])
  assert.deepEqual(f.destination.hub.state('mac').browserSessions,[])
  assert.deepEqual(f.destination.hub.data.chatRuns,[])
  // No old task can claim this browser a second time or fall back to
  // opening the address again if its original handle has been consumed.
  const resume=f.packets.find(({result})=>result.task?.returnTab).result.task
  const replay={...resume,id:randomUUID()}
  await f.host.receive(replay,f.host.cached.view)
  assert.equal(f.host.tasks.get(replay.id).failed,true)
  f.host.stop(replay.id)
  assert.deepEqual(state.opened,[[url,'background']])
  await f.read('stop',next)
  await f.advance(()=>state.closed===1)
  assert.equal(f.host.tasks.size,0)
})

test('only an explicit inline launch accepts a public query and fragment',async t=>{
  const f=await local(t),address=url+'?q=rose+garden#plants'
  const open=(browserStart,browserOnly)=>f.start({browserStart,text:'Browse '+browserStart,browserOnly})
  await assert.rejects(open(address),{status:400})
  for(const suffix of ['?token=example','#login','?next=https://example.org/','?key=test']){
    await assert.rejects(open(url+suffix,true),{status:400})
  }
  await open(address,true)
  await f.wait('browser')
  assert.deepEqual(f.state.opened,[[address,'background']])
  assert(!JSON.stringify(f.hub.data).includes(address))
  await f.read('stop')
})

test('a www redirect offers an explicit fresh public tab without disclosing the redirected path',async t=>{
  const f=await local(t)
  f.state.redirect='https://www.example.org/other'
  await f.start({browserOnly:true})
  const consent=await f.wait('approval')
  assert.equal(consent.origin,'https://www.example.org')
  assert.equal(consent.action,'Open https://www.example.org/garden')
  assert(!JSON.stringify(consent).includes('/other'))
  assert.deepEqual(f.state.opened,[[url,'background']])
  await assert.rejects(f.respond(consent,'approve',{browserMode:'visible'}),{status:400})
  await f.respond(consent,'approve')
  const tab=await f.wait('browser')
  assert.equal(tab.canControl,true)
  assert.equal(tab.origin,consent.origin)
  assert.equal(f.hub.state('mac').browserSessions[0].browserOrigin,consent.origin)
  assert.deepEqual(f.state.opened,[[url,'background'],['https://www.example.org/garden','background']])
  assert.deepEqual(f.calls,[])
  await f.respond(tab,'continue')
  const question=await f.wait('question')
  f.state.text='Fresh roses'
  await f.respond(question,'answer',{answer})
  await f.wait()
  checkPrompt(f.calls)
  assert.equal(f.hub.data.chatRuns.length,1)
})

test('the paired host waits for the mirrored www approval and respects decline',async t=>{
  const {state,browser}=synthetic(t),f=await pairedBrowser(t,{browser,plan})
  state.redirect='https://www.example.org/other'
  const target=f.machine.id
  await f.actor.call('ask',{...task,...f.ids,target,browserOnly:true})
  const request=await f.wait('approval')
  assert.equal(request.machineId,target)
  assert.equal(request.origin,'https://www.example.org')
  await f.respond(request,'decline')
  await f.finish()
  assert.equal(state.opened.length,1)
  assert.deepEqual(f.calls,[])
  assert.deepEqual(f.source.hub.data.chatRuns,[])
  assert.deepEqual(f.destination.hub.data.chatRuns,[])
})

test('private www redirects do not offer a restart or expose a live surface',async t=>{
  const f=await local(t)
  f.state.redirect='https://www.example.org/login'
  await f.start({browserOnly:true})
  const step=await f.wait('browser')
  assert.equal(step.website,url)
  assert.equal(step.canControl,undefined)
  await f.respond(step,'continue')
  await f.wait()
  assert.deepEqual(f.calls,[])
  assert.deepEqual(f.hub.data.chatRuns,[])
})

test('a manual www restart survives a replaced document without repeating the address or consulting the agent',async t=>{
  const f=await local(t,{portal:true})
  f.state.redirect='https://www.example.org/other'
  f.state.inspect=(tab,n)=>{
    if(n===1) throw new Problem(409,'The page or control changed. Inspect the current tab again.')
    if(n===2) tab.serial++
  }
  const address=url+'?q=plants#spring'
  await f.start({browserOnly:true,text:'Browse '+address,browserStart:address})
  const consent=await f.wait('approval')
  await f.respond(consent,'approve')
  const tab=await f.wait('browser')
  assert.equal(tab.canControl,true)
  assert.deepEqual(f.state.scans,['owner','owner','owner'])
  assert.deepEqual(f.state.opened,[[address,'background'],['https://www.example.org/garden','background']])
  const result=await f.read('browserSurface',{handoffId:tab.id,input:{op:'inspect'}})
  assert.equal(result.view.text,f.state.text)
  assert.deepEqual(f.calls,[])
  await f.read('stop')
})

test('an approved www tab that navigates to a refusal displays only the HTTP status and the approved public link',async t=>{
  const f=await local(t)
  f.state.redirect='https://www.example.org/other'
  f.state.inspect=tab=>{
    tab.serial++
    tab.readable=false
    tab.status=403
    tab.page.url=()=>'https://www.example.org/rejected?marker=private'
    throw new Problem(409,'The page or control changed. Inspect the current tab again.')
  }
  await f.start({browserOnly:true})
  await f.respond(await f.wait('approval'),'approve')
  const tab=await f.wait('browser')
  assert.equal(tab.browserStatus,403)
  assert.match(tab.message,/HTTP 403/)
  assert.equal(tab.website,'https://www.example.org/garden')
  assert.equal(tab.canControl,undefined)
  assert.doesNotMatch(JSON.stringify(tab),/untrusted|rejected|marker|private|\/other/)
  assert.deepEqual(f.state.scans,['owner'])
  assert.equal(f.state.opened.length,2)
  assert.deepEqual(f.calls,[])
  await f.read('stop')
})

test('a paired site refusal during owner control ends the surface without transmitting page content',async t=>{
  const {state,browser}=synthetic(t),f=await pairedBrowser(t,{browser,plan})
  await f.actor.call('ask',{...task,...f.ids,target:f.machine.id,browserOnly:true})
  const tab=await f.wait('browser')
  assert.equal(tab.canControl,true)
  state.inspect=window=>{
    window.readable=false
    window.status=429
    window.serial++
    throw new Problem(409,'Page changed')
  }
  const {view}=await f.surface(tab,{op:'inspect'})
  assert.deepEqual(view,{private:true,text:'',controls:[],browserStatus:429})
  await f.respond(tab,'continue')
  const next=await f.wait('browser')
  assert.equal(next.browserStatus,429)
  assert.equal(next.website,url)
  assert.equal(next.canControl,undefined)
  assert(!JSON.stringify(f.packets).includes(state.text))
  assert.deepEqual(f.calls,[])
  await f.respond(next,'decline')
  await f.finish()
})

test('an unstable handback pauses for the owner, and a later same-site update retains a fresh manual tab',async t=>{
  const f=await local(t,{decision:()=>{
    f.state.window.serial++
    return plan()
  }})
  await f.start({browserOnly:true})
  const first=await f.wait('browser')
  f.state.inspect=(tab,n)=>{if(n<=4) tab.serial++}
  await f.respond(first,'continue')
  const review=await f.wait('browser')
  assert.notEqual(review.id,first.id)
  assert.equal(review.canControl,true)
  assert.match(review.message,/still changing/)
  assert.equal(f.calls.length,0)
  await f.respond(review,'continue')
  await f.respond(await f.wait('question'),'answer',{answer})
  assert.equal((await f.wait()).reply,plan().answer)
  const [tab]=f.hub.state('mac').browserSessions
  assert.equal(tab.browserTurnId,f.ids.turnId)
  const ids={chatId:tab.chatId,turnId:tab.turnId}
  assert.equal((await f.wait('browser',ids)).canControl,true)
  assert.equal(f.state.opened.length,1)
  assert.equal(f.calls.length,1)
  await f.read('stop',ids)
  assert.equal(f.state.closed,1)
})

test('manual startup caps unstable reads and fails closed when the approved origin changes',async t=>{
  const f=await local(t)
  f.state.inspect=tab=>{tab.serial++}
  await f.start({browserOnly:true})
  const tab=await f.wait('browser')
  assert.equal(tab.website,url)
  assert.equal(tab.canControl,undefined)
  assert.equal(f.state.scans.length,3)
  assert.equal(f.state.opened.length,1)
  await f.read('stop')
  f.state.inspect=tab=>{
    tab.serial++
    tab.status=403
    tab.readable=false
    tab.page.url=()=>'https://other.example.org/'
  }
  const ids={turnId:randomUUID(),chatId:randomUUID()}
  await f.start({...ids,browserOnly:true})
  const next=await f.wait('browser',ids)
  assert.equal(next.website,url)
  assert.equal(next.browserStatus,undefined)
  assert.equal(next.canControl,undefined)
  assert.equal(f.state.scans.length,4)
  assert.deepEqual(f.calls,[])
  await f.read('stop',ids)
})

test('two isolated background tabs make progress while a visible window is held',async t=>{
  const f=await local(t)
  await f.start()
  const visible=await f.wait('approval')
  await f.respond(visible,'approve',{browserMode:'visible'})
  await f.wait('browser')
  const backgrounds=[0,1].map(()=>({chatId:randomUUID(),turnId:randomUUID()}))
  await Promise.all(backgrounds.map(ids=>f.start(ids)))
  const wait=async(ids,kind)=>{
    for(let n=0;n<100;n++){
      const {session}=await f.read('status',ids)
      if(session.agent?.handoff?.kind===kind) return session.agent.handoff
      await delay(10)
    }
    assert.fail('No '+kind+' for background tab')
  }
  for(const ids of backgrounds){
    const approval=await wait(ids,'approval')
    assert.equal(approval.canOpenWindow,false)
    await f.respond(approval,'approve',ids)
  }
  const [first,second]=await Promise.all(backgrounds.map(ids=>wait(ids,'browser')))
  assert.deepEqual(f.state.opened.map(([,mode])=>mode),['visible','background','background'])
  await f.respond(first,'continue',backgrounds[0])
  await wait(backgrounds[0],'question')
  assert.equal((await wait(backgrounds[1],'browser')).id,second.id)
  await f.read('stop',backgrounds[0])
  assert.equal((await wait(backgrounds[1],'browser')).id,second.id)
  await f.read('stop',backgrounds[1])
  await f.read('stop')
})
