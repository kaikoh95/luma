import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Metrics} from '../hub/metrics.js'

test('per-chat usage persists, isolates accounts and never stores model text or charges for local work',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-usage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{think:async()=>({action:'chat',reply:'sample response'})})
  const meter=new Metrics(hub)
  const account=hub.manage({op:'create',name:'Another member'}).account.id
  const self=hub.pair({code:hub.createInvite(account).code,platform:'windows',capabilities:['note'],name:'Test'}).deviceId
  const chat=randomUUID()
  const ask=(self,id,text)=>meter.track(self,id,'Chat',()=>hub.ask(self,{text}))
  await ask('mac',chat,'Note stored locally')
  assert.equal(meter.view('mac').total.input,0)
  await ask('mac',chat.toUpperCase(),'sample question')
  await ask('mac',randomUUID(),'sample question')
  await ask(self,chat,'sample question')
  await hub.think({text:'a draft'},['--write'],{owner:'mac',chatId:chat})
  const {sessions,total}=meter.view('mac')
  assert.equal(total.requests,3)
  assert.equal(total.calls,3)
  assert.equal(total.cost,0)
  assert.equal(sessions.length,2)
  assert.equal(sessions[0].calls,2)
  assert.equal(sessions[0].id,chat)
  assert.ok(total.input>0 && total.output>0)
  assert.equal(meter.view(self).total.requests,1)
  assert.doesNotMatch(JSON.stringify(hub.data.usage),/sample|draft|stored locally/)
  assert.deepEqual(new Metrics(new Hub(dir)).view('mac').total,total)
})
test('each call snapshots its settings, keeps confirmed overrides and clears them on a subsequent unknown selection',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-usage-snapshot-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir),meter=new Metrics(hub),id=randomUUID()
  const run=async(agent,options,call)=>meter.track('mac',id,'Chat',async()=>{
    meter.startRun('mac',id,agent)
    await meter.agent('mac',{provider:'claude',local:false,options},{},call)
  })
  const first={},settings={model:'alias',effort:'low',permissions:{default:'plan'},private:'hidden'}
  await run(first,settings,async()=>{
    assert.deepEqual(first.execution,{model:'alias',effort:'low',permission:'plan'})
    settings.effort='high'
    return {text:'hidden',usage:{input:100,output:5},execution:{model:'sonnet-v3',reported:{model:true},private:'hidden'}}
  })
  const expected={model:'sonnet-v3',effort:'low',permission:'plan',reported:{model:true}}
  assert.deepEqual(first.execution,expected)
  const data=new Metrics(new Hub(dir)).view('mac')
  assert.deepEqual(data.sessions[0].execution,expected)
  assert.equal(data.total.models[0].model,'Claude Code · sonnet-v3')
  assert(!('execution' in data.total.models[0]))
  assert(!JSON.stringify(data).includes('hidden'))
  await run({},undefined,async()=>({text:'done'}))
  assert.equal(meter.view('mac').sessions[0].execution,undefined)
  assert.deepEqual(first.execution,expected)
})

test('recent usage is bounded while all-time counts are retained',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-usage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir)
  const meter=new Metrics(hub)
  for(let i=0;i<255;i++) await meter.track('mac',randomUUID(),'Chat',async()=>({}))
  const data=meter.view('mac')
  assert.equal(data.total.requests,255)
  assert.equal(data.sessions.length,250)
  assert.equal(data.actors[0].requests,255)
})

