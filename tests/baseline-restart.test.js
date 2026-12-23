// Step 2's addition to Contract G: restart() and model.next(script). Nothing here is live: the model is scripted,
// every fixture is made up and no request leaves this process.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {cloudExchange} from '../hub/cloud.js'
import {handleOrganizer} from '../hub/organizer.js'
import {answerText} from './baseline/scripted-provider.js'
import {bootCoordinator} from './baseline/coordinator.js'

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function booted(t,options){
  const dir=mkdtempSync(join(tmpdir(),'luma-restart-'))
  let c
  t.after(async()=>{
    await c?.close()
    rmSync(dir,{recursive:true,force:true})
  })
  c=await bootCoordinator({dir,...options})
  return Object.assign(c,{dir})
}
const greeting=extra=>({chatId:randomUUID(),turnId:randomUUID(),text:'hi',target:'mac',agent:true,luma:true,modelFirst:true,background:true,...extra})
const rowOf=(c,input)=>c.app.hub.data.chatRuns.find(run=>run.turnId===input.turnId)
async function turn(c,input=greeting()){
  await c.app.hub.sessions.ask('mac',input)
  for(const from=performance.now();;await wait(5)){
    const row=rowOf(c,input)
    if(row && row.state!=='queued' && row.state!=='running') return row
    if(performance.now()-from>10000) throw new Error('The turn did not finish.')
  }
}
const headers=c=>({authorization:'Bearer '+c.token,'content-type':'application/json'})
async function status(url,init){
  const response=await fetch(url,init)
  await response.arrayBuffer()
  return response.status
}

test('restart keeps the folder, the token and the stored turns',async t=>{
  const c=await booted(t,{notes:[{text:'A made-up note'}]}),{token,url,app}=c,input=greeting()
  assert.equal((await turn(c,input)).state,'complete')
  await c.marks()
  await c.restart()
  assert.ok(existsSync(c.dir))
  assert.equal(c.token,token)
  assert.notEqual(c.app,app)
  assert.equal(await status(c.url+'/v1/state',{headers:headers(c)}),200)
  // The old listener is closed. A new one may take its port again.
  if(url!==c.url) await assert.rejects(fetch(url+'/v1/state'))
  assert.ok(rowOf(c,input)?.reply===answerText,'the stored turn is gone')
  assert.ok(await c.noteText(0)==='A made-up note','the stored note changed')
  assert.ok(!(await c.marks()).some(mark=>mark.kind==='ask'),'marks still hold the old ask')
  // The saved connection still opens: the key store is the same one.
  assert.equal((await turn(c)).state,'complete')
  const counts=await c.counts()
  assert.equal(counts.modelCalls,2)
  assert.equal(typeof counts.lateSaves,'number')
  assert.ok((await c.marks()).some(mark=>mark.kind==='ask'),'the new coordinator is not marked')
  // And a second time.
  await c.restart()
  assert.ok(rowOf(c,input),'the stored turn is gone after a second restart')
  assert.equal((await turn(c)).state,'complete')
  assert.equal((await c.counts()).modelCalls,3)
})

test('close still deletes the folder',async t=>{
  const c=await booted(t)
  await c.restart()
  const beam=c.app.hub.beams.socketDir
  await c.close()
  assert.ok(!existsSync(c.dir))
  if(beam) assert.ok(!existsSync(beam))
  await c.close()
})

test('a new script answers the calls that follow and no earlier one',async t=>{
  const c=await booted(t,{model:{times:[300],script:[]}}),{hub}=c.app,first=greeting()
  await hub.sessions.ask('mac',first)
  for(let i=0;i<400 && !(await c.counts()).modelCalls;i++) await wait(5)
  assert.equal((await c.counts()).modelCalls,1,'the first call was not made')
  c.model.next([{kind:'invalid'},{kind:'invalid'}])
  for(let i=0;i<400 && ['queued','running'].includes(rowOf(c,first).state);i++) await wait(5)
  assert.equal(rowOf(c,first).state,'complete','the call already made took the new script')
  assert.equal((await turn(c)).state,'failed','the call that followed did not take the new script')
  c.model.next([])
  assert.equal((await turn(c)).state,'complete')
  // The script stays through a restart, and can be replaced on the new coordinator.
  await c.restart()
  c.model.next([{kind:'invalid'},{kind:'invalid'}])
  assert.equal((await turn(c)).state,'failed')
})

