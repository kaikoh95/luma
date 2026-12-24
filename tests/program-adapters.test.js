import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {codex} from '../hub/program-codex.js'
import {claude} from '../hub/program-claude.js'
import {gemini} from '../hub/program-gemini.js'
import * as fakeCodex from './simulator/run-codex.js'
import * as fakeClaude from './simulator/run-claude.js'
import * as fakeGemini from './simulator/run-gemini.js'

const all=[
  {adapter:codex,fake:fakeCodex,file:'run-codex.js'},
  {adapter:claude,fake:fakeClaude,file:'run-claude.js'},
  {adapter:gemini,fake:fakeGemini,file:'run-gemini.js'}
]
const [CODEX,CLAUDE,GEMINI]=all

// Plain data, copied from the contract.
const launchOf=(fields={})=>({operation:'op-1',goal:'canary-goal tidy the notes\nsecond line',
  inputs:[{id:'i1',name:'one.txt',text:'canary-input-one'},{id:'i2',name:'two.txt',text:'canary-input-two'}],
  model:'undisclosed',effort:null,mode:'default',deadline:Date.now()+3_600_000,...fields})

const UNKNOWN={type:'progress',text:'It asked for something that Luma cannot show. Luma said no.'}

// The pipe of the test: it does for a TALK only what the runner does with lines.
async function pipe(t,who,scene,{env={},fields={},help=who.fake.help}={}){
  const dir=await mkdtemp(join(tmpdir(),'luma-adapters-'))
  const marker=join(dir,'marker')
  const talk=who.adapter.open({launch:launchOf(fields),help,home:dir})
  const child=spawn(process.execPath,[fileURLToPath(new URL('simulator/'+who.file,import.meta.url)),...talk.args],
    {cwd:dir,env:{FAKE_SCENE:scene,FAKE_MARKER:marker,...env},stdio:['pipe','pipe','inherit']})
  const exited=new Promise(resolve=>child.once('close',resolve))
  t.after(async()=>{ if(child.exitCode===null) child.kill('SIGKILL'); await exited; await rm(dir,{recursive:true,force:true}) })
  const events=[], written=[]
  const write=lines=>{ for(const line of lines){ assert.equal(line.includes('\n'),false); written.push(line); child.stdin.write(line+'\n') } }
  createInterface({input:child.stdout}).on('line',line=>{
    const answered=talk.line(line)
    write(answered.write)
    events.push(...answered.events)
    if(answered.done) child.stdin.end()
  })
  write(talk.first)
  if(!who.adapter.asks(help)) child.stdin.end()
  const has=async type=>{
    for(let n=0;n<500;n++){
      const found=events.find(one=>one.type===type)
      if(found) return found
      await new Promise(done=>setTimeout(done,10))
    }
    assert.fail('Never came: '+type+' in '+JSON.stringify(events))
  }
  return {talk,events,written,has,write,exited,marked:()=>existsSync(marker),of:type=>events.filter(one=>one.type===type),
    decide:(prompt,decision,extra={})=>write(talk.answer({operation:'op-1',prompt,decision,choice:null,expired:false,...extra}))}
}

const never=written=>assert.doesNotMatch(written.join('\n'),/always|ForSession|updatedPermissions/i)

