// Verdict 0196: a lost result under a pause or a stop, then every order of the four things that may come after it.
// Every part is the real one (tests/simulator/world.js). The faults are the store's, the link's and the web port's.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createEngine} from '../hub/engine.js'
import {answered,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'

const settle=async()=>{ for(let turn=0;turn<20;turn++) await new Promise(resolve=>setImmediate(resolve)) }
const S1='a11ce000-0000-4000-8000-000000000001', S2='a11ce000-0000-4000-8000-000000000002'
const channelOf=built=>({via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
  machine:built.coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,
  peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'})

const rows={
  'a command':{lose:'effect.settled',during:'do',build(){
    const built=forEngine('machine-run','app')
    built.request={action:'devices.run.launch',input:{machine:S2,action:'launch',app:'Synthetic'}}
    return built
  }},
  'a turn with a hand-over':{lose:'launch.settled',during:'poll',build(){
    const built=forEngine('draft-edit-in-words','app')
    const [first,second,last]=built.model
    first.use=[{name:'look_up',input:{kind:'context',query:'Release plan'}},{name:'look_up',input:{kind:'tool',id:'tasks.run'}}]
    second.use=[{name:'hand_over',input:{machine:S2,provider:'claude',goal:'Run the release checks.'}}]
    built.model=[first,second,last]
    built.provider=forEngine('machine-run','app').provider
    built.request={action:'luma.ask',input:{text:'Do what the release plan says.'}}
    return built
  }},
  'a workflow of two steps':{lose:'launch.settled',during:'poll',build(){
    const built=forEngine('machine-run-workflow','app')
    const flow=built.rows.automations[0].body
    const [first]=flow.nodes, result=flow.nodes.at(-1)
    flow.nodes=[first,{...first,id:'n3',title:'Check again'},result]
    flow.arrows=[{from:first.id,to:'n3'},{from:'n3',to:result.id}]
    return built
  }},
  'a machine task':{lose:'launch.settled',during:'poll',build:()=>forEngine('machine-run','app')},
  'a page of its own':{lose:'read',during:'fetch',build(){
    const built=forEngine('machine-run','app')
    built.request={action:'web.read',input:{address:built.pages[0].address??built.pages[0].url}}
    return built
  }},
}

// unsent: no append is lost. The stop or the pause comes while the launch or the command is being sent, and no reply
// comes back.
async function play(kind,asked,found,after,unsent=false){
  const row=rows[kind], built=row.build()
  // The engine gets a journal that keeps what it refused.
  const watched=journal=>Object.create(journal,{transact:{value:(...args)=>journal.transact(...args).catch(error=>{
    // Halted and not_stored are no refusal of what was written.
    if(/^invalid_/.test(error.message)) rejected.push(error.message)
    throw error
  })}})
  const world=await createWorld({fixture:built,modules:{'hub/engine.js':{createEngine:({ports,parts})=>
    createEngine({ports,parts:{...parts,journal:watched(parts.journal)}})}}})
  const channel=channelOf(built), signal=new AbortController().signal
  const rejected=[], errors=[]
  const requester=()=>world.stamp(channel).requester
  const call=async(name,input)=>{
    try{ return await answered(world.clock,world.contract[name]({channel,requester:requester(),signal,input})) }
    catch(error){ errors.push(name+': '+error.message); return null }
  }
  let losses=unsent?0:row.lose==='launch.settled'?2:1, lookup=unsent?found:'silent', done=false, operation=null
  const append=world.store.append.bind(world.store)
  world.store.append=batch=>{
    if(losses && batch.entries.some(entry=>entry.type===row.lose)){ losses--; world.store.fault({at:1,when:'before'}) }
    return append(batch)
  }
  const ask=async()=>{
    if(done || asked==='nothing') return
    // A page is fetched before start has answered, so its operation is read from the journal.
    operation??=world.parts.journal.view.recent(null,0)[0]?.operation
    done=true
    await world.contract[asked]({channel,requester:requester(),signal,input:{operation,wait:0}})
  }
  const links=world.machines?.link
  if(links){
    const send=links.send.bind(links)
    links.send=async(id,message,sig)=>{
      if(unsent && (message.op==='launch' || message.op==='do')){
        await ask()
        throw new Error('no_reply')
      }
      if(!unsent && message.op===row.during) await ask()
      if(message.op==='lookup' || message.op==='withdraw'){
        if(lookup==='silent') throw new Error('no_reply')
        if(lookup==='nothing') return message.op==='lookup'?{ok:true,found:'none'}:{ok:true,state:'withdrawn'}
      }
      return send(id,message,sig)
    }
  }
  if(row.during==='fetch'){
    const fetch=world.web.fetch.bind(world.web)
    let first=true
    world.web.fetch=async(...args)=>{ if(first){ first=false; await ask() } return fetch(...args) }
  }
  const {action,input}=built.request
  let shown=await call('start',{action,input,key:'6b8f0d3c-1111-4222-8333-000000000001',separateFrom:null,wait:0,base:null,
    deadline:null,minted:false,review:false,tell:'client'})
  operation=shown?.ids.operation
  const view=()=>world.parts.journal.view
  const run=()=>view().operation(operation).run
  const pass=async()=>{
    for(let turn=0;turn<200;turn++){
      await settle()
      await world.clock.advance(100)
      const card=view().waiting({run:run()})[0]
      if(card && ['start','approval','private-step'].includes(card.class) && !view().run(run()).paused){
        await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]})
      }
      if(!['running'].includes(view().run(run()).state)) break
    }
    await settle()
  }
  await pass()
  const look=()=>({state:view().run(run()).state,reason:view().run(run()).reason,paused:!!view().run(run()).paused,
    stop:!!view().run(run()).stop,steps:view().steps(run()).map(s=>[s.action,s.state,s.reason])})
  const trail=[look()]
  const launched=()=>world.machines?.counts().launches??0
  const byStep=()=>view().run(run()).launches.map(id=>view().launch(id).step).reduce((seen,step)=>seen.set(step,1+(seen.get(step)??0)),new Map())
  // One launch of a step for its first attempt, and one for each continue of the owner: no other thing starts one.
  const early=[]
  let before=launched(), steps=byStep()
  if(before>1) early.push('the start launched '+before)
  lookup=found
  for(const what of after){
    if(what==='restart'){ try{ await world.restart() }catch(error){ errors.push('restart: '+error.message) } }
    else if(what==='continue') await call('continue',{operation})
    else if(what==='reconcile') await call('reconcile',{operation})
    else await Promise.all([call('reconcile',{operation}),call('reconcile',{operation})])
    await pass()
    await world.clock.advance(20000)
    await settle()
    trail.push({what,...look()})
    // A workflow that is continued goes on to its next step, which is that step's first attempt: one of each step.
    const now=byStep(), most=what==='continue'?1:0
    for(const [step,count] of now) if(count-(steps.get(step)??0)>most) early.push(what+' launched step '+step+' again')
    const all=what!=='continue'?0:kind==='a workflow of two steps'?2:1
    if(launched()-before>all) early.push(what+' launched '+(launched()-before))
    before=launched(), steps=now
  }
  const end=look(), problems=[]
  if(asked!=='nothing' && !(asked==='stop'?trail[0].stop:trail[0].paused)) problems.push('the '+asked+' never stood')
  if(rejected.length) problems.push('rejected '+rejected.join(' | '))
  if(errors.length) problems.push('errors '+errors.join(' | '))
  if(end.state==='running') problems.push('nobody works on a running run')
  if(end.state==='waiting' && !view().waiting({run:run()}).length) problems.push('waits with no card')
  if(end.stop && end.state!=='stopped' && !end.steps.some(s=>s[1]==='unknown')
    && !end.steps.every(s=>['done','reported','failed','stopped'].includes(s[1]))) problems.push('stop did not end it')
  // A required step that is blocked for a reason shows it on its run.
  const dead=view().steps(run()).find(s=>s.required && (s.state==='unavailable' || s.state==='blocked' && s.reason))
  if(dead && ['blocked','unavailable'].includes(end.state) && !end.reason) problems.push('the run hides '+dead.reason)
  // A run that is over, or blocked for a reason, holds nothing. A paused one that waits keeps what it holds.
  const operations=view().recent(null,0).filter(o=>o.run===run()).map(o=>o.operation)
  if(['done','reported','failed','stopped','denied','unavailable'].includes(end.state) || end.state==='blocked' && end.reason){
    const held=operations.flatMap(id=>view().reservations(id))
    if(held.length) problems.push('held '+held.length+' reservations')
  }
  // Contract O: after a reconcile that learned the end, no run of a turn stands at unknown.
  if(kind==='a turn with a hand-over' && found!=='silent' && after.some(what=>what.includes('reconcile'))
    && end.state==='unknown') problems.push('a turn stayed at unknown')
  // Contract O: a hand-over that was blocked and then reported leaves the run at reported.
  if(kind==='a turn with a hand-over' && end.steps[1]?.[1]==='reported' && !end.paused && !end.stop
    && !['done','reported','unknown'].includes(end.state)) problems.push('the turn did not end with its hand-over')
  const counts=world.machines?.counts()
  if(counts && counts.effects>1) problems.push('effects '+counts.effects)
  problems.push(...early)
  await world.close()
  return {problems,trail}
}