// Its own limit: the two files start and end several coordinators, and take far longer on a busy machine.
test('step 1\'s own harness tests still pass',{timeout:420000},async()=>{
  const env={...process.env}
  delete env.NODE_TEST_CONTEXT
  const files=['baseline-coordinator.test.js','baseline-turn.test.js'].map(name=>fileURLToPath(new URL(name,import.meta.url)))
  const {stdout}=await promisify(execFile)(process.execPath,['--test','--test-timeout=60000','--test-reporter=tap',...files],
    {env,timeout:400000,maxBuffer:8*2**20})
  assert.match(stdout,/^# fail 0$/m)
  assert.match(stdout,/^# cancelled 0$/m)
})

test('a restart during a turn lets no late save reach the folder',async t=>{
  const c=await booted(t,{model:{times:[500],script:[]}}),{hub}=c.app,input=greeting()
  await hub.sessions.ask('mac',input)
  for(let i=0;i<400 && !(await c.counts()).modelCalls;i++) await wait(5)
  await c.restart()
  const file=()=>createHash('sha256').update(readFileSync(c.app.hub.file)).digest('hex')
  // Past the time the old model call would have answered.
  await wait(700)
  assert.notEqual(rowOf(c,input)?.state,'complete')
  const before=file(),{lateSaves,stateWrites}=await c.counts()
  // What a turn that ends late does: it changes what it holds and saves.
  hub.data.notes.push({id:randomUUID(),text:'Late words',createdAt:new Date().toISOString()})
  hub.save()
  assert.equal(file(),before)
  const after=await c.counts()
  assert.equal(after.lateSaves,lateSaves+1)
  assert.equal(after.stateWrites,stateWrites)
})

test('a restart waits for the old asks and fails after its limit',async t=>{
  const slow=await booted(t)
  let settled=false
  slow.app.hub.agent.run=async()=>{
    await wait(400)
    settled=true
    return {reply:'late'}
  }
  const asked=slow.app.hub.sessions.ask('mac',greeting({background:false}))
  await slow.restart()
  assert.ok(settled,'restart did not wait for the old ask')
  await asked

  const stuck=await booted(t)
  stuck.app.hub.agent.run=()=>new Promise(()=>{})
  stuck.app.hub.sessions.ask('mac',greeting({background:false})).catch(()=>{})
  const from=performance.now()
  await assert.rejects(stuck.restart(),/5,000 ms/)
  const ms=performance.now()-from
  assert.ok(ms>=4990 && ms<8000,'restart gave up after '+Math.round(ms)+' ms')
  await stuck.close()
  assert.ok(!existsSync(stuck.dir))
})

test('the three outside paths are closed again after a restart',async t=>{
  // Every request that would leave this process is recorded and refused, so an open path still runs nothing.
  const real=globalThis.fetch,left=[]
  globalThis.fetch=(url,init)=>{
    if(String(url).startsWith('http://127.0.0.1:')) return real(url,init)
    left.push(new URL(String(url)).host)
    return Promise.reject(new TypeError('fetch failed'))
  }
  t.after(()=>{globalThis.fetch=real})

  const key=randomBytes(32).toString('base64url'),deliveries=new Map()
  let c,publicKey
  const relay=async r=>{
    if(r.op==='register') return {key,expires:Date.now()+86400000}
    if(r.op==='send'){
      const id=randomUUID()
      await c.app.cloud.process({id,pinHash:createHash('sha256').update(r.pin).digest('hex'),box:r.box},key)
      return deliveries.get(id)
    }
    if(r.op==='result') deliveries.set(r.id,{box:r.box})
    if(r.op==='provisionUniverse') publicKey=r.publicKey
    return r.op==='receive'?{tasks:[]}:{ok:true}
  }
  c=await booted(t,{relay})
  await c.restart()
  const {hub}=c.app
  // Looked at before either is called: without them a call would run the real program or reach the real portal.
  assert.ok(Object.hasOwn(hub.agent,'perform'),'the Shortcuts tool is open')
  assert.ok(Object.hasOwn(hub.assistance.link.link,'pair'),'the linked pair route is open')

  c.model.next([{kind:'json',value:{tool:'shortcuts.list',input:'{"query":""}',answer:''}}])
  assert.equal((await turn(c)).state,'complete')
  // The tool is offered on a Mac only. There it answers and the model is asked again.
  if(process.platform==='darwin') assert.equal((await c.counts()).modelCalls,2)

  const link=await c.invite('x'.repeat(43))
  const elsewhere='luma://pair?url=https://10.0.0.1:1&code='+'c'.repeat(43)+'&pin='+'a'.repeat(64)
  for(const address of [link,elsewhere])
    assert.equal(await status(c.url+'/v1/linked/pair',{method:'POST',headers:headers(c),body:JSON.stringify({link:address,name:'Made-up Mac'})}),503)

  // Only a paired page that holds the owner workspace of a signed-in coordinator may enrol.
  const invited=new URL(link).searchParams,pinHash=createHash('sha256').update(invited.get('pin')).digest('hex')
  const page=await cloudExchange({pin:invited.get('pin')},'pair',Buffer.from(JSON.stringify({code:invited.get('code'),
    name:'Portal page',platform:'web',capabilities:['note','timer']})),relay)
  await c.app.cloud.process({id:randomBytes(16).toString('hex'),pinHash,
    storage:{op:'bind',pool:randomBytes(16).toString('hex'),access:randomBytes(48).toString('base64url')}},key)
  hub.data.cloud.machineId='33333333-3333-4333-8333-333333333333'
  const {challenge}=await hub.universe.enrollment(page.deviceId,{op:'start'})
  const project={url:'https://madeupbaseline.supabase.co',publishableKey:'sb_publishable_madeupbaseline'}
  const subject='44444444-4444-4444-8444-444444444444',exp=Math.floor(Date.now()/1000)+600
  const part=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
  const jwt=[part({alg:'none'}),part({sub:subject,iss:project.url+'/auth/v1',role:'authenticated',exp}),'s'.repeat(43)].join('.')
  const wrapper=await crypto.subtle.importKey('spki',Buffer.from(publicKey,'base64url'),{name:'RSA-OAEP',hash:'SHA-256'},false,['wrapKey'])
  const envelope=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt'])
  const iv=randomBytes(12)
  const sealed=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('luma.universe.enroll.v1:'+challenge)},envelope,
    Buffer.from(JSON.stringify({jwt,scope:project.url+'/auth/v1/'+subject,project,expires:exp*1000})))
  const enrolled=await hub.universe.enrollment(page.deviceId,{op:'finish',challenge,
    key:Buffer.from(await crypto.subtle.wrapKey('raw',envelope,wrapper,{name:'RSA-OAEP'})).toString('base64url'),
    box:Buffer.concat([iv,Buffer.from(sealed)]).toString('base64url'),dataKey:randomBytes(32).toString('base64url')
  }).then(()=>'enrolled',error=>error.status)
  assert.equal(enrolled,403)
  assert.deepEqual(left,[])
})

