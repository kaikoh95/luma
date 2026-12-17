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
async function setup(t,{inspect=()=>inspection,activate=()=>({ok:true}),model=()=>press,automation=true}={}){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f
  const viewer=await f.pair('owner','web')
  const calls=[],inputs=[],controller=hub.assistance,chatId=randomUUID()
  const adapter=async cmd=>{
    calls.push(cmd)
    if(cmd.op==='inspect') return inspect()
    if(cmd.op==='activate') return activate()
    if(cmd.op==='frame') return {ok:true,image:'data:image/jpeg;base64,TEST'}
    return {ok:true}
  }
  controller.adapter=Object.assign(adapter,{automation:true})
  const settings={enabled:true,runRevision:'fixture'}
  hub.agent.state=()=>settings
  hub.agent.callModel=(self,_,prompt,check,signal)=>{
    assert.equal(viewer.id,self)
    check()
    inputs.push(JSON.parse(prompt.user))
    return model(signal,inputs.length)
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
  const {call,ready,calls,inputs,status}=await setup(t,{inspect:()=>({...inspection,controls:[control,next]})})
  const text='Click “Next”'
  await assert.rejects(call('goal',{text}),{status:409})
  await call('frame')
  await call('goal',{text})
  await ready('complete')
  await assert.rejects(call('goal',{text}),{status:409})
  assert.equal(status().steps,1)
  assert.doesNotMatch(JSON.stringify(status()),/Gallery|Next|signature|scope/)
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','inspect','activate'])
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
    inspect:()=>({...inspection,controls:[control,...extra.map((label,i)=>({...control,label,signature:String(i+2).repeat(64)}))]})
  })
  await assert.rejects(call('goal',{text:goal}),{status:409})
  await call('frame')
  await assert.rejects(call('goal',{text:'Enter my password'}),{status:400})
  await call('goal',{text:goal})
  await ready('complete')
  assert.deepEqual(calls.map(c=>c.op),['frame','inspect','inspect','activate','inspect'])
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
  const {call,ready,calls}=await setup(t)
  await call('frame')
  await call('goal',{text:goal})
  await ready('waiting')
  assert.equal(calls.filter(c=>c.op==='activate').length,1)
  await call('stopGoal')
  await ready('stopped')
  await assert.rejects(call('resumeGoal'),{status:409})
})