const after=['continue','reconcile','two reconciles','restart']
for(const kind of Object.keys(rows))
  test(kind+': a lost result under a pause or a stop can be taken to an end in every order',async()=>{
    const found=[]
    for(const asked of ['nothing','pause','stop'])
      for(const lookup of kind==='a page of its own'?['report']:['report','nothing','silent'])
        for(const first of after) for(const second of after){
          const got=await play(kind,asked,lookup,[first,second])
          if(got.problems.length) found.push({row:[asked,lookup,first,second].join(' '),problems:got.problems,trail:got.trail})
        }
    if(kind!=='a page of its own')
      for(const asked of ['pause','stop'])
        for(const first of after) for(const second of after){
          const got=await play(kind,asked,'nothing',[first,second],true)
          if(got.problems.length) found.push({row:['unsent',asked,first,second].join(' '),problems:got.problems,trail:got.trail})
        }
    const by={}
    for(const {row,problems,trail} of found) (by[problems.join('; ').replace(/run_\w+|op_\w+/g,'x')]??=[]).push({row,trail})
    assert.equal(found.length,0,Object.entries(by).map(([problem,list])=>
      problem+'  ['+list.length+' rows]\n    '+list[0].row+'\n    '+list[0].trail.map(t=>JSON.stringify(t)).join('\n    ')).join('\n'))
  })

