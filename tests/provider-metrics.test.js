// No providers, sockets or credentials. Each adapter is an in-memory fixture.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Metrics} from '../hub/metrics.js'
import {chatMeter,usagePage} from '../web/metrics.js'

const settings=(provider,model,rates)=>({provider,model,local:['ollama','apple'].includes(provider),rates})
const approx=(value,expected)=>assert(Math.abs(value-expected)<1e-12,value+' differs from '+expected)
function fixture(){
  const inputs=[],config={mac:settings('apple'),peer:settings('ollama','studio:3b'),other:settings('apple')}
  let next
  const hub={
    identity(self){assert(Object.hasOwn(config,self));return {id:self==='other'?'second':'owner'}},
    data:{goals:[]},save(){},
    ai:{
      info(self){
        const {provider,model,local}=config[self]
        return {provider,model,local,name:'Untrusted https://example.invalid/private',endpoint:'private endpoint',apiKey:'private key',enabled:true}
      },
      rates(self){return config[self].rates}
    },
    async think(query,args,job,self){
      inputs.push({self,job})
      return typeof next==='function'?next(self):next
    }
  }
  const metrics=new Metrics(hub)
  const id=randomUUID()
  const ask=(self,reply,chat=id)=>{
    next=reply
    return metrics.track(self,chat,'Chat',()=>hub.think({text:'Private prompt'},['--chat']))
  }
  return {metrics,hub,config,inputs,id,ask,set:value=>next=value}
}
const reported=(input,output,extra)=>({reply:'Private answer',usage:{input,output,...extra}})
const preview=(metrics,id)=>({
  chip:chatMeter(metrics,id,()=>''),
  page:usagePage({metrics,id,esc:s=>String(s).replaceAll('<','&lt;'),icon:()=>''})
})

test('one mixed conversation uses each call’s own prices, cache subsets and reported counts',async()=>{
  const {metrics,ask,config,hub,id}=fixture()
  const rates={input:2,output:8,cached:0.5,cacheWrite:3}
  config.mac=settings('openai','gpt-example',rates)
  await ask('mac',reported(1000,500,{cached:300,cacheWrite:100,reasoning:40}))
  const first=(600*2+300*0.5+100*3+500*8)/1e6
  approx(metrics.view('mac').total.cost,first)
  config.mac=settings('anthropic','claude-example',{input:3,output:12})
  await ask('mac',reported(900,200,{cached:200,cacheWrite:50}))
  const second=(900*3+200*12)/1e6
  config.mac=settings('gemini','gemini-example',{input:1,output:6})
  await ask('mac',reported(200,400))
  const third=(200+400*6)/1e6
  config.mac=settings('xai','grok-example',{input:1.1,output:2.2})
  await ask('mac',reported(200,300))
  const fourth=(200*1.1+300*2.2)/1e6
  const data=metrics.view('mac')
  assert.equal(data.sessions.length,1)
  const row=data.sessions[0]
  for(const sum of [row,data.total]){
    assert.equal(sum.input,2300)
    assert.equal(sum.output,1400)
    assert.equal(sum.cached,500)
    assert.equal(sum.cacheWrite,150)
    assert.equal(sum.external,4)
    assert.equal(sum.calls,4)
    assert.equal(sum.measured,4)
    assert.equal(sum.unpriced,0)
    assert.equal(sum.model,'Grok · grok-example')
    assert.deepEqual(sum.models.map(m=>m.provider),['xai','gemini','anthropic','openai'])
    approx(sum.cost,first+second+third+fourth)
  }
  assert.equal(data.estimated,false)
  const {chip,page}=preview(data,id)
  assert.match(chip,/3,?700 tokens/)
  assert.match(chip,/~\$0\.0/)
  for(const name of ['OpenAI · gpt-example','Claude · claude-example','Gemini · gemini-example','Grok · grok-example']) assert(page.includes(name))
  assert.doesNotMatch(JSON.stringify(hub.data.usage),/Private|private|example\.invalid|apiKey|endpoint|rates|reasoning/)
})

test('unpriced external calls stay unknown while local Ollama and Apple remain free',async()=>{
  const {metrics,config,ask,id}=fixture()
  config.mac=settings('ollama-custom','studio:3b')
  await ask('mac',reported(10,5))
  const unknown=preview(metrics.view('mac'),id)
  for(const content of [unknown.chip,unknown.page]){
    assert.match(content,/Unknown/)
    assert.doesNotMatch(content,/\$0\.00/)
  }
  assert.equal(metrics.view('mac').total.unpriced,1)
  config.mac=settings('ollama','studio:3b')
  await ask('mac',reported(15,8))
  config.mac=settings('apple')
  await ask('mac',{reply:'Locally generated text'})
  const local=metrics.view('mac').total
  assert.equal(local.external,1)
  assert.equal(local.measured,2)
  assert.equal(local.cost,0)
  assert.equal(local.unpriced,1)
  assert(local.models.filter(m=>m.local).every(m=>m.cost===0 && m.unpriced===0))
  config.mac=settings('ollama-custom','studio:3b',{input:0.25,output:0.25})
  await ask('mac',reported(1,0))
  const mixed=metrics.view('mac')
  approx(mixed.total.cost,0.00000025)
  assert.equal(mixed.total.unpriced,1)
  assert.match(preview(mixed,id).chip,/Under \$0\.000001 \+ unknown/)
  assert.equal(mixed.total.models.find(m=>m.provider==='ollama-custom').calls,2)
})

