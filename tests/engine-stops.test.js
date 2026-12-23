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
  // One launch for the first attempt, and one for each continue of the owner: no other thing starts one.
  const early=[]
  let before=launched()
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
    // A workflow that is continued goes on to its next step, which is that step's first attempt.
    const most=what!=='continue'?0:kind==='a workflow of two steps'?2:1
    if(launched()-before>most) early.push(what+' launched '+(launched()-before))
    before=launched()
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
for(const who of ['app','agent'])
  test('a blocked dispatch goes before a blocked page beside it, when '+who+' continues',async()=>{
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
    await call('continue',{operation:ids.operation})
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
