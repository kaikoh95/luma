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
  'a page of its own':{lose:'read',during:'fetch',build(){
    const built=forEngine('machine-run','app')
    built.request={action:'web.read',input:{address:built.pages[0].address??built.pages[0].url}}
    return built
  }},
}

async function play(kind,asked,found,after){
  const row=rows[kind], built=row.build()
  // The engine gets a journal that keeps what it refused.
  const watched=journal=>Object.create(journal,{transact:{value:(...args)=>journal.transact(...args).catch(error=>{
    if(error.message!=='not_stored') rejected.push(error.message)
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
  let losses=row.lose==='launch.settled'?2:1, lookup='silent', done=false, operation=null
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
      if(message.op===row.during) await ask()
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
  lookup=found
  let continues=0
  for(const what of after){
    if(what==='restart'){ try{ await world.restart() }catch(error){ errors.push('restart: '+error.message) } }
    else if(what==='continue'){ continues++; await call('continue',{operation}) }
    else if(what==='reconcile') await call('reconcile',{operation})
    else await Promise.all([call('reconcile',{operation}),call('reconcile',{operation})])
    await pass()
    await world.clock.advance(20000)
    await settle()
    trail.push({what,...look()})
  }
  const end=look(), problems=[]
  if(asked!=='nothing' && !(asked==='stop'?trail[0].stop:trail[0].paused)) problems.push('the '+asked+' never stood')
  if(rejected.length) problems.push('rejected '+rejected.join(' | '))
  if(errors.length) problems.push('errors '+errors.join(' | '))
  if(end.state==='running') problems.push('nobody works on a running run')
  if(end.state==='waiting' && !view().waiting({run:run()}).length) problems.push('waits with no card')
  if(end.stop && end.state!=='stopped' && !end.steps.some(s=>s[1]==='unknown')
    && !end.steps.every(s=>['done','reported','failed','stopped'].includes(s[1]))) problems.push('stop did not end it')
  const operations=view().recent(null,0).filter(o=>o.run===run()).map(o=>o.operation)
  if(['done','reported','failed','stopped','denied'].includes(end.state)){
    const held=operations.flatMap(id=>view().reservations(id))
    if(held.length) problems.push('held '+held.length+' reservations')
  }
  // Contract O: after a reconcile that learned the end, no run of a turn stands at unknown.
  if(kind==='a turn with a hand-over' && found!=='silent' && after.some(what=>what.includes('reconcile'))
    && end.state==='unknown') problems.push('a turn stayed at unknown')
  const counts=world.machines?.counts()
  if(counts){
    if(counts.effects>1) problems.push('effects '+counts.effects)
    const most=(kind==='a workflow of two steps'?2:1)+continues
    if(counts.launches>most) problems.push('launches '+counts.launches+' of '+most)
  }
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
    const by={}
    for(const {row,problems,trail} of found) (by[problems.join('; ').replace(/run_\w+|op_\w+/g,'x')]??=[]).push({row,trail})
    assert.equal(found.length,0,Object.entries(by).map(([problem,list])=>
      problem+'  ['+list.length+' rows]\n    '+list[0].row+'\n    '+list[0].trail.map(t=>JSON.stringify(t)).join('\n    ')).join('\n'))
  })
