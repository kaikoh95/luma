// Synthetic controls only. No display, native input or external model access.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {fixture} from './cloud-fixture.js'

const control={signature:'1'.repeat(64),label:'Gallery',role:'tab'}
const next={signature:'3'.repeat(64),label:'Next',role:'button'}
const inspection={ok:true,scope:'2'.repeat(64),application:'Studio',controls:[control]}
const press={text:JSON.stringify({tool:'activate',input:'{"ref":1}',answer:''})}
const done={text:JSON.stringify({tool:'finish',input:'{}',answer:''})}
const goal='Choose the gallery in the sample'
async function setup(t,{inspect,activate=()=>({ok:true}),model=()=>press,automation=true,provider,
  frame=()=>({ok:true,image:'data:image/jpeg;base64,TEST'})}={}){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f
  const viewer=await f.pair('owner','web')
  const calls=[],inputs=[],controller=hub.assistance,chatId=randomUUID()
  const adapter=async cmd=>{
    calls.push(cmd)
    if(cmd.op==='inspect'){
      const pressed=calls.some(c=>c.op==='activate')
      return inspect?inspect(pressed):pressed?{...inspection,controls:[{...control,checked:true}]}:inspection
    }
    if(cmd.op==='activate') return activate()
    if(cmd.op==='frame') return frame()
    return {ok:true}
  }
  controller.adapter=Object.assign(adapter,{automation:true})
  const settings={enabled:true,runRevision:'fixture',provider}
  hub.agent.cache={workers:['worker:codex','worker:claude'].map(id=>({id,available:true,options:{desktopImages:true}}))}
  hub.agent.state=()=>settings
  hub.agent.callModel=(self,_,prompt,check,signal)=>{
    assert.equal(viewer.id,self)
    check()
    inputs.push(JSON.parse(prompt.user))
    return model(signal,inputs.length,prompt)
  }
  const host=(op,options={})=>controller.handle('mac',{op,id:controller.session?.id,...options})
  await host('access',{accountId:'owner',allow:true})
  const {session:{id}}=await viewer.call('assist',{op:'request',target:'mac'})
  await host('approve',{agent:true,automation})
  const call=(op,more={})=>viewer.call('assist',{op,id,chatId,...more})
  const status=()=>controller.status(viewer.id).session?.work
  const ready=async state=>{
    for(let i=0;i<150 && status()?.stage!==state;i++) await delay(10)
    assert.equal(status()?.stage,state)
  }
  return {call,host,ready,status,chatId,calls,settings,inputs,hub,viewer,cloud:f.cloud}
}
test('approved remote click uses the exact button once with no model or further steps',async t=>{
  const {call,ready,calls,inputs,status}=await setup(t,{inspect:pressed=>pressed?inspection:{...inspection,controls:[control,next]}})
  const text='Click “Next”'
  await assert.rejects(call('goal',{text}),{status:409})
  await call('frame')
  await call('goal',{text})
  await ready('complete')
  await assert.rejects(call('goal',{text}),{status:409})
  assert.equal(status().steps,1)
  assert.equal(status().result,'Window controls changed')
  assert.doesNotMatch(JSON.stringify(status()),/Gallery|Next|signature|scope/)
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','inspect','activate','inspect'])
  assert.deepEqual(calls[3],{op:'activate',scope:inspection.scope,signature:next.signature})
  assert.deepEqual(inputs,[])
})
test('a denied, missing, ambiguous, wrong-role or changed button never falls back to another choice',async t=>{
  let inspect
  const {call,ready,calls,inputs}=await setup(t,{inspect:()=>inspect()})
  await call('frame')
  for(const label of ['Allow','Trust','Trust This Computer','Delete'])
    await assert.rejects(call('goal',{text:'Click the '+label+' button'}),{status:403})
  assert.deepEqual(calls.map(c=>c.op),['frame'])
  const current={...inspection,controls:[control,next]}
  const other={...next,signature:'4'.repeat(64)}
  for(const states of [
    [inspection],
    [{...inspection,controls:[control,{...next,role:'tab'}]}],
    [{...inspection,controls:[next,other]}],
    [current,{...inspection,controls:[next,{...other,label:'NEXT'}]}],
    [current,{...inspection,controls:[other]}],
    [current,{...current,application:'Changed'}],
    [current,{...current,scope:'5'.repeat(64)}]
  ]){
    inspect=()=>states.shift()
    await call('goal',{text:'Tap button "Next"',chatId:randomUUID()})
    await ready('failed')
    assert.equal(states.length,0)
  }
  assert.deepEqual(inputs,[])
  assert(!calls.some(c=>c.op==='activate'))
})
test('a click cannot be retried after a lost reply or takeover during dispatch',async t=>{
  for(const takeover of [false,true]){
    const started=Promise.withResolvers(),pending=Promise.withResolvers()
    const {call,ready,calls,status,inputs}=await setup(t,{inspect:()=>({...inspection,controls:[next]}),
      activate:()=>{started.resolve();return pending.promise}})
    await call('frame')
    const text='Click the Next button'
    await call('goal',{text})
    await started.promise
    if(takeover){
      await call('takeover')
      pending.resolve({ok:true})
    }else pending.reject(new Error('Reply lost'))
    await ready(takeover?'stopped':'failed')
    await assert.rejects(call('resumeGoal'),{status:409})
    await assert.rejects(call('goal',{text}),{status:409})
    assert.equal(status().stage,takeover?'stopped':'failed')
    assert.equal(calls.filter(c=>c.op==='activate').length,1)
    assert.deepEqual(inputs,[])
  }
})
test('portal usage distinguishes a screen session from a routine plan',async t=>{
  const {call,hub,viewer,chatId,cloud}=await setup(t)
  await call('plan',{text:'Press tab'})
  const outline=randomUUID()
  hub.hasAI=()=>true
  hub.agent.metrics.install(async()=>({commands:['Note test']}))
  await cloud.handle(viewer.id,{op:'outline',data:{brief:'Remember test',chatId:outline}})
  const {metrics,devices}=await viewer.call('state')
  const work=id=>metrics.sessions.find(row=>row.id===id).work[0]
  assert.equal(work(chatId).kind,'desktop')
  assert.equal(work(chatId).target,devices.find(device=>device.id==='mac').name)
  assert.equal(work(outline).kind,'plan')
  assert.equal(work(outline).calls,1)
})
test('two model decisions activate one verified UI element, account for the chat and leave no prompt on disk',async t=>{
  const extra=['Delete forever','Publish','Password','Select account','Select account','Page 2325567','Private@fixture.example']
  const {call,status,ready,calls,inputs,chatId,hub,viewer}=await setup(t,{
    model:(_,i)=>i===1?press:done,
    inspect:pressed=>({...inspection,controls:[pressed?{...control,checked:true}:control,...extra.map((label,i)=>({...control,label,signature:String(i+2).repeat(64)}))]})
  })
  await assert.rejects(call('goal',{text:goal}),{status:409})
  await call('frame')
  await assert.rejects(call('goal',{text:'Enter my password'}),{status:400})
  await call('goal',{text:goal})
  await ready('complete')
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','inspect','activate','inspect','inspect'])
  assert.deepEqual(calls[3],{op:'activate',signature:control.signature,scope:inspection.scope})
  assert.equal(inputs.length,2)
  assert.deepEqual(inputs[0].controls,[{ref:1,label:'Gallery',role:'tab'}])
  assert.doesNotMatch(JSON.stringify(inputs),/signature|base64|TEST|scope|Password|Private|account|Delete|Publish/)
  assert.equal(status().steps,1)
  const rows=hub.agent.metrics.view(viewer.id).sessions.filter(r=>r.id===chatId)
  assert.equal(rows.length,1)
  assert.equal(rows[0].work[0].actor,'machine')
  assert.equal(rows[0].work[0].kind,'desktop')
  assert.equal(rows[0].work[0].target,hub.device('mac',viewer.id).name)
  hub.save()
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/Choose the gallery|Gallery|base64,TEST/)
})
test('a human taking over mid-decision cancels it and a handback inspects again',async t=>{
  const first=Promise.withResolvers()
  let signal
  const {call,ready,calls,inputs}=await setup(t,{model:(s,n)=>{
    if(n===1){signal=s;return first.promise}
    return n===2?press:done
  }})
  await call('frame')
  await call('goal',{text:goal})
  assert.ok(signal && !signal.aborted)
  const send=()=>call('input',{input:{op:'key',key:'tab'}})
  await assert.rejects(send(),{status:409})
  await assert.rejects(call('takeover',{chatId:randomUUID()}),{status:409})
  await call('takeover')
  assert.ok(signal.aborted)
  first.resolve(press)
  await ready('waiting')
  await send()
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','key'])
  await call('resumeGoal')
  await ready('complete')
  assert.ok(inputs[1].completed[0].includes('Human'))
  assert.equal(calls.filter(c=>c.op==='activate').length,1)
})
test('a requested handoff and task completion preserve the approved share while the original viewer stays connected',async t=>{
  const handoff={text:JSON.stringify({tool:'handoff',input:'{}',answer:''})}
  const {call,ready,host,hub,viewer}=await setup(t,{model:(_,n)=>n===1?handoff:n===2?press:done})
  const service=hub.assistance
  const {id,started}=service.session
  let now=started
  service.now=()=>now
  const stayConnected=async()=>{
    for(let i=0;i<5;i++){
      now+=4000
      await host('heartbeat')
      assert.deepEqual(await viewer.call('assist',{op:'heartbeat',target:'mac',id}),{ok:true})
    }
    assert.equal(service.status(viewer.id).session.id,id)
  }
  await call('frame')
  await call('goal',{text:goal})
  await ready('waiting')
  await stayConnected()
  await assert.rejects(call('resumeGoal'),{status:409})
  await call('frame')
  await call('resumeGoal')
  await ready('complete')
  await stayConnected()
  await call('stop')
  assert.equal(service.session,null)
})
test('an active task refreshes its own observation while the viewer is collapsed, never authorizing manual input',async t=>{
  const step=Promise.withResolvers()
  const {call,host,hub,viewer,calls,ready,status,inputs}=await setup(t,{model:(_,i)=>i===1?step.promise:done})
  const service=hub.assistance,{id,started}=service.session
  let now=started
  service.now=()=>now
  await call('frame')
  await call('goal',{text:goal})
  for(let i=0;i<3;i++){
    now+=4000
    await host('heartbeat')
    await viewer.call('assist',{op:'heartbeat',target:'mac',id})
  }
  const n=calls.length
  step.resolve(press)
  await ready('complete')
  assert.deepEqual(calls.slice(n).map(c=>c.op),['frame','inspect','activate','inspect','inspect'])
  assert.match(inputs[1].completed[0],/Tab selected/)
  assert.match(status().detail,/Tab selected.*Rechecked/)
  assert.equal(status().result,'Tab selected')
  assert.equal(service.session.frameAt,started)
  await assert.rejects(call('input',{input:{op:'key',key:'return'}}),{status:409})
  await assert.rejects(call('goal',{text:goal}),{status:409})
})
test('a task rechecks the result without replaying a click when the app is slow or unchanged',async t=>{
  for(const slow of [true,false]){
    let checks=0
    const {call,calls,status,ready,inputs}=await setup(t,{inspect:pressed=>{
      if(pressed && ++checks===2 && slow) return inspection
      return {...inspection,controls:[control,{...next,signature:String(5+checks).repeat(64)}]}
    }})
    await call('frame')
    await call('goal',{text:'Click “Next”'})
    await ready(slow?'complete':'failed')
    assert.equal(checks,slow?2:3)
    assert.equal(calls.filter(c=>c.op==='activate').length,1)
    assert.match(status().detail,slow?/controls changed/:/without a visible control change/)
    assert.equal(status().result,slow?'Window controls changed':undefined)
    assert.equal(inputs.length,0)
  }
})
test('the final decision rechecks the same approved controls and stops on takeover during verification',async t=>{
  for(const takeover of [true,false]){
    const pending=Promise.withResolvers(),started=Promise.withResolvers()
    let changed=false
    const {call,calls,ready,status}=await setup(t,{
      inspect:pressed=>pressed?{...inspection,controls:[{...control,checked:!changed}]}:inspection,
      model:(_,i)=>{if(i===1) return press;started.resolve();return pending.promise}
    })
    await call('frame')
    await call('goal',{text:goal})
    await started.promise
    assert.equal(status().result,undefined)
    if(takeover) await call('takeover')
    else changed=true
    pending.resolve(done)
    await ready('waiting')
    assert.equal(status().result,undefined)
    assert.equal(calls.filter(c=>c.op==='activate').length,1)
  }
})
test('Luma Intelligence resolves the selected image input from machine discovery, without making a trial prompt',async t=>{
  const f=await fixture()
  t.after(f.close)
  const runtime=f.hub.agent
  const workers=['worker:codex','worker:claude'].map(id=>({id,available:true,options:{desktopImages:true}}))
  runtime.cache={workers}
  for(const worker of workers){
    assert.equal(await runtime.imageInput(worker.id),true)
    worker.options.desktopImages=false
    assert.equal(await runtime.imageInput(worker.id),false)
    worker.available=false
    worker.options.desktopImages=true
    assert.equal(await runtime.imageInput(worker.id),false)
  }
  for(const id of ['claude','worker:gemini','phone:example','missing']) assert.equal(await runtime.imageInput(id),false)
  for(const provider of ['gemini','anthropic','xai','openai','ollama-custom']){
    const choice={provider,enabled:true,model:'example',local:false}
    f.hub.ai.agentModel=()=>choice
    assert.equal(await runtime.imageInput('current'),true)
    choice.inputModalities=['text']
    assert.equal(await runtime.imageInput('current'),false)
    choice.inputModalities=['text','image']
    choice.enabled=false
    assert.equal(await runtime.imageInput('current'),false)
  }
})