// Task point 5 of the second fix round: a blocked page beside a blocked dispatch. The provider asks for a page, whose
// last append is lost, and then for a prompt that nobody answers.
for(const [who,names] of [['app','the run'],['agent','the run'],['app','the page']])
  test('a blocked dispatch goes before a blocked page beside it, when '+who+' continues '+names,async()=>{
    const built=forEngine('machine-run','app'), {address}=built.pages[0]
    built.provider=[{...built.provider[0],events:[{type:'tool',afterMs:100,tool:'web_read',input:{address,key:'4e700000-0000-4000-8000-000000000002'}},
      {type:'prompt',afterMs:500,prompt:'p1',text:'May the checks go on?',choices:[],expires:built.at+10000},
      {type:'stopped',afterMs:500}]}]
    for(const connection of built.connections) connection.scopes.push(
      {scope:'web:read',targets:'none',providers:'none',universes:'none',automations:'none',actions:['web.read']})
    const world=await createWorld({fixture:built})
    const channel=who==='app'?channelOf(built):{...channelOf(built),via:'local',deviceClass:'hub',label:'atlas',proof:null}
    const owner=channelOf(built), signal=new AbortController().signal
    const call=(name,input,as=channel)=>answered(world.clock,
      world.contract[name]({channel:as,requester:world.stamp(as).requester,signal,input}))
    let losses=1
    const append=world.store.append.bind(world.store)
    world.store.append=batch=>{
      if(losses && batch.entries.some(entry=>entry.type==='read')){ losses--; world.store.fault({at:1,when:'before'}) }
      return append(batch)
    }
    let fetches=0
    const fetch=world.web.fetch.bind(world.web)
    world.web.fetch=(...args)=>{ fetches++; return fetch(...args) }
    const {ids}=await call('start',{action:'tasks.run',input:{machine:S2,provider:'claude',goal:'Run the release checks.'},
      key:'6b8f0d3c-1111-4222-8333-000000000009',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
      review:false,tell:'client'})
    const view=()=>world.parts.journal.view
    const run=()=>view().operation(ids.operation).run
    const pass=async(turns=250)=>{
      for(let turn=0;turn<turns;turn++){
        await settle()
        await world.clock.advance(100)
        const card=view().waiting({run:run()}).find(c=>['start','approval'].includes(c.class))
        if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]},owner)
      }
      await settle()
    }
    await pass()
    const steps=()=>view().steps(run()).map(s=>[s.action,s.state,s.reason])
    assert.deepEqual(steps(),[['tasks.run','blocked','expired'],['web.read','blocked','busy']])
    assert.deepEqual([view().run(run()).state,view().run(run()).reason],['blocked','expired'])
    const before=[world.machines.counts().launches,fetches]
    await call('continue',{operation:names==='the page'?view().steps(run())[1].operation:ids.operation})
    await settle()
    // The owner's starts the next attempt, a connection's starts nothing. Neither reads the page.
    assert.equal(fetches,before[1])
    if(who==='agent'){
      assert.equal(world.machines.counts().launches,before[0])
      assert.equal(view().run(run()).state,'blocked')
    }else{
      await settle(); await world.clock.advance(100); await settle()
      assert.equal(world.machines.counts().launches,before[0]+1)
    }
    await world.close()
  })

// Note 2 of verdict 0220: a turn's blocked hand-over is continued, and a pause comes around its new start.
async function handOver(who,when,restart){
  const built=forEngine('draft-edit-in-words','app'), [first,two,last]=built.model
  first.use=[{name:'look_up',input:{kind:'context',query:'Release plan'}},{name:'look_up',input:{kind:'tool',id:'tasks.run'}}]
  two.use=[{name:'hand_over',input:{machine:S2,provider:'claude',goal:'Run the release checks.'}}]
  built.model=[first,two,last]; built.provider=forEngine('machine-run','app').provider
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const agent={...owner,via:'local',deviceClass:'hub',label:'atlas',proof:null}
  const call=(name,input,as=owner)=>answered(world.clock,
    world.contract[name]({channel:as,requester:world.stamp(as).requester,signal,input}))
  let fail=true
  const link=world.machines.link, send=link.send.bind(link)
  link.send=async(id,message,gone)=>{
    if(fail && message.op==='launch') throw new Error('no_reply')
    if(fail && message.op==='lookup') return {ok:true,found:'none'}
    if(fail && message.op==='withdraw') return {ok:true,state:'withdrawn'}
    return send(id,message,gone)
  }
  const {ids:{operation}}=await call('start',{action:'luma.ask',input:{text:'Do what the release plan says.'},
    key:'6b8f0d3c-1111-4222-8333-000000000007',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
    review:who==='review',tell:'client'},who==='agent'?agent:owner)
  const view=()=>world.parts.journal.view, run=()=>view().operation(operation).run
  const cards=()=>view().waiting({run:run()})
  const press=async()=>{
    const card=cards()[0]
    if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]})
  }
  const pass=async(pressing=true,turns=150)=>{
    for(let turn=0;turn<turns;turn++){ await settle(); await world.clock.advance(100); if(pressing) await press() }
    await settle()
  }
  const held=()=>view().recent(null,0).filter(o=>o.run===run()).flatMap(o=>view().reservations(o.operation))
  const look=()=>({run:[view().run(run()).state,view().run(run()).reason],steps:view().steps(run()).map(s=>[s.action,s.state,s.reason]),
    cards:cards().map(c=>c.class),held:held().length,launches:world.machines.counts().launches})
  // when 'expired': nobody presses the first card of the hand-over, so it never launched.
  if(when==='expired' || when.startsWith('replaced')){
    for(let turn=0;turn<100 && !cards().some(c=>c.action==='tasks.run' || view().steps(run()).length>1);turn++){
      await settle(); await world.clock.advance(100); if(view().steps(run()).length<2) await press()
    }
    await world.clock.advance(100*24*3600*1000)
    await pass(false,20)
    assert.deepEqual(look().steps,[['luma.ask','blocked','expired'],['tasks.run','blocked','expired']],JSON.stringify(look()))
  }else{
    await pass()
    assert.deepEqual(look().run,['blocked','machine_offline'])
  }
  // when 'replaced': the expired hand-over never launched, and a later step of the run asks for the same again.
  if(when.startsWith('replaced')){
    const log=world.parts.journal.after(run(),0)
    const first=type=>log.find(e=>e.type===type && e.step===1)
    const again=type=>{
      const {seq,id,v,at,...rest}=first(type)
      return {...rest,step:2,operation:'op_'+'2'.repeat(32),...type==='step.opened'?{index:2}:{}}
    }
    const opened=again('step.opened'), state={epoch:opened.epoch,workspace:opened.workspace,account:opened.account,
      requester:opened.requester,run:opened.run,step:2,operation:opened.operation,type:'state',of:2}
    await world.parts.journal.transact(()=>({entries:[again('operation.reserved'),opened,
      {...state,from:'running',to:'blocked',reason:'expired'}]}))
  }
  // when 'in the middle': the turn is put where it has not ended, paused with its own step blocked for no reason. No
  // scripted model reaches that, so the journal is written as the gate's tests write it.
  if(when==='in the middle'){
    const head=world.parts.journal.after(run(),0).find(e=>e.type==='step.opened' && e.index===0)
    const at=Object.fromEntries(['epoch','workspace','account','requester','run','operation'].map(k=>[k,head[k]]))
    const move=(of,from,to)=>({...at,step:of==='run'?0:of,type:'state',of,from,to,reason:null})
    await world.parts.journal.transact(()=>({entries:[move(0,'blocked','running'),move('run','blocked','running'),
      {...at,step:null,type:'paused',by:head.requester},move(0,'running','blocked'),move('run','running','blocked')]}))
  }
  fail=false
  const carry=()=>call('continue',{operation})
  if(when==='replaced, then stopped') await call('stop',{operation})
  await carry()
  if(when.startsWith('replaced')){
    await pass()
    const end=look()
    await world.close()
    return end
  }
  if(when==='in the middle'){
    await pass()
    const gone=look()
    await carry()
    await pass()
    const end=look()
    await world.close()
    return {...end,gone}
  }
  if(when==='expired'){
    await settle()
    const raised=look()
    await pass()
    const end=look()
    await world.close()
    return {...end,raised}
  }
  // Before the press: the new card stands. After it: the launch is being started.
  if(when==='before the press') await settle()
  else await press()
  await call('pause',{operation})
  if(restart) await world.restart()
  await pass()
  await carry()
  await pass()
  const end=look()
  await world.close()
  return end
}

