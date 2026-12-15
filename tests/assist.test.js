import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Assistance} from '../hub/assist.js'

function testSession(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-assist-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir)
  const account=hub.manage({op:'create',name:'Example'}).account.id
  const add=()=>hub.pair({name:'Example phone',platform:'ios',code:hub.createInvite(account).code,capabilities:['note']}).deviceId
  const a=add(),b=add(),calls=[]
  let now=Date.now()
  const adapter=async cmd=>{
    calls.push(cmd)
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
