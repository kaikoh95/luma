import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {AgentRuntime} from '../hub/agent.js'
import {agentTools} from '../hub/agent-tools.js'
import {Hub} from '../hub/core.js'
import {Metrics} from '../hub/metrics.js'
import {ChatSessions} from '../hub/sessions.js'

const calc={tool:'math.calculate',input:{expression:'51 * 9'}}
const write={tool:'files.write',input:{name:'draft.md',text:'Verified draft'}}
const finish={tool:'finish',input:{},answer:'Summary ready.'}
const model={provider:'ollama',name:'Fixture',enabled:true,local:true}

// Hold one real session at a precise boundary. The model deliberately ignores
// cancellation and proposes another write when the test releases it.
async function fixture(t,mode='calculator'){
  const dir=mkdtempSync(join(tmpdir(),'luma-pause-')),tools=[],prompts=[]
  const task={chatId:randomUUID(),turnId:randomUUID(),target:'mac',agent:mode!=='chat',
    text:mode==='file'?'Create draft.md and summarize it.':'Use the calculator and summarize the result.'}
  const resume={...task,text:'Finish in one sentence.',turnId:randomUUID(),resumeTurnId:task.turnId}
  const entered=Promise.withResolvers(),late=Promise.withResolvers()
  const wait=signal=>{entered.resolve(signal);return late.promise}
  const choices=mode==='first'?[]:mode==='file'?[write]:mode==='writing'?[calc,write]:[calc]
  function boot(){
    const hub=new Hub(dir,{hostPlatform:'macos'})
    hub.ask=async()=>{await wait(hub.sessions.signal());return {reply:'Late chat'}}
    hub.ai={ready:()=>true,info:()=>model,agentModel:()=>model,settings:async()=>({configs:{}}),
      async agentCompletion(_,prompt,signal){
        prompts.push(JSON.parse(prompt.user))
        const decision=choices.shift()||(prompts.at(-1).continued?finish:await wait(signal))
        return {text:JSON.stringify(decision)}
      }}
    const metrics=new Metrics(hub),local=agentTools(dir)
    hub.agent=new AgentRuntime(hub,metrics,{scanCLI:async()=>[],tools:{...local,async run(scope,id,input,options){
      tools.push(id)
      if(mode==='writing' && id==='files.write') await wait(options.signal)
      return local.run(scope,id,input,options)
    }}})
    hub.sessions=new ChatSessions(hub,metrics)
    return hub
  }
  let hub=boot()
  const control=(op='status',extra={},sender='mac')=>hub.sessions.handle(sender,
    {op,chatId:task.chatId,turnId:task.turnId,...extra})
  const worker=hub.sessions.ask('mac',task)
  async function settle(){
    late.resolve(write)
    return worker
  }
  t.after(async()=>{
    hub.sessions.close()
    try{await settle()}finally{rmSync(dir,{recursive:true,force:true})}
  })
  const signal=await Promise.race([entered.promise,worker.then(()=>assert.fail('Expected the worker to block'))])
  function restart(){hub.sessions.close();hub=boot();return hub}
  return {hub,task,resume,control,signal,settle,restart,tools,prompts}
}

test('Pause requires the exact sender, chat and turn and cancels only once before Continue',async t=>{
  const {hub,task,resume,control,signal,settle,tools,prompts}=await fixture(t)
  assert.equal(control().session.agent.canPause,true)
  assert.equal(hub.state('mac').chatSessions[0].agent.canPause,true)
  const other=hub.pair({code:hub.createInvite().code,name:'Phone',platform:'android',capabilities:['timer']}).deviceId
  assert.throws(()=>control('pause',{},other),{status:404})
  assert.throws(()=>control('pause',{turnId:undefined}),{status:400})
  for(const extra of [{chatId:randomUUID()},{turnId:randomUUID()}])
    assert.throws(()=>control('pause',extra),{status:404})
  assert.equal(signal.aborted,false)
  const paused=control('pause')
  assert.equal(signal.aborted,true)
  assert.equal(paused.session.state,'stopped')
  assert.equal(paused.session.agent.paused,true)
  assert.equal(paused.session.agent.resume,true)
  assert.ok(!paused.session.agent.canPause)
  assert.ok(paused.result.reply.trim())
  assert.deepEqual(control('pause'),paused)
  assert.equal((await hub.sessions.ask('mac',task)).reply,paused.result.reply)
  const next=hub.sessions.ask('mac',resume)
  assert.throws(()=>control('pause'),{status:409})
  await settle()
  assert.equal((await next).session.state,'complete')
  assert.equal(prompts.length,3)
  assert.equal(prompts.at(-1).goal,task.text)
  assert.equal(prompts.at(-1).followUp,resume.text)
  assert.match(JSON.stringify(prompts.at(-1).verified),/459/)
  assert.deepEqual(tools,['math.calculate'])
  assert.deepEqual((await hub.agent.handle('mac',{op:'files',chatId:task.chatId})).files,[])
})

test('a paused file task survives restart and continues without repeating the write',async t=>{
  const {task,resume,control,settle,restart,tools,prompts}=await fixture(t,'file')
  const {result}=control('pause')
  await settle()
  const hub=restart()
  const restored=control()
  assert.equal(restored.session.agent.paused,true)
  assert.equal(restored.session.agent.resume,true)
  assert.equal(restored.result.reply,result.reply)
  const {goal,...agent}=restored.session.agent
  assert.equal(goal,task.text)
  assert.deepEqual(control('pause'),{...restored,session:{...restored.session,agent}})
  assert.equal((await hub.agent.handle('mac',{op:'read',chatId:task.chatId,name:'draft.md'})).text,'Verified draft')
  assert.equal(prompts.length,2)
  const completed=await hub.sessions.ask('mac',resume)
  assert.equal(completed.session.state,'complete')
  assert.deepEqual(prompts.at(-1).outstanding,[])
  assert.ok(prompts.at(-1).verified.includes('draft.md'))
  assert.deepEqual(tools,['files.write'])
  assert.equal(prompts.length,3)
})

test('revocation after Pause hides Continue and blocks explicit resume',async t=>{
  const {resume,control,settle,restart,tools,prompts}=await fixture(t)
  control('pause')
  await settle()
  const hub=restart()
  await hub.agent.handle('mac',{op:'set',enabled:false})
  assert.equal(control().session.agent.resume,false)
  assert.equal(hub.state('mac').chatSessions[0].agent.resume,false)
  await assert.rejects(hub.sessions.ask('mac',resume),{status:403})
  assert.deepEqual(tools,['math.calculate'])
  assert.equal(prompts.length,2)
})

for(const [mode,description] of [['first','the first model call'],['writing','a file write'],['chat','ordinary chat']]){
  test('Pause is unavailable during '+description,async t=>{
    const {control,signal}=await fixture(t,mode)
    assert.ok(!control().session.agent?.canPause)
    assert.throws(()=>control('pause'),{status:409})
    assert.equal(signal.aborted,false)
    assert.equal(control().session.state,'running')
  })
}

test('ordinary Stop discards the ability to pause or continue a verified turn',async t=>{
  const {hub,resume,control,settle}=await fixture(t)
  assert.equal(control().session.agent.canPause,true)
  const {session}=control('stop')
  assert.equal(session.state,'stopped')
  assert.ok(!session.agent.paused && !session.agent.canPause && !session.agent.resume)
  await settle()
  assert.throws(()=>control('pause'),{status:409})
  await assert.rejects(hub.sessions.ask('mac',resume),{status:409})
})