for(const who of ['app','agent','review'])
  for(const when of ['before the press','after the press'])
    for(const restart of [false,true])
      test('a pause '+when+' of a retried hand-over leaves one launch and nothing adrift: '+who+(restart?', with a restart':''),async()=>{
        const end=await handOver(who,when,restart)
        const hand=end.steps.find(s=>s[0]==='tasks.run')
        assert.notEqual(end.run[0],'running',JSON.stringify(end))
        assert.equal(end.launches,1,JSON.stringify(end))
        assert.equal(end.held,0,JSON.stringify(end))
        assert.equal(hand[1],'reported',JSON.stringify(end))
        assert.equal(end.run[0],'reported',JSON.stringify(end))
      })

// Note 3 of the same verdict: the card expired before any launch, so the turn's own step ended with the hand-over.
// The owner's continue raises the new card and both steps wait on it.
test('a continue of a hand-over whose card expired takes the turn to waiting with it',async()=>{
  const end=await handOver('agent','expired',false)
  assert.deepEqual(end.raised.steps.map(s=>s[1]),['waiting','waiting'],JSON.stringify(end.raised))
  assert.deepEqual(end.raised.cards,['start'])
  assert.deepEqual([end.run[0],end.launches,end.held],['reported',1,0],JSON.stringify(end))
  assert.deepEqual(end.steps.map(s=>s[1]),['done','reported'])
})

// Contract change 31: a paused turn that has not ended goes on, and starts no attempt until it has ended.
test('a continue of a paused turn that has not ended goes on with the turn and retries nothing',async()=>{
  const end=await handOver('app','in the middle',false)
  assert.equal(end.gone.launches,0,JSON.stringify(end.gone))
  assert.deepEqual(end.gone.steps.map(s=>s[1]),['done','blocked'],JSON.stringify(end.gone))
  assert.deepEqual([end.launches,end.held],[1,0],JSON.stringify(end))
  assert.deepEqual(end.steps.map(s=>s[1]),['done','reported'])
})

// Contract change 31: a step that had no effect and that a later step replaced no longer counts for the run.
test('a continue takes the step that replaced another, and the other no longer counts',async()=>{
  const end=await handOver('agent','replaced',false)
  assert.deepEqual(end.steps.map(s=>s[1]),['done','blocked','reported'],JSON.stringify(end))
  assert.deepEqual([end.run[0],end.launches,end.held],['reported',1,0],JSON.stringify(end))
})

// Contract change 33: a replaced step keeps its own state, but not where a stop ends the run at the owner's continue.
test('a stopped run takes its replaced dispatch to stopped with the others at the continue',async()=>{
  const end=await handOver('agent','replaced, then stopped',false)
  assert.deepEqual(end.steps.map(s=>s[1]),['stopped','stopped','stopped'],JSON.stringify(end))
  assert.deepEqual([end.run[0],end.launches,end.held],['stopped',0,0],JSON.stringify(end))
})

