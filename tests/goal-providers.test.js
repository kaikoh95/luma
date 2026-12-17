// Exercise the same goal start through both owner surfaces. This coordinator
// and relay exist only for the test. Nothing talks to a real provider.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {fixture} from './cloud-fixture.js'
import {GoalHost,PairedAgents} from '../hub/paired-agents.js'

async function setup(t){
  const {hub,pair,close}=await fixture()
  t.after(close)
  const owner=await pair('owner','web','Workspace')
  const calls=[]
  const models={
    current:{name:'Starter',provider:'ollama',enabled:true,local:true},
    'saved:openai':{name:'Alternate',provider:'openai',enabled:true,local:false}
  }
  Object.assign(hub.ai,{
    agentModel:id=>models[id],
    info:()=>models.current,
    settings:async()=>({configs:{openai:{}}}),
    discoverServers:async()=>({providers:[],servers:[]}),
    agentCompletion:async(id,input,signal,self)=>{
      calls.push({id,self,goal:JSON.parse(input.user).goal})
      return {text:JSON.stringify({tool:'finish',input:{},answer:'Done using '+id}),usage:{input:5,output:3}}
    }
  })
  const none=async()=>[]
  Object.assign(hub.agent,{scanCLI:none,scanWorkers:none,scanApps:none,scanInstalled:none})
  const desktop={id:'mac',call:(op,data)=>op==='agent'?hub.agent.handle('mac',data):hub.goalRunner.handle(data,'mac')}
  const discover=actor=>actor.call('agent',{op:'goalProviders',target:'mac'})
  const start=(actor,revision,options={})=>actor.call('goals',{op:'createAgent',requestId:randomUUID(),brief:'Prepare an outline',
    target:'mac',revision:hub.agent.revision,providerRevision:revision,...options})
  async function drain(){
    for(let i=0;hub.sessions.active.size && i<200;i++) await delay(10)
    assert.equal(hub.sessions.active.size,0)
  }
  return {desktop,owner,hub,pair,calls,start,discover,drain}
}

for(const surface of ['desktop','owner']) test(surface+' can choose a provider for one goal without changing other runs or defaults',async t=>{
  const context=await setup(t)
  const {hub,calls,start,discover,drain}=context,actor=context[surface]
  const original=hub.agent.settings()
  const {providers,defaultProvider,revision}=await discover(actor)
  assert.equal(defaultProvider,'current')
  assert.ok(revision)
  assert(providers.some(p=>p.id===defaultProvider))
  assert(providers.some(p=>p.id==='saved:openai' && p.external===true))
  assert.deepEqual(calls,[])
  const override={requestId:randomUUID(),provider:'saved:openai',brief:'Prepare a different outline'}
  const [{goal:custom},{goal:standard}]=await Promise.all([start(actor,revision,override),start(actor,revision)])
  await drain()
  assert.equal(custom.provider,override.provider)
  assert.equal(standard.provider,undefined)
  const receipts=hub.state(actor.id).goals
  assert.equal(receipts.find(g=>g.id===custom.id)?.provider,override.provider)
  assert.equal(receipts.length,2)
  assert.deepEqual(receipts.map(g=>g.state),['complete','complete'])
  assert.equal((await start(actor,revision,override)).goal.id,custom.id)
  await assert.rejects(start(actor,revision,{...override,provider:'current'}),{status:409})
  assert.deepEqual(calls.sort((a,b)=>a.id.localeCompare(b.id)),[
    {id:'current',self:actor.id,goal:'Prepare an outline'},
    {id:override.provider,self:actor.id,goal:override.brief}
  ])
  assert.deepEqual(hub.agent.settings(),original)
})

test('stale and unavailable provider selections never run a goal with a substitute',async t=>{
  const {hub,owner,discover,start,calls}=await setup(t)
  const {revision}=await discover(owner)
  await assert.rejects(start(owner,randomUUID(),{provider:'saved:openai'}),{status:409})
  await assert.rejects(start(owner,revision,{provider:'saved:unavailable'}),{status:409})
  assert.deepEqual(calls,[])
  assert.deepEqual(hub.data.goals,[])
  assert.deepEqual(hub.sessions.rows,[])
})

const revision='a'.repeat(64)
const provider={id:'desk',name:'Desktop model',external:false}
const inventory={defaultProvider:provider.id,providers:[provider],revision}
const stale={status:409}