test('for each of the three: run and report, ask and approve one thing, ask and decline, a prompt that ran out, stop in the middle, a program that fails',async t=>{
  for(const who of all){
  const name=who.adapter.id

  await t.test(name+': run and report',async t=>{
    const run=await pipe(t,who,'report')
    const report=await run.has('report')
    assert.deepEqual(report,{type:'report',text:'All done.',outcome:'reported',files:[]})
    assert.equal(run.events.at(-1),report)
    assert.equal(run.of('report').length,1)
    await run.exited
    const sent=run.written.join('\n')
    for(const canary of ['canary-goal','second line','canary-input-one','canary-input-two']){
      assert.equal(sent.split(canary).length-1,1,canary)
      assert.equal(run.talk.args.join(' ').includes(canary),false,canary)
    }
  })

  await t.test(name+': ask and approve one thing',async t=>{
    const run=await pipe(t,who,'ask')
    const prompt=await run.has('prompt')
    assert.equal(prompt.prompt,'prompt_1')
    assert.match(prompt.text,/^Run a command\n.*touch marker$/)
    assert.deepEqual(prompt.choices,[])
    assert.equal(prompt.expires,0)
    assert.equal(run.marked(),false)
    run.decide('prompt_1','approve')
    await run.has('report')
    assert.equal(run.marked(),true)
    assert.deepEqual(run.talk.answer({prompt:'prompt_1',decision:'approve',choice:null,expired:false}),[])
    never(run.written)
  })

  await t.test(name+': ask and decline',async t=>{
    const run=await pipe(t,who,'ask')
    await run.has('prompt')
    run.decide('prompt_1','decline')
    await run.has('report')
    assert.equal(run.marked(),false)
    never(run.written)
  })

  await t.test(name+': a prompt that ran out',async t=>{
    const run=await pipe(t,who,'ask')
    await run.has('prompt')
    run.decide('prompt_1','approve',{expired:true})
    await run.has('report')
    assert.equal(run.marked(),false)
    never(run.written)
  })

  await t.test(name+': stop in the middle',async t=>{
    const run=await pipe(t,who,'slow')
    await run.has('progress')
    for(let n=0;n<200 && !run.of('progress').some(one=>/command/.test(one.text));n++) await new Promise(done=>setTimeout(done,10))
    const lines=run.talk.stop()
    assert.equal(lines.length,1)
    run.write(lines)
    await run.exited
    assert.equal(run.of('report').length,0)
  })

  await t.test(name+': a program that fails',async t=>{
    const run=await pipe(t,who,'fail')
    const report=await run.has('report')
    assert.equal(report.outcome,'failed')
    assert.doesNotMatch(JSON.stringify(run.events),/canary/)
  })
}
})

test('decline: the fake writes its marker only on a yes, and there is no marker. The word for always never stands in what is written',async t=>{
  for(const who of all) for(const scene of ['ask','files']){
    const run=await pipe(t,who,scene)
    await run.has('prompt')
    run.decide('prompt_1','decline')
    await run.has('report')
    assert.equal(run.marked(),false)
    never(run.written)
  }
})

test('a request to change files is a prompt that names the files and not what goes into them',async t=>{
  for(const who of all){
    const run=await pipe(t,who,'files')
    const {text}=await run.has('prompt')
    assert.match(text,/^Change files\n\/work\/one\.txt/,who.adapter.id)
    assert.doesNotMatch(text,/canary/,who.adapter.id)
    run.decide('prompt_1','approve')
    await run.has('report')
    assert.equal(run.marked(),true)
  }
})

test('a request of an unknown kind is refused at once and gives one progress',async t=>{
  for(const who of all){
    const run=await pipe(t,who,'unknown')
    await run.has('report')
    assert.equal(run.of('prompt').length,0)
    assert.equal(run.of('progress').filter(one=>one.text===UNKNOWN.text).length,1,who.adapter.id)
    assert.equal(run.of('report')[0].text,'refused',who.adapter.id)
    assert.equal(run.marked(),false)
  }
})

test('a prompt that the program withdrew is gone',async t=>{
  for(const who of [CODEX,CLAUDE]){
    const run=await pipe(t,who,'withdrawn')
    await run.has('prompt')
    await new Promise(done=>setTimeout(done,100))
    assert.deepEqual(run.talk.answer({prompt:'prompt_1',decision:'approve',choice:null,expired:false}),[])
  }
})

test('the choices of the program stand in the prompt and never one for always',async t=>{
  const run=await pipe(t,GEMINI,'choose')
  const prompt=await run.has('prompt')
  assert.deepEqual(prompt.choices,[{id:'other',label:'Another way'},{id:'proceed_once',label:'Allow'}])
  run.decide('prompt_1','choose',{choice:'other'})
  await run.has('report')
  assert.equal(run.of('report')[0].text,'other')
  never(run.written)
})

