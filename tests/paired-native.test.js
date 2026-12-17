// Two disposable hubs linked by an in-memory encrypted relay. The planner and
// native task responses are synthetic. No tools or real devices are involved.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {pairedBrowser} from './paired-browser-fixture.js'
import {PairedAgents} from '../hub/paired-agents.js'
import {reviewProof} from '../hub/paired-browser.js'

const worker={id:'worker:codex',name:'Codex agent',kind:'worker',external:true}
const manual={kind:'manual',message:'Check the attached phone.'}
const approval={kind:'approval',message:'This installs a local build on the selected device.',action:'Install Luma on the attached phone'}
const question={kind:'question',message:'Which phone should I use?'}
const request=input=>({id:randomUUID(),nativeStep:true,...input})

async function pairedNative(t,{desktop,steps}){
  const f=await pairedBrowser(t,{desktop,browser:{detect:()=>false}})
  const {agent}=f.destination.hub,invocations=[]
  agent.scanWorkers=async()=>[{...worker,detected:true,available:true}]
  agent.worker=async()=>({text:JSON.stringify({tool:'native.run',input:{},answer:''})})
  agent.taskRunner=async(id,prompt,signal,choice,progress,review)=>{
    invocations.push({id,prompt})
    const pending=steps[invocations.length-1]
    const text=typeof pending==='function'?await pending(review):
      pending?'LUMA_WAIT '+JSON.stringify(pending):'Verified the example build.\nLUMA_OUTCOME {"status":"verified","observed":"Read the installed build identifier"}'
    return {text,usage:{input:5,output:3}}
  }
  await agent.scan()
  await agent.handle('mac',{op:'set',enabled:true,provider:worker.id,consent:true,workerConsent:true})
  await f.poll()
  const target=f.machine.id
  const catalog=await f.actor.call('agent',{op:'chatProviders',target})
  assert.equal(catalog.host,target)
  assert.equal(catalog.defaultProvider,worker.id)
  await f.actor.call('ask',{target,...f.ids,text:'Check and install the example build',agent:true,
    modelFirst:true,luma:true,background:true,agentChoice:{id:worker.id,revision:catalog.revision}})
  return {...f,invocations}
}

test('paired native decisions return to the originating portal chat once and preserve the selected worker',async t=>{
  const f=await pairedNative(t,{steps:[manual,question,approval]})
  const first=await f.wait('manual')
  assert.equal(first.machineId,f.machine.id)
  assert.equal(first.machine,'Study')
  assert.equal(first.nativeStep,true)
  assert.equal(first.message,manual.message)
  assert.equal(first.canRequestScreen,undefined)
  const update=f.packets.find(p=>p.data.update?.native).data.update
  assert.deepEqual(update.native,{id:update.native.id,nativeStep:true,...manual})
  assert.notEqual(first.id,update.native.id)
  await assert.rejects(f.respond(update.native,'continue'),{status:409})
  await assert.rejects(f.respond(first,'approve'),{status:400})
  assert.equal(f.invocations.length,1)
  await f.respond(first,'continue')
  await assert.rejects(f.respond(first,'continue'),{status:409})
  const next=await f.wait('question')
  assert.equal(next.nativeStep,true)
  assert.equal(next.message,question.message)
  assert(f.packets.every(p=>!p.data.update?.prompt))
  const packet=f.packets.find(p=>p.data.update?.native?.kind==='question').data.update
  const fake={id:packet.id,handoffId:packet.native.id,decision:'answer',answer:'Wrong phone'}
  f.host.respond([fake,{...fake,proof:'stale'}])
  assert.equal(f.host.update().native.id,packet.native.id)
  await f.respond(next,'answer',{answer:'The blue phone'})
  const commit=await f.wait('approval')
  assert.equal(commit.action,approval.action)
  assert.equal(commit.nativeStep,true)
  assert.equal(f.invocations.length,3)
  assert.match(f.invocations[2].prompt,/The blue phone/)
  await f.respond(commit,'approve')
  assert.equal((await f.finish()).reply,'Verified the example build.')
  assert.equal(f.invocations.length,4)
  assert(f.invocations.every(row=>row.id===worker.id))
  assert.equal(f.calls.length,0)
  assert.doesNotMatch(JSON.stringify(f.source.wire),/attached phone|blue phone|nativeStep/)
})

test('a desktop user can review a live command on a paired machine without starting a second worker',async t=>{
  const command={kind:'approval',action:'xcrun devicectl list devices',message:'Check for a connected phone.'}
  const f=await pairedNative(t,{desktop:true,steps:[async review=>{
    assert.deepEqual(await review(command),{decision:'approve'})
    return 'Checked device list.\nLUMA_OUTCOME {"status":"verified","observed":"Read the current device list"}'
  }]})
  const pending=await f.wait('approval')
  assert.equal(pending.action,command.action)
  assert.equal(pending.machine,'Study')
  await f.respond(pending,'approve')
  assert.equal((await f.finish()).reply,'Checked device list.')
  assert.equal(f.invocations.length,1)
})

