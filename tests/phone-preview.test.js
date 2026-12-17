import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {fixture} from './cloud-fixture.js'

// Synthetic JPEG header + padded scan. Image decoding is exercised using a
// real canvas JPEG in the desktop and encrypted portal interaction tests.
const photo=n=>Buffer.concat([Buffer.from('ffd8ffc0000b0800a0012001011100ffda0008010100003f00','hex'),
  Buffer.alloc(n,19),Buffer.from('ffd9','hex')]).toString('base64')
const image=photo(14800)
async function open(t,platform='ios',local=false){
  const f=await fixture()
  t.after(f.close)
  const phone=await f.pair('owner',platform,'Travel phone',{phoneScreen:true})
  const web=await f.pair('owner','web','Travel viewer')
  const viewer=local?'mac':web.id
  const send=(path,data)=>local?Promise.resolve().then(()=>path==='ask'?f.hub.sessions.ask(viewer,data):
    f.hub.sessions.handle(viewer,data)):web.call(path,data)
  const ask={chatId:randomUUID(),turnId:randomUUID(),target:phone.id,text:'Set a 5 minute timer'}
  const {job}=await send('ask',ask)
  assert.equal(job.target,phone.id)
  const request={chatId:ask.chatId,turnId:ask.turnId,jobId:job.id}
  const path='jobs/'+job.id+'/resolve'
  const reply=data=>phone.call(path,data)
  const claim=()=>reply({status:'running',approval:job.approvedUntil})
  const read=extra=>send('sessions',{op:'phonePreview',...request,...extra})
  const screen=()=>send('sessions',{op:'requestPhoneScreen',...request})
  const publish=extra=>phone.call('sessions',{op:'phoneFrame',jobId:job.id,image,...extra})
  return {...f,phone,web,viewer,send,ask,job,request,claim,reply,read,screen,publish}
}

for(const platform of ['ios','android']) test(platform+' owner task frames stay ephemeral and belong to one turn',async t=>{
  const {phone,claim,reply,read,publish,request,pair,hub,dir,wire}=await open(t,platform,platform==='android')
  const other=await pair('owner','web','Second viewer')
  const otherPhone=await pair('owner','ios','Other phone')
  await assert.rejects(publish(),{status:404})
  assert.deepEqual(await read(),{preview:null})
  assert.equal((await claim()).job.previewAllowed,true)
  assert.equal(hub.data.jobs[0].previewAllowed,undefined)
  await assert.rejects(publish({image:'data:text/html,bad'}),{status:400})
  await assert.rejects(publish({image:photo(15000)}),{status:400})
  await assert.rejects(otherPhone.call('sessions',{op:'phoneFrame',jobId:request.jobId,image}),{status:404})
  assert.deepEqual(await publish(),{ok:true})
  await assert.rejects(publish(),{status:429})
  const {preview}=await read()
  assert.equal(preview.image,image)
  assert(preview.live && preview.ageMs>=0)
  await assert.rejects(read({turnId:randomUUID()}),{status:404})
  await assert.rejects(read({jobId:randomUUID()}),{status:404})
  await assert.rejects(other.call('sessions',{op:'phonePreview',...request}),{status:404})
  await reply({status:'done',result:'Timer started'})
  assert.equal((await read()).preview.live,false)
  assert(Number.isFinite(Date.parse(hub.data.jobs[0].finishedAt)))
  for(const data of [hub.data,wire,await phone.call('state'),hub.state('mac')]) assert(!JSON.stringify(data).includes(image))
  assert(!readFileSync(join(dir,'luma.json'),'utf8').includes(image))
  await phone.call('sessions',{op:'phoneFrame',jobId:request.jobId,stop:true})
  assert.deepEqual(await read(),{preview:null})
  await assert.rejects(publish(),{status:404})
})

