import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from '../hub/server.js'

const call=(tool,input={})=>({tool,input:JSON.stringify(input),answer:''})
const finish={tool:'finish',input:'{}',answer:'Completed the fixture.'}
const url='https://example.com/guide'
const browse=(op,extra={})=>call('browser',{op,...extra})
const open=browse('open',{url})
async function setup(t,decisions){
  const dir=mkdtempSync(join(tmpdir(),'luma-live-')),prompts=[],actions=[],visits=[]
  const browser={detect:()=>'/fixture',fetch:async u=>{visits.push(u.href);return 'Synthetic content'},windows:0,
    async open(){
      this.windows++
      return {check:()=>{},close:()=>{this.windows--},render:async()=>({title:'Synthetic article',
        text:'Marker headline '+'🐚'.repeat(630)+' Article ending',links:[{label:'Article two',url:new URL('/more',url)}]})}
    }}
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],hostPlatform:'macos',sample:()=>({cores:4}),
    catalog:{apps:['Calendar'],browsers:['Safari']},providerKey:null,providerFetch:async()=>Response.json({models:[]}),
    think:async(input,args)=>{
      if(args[0]==='--check') return {available:true}
      prompts.push(JSON.parse(input.text))
      return decisions[prompts.length-1]||finish
    },
    execute:async input=>{actions.push(input);return {ok:true,result:'Opened in the fixture'}},
    agentOptions:{browser,receiptTimeout:1800,scanCLI:async()=>[],scanApps:async()=>[],scanWorkers:async()=>[]}})
  const {hub}=app,{agent,sessions}=hub
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const settings=await agent.handle('mac',{op:'set',enabled:true,provider:'current',consent:true})
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  const handle=(op,data={})=>sessions.handle('mac',{...turn,op,...data})
  const run=(text='Help prepare a briefing',extra={},job)=>sessions.ask('mac',{...turn,agent:true,target:'mac',text,...extra},job)
  const prompt=async kind=>{
    for(let n=0;n<250;n++){
      const {session,result}=handle('status')
      const item=session.agent?.handoff
      if(item?.kind===kind) return item
      if(result) assert.fail('Finished before '+kind+' request: '+result.reply)
      await delay(8)
    }
    assert.fail('Expected '+kind)
  }
  const respond=(item,decision,answer)=>handle('respond',{handoffId:item.id,decision,...(answer?{answer}:{})})
  const disk=()=>readFileSync(hub.file,'utf8')
  return {browser,settings,run,handle,prompt,respond,hub,turn,prompts,visits,actions,disk}
}

test('live follow-up resumes the same model turn without storing prompt or raw answer',async t=>{
  const f=await setup(t,[call('askUser',{question:'Choose a marker colour?'})])
  const result=f.run()
  const item=await f.prompt('question')
  assert.equal(item.message,'Choose a marker colour?')
  assert.deepEqual(f.settings.interactive,['askUser','browser'])
  assert(f.prompts[0].interactive.some(([id])=>id==='askUser'))
  assert.throws(()=>f.respond(item,'answer','Verification code 778812'),{status:400})
  f.respond(item,'answer','Celadon fixture')
  const final=await result
  assert.equal(final.session.turnId,f.turn.turnId)
  assert.equal(final.session.state,'complete')
  assert.match(f.prompts[1].observations,/Celadon fixture/)
  assert.doesNotMatch(f.disk()+JSON.stringify(final),/Celadon fixture|marker colour/)
  assert.equal(f.prompts.length,2)
})

test('a declined page never launches or sends a request, and cannot be retried by the model',async t=>{
  const f=await setup(t,[open,open])
  const result=f.run()
  const item=await f.prompt('approval')
  assert.equal(item.origin,'https://example.com')
  assert(item.action.includes(url))
  assert.equal(f.browser.windows,0)
  f.respond(item,'decline')
  assert.match((await result).reply,/declined/)
  assert.equal(f.browser.windows,0)
  assert.deepEqual(f.visits,[])
  assert.equal(f.prompts.length,1)
})