// Contract W: a machine run takes the step of the operation that the continue names, and no other. Its own dispatch is
// blocked beside one that its agent sent over the bridge.
for(const [named,stop] of [['its own',false],['the one over the bridge',false],['its own',true],['the one over the bridge',true]])
  test(stop?'one continue that names '+named+' ends both blocked dispatches of a stopped machine run'
    :'a continue of a machine run launches '+named+' blocked dispatch and no other',async()=>{
    const built=forEngine('machine-run','app')
    built.provider=[{...built.provider[0],events:[
      {type:'tool',afterMs:100,tool:'tasks_run',input:{machine:S2,provider:'claude',goal:'Check the notes.',key:'4e700000-0000-4000-8000-000000000003'}},
      {type:'prompt',afterMs:2000,prompt:'p1',text:'May the checks go on?',choices:[],expires:built.at+10000},
      {type:'stopped',afterMs:500}]}]
    const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
    const call=(name,input)=>answered(world.clock,
      world.contract[name]({channel:owner,requester:world.stamp(owner).requester,signal,input}))
    let sent=0
    const link=world.machines.link, send=link.send.bind(link)
    link.send=async(id,message,gone)=>{
      // The second launch, which is the one over the bridge, gets no reply and never ran.
      if(message.op==='launch' && ++sent===2) throw new Error('no_reply')
      if(sent===2 && message.op==='lookup') return {ok:true,found:'none'}
      return send(id,message,gone)
    }
    const {ids:{operation}}=await call('start',{action:'tasks.run',input:{machine:S2,provider:'claude',goal:'Run the release checks.'},
      key:'6b8f0d3c-1111-4222-8333-000000000011',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
      review:false,tell:'client'})
    const view=()=>world.parts.journal.view, run=()=>view().operation(operation).run
    const pass=async(turns=250)=>{
      for(let turn=0;turn<turns;turn++){
        await settle(); await world.clock.advance(100)
        const card=view().waiting({run:run()}).find(c=>['start','approval'].includes(c.class))
        if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]})
      }
      await settle()
    }
    await pass()
    const steps=view().steps(run())
    assert.deepEqual(steps.map(s=>[s.action,s.state]),[['tasks.run','blocked'],['tasks.run','blocked']],JSON.stringify(steps))
    const launches=index=>view().run(run()).launches.filter(id=>view().launch(id).step===index).length
    const before=[launches(0),launches(1)]
    if(stop){ await call('stop',{operation}); await settle() }
    await call('continue',{operation:named==='its own'?operation:steps[1].operation})
    await pass(5)
    if(stop){
      const held=view().recent(null,0).filter(o=>o.run===run()).flatMap(o=>view().reservations(o.operation)).length
      assert.deepEqual([view().run(run()).state,view().steps(run()).map(s=>s.state),held,launches(0),launches(1)],
        ['stopped',['stopped','stopped'],0,...before])
      return world.close()
    }
    assert.deepEqual([launches(0),launches(1)],named==='its own'?[before[0]+1,before[1]]:[before[0],before[1]+1])
    await world.close()
  })

// RUNS-4: a run that was stopped while it was unavailable ends as stopped, and raises no card.
test('a continue of a stopped machine run that was unavailable ends it as stopped',async()=>{
  const built=forEngine('machine-run','app')
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const agent={...owner,via:'local',deviceClass:'hub',label:'atlas',proof:null}
  const call=(name,input,as=owner)=>answered(world.clock,
    world.contract[name]({channel:as,requester:world.stamp(as).requester,signal,input}))
  const link=world.machines.link, send=link.send.bind(link)
  link.send=async(id,message,gone)=>message.op==='launch'?{ok:false,code:'machine_offline'}:send(id,message,gone)
  const {ids:{operation}}=await call('start',{action:'tasks.run',input:{machine:S2,provider:'claude',goal:'Run the release checks.'},
    key:'6b8f0d3c-1111-4222-8333-000000000013',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
    review:false,tell:'client'},agent)
  const view=()=>world.parts.journal.view, run=()=>view().operation(operation).run
  const cards=()=>view().waiting({run:run()})
  for(let turn=0;turn<100;turn++){
    await settle(); await world.clock.advance(100)
    if(cards()[0]) await call('answer',{handoff:cards()[0].id,digest:cards()[0].digest,decision:'approve',choice:null,text:null,shown:[]})
  }
  assert.equal(view().run(run()).state,'unavailable')
  await call('stop',{operation})
  await settle()
  await call('continue',{operation})
  await settle()
  assert.deepEqual([view().run(run()).state,view().steps(run()).map(s=>s.state),cards().length,world.machines.counts().launches,
    view().reservations(operation).length],['stopped',['stopped'],0,0,0])
  await world.close()
})

// Verdict 0240, finding 1: a stopped run whose dispatch ended blocked is ended as stopped by the owner's continue,
// whatever its own step says. One world with every launch from the given one on lost until the continue.
async function stopped(built,request,who,failFrom){
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const agent={...owner,via:'local',deviceClass:'hub',label:'atlas',proof:null}
  const call=(name,input,as=owner)=>answered(world.clock,
    world.contract[name]({channel:as,requester:world.stamp(as).requester,signal,input}))
  let sent=0, fail=true
  const link=world.machines.link, send=link.send.bind(link)
  link.send=async(id,message,gone)=>{
    if(message.op==='launch') sent++
    if(fail && sent>=failFrom){
      if(message.op==='launch') throw new Error('no_reply')
      if(message.op==='lookup') return {ok:true,found:'none'}
      if(message.op==='withdraw') return {ok:true,state:'withdrawn'}
    }
    return send(id,message,gone)
  }
  const {ids:{operation}}=await call('start',{...request,key:'6b8f0d3c-1111-4222-8333-000000000017',separateFrom:null,
    wait:0,base:null,deadline:null,minted:false,review:false,tell:'client'},who==='agent'?agent:owner)
  const view=()=>world.parts.journal.view, run=()=>view().operation(operation).run
  const pass=async(turns=300)=>{
    for(let turn=0;turn<turns;turn++){
      await settle(); await world.clock.advance(100)
      const card=view().waiting({run:run()}).find(c=>['start','approval'].includes(c.class))
      if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]})
    }
    await settle()
  }
  await pass()
  const dead=view().steps(run()).find(s=>s.action==='tasks.run' && s.state==='blocked')
  assert.ok(dead,JSON.stringify(view().steps(run())))
  await call('stop',{operation})
  await settle()
  fail=false
  // The bridge child is named by its own operation, every other run by the operation that started it.
  await call('continue',{operation:built.named==='child'?dead.operation:operation})
  await pass(60)
  const end={run:view().run(run()).state,dead:view().steps(run()).find(s=>s.index===dead.index).state,
    held:view().recent(null,0).filter(o=>o.run===run()).flatMap(o=>view().reservations(o.operation)).length}
  await world.close()
  return end
}
const ENDED={run:'stopped',dead:'stopped',held:0}