test('a portal workflow dispatches each phase with the paired machine defaults, its saved choice or a phase override',async t=>{
  const {pair,owner,drain,calls}=await setup(t)
  const peer=await pair('owner','macos','Studio'),instance=randomUUID()
  const poll=data=>peer.call('agent',{op:'machinePoll',instance,revision,...data})
  const defaults={id:'worker:studio',model:'fern',effort:'low',permission:'read'}
  const pinned={id:'worker:editor',model:'oak',effort:'medium',permission:'plan'}
  const override={id:'worker:studio',model:'cedar',effort:'high',permission:'ask'}
  const providers=[{id:defaults.id,name:'Studio agent',kind:'worker',external:false,options:{
    model:'fern',effort:'low',models:['fern','cedar'],byModel:{fern:['low'],cedar:['high']},
    permissions:{chat:'read'},permissionModes:[{id:'read',label:'Read only'},{id:'ask',label:'Ask first'}]
  }},{id:pinned.id,name:'Editor agent',kind:'worker',external:false,options:{
    models:['oak'],byModel:{oak:['medium']},permissionModes:[{id:'plan',label:'Plan only'}]
  }}]
  const machine={kind:'machine',machineId:peer.id,text:'Studio'}
  const nodes=[{kind:'human'},{kind:'luma'},machine,{kind:'phase',text:'Outline'},
    {...machine,choice:pinned,instructions:'Use team vocabulary.'},{kind:'phase',text:'Draft'},
    {kind:'diamond',text:'Quality',instructions:'Check',choice:override},
    {kind:'phase',text:'Summary'},{kind:'result'}]
    .map((n,i)=>({id:'n'+i,x:i*120,y:0,text:'',...n}))
  const edges=nodes.slice(1).map((n,i)=>({id:'e'+i,from:nodes[i].id,to:n.id,label:''}))
  edges[5].instructions='Check the draft only.'
  const {workflows:[{id,version,name}]}=await owner.call('goals',{op:'saveWorkflow',name:'Writing',prompt:'',graph:{nodes,edges}})
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  await owner.call('ask',{...ids,agent:true,luma:true,modelFirst:true,background:true,
    workflow:{id,version,input:''},text:'Run workflow · '+name})
  const status=()=>owner.call('sessions',{op:'status',...ids})
  const {session:{agent:{handoff}}}=await status()
  assert.equal(handoff.kind,'approval')
  assert.match(handoff.message,/Reconnect Studio/)
  await poll({chatV1:true,defaultProvider:defaults.id,providers})
  assert.equal((await poll()).task,undefined,'Reconnecting alone cannot approve work')
  await owner.call('sessions',{op:'respond',...ids,handoffId:handoff.id,decision:'approve'})
  let next,context=''
  for(const [brief,expected] of [['Outline',defaults],['Draft',pinned],['Check',override],['Summary',pinned]]){
    for(let i=0;i<100 && !next;i++){
      next=(await poll()).task
      if(!next) await delay(10)
    }
    if(!next) assert.fail((await status()).result?.reply||'Missing phase '+brief)
    const {id,model,effort,permission}=expected
    assert.equal(next.provider,id)
    assert.equal(next.chat,true)
    assert.equal(next.revision,revision)
    assert.deepEqual(next.options,{model,effort,permissions:{default:permission}})
    const scope=brief==='Outline'?'':'Use team vocabulary.\n\n'
    const handoff=brief==='Check'?'Check the draft only.\n':''
    assert.equal(next.brief.split('\n\n').slice(1).join('\n\n'),scope+handoff+brief)
    if(brief==='Check') assert.match(next.brief,/#6 phase → \[#7 diamond\] → #8 phase/)
    assert.equal(next.context,context)
    assert.equal((await poll()).task,undefined,'A phase must wait for its predecessor’s receipt')
    const reply=brief+' ready'
    context='Previous result: '+reply
    next=(await poll({done:{id:next.id,reply,failed:false}})).task
  }
  await drain()
  const {session,result}=await status()
  assert.equal(session.state,'complete')
  assert.equal(result.reply,'Summary ready')
  assert.deepEqual(session.delegates.map(d=>d.provider),['Studio agent','Editor agent','Studio agent','Editor agent'])
  assert(session.delegates.every(d=>d.host===peer.id && d.target===peer.id && d.state==='complete'))
  assert.deepEqual(calls,[],'No phase can fall back to the coordinator')
})

function paired(t){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const target=randomUUID(),instance=randomUUID()
  const device={id:target,platform:'linux',accountId:'owner'}
  const hosts=new PairedAgents({clipOwner:id=>id===target?device:undefined})
  const poll=patch=>hosts.poll(target,{instance,revision,...patch})
  const selection={target,id:provider.id,providerRevision:revision}
  const run=(brief,controller=new AbortController())=>hosts.run(selection,brief,controller.signal)
  return {poll,run,device,hosts,target,selection,instance}
}

test('an authorized idle host is notified without claiming work, and cancellation, expiry and removal release its watch',async t=>{
  const {poll,hosts,target,selection,instance}=paired(t)
  const watch=signal=>hosts.watch(target,{instance,revision},signal)
  assert.throws(()=>watch(),stale)
  assert.equal(poll({...inventory,chatV1:true}).watch,true)
  assert.throws(()=>hosts.watch(target,{instance:randomUUID(),revision}),stale)
  const stop=new AbortController(),cancelled=watch(stop.signal)
  stop.abort()
  assert.deepEqual(await cancelled,{ready:false})
  const idle=watch()
  t.mock.timers.tick(13001)
  assert.deepEqual(await idle,{ready:false})
  const waiting=watch(),progress=[]
  const task=hosts.run({...selection,chat:true},'Plan a review',new AbortController().signal,
    {progress:(status,round)=>progress.push({status,round})})
  assert.deepEqual(await waiting,{ready:true})
  assert.deepEqual(await watch(),{ready:true})
  const {id}=poll().task
  assert.equal(poll().task,undefined)
  poll({update:{id,stage:'planning',round:2}})
  poll({update:{id,stage:'untrusted message',round:'untrusted'}})
  assert.deepEqual(progress,[{status:'Planning step 2',round:2},{status:'Running the selected agent',round:0}])
  poll({done:{id,reply:'Done',failed:false}})
  assert.equal((await task).reply,'Done')
  const removed=watch()
  hosts.remove(target)
  assert.deepEqual(await removed,{ready:false})
  assert.throws(()=>watch(),stale)
})

test('a heartbeat renews the inventory lease and expiry retires pending work without redelivery',async t=>{
  const {poll,run,hosts,target}=paired(t)
  assert.equal(poll().refresh,true)
  assert.throws(()=>hosts.inventory(target),stale)
  poll({...inventory,providers:[{...provider,path:'/fixture/model',options:{private:true}}]})
  assert.deepEqual(hosts.inventory(target),inventory)
  const ended=assert.rejects(run('Draft a summary'),stale)
  t.mock.timers.tick(25000)
  assert.equal(poll().task.brief,'Draft a summary')
  t.mock.timers.tick(25000)
  assert.deepEqual(hosts.inventory(target),inventory)
  t.mock.timers.tick(11000)
  await ended
  assert.throws(()=>hosts.inventory(target),stale)
  assert.equal(poll().refresh,true)
  assert.deepEqual(poll(inventory).active,[])
})

test('each queued goal is delivered once and only its own receipt can complete it',async t=>{
  const {poll,run}=paired(t)
  poll(inventory)
  const first=run('Outline'),second=run('Summarize')
  const a=poll(),b=poll()
  assert.deepEqual([a.task.brief,b.task.brief],['Outline','Summarize'])
  assert.notEqual(a.task.id,b.task.id)
  assert.equal(poll().task,undefined)
  const done={id:b.task.id,reply:'Summary',failed:false,usage:{input:5}}
  assert.deepEqual(poll({done}).active,[a.task.id])
  assert.equal((await second).usage.input,5)
  assert.deepEqual(poll({done}).active,[a.task.id])
  assert.deepEqual(poll({done:{id:a.task.id,reply:'Outline ready',failed:false}}).active,[])
  assert.equal((await first).reply,'Outline ready')
  assert.equal(poll().task,undefined)
})

test('cancelling before or after delivery removes only the selected job and ignores late replies',async t=>{
  const {poll,run}=paired(t)
  poll(inventory)
  const a=new AbortController(),b=new AbortController()
  const before=assert.rejects(run('Skip this',a),stale)
  const after=assert.rejects(run('Start this',b),stale)
  a.abort()
  const {task}=poll()
  assert.equal(task.brief,'Start this')
  b.abort()
  await Promise.all([before,after])
  assert.deepEqual(poll({done:{id:task.id,reply:'Too late',failed:false}}).active,[])
  assert.throws(()=>run('Already stopped',a),{name:'AbortError'})
  assert.equal(poll().task,undefined)
})

test('an instance or provider revision change retires outstanding goals and requires a fresh inventory',async t=>{
  for(const change of [{instance:randomUUID()},{revision:'b'.repeat(64)}]){
    const {poll,run,hosts,target}=paired(t)
    poll(inventory)
    const ended=assert.rejects(run('Draft a summary'),stale)
    const {task}=poll()
    assert.equal(poll(change).refresh,true)
    await ended
    assert.throws(()=>hosts.inventory(target),stale)
    assert.deepEqual(poll({...inventory,...change,done:{id:task.id,reply:'Old reply',failed:false}}).active,[])
    t.mock.timers.reset()
  }
})

test('browser, shared and other-account devices cannot host or consume a goal',t=>{
  const {poll,hosts,target,device}=paired(t)
  for(const patch of [{platform:'web'},{shared:true},{accountId:'other'}]){
    Object.assign(device,{platform:'linux',accountId:'owner',shared:false},patch)
    assert.throws(()=>poll(inventory),{status:403})
    assert.throws(()=>hosts.inventory(target),stale)
  }
})

test('a large model list preserves the default, other providers and native choices on paired machines',async t=>{
  const providers=Array.from({length:150},(_,i)=>({id:'local:'+i,service:'local',serviceName:'Local',
    name:'Local · '+'模型'.repeat(24)+i,kind:'model',external:false}))
  providers.push({id:'agent',kind:'worker',name:'Native',external:true,options:{models:['one','two'],
    cliDefaults:{model:'two',effort:'high',permission:'plan',instructions:'private setup',profile:'/local/path'},
    efforts:['high'],permissionModes:[{id:'plan',label:'Plan only'}],cliOnlyPermissions:['Manual review']}},
    {id:'saved:example',kind:'saved',name:'Example · A',service:'saved:example',serviceName:'Example',external:true})
  const view={revision:'a'.repeat(64),defaultProvider:'local:149',providers}
  const agent={state:()=>({enabled:true}),chatProviders:async()=>view,revision:randomUUID()}
  const host=new GoalHost({sessions:{},agent})
  t.after(()=>host.disconnect())
  let packet
  const link={info:{hostGoals:true,id:'mac2'},call:async(op,data)=>{packet=data;return {active:[]}}}
  await host.poll(link,{self:'mac2',account:{id:'owner',role:'owner'},devices:[{id:'mac2',platform:'macos',accountId:'owner'}]})
  assert.ok(Buffer.byteLength(JSON.stringify(packet.providers))<=15000)
  assert.equal(packet.providers[0].id,view.defaultProvider)
  assert.equal(packet.providers.find(p=>p.id==='saved:example').serviceName,'Example')
  const native=packet.providers.find(p=>p.id==='agent')
  assert.deepEqual(native.options.models,['one','two'])
  assert.deepEqual(native.options.cliDefaults,{model:'two',effort:'high',permission:'plan'})
  assert.doesNotMatch(JSON.stringify(packet.providers),/private setup|local\/path/)
  assert(!Object.hasOwn(native.options,'cliOnlyPermissions'),'Drop unsupported labels from older machines')
  assert.equal(native.options.permissionModes[0].id,'plan')
})

test('removing a paired machine immediately invalidates its provider list',async t=>{
  const {hub,pair,owner}=await setup(t)
  const peer=await pair('owner','linux','Studio')
  const data={op:'machinePoll',instance:randomUUID(),...inventory}
  await peer.call('agent',data)
  const view=()=>owner.call('agent',{op:'goalProviders',target:peer.id})
  assert.deepEqual(await view(),inventory)
  hub.unpair(peer.id)
  assert.throws(()=>hub.agent.machines.inventory(peer.id),stale)
  await assert.rejects(view(),{status:404})
})

test('a lost paired machine cannot cause the coordinator to retry the brief with its own provider',async t=>{
  const {hub,pair,owner,start,drain,calls}=await setup(t)
  const peer=await pair('owner','windows','Studio')
  const instance=randomUUID()
  const poll=patch=>peer.call('agent',{op:'machinePoll',instance,revision,...patch})
  await poll(inventory)
  const select={target:peer.id,provider:provider.id,requestId:randomUUID()}
  await assert.rejects(start(owner,revision,{...select,provider:'current'}),stale)
  const {goal}=await start(owner,revision,select)
  let delivered
  for(let i=0;i<100 && !delivered;i++){
    delivered=(await poll()).task
    if(!delivered) await delay(10)
  }
  assert.equal(delivered?.provider,provider.id)
  const afterRestart=await poll({...inventory,instance:randomUUID()})
  assert.equal(afterRestart.task,undefined)
  assert.deepEqual(afterRestart.active,[])
  await drain()
  assert.equal(hub.state(owner.id).goals.find(row=>row.id===goal.id).state,'blocked')
  assert.equal((await start(owner,revision,select)).goal.id,goal.id)
  assert.deepEqual(calls,[])
})