test('short task receipts may beat the first preview, late frames cannot restart it',async t=>{
  const {hub,claim,reply,publish,read}=await open(t)
  await claim()
  await reply({status:'done',result:'Timer started'})
  await publish()
  assert.equal((await read()).preview.live,false)
  hub.data.jobs[0].finishedAt=new Date(Date.now()-13000).toISOString()
  await assert.rejects(publish(),{status:409})
  assert.deepEqual(await read(),{preview:null})
})

test('explicit native screen session is separate, sender bound, reusable across turns and ends on Stop or unpair',async t=>{
  const {phone,web,pair,ask,send,claim,reply,publish,request,read,screen,hub,dir}=await open(t)
  const other=await pair('owner','web','Second viewer')
  const spare=await pair('owner','android','Second phone',{phoneScreen:true})
  assert.equal((await web.call('state')).devices.find(d=>d.id===phone.id).phoneScreen,true)
  assert.equal((await phone.call('state')).phoneScreen,undefined)
  await claim()
  await publish({image:photo(210)})
  const {screen:pending}=await screen()
  assert.equal(pending.state,'requested')
  assert.equal((await screen()).screen.id,pending.id)
  const status=(await phone.call('state')).phoneScreen
  assert.equal(status.id,pending.id)
  assert.equal(status.viewer,'Travel viewer')
  assert(!status.image && !status.chatId)
  const id=status.id
  assert.equal((await other.call('state')).phoneScreen,undefined)
  assert.equal((await spare.call('state')).phoneScreen,undefined)
  assert.equal((await read()).preview,null)
  const frame={op:'phoneScreen',id,action:'frame',image,scope:'app'}
  const stop={op:'phoneScreen',id,action:'stop'}
  await assert.rejects(other.call('sessions',stop),{status:404})
  await assert.rejects(spare.call('sessions',frame),{status:404})
  await assert.rejects(web.call('sessions',{...frame,image:photo(410)}),{status:403})
  await assert.rejects(phone.call('sessions',{...frame,scope:'unknown'}),{status:400})
  await phone.call('sessions',frame)
  await assert.rejects(phone.call('sessions',{...frame,scope:'screen'}),{status:400})
  const current=await read()
  assert.equal(current.screen.scope,'app')
  assert.equal(current.preview.image,image)
  assert.equal((await read({heartbeat:true})).preview,null)
  await reply({status:'done',result:'Timer started'})
  await send('ask',{...ask,turnId:randomUUID(),previousTurnId:ask.turnId,text:'Set a 2 minute timer'})
  assert.equal((await read()).preview.live,true)
  const state=await web.call('state')
  assert.equal(state.phoneScreen.rootChatId,request.chatId)
  assert.equal(state.phoneScreen.state,'sharing')
  assert.equal(state.phoneScreen.jobId,request.jobId)
  assert(!JSON.stringify(state).includes(image))
  assert(!readFileSync(join(dir,'luma.json'),'utf8').includes(image))
  await web.call('sessions',stop)
  assert.equal((await read()).screen,undefined)
  await assert.rejects(phone.call('sessions',frame),{status:404})
  const again=await screen()
  assert.notEqual(again.screen.id,id)
  await phone.call('sessions',{...stop,id:again.screen.id})
  assert.equal((await read()).screen,undefined)
  await screen()
  hub.unpair(phone.id)
  assert.equal((await web.call('state')).phoneScreen,undefined)
  await assert.rejects(read(),{status:404})
})

test('discovery controls native sharing without granting access',async t=>{
  const {phone,web,screen,read}=await open(t)
  await phone.call('resources',{capabilities:['timer']})
  await assert.rejects(screen(),{status:409})
  await phone.call('resources',{capabilities:['timer'],phoneScreen:true})
  const {screen:{id}}=await screen()
  assert.equal((await web.call('state')).phoneScreen.id,id)
  await phone.call('resources',{phoneScreen:false})
  assert.equal((await read()).screen,undefined)
  assert.equal((await web.call('state')).phoneScreen,undefined)
})