for(const who of ['app','agent'])
  test('a continue of a stopped workflow with a blocked dispatch ends it as stopped: '+who,async()=>{
    const built=forEngine('machine-run-workflow','app')
    assert.deepEqual(await stopped(built,built.request,who,1),ENDED)
  })

test('a continue of a stopped turn of a connection, whose own step is done, ends it as stopped',async()=>{
  const built=forEngine('draft-edit-in-words','app'), [first,two,last]=built.model
  first.use=[{name:'look_up',input:{kind:'context',query:'Release plan'}},{name:'look_up',input:{kind:'tool',id:'tasks.run'}}]
  two.use=[{name:'hand_over',input:{machine:S2,provider:'claude',goal:'Run the release checks.'}}]
  built.model=[first,two,last]; built.provider=forEngine('machine-run','app').provider
  assert.deepEqual(await stopped(built,{action:'luma.ask',input:{text:'Do what the release plan says.'}},'agent',1),ENDED)
})

test('a continue of a stopped machine run that reported ends the blocked dispatch of its agent as stopped',async()=>{
  const built=forEngine('machine-run','app'), events=built.provider[0].events
  built.provider=[{...built.provider[0],events:[{type:'tool',afterMs:100,tool:'tasks_run',
    input:{machine:S2,provider:'claude',goal:'Check the notes.',key:'4e700000-0000-4000-8000-000000000003'}},
  ...events.map((event,i)=>i?event:{...event,afterMs:5000})]}]
  built.named='child'
  const request={action:'tasks.run',input:{machine:S2,provider:'claude',goal:'Run the release checks.'}}
  assert.deepEqual(await stopped(built,request,'app',2),ENDED)
})

// Finding 2: a continue that names the read of the run's agent means the run's own dispatch, as the gate reads it.
test('continues that name a read over the bridge start the own dispatch once and hold nothing',async()=>{
  const built=forEngine('machine-run','app'), {address}=built.pages[0]
  built.provider=[{...built.provider[0],events:[
    {type:'tool',afterMs:100,tool:'web_read',input:{address,key:'4e700000-0000-4000-8000-000000000003'}},
    {type:'prompt',afterMs:2000,prompt:'p1',text:'May the checks go on?',choices:[],expires:built.at+10000},
    {type:'stopped',afterMs:500}]}]
  for(const connection of built.connections) connection.scopes.push(
    {scope:'web:read',targets:'none',providers:'none',universes:'none',automations:'none',actions:['web.read']})
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const call=(name,input)=>answered(world.clock,
    world.contract[name]({channel:owner,requester:world.stamp(owner).requester,signal,input}))
  const {ids:{operation}}=await call('start',{action:'tasks.run',input:{machine:S2,provider:'claude',goal:'Run the release checks.'},
    key:'6b8f0d3c-1111-4222-8333-000000000019',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
    review:false,tell:'client'})
  const view=()=>world.parts.journal.view, run=()=>view().operation(operation).run
  const pass=async turns=>{
    for(let turn=0;turn<turns;turn++){
      await settle(); await world.clock.advance(100)
      const card=view().waiting({run:run()}).find(c=>['start','approval'].includes(c.class))
      if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]})
    }
    await settle()
  }
  const held=()=>view().recent(null,0).filter(o=>o.run===run()).flatMap(o=>view().reservations(o.operation)).length
  await pass(250)
  assert.deepEqual(view().steps(run()).map(s=>[s.action,s.state,s.reason]),[['tasks.run','blocked','expired'],['web.read','done',null]])
  const read=view().steps(run())[1].operation, before=world.machines.counts().launches
  for(let turn=0;turn<5;turn++){ await call('continue',{operation:read}); await pass(20) }
  assert.deepEqual([held(),world.machines.counts().launches],[0,before+1])
  await world.restart()
  await pass(50)
  assert.deepEqual([held(),world.machines.counts().launches],[0,before+1])
  await world.close()
})

// ------------------------------------------------------------------ the last review of step 2 (RUNS-10, RUNS-11)
// The append that begins a step is not taken, and neither is the one that would block the step with busy.
async function refusedTwice(built,begins,{review=false}={}){
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const view=()=>world.parts.journal.view
  const call=(name,input)=>answered(world.clock,world.contract[name]({channel:owner,requester:world.stamp(owner).requester,signal,input}))
  const append=world.store.append.bind(world.store)
  let lost=0
  world.store.append=batch=>{
    if(lost===1 || !lost && batch.entries.some(begins)){ lost++; world.store.fault({at:1,when:'before'}) }
    return append(batch)
  }
  const later=async()=>{ for(let turn=0;turn<40;turn++){ await settle(); await world.clock.advance(250) } }
  const {action,input}=built.request
  const {ids}=await call('start',{action,input,key:'6b8f0d3c-1111-4222-8333-000000000001',separateFrom:null,wait:0,base:null,
    deadline:null,minted:false,review,tell:'client'})
  await later()
  assert.equal(lost,2,'two appends were not taken')
  const run=ids.run
  const look=()=>({run:view().run(run).state,running:view().steps(run).filter(s=>s.state==='running').map(s=>s.action),
    places:view().running(null).length,
    reservations:view().run(run).operations.reduce((sum,operation)=>sum+view().reservations(operation).length,0)})
  return {world,call,later,look,operation:ids.operation}
}
function handingOver(){
  const built=structuredClone(forEngine('greeting','app'))
  const [line]=built.model
  built.model=[{...line,use:[{name:'hand_over',input:{machine:S2,provider:'claude',goal:'Run the release checks.'}}]},
    {...line,for:{...line.for,nth:2}}]
  built.provider=forEngine('machine-run','app').provider
  return built
}