test('Chat and Agent charge provider reports once per invocation, including rejected replies and late completions',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-tally-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const model={local:false,provider:'claude',rates:{input:3,output:15}}
  const first=Promise.withResolvers()
  const hub=new Hub(dir,{think:async()=>first.promise})
  hub.ai={info:()=>model,rates:()=>model.rates}
  const meter=new Metrics(hub),id=randomUUID()
  let a,b
  const wait=meter.track('mac',id,'Chat',async()=>{
    a=meter.startRun('mac',id)
    await hub.think({text:'prompt never persisted'})
  })
  const charge={input:28,output:11,cached:6,cacheWrite:2}
  await meter.track('mac',id,'Chat',async()=>{
    b=meter.startRun('mac',id)
    await assert.rejects(meter.agent('mac',model,{},async()=>{
      throw Object.assign(Error('bad result'),{usage:charge,reportedCost:0.025})
    }),/bad result/)
    await meter.agent('mac',model,{},async()=>({usage:charge,reportedCost:0}))
  })
  first.resolve({usage:charge,reportedCost:0.125,reply:'private reply'})
  await wait
  assert.equal(a.calls,1)
  assert.equal(a.reportedUSD,0.125)
  assert.equal(b.calls,2)
  assert.equal(b.failed,1)
  assert.equal(b.reportedCosts,2)
  const {total,sessions,timeline,actors}=meter.view('mac')
  assert.equal(sessions[0].work.length,1)
  assert.equal(sessions[0].work[0].requests,2)
  for(const item of [total,sessions[0],total.models[0],sessions[0].models[0],timeline.days[0],actors[0],sessions[0].work[0]]){
    assert.equal(item.input+item.output,117)
    assert.equal(item.cached,18)
    assert.equal(item.cacheWrite,6)
    assert.equal(item.reportedCosts,3)
    assert.equal(item.reportedUSD,0.15)
    assert.equal(item.cost,0.15)
    assert.equal(item.unpriced,0)
    assert.equal(item.measured,3)
  }
  assert.equal(total.requests,2)
  assert.equal(sessions.length,1)
  assert.deepEqual(new Metrics(new Hub(dir)).view('mac').total,total)
  assert.doesNotMatch(JSON.stringify(hub.data.usage),/prompt never persisted|private reply/)
})

test('paired reports are cumulative, including failed attempts, across retries, late updates and older chats',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-cumulative-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir),meter=new Metrics(hub),id=randomUUID(),target=randomUUID()
  const legacy={calls:4,requests:3,input:23,output:2}
  hub.data.usage.owner={total:{...legacy},sessions:[{sender:'mac',category:'Chat',id,...legacy}]}
  assert.equal(meter.view('mac').sessions[0].work[0].actor,'earlier')
  const selection={name:'Peer worker',target,external:true}
  const turn={target,luma:true,chatSelection:selection}
  let usage,report
  await meter.track('mac',id,'Chat',()=>{
    usage=meter.startRun('mac',id)
    report=meter.pairedRecorder('mac',selection)
    const failure={failed:1,unavailable:1,missingUsage:1,external:1,requests:1}
    report(failure)
    report(failure)
    report({calls:1,input:300})
    assert.equal(usage.calls,0)
    assert.equal(usage.failed,1)
  },{turn})
  await meter.track('mac',id,'Chat',()=>meter.agent('mac',{provider:'ollama',local:true},{},
    async()=>({usage:{input:3,output:4}})),{turn:{luma:true,target:'mac'}})
  const result={calls:1,failed:1,unavailable:1,missingUsage:1,external:2,input:11,output:5,requests:1}
  report(result,{model:'peer-v1'})
  report(result,{model:'peer-v1'})
  const {sessions:[row],actors,total}=new Metrics(new Hub(dir)).view('mac')
  assert.equal(row.requests,5)
  assert.equal(row.input,37)
  assert.equal(total.calls,6)
  assert.equal(usage.requests,1)
  assert.equal(usage.calls,1)
  assert.deepEqual(actors.map(a=>[a.actor,a.requests,a.calls,a.failed]),[['earlier',3,4,0],['machine',1,1,1],['luma',1,1,0]])
  assert.equal(row.work[0].model,'Peer worker · peer-v1')
  assert.equal(row.work[0].updatedAt,row.updatedAt)
  assert(!JSON.stringify(row.work).includes(target),'A removed machine should not be identifiable')
  for(const key of ['calls','input','output','failed','requests','unavailable','external'])
    assert.equal(row.work.reduce((sum,item)=>sum+item[key],0),total[key])
})