test('help without the flag that asks: asks is no and the one-way arguments of today are used',async t=>{
  const oneWay={
    codex:['exec','--json','--ephemeral','--skip-git-repo-check','-'],
    claude:['--print','--input-format','text','--output-format','stream-json','--verbose','--no-session-persistence'],
    'gemini-cli':['--output-format','stream-json']
  }
  for(const who of all){
    assert.equal(who.adapter.asks(who.fake.help),true)
    assert.equal(who.adapter.asks(who.fake.oneWayHelp),false)
    const run=await pipe(t,who,'report',{help:who.fake.oneWayHelp})
    assert.deepEqual(run.talk.args,oneWay[who.adapter.id])
    const report=await run.has('report')
    assert.equal(report.outcome,'reported')
    assert.equal(report.text,'canary-goal tidy the notes\nsecond line\none.txt\ncanary-input-one\ntwo.txt\ncanary-input-two')
    assert.equal(run.of('prompt').length,0)
    assert.deepEqual(run.talk.stop(),[])
    assert.doesNotMatch(JSON.stringify(run.events.filter(one=>one.type!=='report')),/canary/)
  }
  const failing=await pipe(t,CODEX,'fail',{help:fakeCodex.oneWayHelp})
  assert.equal((await failing.has('report')).outcome,'failed')
  assert.equal(gemini.asks('  --experimental-acp  Starts the agent in ACP mode'),true)
})

// What a launch puts into the arguments and into every line that is written.
async function said(t,who,fields){
  const run=await pipe(t,who,'report',{fields})
  await run.has('report')
  return {args:run.talk.args,lines:run.written.map(line=>JSON.parse(line))}
}
const paramsOf=(lines,method)=>lines.find(line=>line.method===method).params

test('mode default adds no argument. Each listed mode gives the program\'s own word for it',async t=>{
  assert.deepEqual((await said(t,CODEX)).args,['app-server','--listen','stdio://'])
  assert.deepEqual(Object.keys(paramsOf((await said(t,CODEX)).lines,'thread/start')),['ephemeral'])
  for(const mode of ['read-only','workspace-write'])
    assert.equal(paramsOf((await said(t,CODEX,{mode})).lines,'thread/start').sandbox,mode)
  assert.deepEqual(paramsOf((await said(t,CODEX,{mode:'automatic'})).lines,'thread/start'),
    {ephemeral:true,sandbox:'workspace-write',approvalPolicy:'on-request',approvalsReviewer:'auto_review'})

  assert.equal((await said(t,CLAUDE)).args.includes('--permission-mode'),false)
  for(const mode of ['dontAsk','auto','plan','acceptEdits'])
    assert.deepEqual((await said(t,CLAUDE,{mode})).args.slice(-2),['--permission-mode',mode])
  assert.deepEqual((await said(t,GEMINI)).args,['--acp'])
  for(const mode of ['auto_edit','plan'])
    assert.deepEqual((await said(t,GEMINI,{mode})).args,['--acp','--approval-mode',mode])

  const oneWay=(who,mode)=>who.adapter.open({launch:launchOf({mode}),help:who.fake.oneWayHelp}).args
  assert.deepEqual(oneWay(CODEX,'automatic').slice(-2),['--approve-for-me','-'])
  assert.deepEqual(oneWay(CODEX,'read-only').slice(-3),['--sandbox','read-only','-'])
  assert.deepEqual(oneWay(CLAUDE,'auto').slice(-2),['--permission-mode','auto'])
  assert.deepEqual(oneWay(GEMINI,'plan').slice(-2),['--approval-mode','plan'])
  assert.deepEqual(codex.asking,['read-only','workspace-write'])
  assert.deepEqual(claude.asking,['acceptEdits','plan'])
  assert.deepEqual(gemini.asking,['auto_edit','plan'])
})

test('a model that is undisclosed or null adds no argument. asking names the modes in which that program stops for a person',async t=>{
  for(const who of all) for(const model of ['undisclosed',null]){
    const {args,lines}=await said(t,who,{model,effort:null})
    assert.doesNotMatch(args.join(' ')+JSON.stringify(lines.map(line=>line.params)),/--model|"model"|effort/)
    assert.ok(who.adapter.asking.length && !who.adapter.asking.includes('default'))
  }
  const named={model:'made-1',effort:'high'}
  const told=await said(t,CODEX,named)
  assert.equal(paramsOf(told.lines,'thread/start').model,'made-1')
  assert.equal(paramsOf(told.lines,'turn/start').effort,'high')
  assert.deepEqual((await said(t,CLAUDE,named)).args.slice(-4),['--model','made-1','--effort','high'])
  assert.deepEqual((await said(t,GEMINI,named)).args,['--acp','--model','made-1'])
  assert.deepEqual(codex.open({launch:launchOf(named),help:fakeCodex.oneWayHelp}).args.slice(-5),
    ['--model','made-1','-c','model_reasoning_effort="high"','-'])
})