for(const [name,build,type,review] of [
  ['draft',()=>forEngine('draft-edit-in-words','app'),'effect.intended',true],
  ['hand-over',handingOver,'launch.intended',false],
]) test(`two refused appends at a turn's ${name} end the run at unknown, and it holds nothing`,async()=>{
  const {world,call,later,look,operation}=await refusedTwice(build(),entry=>entry.type===type,{review})
  const left={run:'unknown',running:[],places:0,reservations:0}
  assert.deepEqual(look(),left)
  for(const entry of ['stop','reconcile','continue']){
    await call(entry,{operation,wait:0})
    await later()
    assert.deepEqual(look(),left,entry)
  }
  await world.restart()
  await later()
  assert.deepEqual(look(),left,'restart')
})

test("two refused appends at a workflow's first step leave no step at running",async()=>{
  const {world,later,look}=await refusedTwice(forEngine('machine-run-workflow','app'),entry=>entry.type==='launch.intended')
  const left={run:'blocked',running:[],places:0,reservations:0}
  assert.deepEqual(look(),left)
  await world.restart()
  await later()
  assert.deepEqual(look(),left,'restart')
})

test('three refused appends at the end of a stopped hand-over, then a restart: the turn and its step are stopped, no place and no reservation is held, and no second Stop is needed',async()=>{
  const built=handingOver()
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const view=()=>world.parts.journal.view
  const call=(name,input)=>answered(world.clock,world.contract[name]({channel:owner,requester:world.stamp(owner).requester,signal,input}))
  // The append that would end the stopped step is not taken, nor the two that are tried after it.
  const append=world.store.append.bind(world.store)
  let lost=0
  world.store.append=batch=>{
    const ends=batch.entries.some(entry=>entry.type==='state' && entry.of===1 && entry.to==='stopped')
    if(lost<3 && (lost || ends)){ lost++; world.store.fault({at:1,when:'before'}) }
    return append(batch)
  }
  const later=async(turns=40)=>{ for(let turn=0;turn<turns;turn++){ await settle(); await world.clock.advance(250) } }
  const {action,input}=built.request
  const {ids}=await call('start',{action,input,key:'6b8f0d3c-1111-4222-8333-000000000001',separateFrom:null,wait:0,base:null,
    deadline:null,minted:false,review:false,tell:'client'})
  for(let turn=0;turn<100 && !world.machines.counts().launches;turn++) await later(1)
  assert.equal(world.machines.counts().launches,1)
  await call('stop',{operation:ids.operation,wait:0})
  await later()
  assert.equal(lost,3,'three appends were not taken')
  await world.restart()
  await later()
  const run=ids.run
  assert.deepEqual({run:view().run(run).state,steps:view().steps(run).map(s=>[s.action,s.state]),places:view().running(null).length,
    reservations:view().run(run).operations.reduce((sum,operation)=>sum+view().reservations(operation).length,0)},
    {run:'stopped',steps:[['luma.ask','stopped'],['tasks.run','stopped']],places:0,reservations:0})
})

// A hand-over that a provider works on. refuse says which appends the store does not take.
async function atHandOver(refuse){
  const built=handingOver()
  const world=await createWorld({fixture:built}), owner=channelOf(built), signal=new AbortController().signal
  const view=()=>world.parts.journal.view
  const call=(name,input)=>answered(world.clock,world.contract[name]({channel:owner,requester:world.stamp(owner).requester,signal,input}))
  const append=world.store.append.bind(world.store)
  world.store.append=batch=>{
    if(refuse(batch.entries)) world.store.fault({at:1,when:'before'})
    return append(batch)
  }
  const later=async(turns=40)=>{ for(let turn=0;turn<turns;turn++){ await settle(); await world.clock.advance(250) } }
  const {action,input}=built.request
  const {ids}=await call('start',{action,input,key:'6b8f0d3c-1111-4222-8333-000000000001',separateFrom:null,wait:0,base:null,
    deadline:null,minted:false,review:false,tell:'client'})
  for(let turn=0;turn<100 && !world.machines.counts().launches;turn++) await later(1)
  assert.equal(world.machines.counts().launches,1)
  const run=ids.run
  const look=()=>({run:view().run(run).state,steps:view().steps(run).map(s=>[s.action,s.state]),places:view().running(null).length,
    reservations:view().run(run).operations.reduce((sum,operation)=>sum+view().reservations(operation).length,0),
    calls:view().run(run).calls.length,launches:world.machines.counts().launches})
  const count=type=>world.parts.journal.after(run,0).filter(entry=>entry.type===type).length
  return {world,call,later,look,count,operation:ids.operation}
}
const onReport={run:'reported',steps:[['luma.ask','done'],['tasks.run','reported']],places:0,reservations:0,calls:1,launches:1}