const photograph=n=>'data:image/jpeg;base64,'+Buffer.from([0xff,0xd8,0xff,n,0xff,0xd9]).toString('base64')
test('vision requires explicit opt-in on each supported goal and uses a new uncached screen for each decision',async t=>{
  const unsupported=await setup(t)
  await unsupported.call('frame')
  await assert.rejects(unsupported.call('goal',{text:goal,vision:true}),{status:403})
  let captures=0
  const seen=[],images=[]
  const {call,calls,hub,status,ready,inputs}=await setup(t,{provider:'worker:codex',
    frame:()=>({ok:true,image:photograph(++captures)}),
    model:(_,i,prompt)=>{
      seen.push(prompt)
      images.push(prompt.desktopImage)
      return i===1?press:done
    }})
  await call('frame')
  for(const options of [{text:goal,vision:'yes'},{text:'Click “Next”',vision:true}])
    await assert.rejects(call('goal',options),{status:403})
  await call('goal',{text:goal,vision:true})
  await ready('complete')
  assert.deepEqual(images,[photograph(2),photograph(3)])
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','frame','inspect','inspect','activate','inspect','frame','inspect','inspect'])
  assert.ok(seen.every(prompt=>!Object.hasOwn(prompt,'desktopImage')))
  await call('goal',{text:goal,chatId:randomUUID()})
  await ready('waiting')
  assert.equal(captures,3)
  assert.equal(images[2],undefined)
  hub.save()
  assert.doesNotMatch(JSON.stringify([status(),inputs,hub.assistance.session.task.work])+readFileSync(hub.file,'utf8'),/base64|\/9j\//)
})
test('an app change or takeover during capture discards the image before sending anything to a planner',async t=>{
  for(const takeover of [true,false]){
    const actual=Promise.withResolvers(),started=Promise.withResolvers()
    let captures=0
    const {call,calls,ready,inputs}=await setup(t,{provider:'worker:codex',
      frame:()=>{
        if(++captures===1) return {ok:true,image:photograph(1)}
        started.resolve()
        return actual.promise
      },
      inspect:()=>captures>1?{...inspection,controls:[control,next]}:inspection
    })
    await call('frame')
    await call('goal',{text:goal,vision:true})
    await started.promise
    if(takeover) await call('takeover')
    actual.resolve({ok:true,image:photograph(2)})
    await ready(takeover?'waiting':'failed')
    assert.equal(inputs.length,0)
    assert.ok(!calls.some(c=>c.op==='activate'))
  }
})
test('a visual provider error reports the failed step without sending to a second model or repeating input',async t=>{
  const {call,calls,ready,inputs,status}=await setup(t,{provider:'worker:claude',
    frame:()=>({ok:true,image:photograph(1)}),model:()=>{throw Error('provider diagnostics')}})
  await call('frame')
  await call('goal',{text:goal,vision:true})
  await ready('failed')
  assert.equal(inputs.length,1)
  assert.match(status().detail,/image support/)
  assert.doesNotMatch(JSON.stringify(status()),/diagnostics|jpeg/)
  assert(!calls.some(c=>c.op==='activate'))
})
test('an unavailable picture cannot silently fall back to text or reach the selected provider',async t=>{
  const {call,calls,ready,inputs}=await setup(t,{provider:'worker:codex'})
  await call('frame')
  await call('goal',{text:goal,vision:true})
  await ready('failed')
  assert.equal(inputs.length,0)
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','frame'])
})
test('a protected screen stops a visual task before sending an observation or pressing anything',async t=>{
  let count=0
  const {call,hub,viewer,calls,inputs}=await setup(t,{provider:'worker:codex',
    frame:()=>++count===1?{ok:true,image:photograph(1)}:{ok:false,screenReason:'locked'}})
  await call('frame')
  await call('goal',{text:goal,vision:true})
  for(let i=0;i<100 && hub.assistance.session;i++) await delay(5)
  assert.equal(hub.assistance.status(viewer.id).ended.reason,'locked')
  assert.equal(hub.assistance.session,null)
  assert.equal(inputs.length,0)
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','frame'])
})
test('the original visual goal alone keeps its opt-in on handback and text tasks cannot add vision at resume',async t=>{
  const handoff={text:JSON.stringify({tool:'handoff',input:'{}',answer:''})}
  let captures=0
  const images=[]
  const {call,ready,status}=await setup(t,{provider:'worker:claude',
    frame:()=>({ok:true,image:photograph(++captures)}),
    model:(_,i,prompt)=>{
      images.push(prompt.desktopImage)
      return i===2?press:i===3?done:handoff
    }})
  await call('frame')
  await call('goal',{text:goal,vision:true})
  await ready('waiting')
  assert.equal(status().vision,true)
  await assert.rejects(call('resumeGoal',{chatId:randomUUID()}),{status:409})
  await call('resumeGoal')
  await ready('complete')
  assert.equal(status().vision,undefined)
  const other={chatId:randomUUID()}
  await call('goal',{text:goal,...other})
  await ready('waiting')
  await assert.rejects(call('resumeGoal',{...other,vision:true}),{status:403})
  assert.deepEqual(images,[photograph(2),photograph(3),photograph(4),undefined])
})
test('a task that loses its active viewer lease cannot wake itself or click',async t=>{
  const pending=Promise.withResolvers()
  const {call,host,hub,calls}=await setup(t,{model:()=>pending.promise})
  const service=hub.assistance
  let now=service.session.started
  service.now=()=>now
  await call('frame')
  await call('goal',{text:goal})
  now+=8000
  await host('heartbeat')
  now+=8000
  pending.resolve(press)
  await delay(10)
  assert.equal(service.session,null)
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect'])
})
test('no autonomous input after a window change, replaced control, provider change or revoked session',async t=>{
  for(const change of ['app','control','provider','revoke']){
    let now=inspection
    const step=Promise.withResolvers()
    const {call,host,ready,calls,settings,status}=await setup(t,{model:()=>step.promise,inspect:()=>now})
    await call('frame')
    await call('goal',{text:goal})
    if(change==='app') now={...inspection,scope:'3'.repeat(64)}
    if(change==='control') now={...inspection,controls:[{...control,signature:'4'.repeat(64)}]}
    if(change==='provider') settings.runRevision='other'
    if(change==='revoke') await host('access',{accountId:'owner',allow:false})
    step.resolve(press)
    if(change==='revoke') assert.equal(status(),undefined)
    else await ready('failed')
    assert.equal(calls.filter(c=>c.op==='activate').length,0)
  }
})
test('a repeated selection pauses for a person, and approval for reviewed steps alone cannot start a task',async t=>{
  const restricted=await setup(t,{automation:false})
  await restricted.call('frame')
  await assert.rejects(restricted.call('goal',{text:goal}),{status:403})
  const {call,ready,calls}=await setup(t,{inspect:()=>inspection})
  await call('frame')
  await call('goal',{text:goal})
  await ready('waiting')
  assert.equal(calls.filter(c=>c.op==='activate').length,1)
  await call('stopGoal')
  await ready('stopped')
  await assert.rejects(call('resumeGoal'),{status:409})
})

test('desktop admission queues later chats, supports cancellation and order, and hands back from the host',async t=>{
  const planning=Promise.withResolvers(),entered=Promise.withResolvers()
  const {call,host,ready,calls,inputs,hub,viewer,chatId}=await setup(t,{model:(_,n)=>{
    if(n===1){entered.resolve();return planning.promise}
    return n===2 || n===4?press:done
  },inspect:()=>({...inspection,controls:[{...control,role:'checkbox',checked:calls.filter(c=>c.op==='activate').length%2===1}]})})
  const next=randomUUID(),cancelled=randomUUID(),last=randomUUID()
  await call('frame')
  const first=await call('goal',{text:goal})
  assert.equal(first.work.stage,'running')
  await entered.promise
  for(const id of [next,cancelled,last]){
    const {work}=await call('goal',{chatId:id,text:goal})
    assert.equal(work.stage,'queued')
  }
  await host('stopGoal',{chatId:cancelled})
  await host('moveGoal',{chatId:last,before:next})
  assert.deepEqual(hub.assistance.status(viewer.id).session.queue.map(task=>task.chatId),[last,next])
  assert.equal(calls.filter(c=>c.op==='inspect').length,1)
  await assert.rejects(call('input',{input:{op:'key',key:'tab'}}),{status:409})
  await host('takeover',{chatId})
  planning.resolve(press)
  await ready('waiting')
  assert.equal(inputs.length,1)
  await assert.rejects(host('resumeGoal',{chatId:next}),{status:409})
  await host('resumeGoal',{chatId})
  for(let n=0;n<200 && hub.assistance.status(viewer.id).session.work?.chatId!==next;n++) await delay(10)
  assert.equal(hub.assistance.status(viewer.id).session.work?.chatId,next)
  assert.equal(calls.filter(c=>c.op==='activate').length,2)
  assert.match(inputs[1].completed[0],/Human returned/)
})

test('an uncertain desktop press is observed before handback can choose another action',async t=>{
  const dispatched=Promise.withResolvers(),reply=Promise.withResolvers()
  const {call,ready,calls,inputs}=await setup(t,{activate:()=>{dispatched.resolve();return reply.promise},
    inspect:()=>inspection})
  await call('frame')
  await call('goal',{text:goal})
  await dispatched.promise
  await call('takeover')
  await assert.rejects(call('resumeGoal'),{status:409})
  reply.resolve({ok:true})
  for(let n=0;n<100;n++){
    try{await call('resumeGoal');break}
    catch(e){assert.equal(e.status,409);await delay(10)}
  }
  await ready('waiting')
  assert.equal(calls.filter(c=>c.op==='activate').length,1)
  assert.equal(calls.at(-1).op,'inspect')
  assert.equal(inputs.length,2)
})