test('failed and unavailable calls without counts never masquerade as priced estimates',async()=>{
  const {metrics,config,ask,hub,id}=fixture()
  config.mac=settings('openai','gpt-sample',{input:1,output:5})
  await ask('mac',{error:'Private failure'})
  await ask('mac',{available:false})
  await assert.rejects(ask('mac',()=>{throw new Error('Private provider error')}),/Private provider/)
  const failed=metrics.view('mac')
  assert.equal(failed.total.failed,3)
  assert.equal(failed.total.measured,0)
  assert.equal(failed.total.missingUsage,3)
  assert.equal(failed.total.unpriced,3)
  assert.equal(failed.total.input+failed.total.output,0)
  assert.doesNotMatch(preview(failed,id).chip,/\$0\.00/)
  await ask('mac',{error:'Private invalid format',usage:{input:250,output:10}})
  const total=metrics.view('mac').total
  approx(total.cost,300/1e6)
  assert.equal(total.unpriced,3)
  assert.equal(total.measured,1)
  assert.equal(total.failed,4)
  assert.doesNotMatch(JSON.stringify(hub.data.usage),/Private|provider error/)
})

test('successful replies without counts use size estimates and invalid pricing never yields a bill',async()=>{
  const {metrics,config,ask,id}=fixture()
  config.mac=settings('anthropic','claude-fast',{input:2,output:5})
  await ask('mac',{reply:'Private estimated result'})
  const data=metrics.view('mac')
  const row=data.sessions[0]
  assert.equal(row.measured,0)
  assert(row.input>0 && row.output>0)
  approx(row.cost,(row.input*2+row.output*5)/1e6)
  assert.match(preview(data,id).chip,/~\d+ tokens/)
  const cost=row.cost
  for(const rates of [{input:-1,output:0},{input:3},{input:1,output:Infinity},{input:1,output:2,cached:-2}]){
    config.mac=settings('anthropic','claude-fast',rates)
    await ask('mac',reported(100,5,{cached:40}))
  }
  config.mac=settings('anthropic','claude-fast',{input:3,output:5})
  await ask('mac',reported(10,5,{cached:9,cacheWrite:5}))
  assert.equal(metrics.view('mac').total.unpriced,5)
  approx(metrics.view('mac').total.cost,cost)
})

test('sender follows tracked and detached work and snapshot prices survive simultaneous account changes',async()=>{
  const {metrics,config,set,inputs,hub,id}=fixture()
  const rates={input:2,output:4}
  config.mac=settings('gemini','gemini-1',rates)
  config.other=settings('xai','grok-secret',{input:10,output:20})
  let finish
  set(self=>self==='mac'?new Promise(resolve=>{finish=resolve}):reported(2,3))
  const pending=metrics.track('mac',id,'Chat',()=>hub.think({text:'Private'},[]))
  config.mac=settings('apple')
  rates.input=100
  await metrics.track('other',id,'Chat',()=>hub.think({},[]))
  const goal={id:randomUUID(),owner:'peer',chatId:id}
  await hub.think({},['--write'],goal)
  await hub.think({},['--outline'],undefined,'other')
  finish(reported(50,20))
  await pending
  assert.deepEqual(inputs.map(x=>x.self),['mac','other','peer','other'])
  assert.equal(inputs[2].job,goal)
  const mine=metrics.view('mac'),theirs=metrics.view('other')
  assert.equal(mine.sessions.length,2)
  assert.equal(theirs.total.calls,2)
  assert.equal(theirs.total.requests,1)
  assert.equal(mine.sessions.filter(x=>x.here).length,1)
  approx(mine.total.cost,(50*2+20*4)/1e6)
  approx(theirs.total.cost,160/1e6)
  assert(mine.total.models.some(m=>m.model==='Gemini · gemini-1'))
  assert.doesNotMatch(JSON.stringify(mine),/grok|xai|Private/)
  assert.doesNotMatch(JSON.stringify(theirs),/gemini|studio|Private/)
  assert.equal(metrics.view('peer').provider,'Ollama · studio:3b')
})

test('older model buckets and legacy counts roll up without inflating totals or leaking configuration',async()=>{
  const {metrics,config,ask,id,hub}=fixture()
  hub.data.usage.owner={total:{requests:3,input:10,output:5,failed:0,calls:2,cost:0,ms:1},sessions:[]}
  for(let i=0;i<28;i++){
    config.mac=settings('openai','gpt-test-'+i,{input:1,output:1})
    await ask('mac',reported(10,4))
  }
  const {total,sessions,actors}=metrics.view('mac')
  assert.equal(total.models.length,16)
  assert.equal(sessions[0].models.length,4)
  assert.equal(sessions[0].work.length,8)
  assert.deepEqual(actors.map(item=>[item.actor,item.requests,item.calls]),[['earlier',3,2],['other',28,28]])
  for(const key of ['input','output','requests','calls','cost','failed','external','measured','unpriced']){
    approx(sessions[0].work.reduce((acc,m)=>acc+m[key],0),sessions[0][key])
    approx(actors.reduce((acc,m)=>acc+m[key],0),total[key]||0)
  }
  assert.equal(total.calls,30)
  assert.equal(total.input,290)
  for(const sum of [total,sessions[0]]){
    assert.equal(sum.models[0].model,'OpenAI · gpt-test-27')
    assert.equal(sum.models.at(-1).provider,'other')
    for(const key of ['input','output','calls','cost','failed','external','measured','unpriced'])
      approx(sum.models.reduce((acc,m)=>acc+m[key],0),sum[key])
  }
  for(const name of ['https://private.example/api','sk-PrivateIdentifier','localhost:443','xai-PrivateIdentifier']){
    config.mac=settings('ollama-custom',name)
    await ask('mac',reported(1,2),id)
  }
  assert.doesNotMatch(JSON.stringify(metrics.view('mac')),/private|Private|localhost/)
})
