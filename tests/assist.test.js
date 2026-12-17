import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Assistance} from '../hub/assist.js'

const match={ok:true,x:.25,y:.6,application:'Fixture Mail',signature:'1a'.repeat(32)}
const named={target:'mac',chatId:'screen-chat',text:'click "Compose"'}
function testSession(t,locate=()=>match){
  const dir=mkdtempSync(join(tmpdir(),'luma-assist-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir)
  const account=hub.manage({op:'create',name:'Example'}).account.id
  const add=()=>hub.pair({name:'Example phone',platform:'windows',code:hub.createInvite(account).code,capabilities:['note']}).deviceId
  const a=add(),b=add(),calls=[]
  let now=Date.now()
  const adapter=async (cmd,args,signal)=>{
    calls.push(cmd)
    if(cmd.op==='locate') return locate(signal)
    return {ok:true,image:'data:image/jpeg;base64,TEST'}
  }
  const service=new Assistance(hub,adapter,()=>now)
  const req=(who,op,params={})=>service.handle(who,{op,id:service.session?.id,...params})
  const grant=()=>req('mac','access',{accountId:account,allow:true})
  const start=async(agent=true)=>{
    await grant()
    await req(a,'request',{target:'mac'})
    await req('mac','approve',{agent})
    await req(a,'frame')
  }
  return {hub,account,service,req,grant,start,a,b,calls,advance:n=>now+=n}
}
test('screen sharing defaults to off, requires separate account and human consent, and enforces sender identity',async t=>{
  const {service,req,grant,a,b,account,calls}=testSession(t)
  assert.equal(service.status(a).canRequest,false)
  await assert.rejects(req(a,'request',{target:'mac'}),{status:403})
  await assert.rejects(req(a,'access',{accountId:account,allow:true}),{status:403})
  await grant()
  await req(a,'request',{target:'mac'})
  assert.equal(service.status(b).session,null)
  await assert.rejects(req(a,'approve'),{status:403})
  await assert.rejects(req(a,'frame'),{status:403})
  await req('mac','approve')
  await assert.rejects(req(b,'frame'),{status:403})
  await assert.rejects(req(a,'plan',{text:'Press tab'}),{status:403})
  await assert.rejects(req(a,'input',{input:{op:'key',key:'tab'}}),{status:409})
  assert.deepEqual(calls,[])
  await req(a,'frame')
  await req('mac','access',{accountId:account,allow:false})
  assert.equal(service.status(a).session,null)
  await assert.rejects(req(a,'frame'),{status:403})
})
test('an active viewer can refresh promptly without bypassing the frame rate guard',async t=>{
  const {start,req,a,calls,advance}=testSession(t)
  await start()
  advance(109)
  await assert.rejects(req(a,'frame'),{status:429})
  advance(1)
  await req(a,'frame')
  assert.deepEqual(calls.map(c=>c.op),['frame','frame'])
})
test('native input is bounded, plans require confirmation and cannot be replayed',async t=>{
  const {start,req,a,calls,hub}=testSession(t)
  await start()
  for(const input of [{op:'click',x:-1,y:0},{op:'key',key:'bad'},{op:'type',text:'a\nb'},{}])
    await assert.rejects(req(a,'input',{input}),{status:400})
  await req(a,'input',{input:{op:'click',x:.5,y:.3}})
  const {plan,steps}=await req(a,'plan',{text:'Type hello there then press tab'})
  assert.deepEqual(steps,['Type “hello there”','Press tab'])
  assert.equal(calls.length,2)
  await req(a,'run',{plan})
  await assert.rejects(req(a,'run',{plan}),{status:403})
  assert.deepEqual(calls.map(c=>c.op),['frame','click','type','key'])
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/hello there|base64/)
  await req('mac','stop',{id:undefined})
  await assert.rejects(req(a,'frame'),{status:403})
})
test('heartbeat loss, expiry and unpairing stop sessions without more input',async t=>{
  const {start,req,a,hub,advance,service}=testSession(t)
  await start()
  advance(9500)
  await assert.rejects(req(a,'frame'),{status:403})
  await start()
  advance(300001)
  assert.equal(service.status('mac').session,null)
  await start()
  hub.unpair(a)
  assert.equal(service.status('mac').session,null)
})
test('only the active viewer can keep a share alive away from the screen, without receiving pixels or authorizing input',async t=>{
  const {service,start,advance,req,a,b,calls}=testSession(t)
  await start()
  const {id,frameAt,viewer,until}=service.session
  const pulse=()=>req(a,'heartbeat',{target:'mac',id})
  advance(4000)
  for(const [who,params] of [[b,{target:'mac'}],[a,{target:b}],[a,{target:'mac',id:'previous'}],[a,{}]])
    await assert.rejects(req(who,'heartbeat',params),{status:403})
  assert.equal(service.session.viewer,viewer)
  for(let i=0;i<20;i++){
    await req('mac','heartbeat')
    assert.deepEqual(await pulse(),{ok:true})
    assert.deepEqual(await pulse(),{ok:true})
    advance(4000)
  }
  assert.ok(advance(0)>until)
  assert.equal(service.session.frameAt,frameAt)
  assert.deepEqual(calls,Array(21).fill({op:'frame'}))
  const input=()=>req(a,'input',{input:{op:'key',key:'tab'}})
  await assert.rejects(input(),{status:409})
  await req(a,'frame')
  await input()
  await req(a,'stop')
  await assert.rejects(pulse(),{status:403})
})
test('viewer heartbeats cannot substitute for host approval, the host indicator, or safe native screen checks',async t=>{
  const {service,start,advance,req,a,grant}=testSession(t)
  const pulse=()=>req(a,'heartbeat',{target:'mac'})
  await grant()
  await req(a,'request',{target:'mac'})
  await assert.rejects(pulse(),{status:403})
  await req('mac','approve')
  advance(6000)
  await pulse()
  advance(3001)
  await assert.rejects(pulse(),{status:403})
  assert.equal(service.session,null)
  await start()
  const {id}=service.session
  service.adapter=async()=>({ok:false,screenReason:'locked'})
  advance(4000)
  await assert.rejects(pulse())
  assert.equal(service.session,null)
  assert.deepEqual(service.status(a).ended,{id,target:'mac',reason:'locked'})
})
test('returning during a heartbeat gets a new frame without reusing the background image or queuing input',async t=>{
  const {service,start,advance,req,a}=testSession(t)
  await start()
  advance(4000)
  const check=Promise.withResolvers(),image='data:image/jpeg;base64,FOREGROUND'
  let reads=0
  service.adapter=async cmd=>{
    assert.equal(cmd.op,'frame')
    return ++reads===1?check.promise:{ok:true,image}
  }
  const pulse=req(a,'heartbeat',{target:'mac'})
  const visible=req(a,'frame')
  await assert.rejects(req(a,'input',{input:{op:'key',key:'tab'}}),{status:409})
  assert.equal(reads,1)
  check.resolve({ok:true,image:'data:image/jpeg;base64,BACKGROUND'})
  assert.deepEqual(await pulse,{ok:true})
  assert.deepEqual(await visible,{image})
  assert.equal(reads,2)
})
test('a revoked screen never returns an in-flight frame',async t=>{
  const {start,req,a,service,account,advance}=testSession(t)
  await start()
  advance(800)
  let finish
  service.adapter=()=>new Promise(done=>finish=done)
  const result=req(a,'frame')
  await req('mac','access',{accountId:account,allow:false})
  finish({ok:true,image:'data:image/jpeg;base64,TEST'})
  await assert.rejects(result,{status:403})
})

test('a named button review binds the exact native match, chat, requester and Mac without exposing the signature',async t=>{
  const {start,req,a,b,calls,hub,service,advance}=testSession(t)
  await start()
  await assert.rejects(req(a,'plan',{...named,target:b}),{status:403})
  await assert.rejects(req(b,'plan',named),{status:403})
  advance(6000)
  await assert.rejects(req(a,'plan',named),{status:409})
  assert.deepEqual(calls,[{op:'frame'}])
  await req(a,'frame')
  const review=await req(a,'plan',named)
  assert.deepEqual(calls.at(-1),{op:'locate',label:'Compose'})
  assert.deepEqual(review,{plan:review.plan,expires:advance(0)+30000,
    steps:['Click “Compose” in Fixture Mail'],marker:{x:match.x,y:match.y}})
  assert.ok(review.plan)
  const run={target:'mac',chatId:named.chatId,plan:review.plan}
  await assert.rejects(req(a,'run',{...run,target:b}),{status:403})
  await assert.rejects(req(b,'run',run),{status:403})
  await assert.rejects(req(a,'run',{...run,chatId:'another-chat'}),{status:409})
  await assert.rejects(req(a,'run',{plan:review.plan}),{status:409})
  assert.deepEqual(calls.map(c=>c.op),['frame','frame','locate'])
  assert(!JSON.stringify(service.status(a)).includes(match.signature))
  await req(a,'run',run)
  await assert.rejects(req(a,'run',run),{status:403})
  assert.deepEqual(calls.slice(3),[{op:'pressLabel',label:'Compose',signature:match.signature}])
  const saved=readFileSync(hub.file,'utf8')
  for(const privateValue of ['Compose',match.signature,match.application,review.plan]) assert(!saved.includes(privateValue))
})

test('the named review expires at 30 seconds even with fresh frames and host heartbeats',async t=>{
  const {start,req,a,calls,advance,service}=testSession(t)
  await start()
  const {plan}=await req(a,'plan',named)
  for(let i=0;i<6;i++){
    advance(5000)
    await req('mac','heartbeat')
    await req(a,'frame')
  }
  assert.equal(service.status(a).session.active,true)
  await assert.rejects(req(a,'run',{plan,chatId:named.chatId}),{status:409})
  assert(!calls.some(c=>c.op==='pressLabel'))
})

test('no permission, invalid or ambiguous matches and mixed named steps never produce input',async t=>{
  let response=match
  const {start,req,a,calls}=testSession(t,()=>response)
  await start(false)
  await assert.rejects(req(a,'plan',named),{status:403})
  await req('mac','stop')
  await start()
  for(const text of ['Click “Allow”','Tap “Trust”','click "Compose" then type hello','press tab then click Compose','click "Compose','click "'+'a'.repeat(97)+'"'])
    await assert.rejects(req(a,'plan',{...named,text}),{status:400})
  assert.deepEqual(calls.map(c=>c.op),['frame','frame'])
  const {plan}=await req(a,'plan',named)
  for(const invalid of [{ok:false},{signature:'short'},{x:-.1},{y:NaN},{application:'  '},{application:'App\nName'}]){
    response={...match,...invalid}
    await assert.rejects(req(a,'plan',named),{status:409})
  }
  await assert.rejects(req(a,'run',{plan,chatId:named.chatId}),{status:403})
  assert(calls.every(c=>c.op==='frame'||c.op==='locate'))
})

test('revoking access aborts an outstanding lookup and drops even a late valid match',async t=>{
  const pending=Promise.withResolvers()
  let signal
  const {start,req,a,calls,account,service}=testSession(t,current=>{signal=current;return pending.promise})
  await start()
  const lookup=req(a,'plan',named)
  assert.equal(signal.aborted,false)
  await req('mac','access',{accountId:account,allow:false})
  assert.equal(signal.aborted,true)
  pending.resolve(match)
  await assert.rejects(lookup,{status:403})
  assert.equal(service.status(a).session,null)
  assert.deepEqual(calls.map(c=>c.op),['frame','locate'])
})

test('manual input supersedes a completed review and an in-flight lookup',async t=>{
  const pending=Promise.withResolvers()
  let defer=false
  const {start,req,a,calls}=testSession(t,()=>defer?pending.promise:match)
  await start()
  const manual=()=>req(a,'input',{input:{op:'key',key:'tab'}})
  const {plan}=await req(a,'plan',named)
  await manual()
  await assert.rejects(req(a,'run',{plan,chatId:named.chatId}),{status:403})
  defer=true
  const lookup=req(a,'plan',named)
  await manual()
  pending.resolve(match)
  await assert.rejects(lookup,{status:409})
  assert.deepEqual(calls.map(c=>c.op),['frame','locate','key','locate','key'])
})

test('discard invalidates only the selected review and cannot remove a newer one',async t=>{
  const {start,req,a,calls}=testSession(t)
  await start()
  const review=async()=>({chatId:named.chatId,plan:(await req(a,'plan',named)).plan})
  const first=await review()
  await req(a,'discard',first)
  await assert.rejects(req(a,'run',first),{status:403})
  const second=await review()
  await req(a,'discard',first)
  await req(a,'discard',{...second,chatId:'other'})
  await req(a,'run',second)
  assert.deepEqual(calls.map(c=>c.op),['frame','locate','locate','pressLabel'])
})

test('a button that moved since review stops sharing without a fallback click',async t=>{
  const {start,req,a,service}=testSession(t)
  await start()
  const {plan}=await req(a,'plan',named)
  const attempted=[]
  service.adapter=async command=>{
    attempted.push(command)
    return {ok:false,error:'The button changed.'}
  }
  await assert.rejects(req(a,'run',{plan,chatId:named.chatId}),{status:409})
  assert.equal(service.status(a).session,null)
  assert.deepEqual(attempted,[{op:'pressLabel',label:'Compose',signature:match.signature}])
})

test('ordinary key sequences and polite key requests stay on the original review path',async t=>{
  const {start,req,a,calls}=testSession(t)
  await start()
  assert.deepEqual((await req(a,'plan',{text:'Press tab then type Hello'})).steps,['Press tab','Type “Hello”'])
  assert.deepEqual((await req(a,'plan',{text:'Please press tab'})).steps,['Press tab'])
  assert.deepEqual(calls,[{op:'frame'}])
})

test('only the exact viewer can reuse the latest identical frame in the current live session',async t=>{
  const {start,req,advance,a,b,service,hub}=testSession(t)
  await start()
  advance(500)
  const first=await req(a,'frame',{frameTag:''})
  assert.match(first.image,/^data:image\/jpeg/)
  assert.match(first.frameTag,/^[a-f0-9-]{36}$/)
  advance(500)
  await assert.rejects(req(b,'frame',{frameTag:first.frameTag}),{status:403})
  const second=await req(a,'frame',{frameTag:first.frameTag})
  assert.deepEqual(second,{frameTag:first.frameTag,unchanged:true})
  advance(500)
  assert.deepEqual(await req(a,'frame',{frameTag:'unexpected'}),first)
  advance(500)
  assert.deepEqual(await req(a,'frame'),{image:first.image})
  assert(!JSON.stringify(hub.data).includes(first.frameTag))
  await req(a,'stop')
  await start()
  advance(500)
  const fresh=await req(a,'frame',{frameTag:first.frameTag})
  assert.notEqual(fresh.frameTag,first.frameTag)
  assert.equal(fresh.image,first.image)
  advance(500)
  const image='data:image/jpeg;base64,DIFFERENT'
  service.adapter=async()=>({ok:true,image})
  const next=await req(a,'frame',{frameTag:fresh.frameTag})
  assert.notEqual(next.frameTag,fresh.frameTag)
  assert.equal(next.image,image)
  advance(500)
  assert.deepEqual(await req(a,'frame',{frameTag:next.frameTag}),{unchanged:true,frameTag:next.frameTag})
})

test('an approved screen stays live across hours only while both endpoints stay present',async t=>{
  const {service,start,advance,req,a}=testSession(t)
  await start()
  const {id,started,until}=service.status(a).session
  assert.equal(started,advance(0))
  for(let i=0;i<1500;i++){
    advance(5000)
    await req('mac','heartbeat')
    await req(a,'frame')
  }
  const live=service.status(a).session
  assert.equal(live.id,id)
  assert.equal(live.started,started)
  assert.ok(live.until>until && live.until>advance(0))
  await req(a,'input',{input:{op:'key',key:'tab'}})
  for(let i=0;i<3;i++){
    advance(5000)
    await req('mac','heartbeat')
  }
  advance(1)
  assert.equal(service.status(a).session,null)
  await assert.rejects(req(a,'frame',{id}),{status:403})
})

test('only a current participant receives a native interruption and it expires within 45s',async t=>{
  const {service,hub,account,req,start,a,b,advance}=testSession(t)
  await start()
  const {id}=service.session
  await req('mac','stop',{screenReason:'asleep'})
  const expected={id,target:'mac',reason:'asleep'}
  assert.deepEqual(service.status(a).ended,expected)
  assert.deepEqual(service.status('mac').ended,expected)
  assert.equal(service.status(b).ended,undefined)
  assert(!JSON.stringify(hub.data).includes(id))
  advance(45000)
  assert.equal(service.status(a).ended,undefined)
  await start()
  await assert.rejects(req('mac','stop',{id,screenReason:'locked'}),{status:403})
  assert(service.session.active)
  await req(a,'stop',{screenReason:'capture'})
  assert.equal(service.status('mac').ended,undefined)
  await start()
  await req('mac','stop',{screenReason:'private string'})
  assert.equal(service.status(a).ended,undefined)
  await start()
  const current=service.session.id
  service.adapter=async()=>({ok:false,screenReason:'locked',error:'private title'})
  advance(500)
  await assert.rejects(req(a,'frame'),error=>error.status===409 && error.screenReason==='locked' && !error.message.includes('private'))
  assert.deepEqual(service.status(a).ended,{id:current,target:'mac',reason:'locked'})
  await req('mac','access',{allow:false,accountId:account})
  assert.equal(service.status(a).ended,undefined)
  await req('mac','access',{allow:true,accountId:account})
  assert.equal(service.status(a).ended,undefined)
  await req(a,'request',{target:'mac'})
  assert.equal(service.status(a).ended,undefined)
  service.close()
})