test('long delegated chats retain their parent and every counter when older models roll up',async()=>{
  const hub={identity:()=>({id:'owner'}),data:{},save(){}}
  const meter=new Metrics(hub),chat=randomUUID(),parentChatId=randomUUID()
  const turn={parentChatId,target:'mac'}
  for(let i=0;i<24;i++){
    const provider={provider:'ollama',model:'local-'+i}
    await meter.track('mac',chat,'Chat',()=>meter.agent('mac',provider,{},
      async()=>({usage:{input:2,output:1}})),{turn})
  }
  const {sessions:[row]}=meter.view('mac')
  assert.equal(row.work.length,8)
  assert(row.work.every(item=>item.actor==='delegated' && item.parentChatId===parentChatId))
  assert.equal(row.work.reduce((sum,item)=>sum+item.calls,0),24)
  assert.equal(row.work.reduce((sum,item)=>sum+item.requests,0),24)
  assert.equal(row.work[0].model,'Ollama · local-23')
  assert(!meter.view('another').sessions[0].work.some(item=>item.parentChatId))
})

test('visual desktop tasks count reported tokens without estimating a charge from the image bytes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-visual-usage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir),meter=new Metrics(hub)
  const provider={provider:'openai',local:false,rates:{input:1,output:2}}
  const query={user:'Choose a tab',desktopImage:'data:image/jpeg;base64,'+'A'.repeat(1000)}
  for(const usage of [undefined,{input:20,output:15}])
    await meter.track('mac',randomUUID(),'Chat',()=>meter.agent('mac',provider,query,async()=>({text:'Next',usage})))
  const {total}=meter.view('mac')
  assert.equal(total.input,20)
  assert.equal(total.unpriced,1)
  assert.equal(total.missingUsage,1)
  assert.equal(total.cost,0.00005)
  assert.doesNotMatch(JSON.stringify(hub.data.usage),/base64|Choose a tab/)
})

test('only supported provider envelopes can supply a USD charge and other rates stay estimated',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-charge-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir)
  const meter=new Metrics(hub),id=randomUUID()
  for(const [provider,cost] of [['claude',-1],['claude',Infinity],['claude','1'],['claude',1e7],['openai',1]]){
    await meter.track('mac',id,'Chat',()=>meter.agent('mac',{provider,local:false,rates:{input:1,output:2}}, {},
      async()=>({usage:{input:20,output:15},reportedCost:cost})))
  }
  const {total}=meter.view('mac')
  assert.equal(total.calls,5)
  assert.equal(total.reportedUSD,0)
  assert.equal(total.reportedCosts,0)
  assert.ok(Math.abs(total.cost-0.00025)<1e-10)
})

test('conversation receipt isolates the sending client and separates the latest turn from its total',async()=>{
  const {conversationUsage,currentUsage}=await import('../web/metrics.js')
  const id=randomUUID(),esc=s=>s.replaceAll('<','&lt;')
  const total={id,category:'Chat',here:true,input:160,output:40,calls:2,measured:2,external:2,
    reportedCosts:1,reportedUSD:0.012,cost:0.02,models:[{model:'<name>',input:160,output:40}]}
  const sessions=[{...total,here:false,input:809},{...total,category:'Goal',input:708},total]
  assert.equal(currentUsage({sessions},id),total)
  const latest={calls:1,measured:1,input:30,output:7,external:1,cost:0.012,reportedCosts:1,reportedUSD:0.012}
  for(const source of [{agent:{usage:latest}},{usage:latest}]){
    const html=conversationUsage(total,{chatId:id,...source},esc)
    assert.match(html,/200 tokens · ~\$0.02/)
    assert.match(html,/Provider reported \$0.012 across 1 call · included in total/)
    assert.match(html,/Latest turn<\/strong> · 37 tokens · \$0.012/)
    assert.match(html,/&lt;name>/)
    assert.doesNotMatch(html,/<name>|237 tokens/)
    assert.doesNotMatch(conversationUsage(total,{chatId:randomUUID(),...source},esc),/Latest turn/)
  }
  const unavailable=conversationUsage(currentUsage({sessions:sessions.slice(0,2)},id))
  assert.doesNotMatch(unavailable,/0 tokens|\$0/)
  assert.match(unavailable,/unavailable/)
})