test('public reader follows current references only, paginates Unicode, waits and closes',async t=>{
  const f=await setup(t,[open,browse('read',{offset:700}),browse('links'),browse('follow',{ref:'p1-1'}),
    browse('follow',{ref:'p1-1'}),browse('handoff')])
  const result=f.run('Open https://example.com/guide and summarize the article')
  f.respond(await f.prompt('approval'),'approve')
  const review=await f.prompt('browser')
  assert.equal(f.browser.windows,1)
  assert.deepEqual(f.visits,[url,'https://example.com/more'])
  assert.match(f.prompts[1].observations,/Marker headline/)
  assert.match(f.prompts[2].observations,/Article ending/)
  assert.match(f.prompts[3].observations,/p1-1 Article two/)
  assert.match(f.prompts[5].observations,/exact reference/)
  assert(!f.prompts[1].availableTools.some(([id])=>id==='machines.act'))
  assert(!f.prompts[1].interactive.some(([id])=>id==='askUser'))
  f.respond(review,'continue')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.equal(f.browser.windows,0)
  assert.doesNotMatch(f.disk()+JSON.stringify(final),/Marker headline|Article ending|Article two/)
  assert.deepEqual(f.actions,[])
})

test('a page cannot cause a device action even if the model asks for one',async t=>{
  const f=await setup(t,[open,call('machines.act',{command:'Open Calendar'}),browse('links')])
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  await result
  assert.match(f.prompts[2].observations,/Choose a tool/)
  assert.deepEqual(f.actions,[])
  assert.equal(f.browser.windows,0)
})

test('Stop closes the visible reader and retires a pending handoff',async t=>{
  const f=await setup(t,[open,browse('handoff')])
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  const review=await f.prompt('browser')
  f.handle('stop')
  assert.equal((await result).session.state,'stopped')
  assert.throws(()=>f.respond(review,'continue'),{status:409})
  assert.equal(f.browser.windows,0)
})

test('no browser capability on another target or headless host, no interactive prompts in schedules',async t=>{
  const f=await setup(t,[finish,finish,finish])
  const {hub}=f
  const code=hub.createInvite('owner').code
  const target=hub.pair({code,name:'Test phone',platform:'android',capabilities:['note']}).deviceId
  await f.run(undefined,{target})
  f.browser.detect=()=>undefined
  await f.run(undefined,{turnId:randomUUID()})
  await f.run(undefined,{turnId:randomUUID()},{id:randomUUID(),name:'Scheduled task'})
  assert.deepEqual(f.prompts.map(p=>p.interactive?.map(([id])=>id)),[['askUser'],['askUser'],undefined])
})


test('a real browser action receipt can lead to a manual step without sharing a browser session',async t=>{
  const f=await setup(t,[call('machines.act',{command:'Open https://example.com/guide'}),call('waitForUser')])
  const result=f.run('Help me check a public website')
  for(let n=0;n<120 && !f.hub.data.jobs.length;n++) await delay(8)
  const job=f.hub.data.jobs[0]
  assert.equal(job.action,'open_url')
  if(job.status==='pending') await f.hub.resolve('mac',job.id,{status:'running'})
  const item=await f.prompt('browser')
  assert(f.prompts[1].interactive.some(([id])=>id==='waitForUser'))
  assert.match(item.message,/private information/)
  assert.throws(()=>f.respond(item,'continue','unwanted data'),{status:400})
  f.respond(item,'continue')
  assert.equal((await result).session.state,'complete')
  assert.match(f.prompts[2].observations,/private and unverified/)
  assert.equal(f.actions.length,1)
  assert.deepEqual(f.visits,[])
})

test('two active turns cannot share a reader and a stopped turn releases its window',async t=>{
  const f=await setup(t,[open,browse('handoff'),open])
  const first=f.run()
  f.respond(await f.prompt('approval'),'approve')
  await f.prompt('browser')
  const second=await f.run(undefined,{chatId:randomUUID(),turnId:randomUUID()})
  assert.match(second.reply,/different chat/)
  assert.deepEqual(f.visits,[url])
  f.handle('stop')
  await first
  assert.equal(f.browser.windows,0)
})
