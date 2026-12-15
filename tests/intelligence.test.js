import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {tmuxSessions} from '../hub/observations.js'
import {localModels} from '../hub/intelligence.js'
import {MachinePool} from '../hub/pool.js'
import {Metrics} from '../hub/metrics.js'
import {outline} from '../hub/outline.js'

function machine(t,think){
  const dir=mkdtempSync(join(tmpdir(),'luma-brain-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const actions=[]
  const hub=new Hub(dir,{hostPlatform:'macos',think,catalog:{apps:['Safari','Calendar'],browsers:['Safari']},
    execute:async cmd=>{actions.push(cmd);return {ok:true,result:'Fixture received'}}})
  const pair=(account='owner')=>{
    const invite=hub.createInvite(account)
    invite.browser=true
    return hub.pair({code:invite.code,name:'Browser',platform:'web',capabilities:[]},true).deviceId
  }
  const owner=pair(),guest=hub.manage({op:'create',name:'Test guest'}).account.id
  hub.pool=new MachinePool(hub)
  return {hub,owner,guest,pair,actions}
}
test('machine checks use live data, with no action or model call, and respect the owner boundary',async t=>{
  const {hub,owner,guest,pair}=machine(t,()=>assert.fail('No language model expected'))
  let count=0
  hub.readTmux=async()=>String(++count)+' live sessions'
  const ask=(text,sender=owner)=>hub.ask(sender,{text,target:'mac'})
  const report=await ask('Check my tmux sessions')
  assert.equal(report.job,null)
  assert.equal(report.reply,'1 live sessions')
  assert.equal((await ask('Can you list my tmux sessions?')).reply,'2 live sessions')
  for(const message of ['Show tmux sessions and run another command','tmux attach','open tmux','tmux ls | sort',
    'Send text to a terminal session','Run a command in Terminal','List terminal sessions and open one']){
    const result=await ask(message)
    assert.equal(result.failed,true,message)
    assert.equal(result.job,null)
    assert.match(result.reply,/don’t run terminal/)
  }
  const other=pair(guest)
  await assert.rejects(ask('tmux ls',other),{status:404})
  hub.share('mac',{deviceId:'mac',accountId:guest,capabilities:['note']})
  assert.match((await ask('tmux ls',other)).reply,/only to the coordinator owner/)
  assert.equal(count,2)
  hub.pool.record('mac',{cpuPercent:42,memoryTotalBytes:100,memoryAvailableBytes:19})
  assert.match((await ask('Show CPU usage')).reply,/CPU · 42%.*Memory · 81%/s)
  assert.doesNotMatch((await ask('Show CPU usage',other)).reply,/42%/)
  assert.equal(hub.data.jobs.length,0)
})
test('tmux adapter only lists sessions and reports an absent server clearly',async()=>{
  const installed=path=>path==='/usr/bin/tmux'
  const format='#{session_id}\t#{session_windows}\t#{session_attached}\t#{session_created}'
  const first='$1\t1\t0\t1712345600',second='$2\t2\t3\t1712345601'
  const run=async(bin,args,options)=>{
    assert.equal(bin,'/usr/bin/tmux')
    assert.equal(options.shell,false)
    if(args[0]==='list-sessions'){
      assert.deepEqual(args,['list-sessions','-F',format])
      return {stdout:first+'\n'+second+'\n'}
    }
    const one=args[3]==='$1:'
    assert.deepEqual(args,['display-message','-p','-t',one?'$1:':'$2:',format+'\t#{session_name}'])
    return {stdout:(one?first+'\tOne':second+'\tTwo')+'\n'}
  }
  const [title,source,...list]=(await tmuxSessions({installed,run})).split('\n')
  assert.equal(title,'2 tmux sessions · 1 attached')
  assert.match(source,/1 detached · Coordinator · Default server · .* UTC$/)
  assert.deepEqual(list,['• One · 1 window · detached','• Two · 2 windows · attached'])
  assert.match(await tmuxSessions({installed:()=>false}),/couldn’t find/i)
  assert.match(await tmuxSessions({installed,run:async()=>{throw {stderr:'no server running'}}}),/No active/i)
})
test('a question is never a window action, even with misleading context or an invalid model answer',async t=>{
  const {hub,owner,actions}=machine(t,async(query,flags)=>{
    assert.deepEqual(query.capabilities,[])
    assert.equal(query.apps,undefined)
    assert.deepEqual(flags,['--chat'])
    return {action:'window',value:'left'}
  })
  for(const text of ['Could you explain how tiling works?', 'What website is this?', 'How is my project going?']){
    const result=await hub.ask(owner,{text,target:'mac',context:'assistant: Move window to the left'})
    assert.equal(result.job,null)
  }
  assert.deepEqual(actions,[])
  assert.deepEqual(hub.data.jobs,[])
})
test('explicit named homepages are grounded in the latest message, with review for an unrelated URL',async t=>{
  let url='https://www.reddit.com/'
  const {hub,owner,actions}=machine(t,async(input,args)=>{
    assert.deepEqual(args,['--navigate'])
    return {browser:'Safari',url,question:''}
  })
  const ask=()=>hub.ask(owner,{text:'Open Safari go to reddit',target:'mac'})
  assert.equal((await ask()).job.status,'done')
  url='https://unrelated.example/'
  assert.equal((await ask()).job.status,'pending')
  assert.equal(actions.length,1)
  assert.equal(JSON.parse(actions[0].value).url,'https://www.reddit.com/')
})
test('planning never receives capabilities outside the sender grant and checks access again before returning',async t=>{
  const pending=Promise.withResolvers()
  const {hub,guest,pair}=machine(t,(query)=>{
    assert.deepEqual(query.capabilities,['note'])
    assert.doesNotMatch(query.context,/Safari/)
    return pending.promise
  })
  const sender=pair(guest)
  const share=capabilities=>hub.share('mac',{deviceId:'mac',accountId:guest,capabilities})
  share(['note'])
  const result=outline(hub,{target:'mac',brief:'Plan a note'},sender)
  share([])
  pending.resolve({commands:['Note only']})
  await assert.rejects(result,{status:404})
})
test('installed local model selection, measured chat usage and safe restoration',async t=>{
  const apple=async()=>({action:'chat',reply:'Default answer'})
  const {hub,owner}=machine(t,apple)
  let logged=0,local=true
  const fetcher=async(url,options)=>{
    assert.equal(options.redirect,'error')
    if(url==='http://127.0.0.1:11434/api/tags')
      return Response.json({models:[{name:'model:3b',size:2000000,remote_host:local?null:'remote'},
        {name:'test:cloud',size:8000000},{name:'tiny',size:1024},{name:'hosted',remote_model:'remote',size:9000000}]})
    assert.equal(url,'http://127.0.0.1:11434/api/chat')
    const body=JSON.parse(options.body)
    assert.equal(body.model,'model:3b')
    assert.equal(body.stream,false)
    assert.equal(body.format,undefined)
    logged++
    return Response.json({done:true,prompt_eval_count:21,eval_count:11,message:{content:'Local answer'}})
  }
  const ai=hub.ai=localModels(hub,apple,{fetcher})
  const metrics=new Metrics(hub)
  assert.deepEqual((await ai.settings({op:'list'})).models,['model:3b'])
  for(const model of ['unknown','test:cloud','hosted','http://invalid','../one'])
    await assert.rejects(ai.settings({op:'set',model},metrics),{status:400})
  await ai.settings({op:'set',model:'model:3b',enabled:false},metrics)
  assert.equal(ai.info().enabled,false)
  await ai.settings({op:'set',model:'model:3b'},metrics)
  const id=randomUUID()
  const ask=text=>metrics.track(owner,id,'Chat',()=>hub.ask(owner,{target:'mac',text}))
  assert.match((await ask('Which model?')).reply,/Ollama · model:3b/)
  assert.equal((await ask('Tell me a joke')).reply,'Local answer')
  const {total,sessions}=metrics.view(owner)
  assert.equal(total.measured,1)
  assert.equal(sessions[0].input,21)
  assert.equal(sessions[0].output,11)
  assert.equal(sessions[0].cost,0)
  local=false
  assert.match((await ask('What is green?')).reply,/unavailable/)
  assert.equal(logged,1)
  await ai.settings({op:'set',model:''},metrics)
  assert.equal(ai.info().name,'Built-in commands')
  assert.equal(ai.info().enabled,false)
  assert.equal(hub.think,null)
  await ai.settings({op:'set',provider:'apple',enabled:true},metrics)
  assert.equal(ai.info().name,'Apple Intelligence')
  assert.equal((await ask('Tell me a joke')).reply,'Default answer')
})

test('web review is restricted to the originating account link and the exact saved action',async t=>{
  const {hub,owner,guest,pair,actions}=machine(t,async()=>({action:'launch',value:'Calendar'}))
  const other=pair(),member=pair(guest)
  const {CloudTasks}=await import('../hub/cloud.js')
  const cloud=new CloudTasks(hub,{metrics:new Metrics(hub),assistance:{status:()=>({})}})
  hub.share('mac',{deviceId:'mac',accountId:guest,capabilities:['launch','note']})
  const handle=(self,op,data={},id)=>cloud.handle(self,{op,data,id})
  assert.deepEqual(handle(owner,'catalog',{target:'mac'}),{apps:['Safari','Calendar'],browsers:['Safari']})
  assert.throws(()=>handle(member,'catalog',{target:'mac'}),{status:403})
  assert.throws(()=>handle(owner,'catalog',{target:member}),{status:404})
  const {job}=await hub.ask(owner,{text:'Bring up my calendar app please',target:'mac'})
  assert.equal(job.status,'pending')
  assert.equal(handle(owner,'state').jobs[0].canReview,true)
  assert.throws(()=>handle(other,'approve',{},job.id),{status:404})
  assert.throws(()=>handle(owner,'approve',{value:'Safari'},job.id),{status:403})
  const shared=(await hub.ask(member,{text:'Note A suggestion',target:'mac'})).job
  assert.equal(handle(member,'state').jobs[0].canReview,undefined)
  assert.throws(()=>handle(member,'approve',{},shared.id),{status:403})
  const restricted=(await hub.ask(owner,{text:'Run shortcut Studio',target:'mac'})).job
  assert.throws(()=>handle(owner,'approve',{},restricted.id),{status:403})
  assert.equal(actions.length,0)
  const result=await handle(owner,'approve',{},job.id)
  assert.equal(result.job.status,'done')
  assert.throws(()=>handle(owner,'approve',{},job.id),{status:409})
  assert.deepEqual(actions,[{action:'launch',value:'Calendar'}])
})