test('a selected paired provider sends Luma product work back to the owner coordinator',async t=>{
  const f=await pairedBrowser(t,{browser:{detect:()=>false}})
  const remote=f.destination.hub
  remote.agent.scanWorkers=async()=>[{...worker,detected:true,available:true}]
  remote.agent.worker=async(_id,prompt)=>{
    const request=JSON.parse(prompt.user)
    assert.match(request.goal,/A single paired note/)
    assert(request.availableTools.some(([name])=>name==='notes.create'))
    return {text:JSON.stringify({tool:'notes.create',input:{text:'A single paired note'},answer:''})}
  }
  await remote.agent.scan()
  await remote.agent.handle('mac',{op:'set',enabled:true,provider:worker.id,consent:true,workerConsent:true})
  await f.poll()
  const target=f.machine.id
  const catalog=await f.actor.call('agent',{op:'chatProviders',target})
  const turn={...f.ids,target,text:'Save a Luma note: A single paired note',agent:true,modelFirst:true,luma:true,
    background:true,agentChoice:{id:worker.id,revision:catalog.revision}}
  await f.actor.call('ask',turn)
  const result=await f.finish()
  assert.equal(result.reply,'Saved a new note in Luma.')
  assert.deepEqual(remote.data.notes,[])
  assert.deepEqual(f.source.hub.data.notes.map(note=>note.text),['A single paired note'])
  assert.deepEqual((await f.actor.call('ask',turn)).lumaAction,result.lumaAction)
  assert.equal(f.source.hub.data.notes.length,1)
})

test('a lost native decision asks for fresh review, and a tampered action or decline never resumes the paired worker',async t=>{
  const f=await pairedNative(t,{desktop:true,steps:[approval]})
  const first=await f.wait('approval')
  const update=f.packets.find(p=>p.data.update?.native).data.update
  const {id,native}=update
  const answer={id,handoffId:native.id,decision:'approve',proof:reviewProof(id,native)}
  f.host.respond([{...answer,proof:reviewProof(id,{...native,action:'Other action'})},
    {...answer,decision:'continue'},{...answer,browserMode:'visible'}])
  assert.equal(f.host.update().native.id,native.id)
  let dropped=false
  const call=f.link.call
  f.link.call=async(...args)=>{
    const packet=await call(...args)
    if(!dropped && packet.answers){
      assert.deepEqual(packet.answers,[answer])
      dropped=true
      return {...packet,answers:[]}
    }
    return packet
  }
  await f.respond(first,'approve')
  const retry=await f.wait('approval')
  assert(dropped)
  assert.notEqual(first.id,retry.id)
  await f.respond(retry,'decline')
  assert.match((await f.finish()).reply,/declin/i)
  assert.equal(f.invocations.length,1)
})

test('withdrawing a paired machine cancels the waiting turn and its controls',async t=>{
  const f=await pairedNative(t,{steps:[manual]})
  const first=await f.wait('manual')
  f.link.info.hostGoals=false
  await f.poll()
  await assert.rejects(f.respond(first,'continue'),{status:409})
  assert.equal(f.host.tasks.size,0)
  assert.equal((await f.read('status')).session.agent.handoff,undefined)
  assert.equal(f.invocations.length,1)
})

test('only negotiated worker chats can request native decisions and each review binds the original details',async t=>{
  const target=randomUUID(),device={id:target,platform:'macos',accountId:'owner'}
  const machines=new PairedAgents({clipOwner:()=>device})
  t.after(()=>machines.close())
  const revision='a'.repeat(64)
  for(const [nativeV1,kind,chat] of [[false,'worker',true],[true,'model',true],[true,'worker',false],[true,'worker',true]]){
    const identity={instance:randomUUID(),revision}
    const poll=data=>machines.poll(target,{...identity,...data})
    poll({providers:[{...worker,kind}],defaultProvider:worker.id,chatV1:true,nativeV1})
    let seen
    const run=machines.run({target,id:worker.id,chat,providerRevision:revision},'Check build',new AbortController().signal,
      {native:async(details,signal)=>{seen={details,signal};return {decision:'approve'}}})
    const {task}=poll()
    const enabled=nativeV1 && kind==='worker' && chat
    assert.equal(!!task.nativeV1,enabled)
    const native=request(approval)
    const update={id:task.id,native:{...native,machine:'Wrong name',machineId:'mac',canControl:true}}
    poll({update})
    if(enabled){
      assert.deepEqual(seen.details,{nativeStep:true,...approval})
      update.native.action='Different action'
      assert.equal(poll({update}).answers,undefined)
      assert(seen.signal.aborted)
    }else assert.equal(seen,undefined)
    await assert.rejects(run,{status:409})
  }
})