// Today's AI preview of a note (hub/note-previews.js): it takes the model's words as they are, with no schema.
async function preview(c){
  const {hub}=c.app,metrics=hub.sessions.metrics
  const ask=data=>handleOrganizer(hub,'mac',data,metrics)
  const {notes}=await ask({kind:'notes',op:'list'}),{writing}=await ask({kind:'notes',op:'draft'})
  const [{id,version}]=notes,requestId=randomUUID()
  const writer=writing.machines[0].providers.find(provider=>provider.id===writing.machines[0].provider)
  await ask({op:'previewStart',id,version,requestId,mode:'brief',provider:writer.id,
    revision:writer.revision,text:await c.noteText(0),consent:true})
  for(const from=performance.now();;await wait(5)){
    const {preview:row}=await ask({op:'previewRead',id,requestId})
    if(row.state!=='running') return row
    if(performance.now()-from>10000) throw new Error('The preview did not finish.')
  }
}

test('a text line is answered as it stands, at boot and after model.next',async t=>{
  // Braces, quotes, a backslash and line breaks: JSON around it, or a reading of it as JSON, would change the bytes.
  const atBoot='# A made-up plan\n\n{"text":"not an envelope"}\n- [ ] {braces} and a \\ backslash\n\n```\n{ a: [1] }\n```'
  const later='{\n  "value": "made up"\n}\nthen a second line'
  for(const connection of ['openai','anthropic','gemini']){
    const c=await booted(t,{connection,notes:[{text:'A made-up note'}],
      model:{times:[0],script:[{kind:'text',value:atBoot,usage:{input:100,output:20,cached:0}}]}})
    const first=await preview(c)
    assert.equal(first.state,'complete',connection)
    assert.ok(first.text===atBoot,connection+' did not give back the text of the boot script')
    c.model.next([{kind:'text',value:later}])
    const second=await preview(c)
    assert.ok(second.text===later,connection+' did not give back the text of the new script')
  }
})
