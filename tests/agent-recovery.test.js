import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {cpSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {AgentRuntime} from '../hub/agent.js'
import {agentTools} from '../hub/agent-tools.js'
import {Hub} from '../hub/core.js'
import {Metrics} from '../hub/metrics.js'
import {ProviderError} from '../hub/providers.js'
import {ChatSessions} from '../hub/sessions.js'

const call=(tool,input)=>({tool,input:JSON.stringify(input),answer:''})
const write=call('files.write',{name:'draft.md',text:'Sample draft'})
const calculate=call('math.calculate',{expression:'87 * 43'})
const finish={tool:'finish',input:'{}',answer:'Summary complete.'}
const model={provider:'ollama',name:'Fixture',local:true,enabled:true}

// Snapshot while the worker is blocked. Its eventual shutdown and late model
// response can only affect the disposable original, never the restarted copy.
async function interrupted(t,mode){
  const root=mkdtempSync(join(tmpdir(),'luma-recovery-')),snapshot=join(root,'restart')
  const live=mkdtempSync(join(root,'live-'))
  const task={chatId:randomUUID(),turnId:randomUUID(),target:'mac',agent:true,
    text:mode==='file'?'Create draft.md and summarize it.':'Use the calculator and summarize the result.'}
  const gate=Promise.withResolvers(),prompts=[],tools=[],actions=[]
  let waiting=false,worker
  const hold=()=>{waiting=true;return gate.promise}
  const choices=mode==='empty'?[]:[mode==='file'?write:calculate]
  function boot(dir){
    const hub=new Hub(dir,{hostPlatform:'macos',execute:async cmd=>{actions.push(cmd);return {ok:true}}})
    hub.ai={ready:()=>true,info:()=>model,settings:async()=>({configs:{}}),agentModel:()=>model,
      async agentCompletion(_,prompt){
        prompts.push(JSON.parse(prompt.user))
        if(dir!==live) return {text:JSON.stringify(finish)}
        if(!choices.length && mode==='429') throw new ProviderError('Try again later.',429)
        return {text:JSON.stringify(choices.shift()||await hold())}
      }}
    const metrics=new Metrics(hub),local=agentTools(dir)
    hub.agent=new AgentRuntime(hub,metrics,{scanCLI:async()=>[],tools:{...local,async run(scope,id,input,options){
      tools.push(id)
      const result=await local.run(scope,id,input,options)
      // Simulate a write which reached disk but has no verification yet.
      if(mode==='writing' && id==='files.write') await hold()
      return result
    }}})
    hub.sessions=new ChatSessions(hub,metrics)
    return hub
  }
  const first=boot(live)
  const resume={...task,text:'Finish the summary',turnId:randomUUID(),resumeTurnId:task.turnId}
  const agentRevision=first.state('mac').agent.revision
  let next
  t.after(async()=>{
    first.sessions.close()
    gate.resolve(finish)
    next?.sessions.close()
    try{await worker}finally{rmSync(root,{recursive:true,force:true})}
  })
  if(mode==='writing') choices.push(write)
  const machine=['pending','running'].includes(mode)
  let phone
  if(machine){
    phone=first.pair({code:first.createInvite().code,name:'Phone',platform:'android',capabilities:['timer']}).deviceId
    choices.push(call('machines.act',{command:'Set a 2 minute timer',machine:phone}))
  }
  const status=hub=>hub.sessions.handle('mac',{op:'status',...task}).session
  worker=first.sessions.ask('mac',task)
  if(mode==='429'){
    const {session}=await worker
    assert.equal(session.state,'failed')
    assert.equal(session.agent.resume,true)
  }else{
    const ready=()=>machine?status(first).agent?.pending:waiting
    for(let i=0;i<400 && !ready();i++) await delay(5)
    assert.ok(ready(),'expected the synthetic worker to block')
    assert.equal(status(first).agent.resume,false)
    if(mode==='running') await first.resolve(phone,status(first).agent.pending,{status:'running'})
    if(mode==='stop') first.sessions.handle('mac',{op:'stop',...task})
    if(mode==='revoke') await first.agent.handle('mac',{op:'set',enabled:false})
  }
  cpSync(live,snapshot,{recursive:true})
  first.sessions.close()
  gate.resolve(finish)
  await worker
  next=boot(snapshot)
  async function interruptContinue(turn){
    const entered=Promise.withResolvers(),held=Promise.withResolvers(),copy=join(root,'another-restart')
    next.ai.agentCompletion=async(_,prompt)=>{
      prompts.push(JSON.parse(prompt.user))
      entered.resolve()
      await held.promise
      return {text:JSON.stringify(finish)}
    }
    const run=next.sessions.ask('mac',turn)
    try{
      await Promise.race([entered.promise,run.then(()=>assert.fail('Expected a model request'))])
      cpSync(snapshot,copy,{recursive:true})
    }finally{
      next.sessions.close()
      held.resolve()
      await run
    }
    next=boot(copy)
    return next
  }
  return {hub:next,task,resume,session:status(next),tools,prompts,actions,agentRevision,interruptContinue}
}

for(const mode of ['file','calculator','429']){
  test('recovery preserves '+mode+' progress until an explicit same-chat Continue',async t=>{
    const {hub,task,resume,session,tools,prompts,actions,agentRevision}=await interrupted(t,mode)
    assert.equal(session.state,'failed')
    assert.equal(session.agent.resume,true)
    assert.equal(hub.state('mac').chatSessions[0].agent.resume,true)
    assert.equal((await hub.sessions.ask('mac',task)).session.state,'failed')
    await assert.rejects(hub.sessions.ask('mac',{...resume,chatId:randomUUID()}),{status:409})
    await assert.rejects(hub.sessions.ask('mac',{...resume,agentRevision}),{status:409})
    resume.agentRevision=hub.state('mac').agent.revision
    assert.equal(prompts.length,2)
    const completed=await hub.sessions.ask('mac',resume)
    assert.equal(completed.session.state,'complete')
    assert.equal(completed.session.agent.resume,false)
    assert.equal(prompts.at(-1).goal,task.text)
    assert.deepEqual(prompts.at(-1).outstanding,[])
    const {previousWork,verified}=prompts.at(-1)
    assert.match(JSON.stringify([previousWork,verified]),mode==='file'?/draft\.md/:/3741/)
    if(mode==='file'){
      const file=await hub.agent.handle('mac',{op:'read',chatId:task.chatId,name:'draft.md'})
      assert.equal(file.text,'Sample draft')
    }
    assert.equal((await hub.sessions.ask('mac',resume)).reply,completed.reply)
    assert.equal(prompts.length,3)
    assert.deepEqual(tools,[mode==='file'?'files.write':'math.calculate'])
    assert.deepEqual(actions,[])
  })
}

test('disabling Agent after recovery hides Continue in both views and rejects an explicit attempt',async t=>{
  const {hub,task,resume,session,prompts,tools}=await interrupted(t,'calculator')
  assert.equal(session.agent.resume,true)
  await hub.agent.handle('mac',{op:'set',enabled:false})
  assert.equal(hub.state('mac').chatSessions[0].agent.resume,false)
  assert.equal(hub.sessions.handle('mac',{op:'status',...task}).session.agent.resume,false)
  await assert.rejects(hub.sessions.ask('mac',resume),{status:403})
  assert.equal(prompts.length,2)
  assert.deepEqual(tools,['math.calculate'])
})

test('another restart during Continue preserves prior instructions and the verified result',async t=>{
  const {task,resume,interruptContinue,prompts,tools,actions}=await interrupted(t,'calculator')
  resume.text='Use plain language. Do not create files.'
  const hub=await interruptContinue(resume)
  const {session}=hub.sessions.handle('mac',{op:'status',...resume})
  assert.equal(session.state,'failed')
  assert.equal(session.agent.resume,true)
  assert.equal(prompts.length,3)
  const next={...resume,text:'Finish in one sentence.',turnId:randomUUID(),resumeTurnId:resume.turnId}
  const answer=await hub.sessions.ask('mac',next)
  assert.equal(answer.session.state,'complete')
  assert.equal(prompts.length,4)
  assert.equal(prompts.at(-1).goal,task.text)
  assert.deepEqual(prompts.at(-1).earlierFollowUps,[resume.text])
  assert.equal(prompts.at(-1).followUp,next.text)
  assert.match(JSON.stringify(prompts.at(-1).verified),/3741/)
  assert.deepEqual(tools,['math.calculate'])
  assert.deepEqual(actions,[])
})

for(const [mode,reason] of Object.entries({empty:'no verified work',stop:'explicit Stop',revoke:'revoked access',
  writing:'unverified file write',pending:'pending machine approval',running:'machine action without a receipt'})){
  test('recovery refuses Continue after '+reason,async t=>{
    const {hub,resume,session,tools,prompts,actions}=await interrupted(t,mode)
    assert.equal(session.agent.resume,false)
    assert.equal(hub.state('mac').chatSessions[0].agent.resume,false)
    await assert.rejects(hub.sessions.ask('mac',resume),{status:mode==='revoke'?403:409})
    assert.equal(prompts.length,mode==='empty'?1:2)
    assert.deepEqual(tools,mode==='empty'?[]:mode==='writing'?['math.calculate','files.write']:['math.calculate'])
    if(mode==='pending'||mode==='running'){
      const {jobs}=hub.state('mac')
      assert.equal(jobs.length,1)
      assert.notEqual(jobs[0].status,'pending')
    }
    assert.deepEqual(actions,[])
  })
}