test('three refused appends at the end of a hand-over, then a restart: the turn ends at reported on what its dispatch reported, also after a pause and a continue, no place and no reservation is held, no model is called and nothing is launched again',async()=>{
  for(const paused of [false,true]){
    let lost=0
    const {world,call,later,look,count,operation}=await atHandOver(entries=>{
      const ends=entries.some(entry=>entry.type==='state' && entry.of===1 && entry.to==='reported')
      return lost<3 && (lost>0 || ends) && ++lost>0
    })
    if(paused){
      await call('pause',{operation,wait:0})
      await call('continue',{operation,wait:0})
    }
    await later()
    assert.equal(lost,3,'three appends were not taken')
    await world.restart()
    await later()
    assert.deepEqual(look(),onReport,paused?'after a pause and a continue':'plain')
    assert.equal(count('call.settled'),count('call.intended'))
  }
})

test('a restart while a hand-over runs and the call.settled of the turn was refused: the launch is followed, its report ends the turn at once, and the journal has one call.settled for each call.intended',async()=>{
  // The refused append is the recovery's own, which would take the turn to unknown: the call.settled stays unwritten
  // and the turn's step stays at running while the launch is followed.
  let lost=0
  const {world,later,look,count}=await atHandOver(entries=>
    !lost && entries.some(entry=>entry.type==='state' && entry.of===0 && entry.to==='unknown') && ++lost>0)
  await assert.rejects(world.restart(),/not_stored/)
  await later()
  assert.equal(lost,1,'one append was not taken')
  assert.deepEqual(look(),onReport)
  assert.equal(count('call.intended'),1)
  assert.equal(count('call.settled'),1)
})

// ------------------------------------------------------------------ a pressed step has a driver (verdict 0435)
// The step that was pressed waits in line for the turn's driver, so it has no intent yet. It is no stray.
async function reviewed(built,{modules,refuse=()=>false,review=false}={}){
  const world=await createWorld({fixture:built,modules}), owner=channelOf(built), signal=new AbortController().signal
  const view=()=>world.parts.journal.view
  const send=(name,input)=>world.contract[name]({channel:owner,requester:world.stamp(owner).requester,signal,input})
  const append=world.store.append.bind(world.store)
  world.store.append=batch=>{
    if(refuse(batch.entries)) world.store.fault({at:1,when:'before'})
    return append(batch)
  }
  const later=async(turns=40)=>{ for(let turn=0;turn<turns;turn++){ await settle(); await world.clock.advance(250) } }
  const {action,input}=built.request
  const {ids}=await answered(world.clock,send('start',{action,input,key:'6b8f0d3c-1111-4222-8333-000000000001',separateFrom:null,
    wait:0,base:null,deadline:null,minted:false,review,tell:'client'}))
  const card=()=>view().waiting({run:ids.run})[0]
  for(let turn=0;turn<100 && !card();turn++) await later(1)
  assert.ok(card(),'a card waits')
  // The answer is not awaited: it stands open while the turn's driver is still at work.
  let reply=null
  const press=decision=>{
    const handoff=card()
    const shown=(JSON.parse(view().text(handoff.card).text).files??[]).map(file=>file.sha)
    send('answer',{handoff:handoff.id,digest:handoff.digest,decision,choice:null,text:null,shown}).then(result=>reply=result)
  }
  const run=ids.run
  const steps=()=>view().steps(run).map(s=>[s.action,s.state])
  const receipts=action=>view().receipts(run).filter(receipt=>receipt.action===action).length
  return {world,view,run,later,press,steps,receipts,reply:()=>reply}
}

test("a Save that the owner presses while the turn still runs, where the turn's next model reply is lost: the Save answers done, the note is saved once and its receipt is written",async()=>{
  const built=structuredClone(forEngine('draft-edit-in-words','app'))
  built.faults=[{hop:'hub-model',message:'call',nth:3,what:'drop-reply',ms:0,for:'all',holds:null}]
  // One refused append at the commit gives the draft its card back.
  let lost=false
  const {world,view,later,press,steps,receipts,reply}=await reviewed(built,
    {refuse:entries=>!lost && entries.some(entry=>entry.type==='draft.closed') && (lost=true)})
  const note=built.rows.notes[0].id, revision=()=>view().row('notes',note).revision, before=revision()
  press('save')
  await later(1200)
  assert.equal(reply()?.state,'done',reply()?.problem)
  assert.equal(revision(),before+1)
  assert.equal(receipts('notes.save'),1)
  assert.deepEqual(steps().at(-1),['notes.save','done'])
  await world.restart()
  await later()
  assert.equal(revision(),before+1)
  assert.equal(receipts('notes.save'),1)
})

test('an Approve of an action that the owner presses while the turn still runs, where the turn then ends at unknown: the action runs once and its step ends with its own outcome',async()=>{
  // The real turns part, held after its step has raised the card. It then ends at unknown.
  const real=await import('../hub/engine-turns.js')
  let release
  const held=new Promise(resolve=>release=resolve)
  const modules={'hub/engine-turns.js':{createTurns:deps=>{
    const made=real.createTurns(deps)
    return {...made,run:async(...args)=>{
      const end=await made.run(...args)
      await held
      return {...end,state:'unknown',code:'unknown_outcome'}
    }}
  }}}
  const {world,view,run,later,press,steps,receipts,reply}=await reviewed(handingOver(),{modules,review:true})
  press('approve')
  await later(4)
  assert.equal(world.machines.counts().launches,0,'the step waits for the turn')
  release()
  await later()
  assert.equal(world.machines.counts().launches,1)
  // The turn did end at unknown, with the pressed step still open. The report of that step then settles the turn.
  assert.ok(world.parts.journal.after(run,0).some(entry=>entry.type==='state' && entry.of===0 && entry.to==='unknown'))
  assert.deepEqual(steps(),[['luma.ask','done'],['tasks.run','reported']],String(reply()?.problem))
  assert.equal(receipts('tasks.run'),1)
  assert.equal(view().running(null).length,0)
})