test('usage as totals, unknown where the program says nothing, and no tool output, path or key in any event, by canary',async t=>{
  for(const who of all){
    const run=await pipe(t,who,'report')
    await run.has('report')
    assert.doesNotMatch(JSON.stringify(run.events),/canary/,who.adapter.id)
    const usage=run.of('usage').at(-1)
    assert.equal(usage.source,'provider')
    assert.ok(run.of('progress').some(one=>/command/.test(one.text)),who.adapter.id)
    // A turn that ends with no word on usage.
    const talk=who.adapter.open({launch:launchOf(),help:who.fake.oneWayHelp})
    const end={codex:{type:'turn.completed'},claude:{type:'result',subtype:'success',is_error:false,result:'ok'},
      'gemini-cli':{type:'result',status:'success'}}[who.adapter.id]
    const bare=talk.line(JSON.stringify(end)).events.find(one=>one.type==='usage')
    assert.deepEqual(bare,{type:'usage',input:'unknown',output:'unknown',cached:'unknown',source:'provider'})
  }
})

test('the three files import nothing of node but node:crypto',async()=>{
  for(const name of ['codex','claude','gemini']){
    const source=await readFile(new URL(`../hub/program-${name}.js`,import.meta.url),'utf8')
    for(const [,from] of source.matchAll(/(?:from|import\s*\(?)\s*['"]([^'"]+)['"]/g))
      assert.ok(from==='node:crypto' || /^\.\/program-(codex|claude|gemini)\.js$/.test(from),from)
    assert.doesNotMatch(source,/\bprocess\.|Date\.now|setTimeout|require\(/)
  }
})

const lastUsage=async(t,who,env)=>{
  const run=await pipe(t,who,'report',{env})
  await run.has('report')
  return run.of('usage').at(-1)
}

test('codex gives cacheWrite where the program counts it, claude gives cacheWrite and the cost that it reports, in whole micro-units, and an event has neither field where the program says nothing',async t=>{
  assert.deepEqual(await lastUsage(t,CODEX),{type:'usage',input:30,output:9,cached:4,source:'provider',cacheWrite:6})
  assert.deepEqual(await lastUsage(t,CODEX,{FAKE_NO_CACHE_WRITE:'1'}),{type:'usage',input:30,output:9,cached:4,source:'provider'})
  assert.deepEqual(await lastUsage(t,CLAUDE),{type:'usage',input:38,output:11,cached:12,source:'provider',cacheWrite:6,
    cost:{currency:'USD',amount:12346}})
  assert.equal((await lastUsage(t,CLAUDE,{FAKE_NO_COST:'1'})).cost,undefined)
  assert.deepEqual(await lastUsage(t,GEMINI),{type:'usage',input:25,output:7,cached:5,source:'provider'})
  const cost=total_cost_usd=>claude.open({launch:launchOf(),help:fakeClaude.help}).line(
    JSON.stringify({type:'result',subtype:'success',is_error:false,result:'ok',total_cost_usd})).events[0].cost
  assert.deepEqual(cost(0.0000001),{currency:'USD',amount:1})
  assert.deepEqual(cost(0),{currency:'USD',amount:0})
  for(const bad of [-1,1_000_001,'1',null]) assert.equal(cost(bad),undefined)
})

test('gemini sends the folder that it was handed as the folder of its session',async t=>{
  const talk=gemini.open({launch:launchOf(),help:fakeGemini.help,home:'/made/home'})
  const {write}=talk.line(JSON.stringify({id:1,result:{protocolVersion:1}}))
  assert.equal(JSON.parse(write[0]).params.cwd,'/made/home')
})

test('the mode that the program reports',async t=>{
  for(const [who,word] of [[CODEX,/never.*dangerFullAccess/],[CLAUDE,/bypassPermissions/],[GEMINI,/yolo/]]){
    const run=await pipe(t,who,'report')
    await run.has('report')
    assert.ok(run.of('progress').some(one=>word.test(one.text)),who.adapter.id)
    assert.equal(run.of('prompt').length,0)
  }
})
