// The twelve checks of step 2 (plan 12, acceptance) on the registry, grants, isolation and refusals.
// Each part keeps its own names inside a function of its own. Everything here is synthetic.
import {format} from 'node:util';
import {codes,limits,asks,refusal,entries as contractEntries} from '../../../hub/engine-contract.js';
import * as contractWords from '../../../hub/engine-contract.js';
import {rowProblems,toolRows,registry} from '../../../hub/action-registry.js';
import {todayRows} from '../../../hub/action-rows-today.js';
import {tools} from '../../../hub/connector-tools.js';
import * as shippedTools from '../../../hub/connector-tools.js';
import * as connectorTools from '../../../hub/connector-tools.js';
import {actions as todayActions} from '../today-actions.js';
import {forEngine} from '../fixture-scripts.js';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import {existsSync,readFileSync,mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {answered} from '../world.js';
import {pair} from '../../../hub/connector-channel.js';
import * as hubChannel from '../../../hub/connector-channel.js';
import {sha} from '../fixture.js';
import {PassThrough} from 'node:stream';
import {createInterface} from 'node:readline';
import {linearScheduler} from '../../../hub/engine-workflow.js';
import {sensitive} from '../../../hub/agent-handoffs.js';
import {run as launch} from '../../../hub/luma-mcp.js';
import * as gateModule from '../../../hub/engine-gate.js';
import * as productsModule from '../products.js';
import {oldApp} from '../stubs.js';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cloudExchange,seal,unseal} from '../../../hub/cloud.js';
import {desktop} from '../../../hub/planner.js';
import {bootCoordinator} from '../../baseline/coordinator.js';

// ---- a ----
const part_a=(()=>{
const ALWAYS=['luma_status','luma_check','luma_stop']
// Not in today's list: it is new in step 2 (Contract R, TODAY ACTIONS).
const NEW_IN_STEP_2=['notes.undo']
const NEW_TOOL='garden_count'
const newRow=Object.freeze({...toolRows.find(row=>row.id==='math.calculate'),id:'garden.count',title:'Count seeds',
  line:'Count the seeds of a synthetic garden.'})
const withNewRow={'hub/action-rows-today.js':{todayRows:[...todayRows,newRow]}}

const connectionId=word=>'conn_'+word.repeat(8).slice(0,32)
const greetingFixture=()=>forEngine('greeting','app')

// The channel that a door makes (Contract Q, and check 1 of Contract W for the device class).
const channelFor=(fixture,{label,door,device})=>({via:door,account:fixture.accounts[0],
  constellation:fixture.constellation,workspace:fixture.workspaces[0].id,
  machine:door==='local'?fixture.coordinator:device,deviceClass:door==='local'?'hub':'desktop',shares:0,label,
  handle:null,capability:null,peer:null,insideRun:false,proof:null})

// One connection's side of a world: the list that the hub serves it, and its tool calls.
function caller(world,fixture,record,results){
  const channel=channelFor(fixture,record)
  const asked=()=>{
    const stamped=world.stamp(channel)
    if(!stamped.ok) throw new Error(record.label+' is not stamped: '+stamped.code)
    return {channel,requester:stamped.requester,signal:new AbortController().signal}
  }
  return {
    async list(){
      const result=await world.contract.describe({...asked(),input:{}})
      results.push(result)
      if(result.problem!==null) throw new Error(record.label+' gets no list: '+result.problem)
      return result.data.find(item=>item.kind==='tools').value
    },
    async call(tool,input){
      const result=await world.toolCall({...asked(),tool,input})
      results.push(result)
      return result
    }
  }
}

// A connection made as the owner makes one: access.change with both confirmations, written through the journal.
async function makeConnection(world,fixture,word,label,scopes){
  const record={...fixture.connections[0],id:connectionId(word),label,reportedName:label,scopes,
    registryRevision:world.parts.registry.revision}
  const head={epoch:fixture.epoch,workspace:fixture.workspaces[0].id,account:fixture.accounts[0].id,
    requester:{kind:'coordinator',id:fixture.coordinator,account:fixture.accounts[0].id,machine:fixture.coordinator,
      grant:'none',origin:'none'},run:null,step:null,operation:null}
  await world.parts.journal.transact(view=>{
    const made=world.parts.access.change(view,{op:'make',id:record.id,record,by:'owner',reason:null,
      confirmed:{passport:true,owner:true}})
    if(!made.ok) throw new Error('the connection was refused: '+made.code+' at '+made.at)
    return {entries:made.entries.map(entry=>({...head,...entry}))}
  },{flush:true,lane:'owner'})
  return record
}

const activityOf=world=>world.parts.journal.view.activity()

// A grant of every action of today's tool rows, in every scope that a grant may hold.
const everyGrant=(fixture,machine)=>contractWords.scopes.filter(scope=>scope!=='owner').map(scope=>({scope,
  targets:['machines:read','devices:propose','tasks:run'].includes(scope)?[machine]:'none',
  providers:scope==='tasks:run'?[{machine,provider:'claude'}]:'none',universes:'none',automations:'none',
  actions:toolRows.filter(row=>row.scope===scope || row.second===scope).map(row=>row.id)}))

// The grants made before the change: the fixture's two, one that holds every tool of its day, and a paired one.
// Then the same store under a registry that has one more row and a fixture that has one more machine.
async function grown(world,results){
  const base=greetingFixture()
  const [,first]=base.machines
  const wide={...base.connections[0],id:connectionId('wide'),label:'wide',scopes:everyGrant(base,first.id)}
  const paired={...wide,id:connectionId('pair'),label:'pair',door:'paired',device:first.id}
  const fixture={...base,connections:[...base.connections,wide,paired]}
  const before=await world({fixture})
  const listed=new Map()
  for(const record of fixture.connections)
    listed.set(record.id,(await caller(before,fixture,record,results).list()).map(tool=>tool.name))
  await before.close()
  const newcomer={...first,id:'a11ce000-0000-4000-8000-000000000099',name:'Newcomer'}
  const next={...fixture,machines:[...fixture.machines,newcomer]}
  const after=await world({fixture:next,store:before.store,clock:before.clock,modules:withNewRow})
  return {after,fixture:next,old:fixture.connections,listed,newcomer}
}

return{
  'registry-complete':async({world,assert,collect})=>{
    const built=await world({fixture:greetingFixture()})
    assert.deepEqual(built.open(),[],'no part is a stand-in')
    const rows=built.parts.registry.actions
    const words={effects:contractWords.effects,scopes:contractWords.scopes,proofs:contractWords.proofs,
      doors:contractWords.doors}
    assert.deepEqual(rowProblems(rows,words),[])
    assert.equal(new Set(rows.map(row=>row.id)).size,rows.length,'one entry for each action')
    assert.equal(new Set(todayActions.map(action=>action.id)).size,todayActions.length,'an action stands once')
    const byId=new Set(rows.map(row=>row.id))
    assert.deepEqual(todayActions.filter(action=>!byId.has(action.registry)),[],'an action of today has no entry')
    const named=new Set(todayActions.map(action=>action.registry))
    assert.deepEqual(rows.map(row=>row.id).filter(id=>!named.has(id)),NEW_IN_STEP_2,'an entry of no action of today')

    const [sound,other]=['notes.read','notes.search'].map(id=>rows.find(row=>row.id===id))
    const {exposure,...bare}=sound
    const planted=[
      [[bare],'exposure','missing'],
      [[{...sound,exposure:{}}],'exposure','no-exposure'],
      [[{...sound,effect:['read','commit']}],'effect','two-effects'],
      [[{...sound,family:'planted'},{...other,family:'planted',effect:'commit'}],'family','family-mixes']
    ]
    for(const [bad,field,problem] of planted)
      assert.deepEqual(rowProblems(bad,words).map(found=>[found.field,found.problem]),[[field,problem]])
    collect({check:'registry-complete',activity:activityOf(built)})
    await built.close()
  },

  'tools-come-from-the-registry':async({world,assert,collect})=>{
    const results=[]
    const {after,fixture,listed}=await grown(world,results)
    const later=await makeConnection(after,fixture,'late','late',[{...fixture.connections[0].scopes
      .find(grant=>grant.scope==='ask'),actions:['garden.count']}])
    const side=caller(after,fixture,later,results)
    const tools=await side.list()
    assert.deepEqual(tools.map(tool=>tool.name),[...ALWAYS,NEW_TOOL])
    const made=tools.at(-1)
    assert.deepEqual([made.title,made.actions],[newRow.title,[newRow.id]])
    assert.ok(made.description.startsWith(newRow.line),made.description)
    assert.deepEqual(made.inputSchema.properties,newRow.input.properties)
    assert.ok([...listed.values()].every(names=>!names.includes(NEW_TOOL)),'the tool was there before its row')
    const answer=await side.call(NEW_TOOL,{expression:'2+2'})
    // Past the grant: no part of step 2 runs a made-up action.
    assert.equal(answer.problem,'unsupported')
    collect({check:'tools-come-from-the-registry',activity:activityOf(after),results})
    await after.close()
  },

  'new-action-enters-no-old-grant':async({world,assert,collect})=>{
    const results=[]
    const {after,fixture,old,listed,newcomer}=await grown(world,results)
    for(const record of old){
      const side=caller(after,fixture,record,results)
      assert.deepEqual((await side.list()).map(tool=>tool.name),listed.get(record.id),record.label+': its list moved')
      assert.equal((await side.call(NEW_TOOL,{expression:'2+2'})).problem,'scope_needed',record.label)
      // A new machine joins no grant: a grant without machines has no scope, one with machines does not name it.
      const holds=record.scopes.some(grant=>grant.scope==='machines:read')
      const inspected=await side.call('machines_inspect',{machine:newcomer.id})
      assert.equal(inspected.problem,holds?'target_not_granted':'scope_needed',record.label)
      if(record.scopes.some(grant=>grant.scope==='tasks:run')){
        const run=await side.call('tasks_run',{machine:newcomer.id,provider:'claude',goal:'Count the seeds.',
          key:'4e700000-0000-4000-8000-000000000099'})
        assert.equal(run.problem,'target_not_granted',record.label)
      }
    }
    // The control: a grant that was made after the machine and names it does reach it.
    const later=await makeConnection(after,fixture,'late','late',[{...fixture.connections[0].scopes
      .find(grant=>grant.scope==='machines:read'),targets:[newcomer.id]}])
    const [,first]=fixture.machines
    const granted=await caller(after,fixture,old[0],results).call('machines_inspect',{machine:first.id})
    const reached=await caller(after,fixture,later,results).call('machines_inspect',{machine:newcomer.id})
    assert.ok(!['scope_needed','target_not_granted','not_found'].includes(reached.problem),reached.problem)
    assert.equal(reached.problem,granted.problem,'the new machine is as reachable as an old one is to its own grant')
    collect({check:'new-action-enters-no-old-grant',activity:activityOf(after),results})
    await after.close()
  },

  'closed-by-default':async({world,assert,collect})=>{
    const results=[]
    const fixture=greetingFixture()
    const built=await world({fixture})
    const record=await makeConnection(built,fixture,'cedar','cedar',[])
    const side=caller(built,fixture,record,results)
    assert.deepEqual((await side.list()).map(tool=>tool.name),ALWAYS)
    assert.equal((await side.call('luma_status',{})).problem,null)

    const others=shippedTools.tools.filter(tool=>!ALWAYS.includes(tool.name))
    assert.equal(others.length,33)
    const [,machine]=fixture.machines, [note]=fixture.rows.notes
    let sent=0
    const key=()=>'4e700000-0000-4000-8000-'+String(++sent).padStart(12,'0')
    // The required fields of the published schema, filled with something of the right type.
    const filled=({properties,required})=>Object.fromEntries(required.map(name=>{
      const {type,enum:words,minimum}=properties[name]
      if(name==='key') return [name,key()]
      if(name==='machine') return [name,machine.id]
      if(name==='note') return [name,note.id]
      return [name,words?words[0]:type==='integer'?minimum:type==='array'?[]:type==='object'?{}:'x']
    }))
    const calls=others.flatMap(({name,inputSchema})=>{
      const input=filled(inputSchema)
      // One name, several entries: every action type of devices_run, and both forms of notes_draft.
      if(name==='devices_run') return inputSchema.properties.action.enum.filter(action=>action!=='note')
        .map(action=>[name,{...input,action}])
      // Text alone: the form of luma_steer that names an operation and no handoff.
      if(name==='luma_steer') return [[name,{...input,text:'x'}]]
      if(name==='notes_draft') return [[name,{title:'Seeds',key:key()}],[name,{note:note.id,base_revision:1,key:key()}]]
      return [[name,input]]
    })
    const answers=[]
    for(const [tool,input] of calls){
      const answer=await side.call(tool,input)
      answers.push(tool+(input.action?' '+input.action:'')+': '+answer.problem)
    }
    assert.deepEqual(answers.filter(line=>!line.endsWith(': scope_needed')),[])
    // With a question luma_steer is the answer to a handoff. A handoff that is not there is not_found before any
    // right is judged (Contract W, 'press').
    const chosen=await side.call('luma_steer',{operation:'x',question:'x',choice:'x',key:key()})
    assert.equal(chosen.problem,'not_found')
    collect({check:'closed-by-default',activity:activityOf(built),results})
    await built.close()
  }
}
})();

// ---- b ----
const part_b=(()=>{
// The channel of the first connection of the fixture, over the local door.
const localChannel=(fixture,label=fixture.connections[0].label)=>({via:'local',account:fixture.accounts[0],
  constellation:fixture.constellation,workspace:fixture.workspaces[0].id,machine:fixture.coordinator,
  deviceClass:'hub',shares:0,label,handle:null,capability:null,peer:null,insideRun:false,proof:null})
const signal=()=>new AbortController().signal
const agentTool=(world,fixture,tool,input)=>{
  const channel=localChannel(fixture), who=world.stamp(channel)
  if(!who.ok) throw new Error('the connection was not stamped: '+who.code)
  return world.toolCall({channel,requester:who.requester,tool,input,signal:signal()})
}
const leftBy=(world,results)=>({activity:world.parts.journal.view.activity(),results,requests:world.models.seen()})
const joined=(assert,world)=>assert.deepEqual(world.open(),[],'a part is still a stand-in')

// Every entry and every tool of one world, as a connection would send them.
async function askEverything(world,fixture){
  const [near,far]=hubChannel.pair({peerA:null,peerB:null})
  const served=hubChannel.serve({contract:world.contract,stamp:world.stamp,toolCall:world.toolCall},
    {channel:localChannel(fixture),stream:far,clock:world.clock})
  const client=hubChannel.connect({stream:near,clock:world.clock})
  await client.hello({label:fixture.connections[0].label,served:null})
  const list=await client.list(null)

  const channel=localChannel(fixture), {requester}=world.stamp(channel)
  const operation='op_'+'a'.repeat(32), handoff='hand_'+'a'.repeat(32)
  const inputs={describe:{},
    start:{action:'luma.ask',input:{text:'hello'},key:randomUUID(),separateFrom:null,wait:0,base:null,deadline:null,
      minted:false,review:false,tell:'client'},
    inspect:{operation,wait:0},steer:{operation,text:'more',key:randomUUID()},pause:{operation},continue:{operation},
    stop:{operation},withdraw:{operation},
    answer:{handoff,digest:'sha256:'+'0'.repeat(64),decision:'approve',choice:null,text:null,shown:[]},
    reconcile:{operation}}
  const entries={}
  for(const [entry,input] of Object.entries(inputs))
    entries[entry]=await world.contract[entry]({channel,requester,input,signal:signal()})

  // A new minute, so that the rate of check 0 does not answer in place of check 1.
  await world.clock.advance(60000)
  const valid={luma_ask:{text:'hello',key:randomUUID()},luma_status:{},luma_check:{operation,wait:0},
    luma_stop:{operation},luma_pause:{operation},luma_continue:{operation},
    luma_steer:{operation,text:'more',key:randomUUID()},tasks_run:{...forEngine('machine-run','agent').request.input,key:randomUUID()},
    notes_save:{draft:'draft_'+'a'.repeat(32),key:randomUUID()}}
  const tools={}
  for(const {name} of connectorTools.tools) tools[name]=await client.call(name,valid[name]??{},signal())
  client.close()
  served.close()
  return {list,entries,tools}
}

// While the setting is off: the hub serves no list and every call is answered not_connected.
async function closedToAll(assert,world,fixture){
  assert.equal(world.parts.access.settings(world.parts.journal.view).connections,false)
  const {list,entries,tools}=await askEverything(world,fixture)
  assert.equal(list.code,'not_connected')
  assert.equal(list.tools,undefined)
  assert.deepEqual(entries.describe.data,[])
  assert.equal(Object.keys(entries).length,10)
  assert.ok(Object.keys(tools).length>=30)
  for(const [name,result] of [...Object.entries(entries),...Object.entries(tools)])
    assert.equal(result.problem,'not_connected',name)
  assert.equal(world.report().effects+world.report().launches+world.report().modelCalls,0)
  return [...Object.values(entries),...Object.values(tools)]
}

// ---- standing grants
const BAD_SWITCHES=switches=>[
  ...Object.keys(switches).filter(name=>name!=='version').map(name=>[name+' standing',{...switches,[name]:'standing'}]),
  ...[['never','never'],['null',null],['true',true]].map(([word,value])=>
    ['device_action '+word,{...switches,device_action:value}]),
  ['a name outside the table',{...switches,whole_workflow:'press'}],
  ['a missing name',Object.fromEntries(Object.entries(switches).filter(([name])=>name!=='own_note_save'))]
]

// A new world over a copy of this one's store, with the record written into it behind every part.
async function planted(createWorld,world,fixture,switches){
  const store=world.store.copy()
  const {entries}=store.open()
  const seeded=entries.findLast(entry=>entry.type==='connection' && entry.record.id===fixture.connections[0].id)
  await store.append({entries:[{...seeded,seq:entries.at(-1).seq+1,record:{...seeded.record,switches}}],
    changes:[],flush:true})
  store.close()
  return createWorld({fixture,store,clock:world.clock})
}

const pressActions=(world,fixture)=>{
  const {requester}=world.stamp(localChannel(fixture))
  const rights=world.parts.access.rights(world.parts.journal.view,requester)
  return [...rights.actions].filter(id=>world.parts.registry.action(id).review.connection==='press')
}

// ---- the static import graph
const root=new URL('../../../',import.meta.url)
const IMPORT=/(?:^|[;\n}])[ \t]*(?:import|export)(?![\w$(.])(?:[\w$*{}\s,]*?\bfrom)?\s*['"]([^'"\n]+)['"]/g
function importGraph(entry){
  const seen=new Set(), todo=[new URL(entry,root).href]
  while(todo.length){
    const href=todo.pop()
    if(seen.has(href)) continue
    if(!existsSync(fileURLToPath(href))) throw new Error('an import names no file: '+href)
    seen.add(href)
    if(href.endsWith('.json')) continue
    for(const [,name] of readFileSync(fileURLToPath(href),'utf8').matchAll(IMPORT))
      if(name.startsWith('.')) todo.push(new URL(name,href).href)
  }
  return new Set([...seen].map(href=>href.slice(root.href.length)))
}

return{
  'connections-off-refuses-all':async({world:createWorld,assert,collect})=>{
    const fixture=forEngine('greeting','agent')
    const fresh=await createWorld({fixture,connections:false})
    joined(assert,fresh)
    const results=await closedToAll(assert,fresh,fixture)
    const logs=[leftBy(fresh,results)]
    await fresh.close()

    // The same store with the setting on serves a list and answers, so the refusals below come from the setting.
    const source=await createWorld({fixture})
    const open=await askEverything(source,fixture)
    assert.ok(open.list.tools.includes('luma_status'))
    assert.equal(open.tools.luma_status.problem,null)
    assert.notEqual(open.entries.describe.data.length,0)

    for(const as of ['upgrade','restore']){
      const copy=await source.copy(as)
      logs.push(leftBy(copy,await closedToAll(assert,copy,fixture)))
      await copy.close()
    }
    await source.close()
    collect({check:'connections-off-refuses-all',
      activity:logs.flatMap(one=>one.activity),results:logs.flatMap(one=>one.results),
      requests:logs.flatMap(one=>one.requests)})
  },

  'no-standing-grant':async({world:createWorld,surfaces,assert,collect})=>{
    const fixture=forEngine('machine-run','agent')
    const [atlas]=fixture.connections
    const run=()=>({...fixture.request.input,key:randomUUID(),wait:0})
    const results=[]
    const source=await createWorld({fixture})
    joined(assert,source)
    const {access,journal}=source.parts
    const confirmed={passport:true,owner:true}
    const change=(op,id,record)=>access.change(journal.view,{op,id,record,by:null,reason:null,confirmed})

    // Created: the one maker of a record takes no other switch, on any of its grant steps.
    const fern={...atlas,id:'conn_'+'f'.repeat(32),label:'fern'}
    assert.equal(change('make',fern.id,fern).ok,true)
    for(const [what,switches] of BAD_SWITCHES(atlas.switches)){
      for(const [op,record] of [['make',{...fern,switches}],['widen',{...atlas,switches}],
        ['regrant',{...atlas,switches}],['narrow',{...atlas,switches}]]){
        const answer=change(op,record.id,record)
        assert.deepEqual([answer.ok,answer.entries.length],[false,0],op+' with '+what)
      }
    }
    // Stored: the journal writes no record with another set of names.
    const head={epoch:fixture.epoch,workspace:fixture.workspaces[0].id,account:atlas.account,
      requester:{kind:'coordinator',id:fixture.coordinator,account:atlas.account,machine:fixture.coordinator,
        grant:'none',origin:'none'},run:null,step:null,operation:null}
    for(const [what,switches] of BAD_SWITCHES(atlas.switches).slice(-2))
      await assert.rejects(journal.transact(()=>({entries:[{...head,type:'connection',record:{...atlas,switches}}]})),
        what)

    // Honoured: with clean switches the action waits for its press. With a planted one nothing is held that waits.
    assert.notDeepEqual(pressActions(source,fixture),[])
    for(const [what,switches] of BAD_SWITCHES(atlas.switches)){
      // 'backup' is a copy as taken, and the record is planted in it.
      const backup=await source.copy('backup')
      const world=await planted(createWorld,backup,fixture,switches)
      assert.deepEqual(world.parts.journal.view.connection(atlas.id).switches,switches,what)
      assert.deepEqual(pressActions(world,fixture),[],what)
      const result=await agentTool(world,fixture,'tasks_run',run())
      const asked=await agentTool(world,fixture,'luma_ask',{text:'hello',key:randomUUID(),wait:0})
      results.push(result,asked)
      assert.deepEqual([result.problem,asked.problem],['scope_needed','scope_needed'],what)
      assert.deepEqual([world.report().launches,world.report().modelCalls,world.report().effects],[0,0,0],what)

      // Restored: the grant steps, which alone lift the restore hold, refuse the record as it stands.
      if(!what.endsWith(' standing')){ await world.close(); await backup.close(); continue }
      const restored=await world.copy('restore')
      const answer=restored.parts.access.change(restored.parts.journal.view,
        {op:'regrant',id:atlas.id,record:null,by:null,reason:null,confirmed})
      assert.deepEqual([answer.ok,answer.at],[false,'switches'],what)
      assert.equal(restored.parts.access.stateOf(restored.parts.journal.view,atlas.id).state,'restored',what)
      await restored.close()
      await world.close()
      await backup.close()
    }

    // A request that already waits still waits when a standing switch is written under it.
    const waiting=await agentTool(source,fixture,'tasks_run',run())
    assert.deepEqual([waiting.state,waiting.waiting?.for],['waiting','start'])
    await source.parts.journal.transact(()=>({entries:[{...head,type:'connection',
      record:{...atlas,switches:{...atlas.switches,task_and_workflow_start:'standing'}}}]}))
    await source.restart({crash:false})
    await source.clock.advance(5000)
    assert.equal(source.parts.journal.view.run(waiting.ids.run).state,'waiting')
    assert.equal(source.report().launches,0)
    results.push(waiting)
    const logs=leftBy(source,results)
    await source.close()

    // No one approval for a whole workflow: the start card lets no machine step start, and each step has its own.
    const flowFixture=forEngine('machine-run-workflow','agent')
    const flow=await createWorld({fixture:flowFixture})
    const app=surfaces.app({contract:flow.contract,stamp:flow.stamp,clock:flow.clock})
    const press=async()=>{
      const [card,...more]=await app.waiting()
      assert.ok(card,'no card is open')
      assert.equal(more.length,0,'one card at a time')
      const how=card.class==='question'?{decision:'answer',text:'Yes, go on.'}:{decision:'approve'}
      const reply=await answered(flow.clock,app.press({handoff:card.handoff,...how}))
      assert.equal(reply.problem,null)
      for(let at=0;at<100;at++) await flow.clock.advance(100)
      return card
    }
    const start=(more={})=>agentTool(flow,flowFixture,'automations_run',
      {...flowFixture.request.input,key:randomUUID(),wait:0,...more})
    const first=await start()
    assert.equal(first.state,'waiting')
    const startCard=await press()
    assert.equal(flow.report().launches,0,'the start card alone launched a step')
    const one=await press()
    assert.equal(flow.report().launches,1)
    // The workflow asks the owner a question of its own between the two, and that answer is no press for the next.
    assert.equal((await press()).class,'question')
    assert.equal(flow.report().launches,1,'the answer to a question launched a step')
    const two=await press()
    assert.equal(flow.report().launches,2)
    assert.deepEqual([startCard,one,two].map(card=>card.class),['start','start','start'])
    assert.equal(new Set([startCard.handoff,one.handoff,two.handoff]).size,3)
    // Nor for the automation: the next run of it asks again.
    const again=await start({separate_from:first.ids.operation})
    assert.deepEqual([again.state,again.problem],['waiting',null])
    for(let at=0;at<100;at++) await flow.clock.advance(100)
    assert.equal(flow.report().launches,2)
    assert.equal((await app.waiting()).length,1)
    const flowLogs=leftBy(flow,[first,again])
    await flow.close()
    collect({check:'no-standing-grant',
      activity:[...logs.activity,...flowLogs.activity],results:[...logs.results,...flowLogs.results],
      requests:[...logs.requests,...flowLogs.requests]})
  },

  'mcp-ends-at-the-door':async({assert,collect})=>{
    // Every packaged coordinator and npm start run hub/server.js.
    const loaded=importGraph('hub/server.js')
    // The walk follows the imports: it reaches far files, and from the launcher it does find the codec.
    assert.ok(['hub/core.js','hub/agent.js','web/note-lines.js'].every(file=>loaded.has(file)))
    assert.ok(importGraph('hub/luma-mcp.js').has('hub/connector-mcp.js'))
    assert.equal(loaded.has('hub/connector-mcp.js'),false,'the coordinator loads the MCP codec at start')
    collect({check:'mcp-ends-at-the-door'})
  }
}
})();

// ---- c ----
const part_c=(()=>{
// Its helpers stay in here, so that no name meets one of another part of this module.
const grantsMatrix=(()=>{
  const fixture=forEngine('greeting','app')

  // The expectation is written from the plan (12:383-403 and the hosted ceiling, 12:491), not read from the registry.
  const DEVICE_ACTIONS=['timer','launch','volume','window','open_url','browse','maps','clipboard','reminder','shortcut',
    'ask_ai','session'].map(type=>'devices.run.'+type)
  const BY_SCOPE={
    'status':['luma.status','luma.check','luma.stop'],
    'ask':['luma.ask','luma.steer','luma.pause','luma.continue','chats.list.own','chats.read.own','files.list',
      'files.read','files.search','files.write','files.edit','files.verify','math.calculate','data.query'],
    'machines:read':['machines.inspect','machines.inspect.providers','apps.search','shortcuts.list'],
    'devices:propose':DEVICE_ACTIONS,
    'interactive:propose':[],
    'tasks:run':['tasks.run'],
    'notes:read':['notes.search','notes.read','diagrams.query'],
    'notes:draft':['notes.draft.new','notes.draft.change'],
    'notes:write':['notes.save'],
    'media:read':['media.read'],
    'web:read':['web.read'],
    'owner_chats:read':['chats.list.owner','chats.read.owner'],
    'automation:read':['automations.list','automations.read'],
    'automation:draft':['automations.draft','automations.check'],
    'automation:run':['automations.run'],
    'universe:read':['universe.search','universe.read']
  }
  const HOSTED=new Set([...BY_SCOPE.status,...BY_SCOPE.ask,'machines.inspect',
    ...DEVICE_ACTIONS.filter(id=>!['devices.run.shortcut','devices.run.ask_ai','devices.run.session'].includes(id)),
    'web.read','notes.draft.new'])
  const TOOL_ACTIONS=Object.values(BY_SCOPE).flat()

  const [coordinator,s1,s2,shared,sharedIn,,phone]=fixture.machines.map(machine=>machine.id)
  const [owner,member,other,guest]=fixture.accounts
  const DOORS=['local','paired','hosted']
  const [universe1,universe2]=fixture.rows.universes.map(row=>row.id)
  const [workflow1,workflow2]=fixture.rows.automations.map(row=>row.id)
  const note=fixture.rows.notes[0].id
  const chat=fixture.rows.chats[0].id
  const file=fixture.rows.files[0].id
  const entry=fixture.rows.universes.find(row=>row.kind==='universe-entry').id
  const media=fixture.rows.media[0].id
  const madeUp='a11ce000-0000-4000-8000-000000000099'
  const CONFIRMED={passport:true,owner:true}

  // One valid input for every action, so that only rights and the door decide.
  const DEVICE_FIELDS={timer:{seconds:60},launch:{app:'Sketch'},volume:{level:10},window:{position:'left'},
    open_url:{address:'https://garden.example/notice'},browse:{app:'Browser',address:'https://garden.example/notice'},
    maps:{text:'garden'},clipboard:{text:'words'},reminder:{text:'water'},shortcut:{name:'Lights'},ask_ai:{text:'hello'},
    session:{name:'work'},note:{text:'words'}}
  const INPUT={
    'luma.status':{},'luma.check':{operation:'op_none'},'luma.stop':{operation:'op_none'},
    'luma.ask':{text:'hello'},'luma.steer':{operation:'op_none',text:'and more'},'luma.pause':{operation:'op_none'},
    'luma.continue':{operation:'op_none'},'chats.list.own':{},'chats.read.own':{chat},'files.list':{chat},
    'files.read':{chat,file},'files.search':{chat,text:'key'},'files.write':{chat,name:'a.txt',content:'words'},
    'files.edit':{chat,file,revision:1,find:'key',replace:'word'},
    'files.verify':{chat,file,sha256:'0'.repeat(64)},'math.calculate':{expression:'1+1'},
    'data.query':{chat,file},'machines.inspect':{machine:s1},'machines.inspect.providers':{machine:s1},
    'apps.search':{machine:s1},'shortcuts.list':{machine:s1},'tasks.run':{machine:s1,provider:'claude',goal:'Run it.'},
    'notes.search':{text:'release'},'notes.read':{note},
    'diagrams.query':{note,diagram:'delivery',query:'path',node:'QA',to:'Release',label:'passed'},
    'notes.draft.new':{title:'A title'},
    'notes.draft.change':{note,base_revision:4,changes:[{op:'set-label',node:'d_qa',label:'Checks'}]},
    'notes.save':{draft:'draft_none'},'media.read':{media},'web.read':{address:'https://garden.example/notice'},
    'chats.list.owner':{},'chats.read.owner':{chat},'automations.list':{},
    'automations.read':{automation:workflow1},
    'automations.draft':{name:'A flow',steps:[{title:'One',instructions:'Do it.',machine:s1,provider:'claude'}]},
    'automations.check':{automation:workflow1},'automations.run':{automation:workflow1,revision:1,input:[]},
    'universe.search':{universe:universe1,text:'plan'},'universe.read':{universe:universe1,entry},
    ...Object.fromEntries(Object.entries(DEVICE_FIELDS).map(([type,fields])=>
      ['devices.run.'+type,{machine:s1,action:type,...fields}]))
  }

  const PROVIDERS=[{machine:s1,provider:'claude'},{machine:s2,provider:'codex'}]
  // What the grant of one scope names. Everything else under it stays outside.
  const NAMED={
    'machines:read':{targets:[s1]},'devices:propose':{targets:[s1,phone,sharedIn]},
    'tasks:run':{targets:[s1,s2],providers:PROVIDERS},
    'automation:read':{targets:[workflow1],automations:[sha(fixture.rows.automations[0].body)]},
    'automation:draft':{targets:[workflow1],automations:[sha(fixture.rows.automations[0].body)]},
    'automation:run':{targets:[workflow1],automations:[sha(fixture.rows.automations[0].body)]},
    'universe:read':{universes:[universe1]}
  }
  const grantOf=scope=>({scope,targets:'none',providers:'none',universes:'none',automations:'none',
    actions:[...BY_SCOPE[scope],...(scope==='devices:propose'?['devices.run.note']:[])],...NAMED[scope]})

  let made=0
  function record(door,scopes,over={}){
    const n=String(++made).padStart(32,'0')
    return {...fixture.connections[0],id:'conn_'+n,label:'agent'+made,door,
      device:door==='paired'?s1:'none',scopes:scopes.map(grantOf),...over}
  }
  const channelOf=(connection,over={})=>({via:connection.door,account:owner,constellation:fixture.constellation,
    workspace:fixture.workspaces[0].id,
    machine:{local:coordinator,paired:connection.device,hosted:'none'}[connection.door],
    deviceClass:{local:'hub',paired:'desktop',hosted:'worker'}[connection.door],shares:0,
    label:connection.door==='hosted'?null:connection.label,handle:connection.door==='hosted'?connection.id:null,
    capability:null,peer:null,insideRun:false,proof:null,...over})

  // The hosted door has its own switch, which the seed does not set.
  async function worldWith(world,connections){
    const w=await world({fixture:{...fixture,connections}})
    const account=owner.id
    await w.parts.journal.transact(view=>({entries:w.parts.access.set(view,
      {name:'hosted',value:true,confirmed:CONFIRMED}).entries.map(made=>({epoch:fixture.epoch,
      workspace:fixture.workspaces[0].id,account,requester:{kind:'coordinator',id:coordinator,account,
        machine:coordinator,grant:'none',origin:'none'},run:null,step:null,operation:null,...made}))}),{lane:'owner'})
    return w
  }

  let keys=0
  const newKey=()=>'6e700000-0000-4000-8000-'+String(++keys).padStart(12,'0')
  // The five tools that start nothing come to the gate as their own entry, with no action.
  const ENTRIES={'luma.status':'inspect','luma.check':'inspect','luma.steer':'steer','luma.pause':'pause',
    'luma.continue':'continue','luma.stop':'stop'}
  // The gate's own answer. It writes nothing, so one cell leaves nothing for the next.
  async function gate(w,channel,action,input=INPUT[action]){
    // past a minute's share of calls, so that no cell is refused for the rate
    await w.clock.advance(4000)
    const who=w.stamp(channel)
    if(!who.ok) return who
    const nothing=ENTRIES[action]
    return w.parts.gate.check(w.parts.journal.view,{point:'admit',channel,requester:who.requester,
      entry:nothing??'start',action:nothing?null:action,input,key:newKey(),fresh:null,separateFrom:null,chat:null,
      base:null,deadline:null,minted:false,review:false,run:null,origin:null,operation:input.operation??null,
      handoff:null,admission:null,ask:null})
  }
  // The whole door: the stamp and the 36 tools.
  async function tool(w,channel,results,name,input={}){
    await w.clock.advance(4000)
    const who=w.stamp(channel)
    const result=who.ok
      ?await w.toolCall({channel,requester:who.requester,tool:name,input,signal:new AbortController().signal})
      :{problem:who.code,data:[]}
    results.push(result)
    return result
  }
  // 'granted' is the gate's yes. Of a no only its code counts.
  const cell=answer=>answer.ok?'granted':answer.code

  async function grantsMatrix({world,assert,collect}){
    const results=[], worlds=[]
    const open=async connections=>{
      const w=await worldWith(world,connections)
      worlds.push(w)
      return w
    }
    try{
      assert.deepEqual(registry.actions.filter(row=>row.exposure.agent==='typed-tool').map(row=>row.id).sort(),
        [...TOOL_ACTIONS].sort(),'the plan table covers every typed tool')

      // 1. Every scope, every action, every door: a connection that holds that scope and status.
      for(const scope of Object.keys(BY_SCOPE)){
        const held=['status',...(scope==='status'?[]:[scope])]
        const connections=DOORS.map(door=>record(door,held))
        const w=await open(connections)
        for(const connection of connections) for(const action of TOOL_ACTIONS){
          const inScope=held.some(name=>BY_SCOPE[name].includes(action))
          const answer=await gate(w,channelOf(connection),action)
          const got=cell(answer), at=scope+' '+connection.door+' '+action
          // providers asks for tasks:run beside machines:read, so no single scope holds it
          if(!inScope || action==='machines.inspect.providers') assert.equal(got,'scope_needed',at)
          else if(connection.door==='hosted' && !HOSTED.has(action)) assert.equal(got,'unsupported',at)
          // what a later check refuses (no such run, draft or own chat) has passed the rights and the door
          else assert.ok(answer.ok || ['5','6','7'].includes(answer.check),at+': '+got+' at '+answer.check)
        }
      }

      // 2. Every scope together. What is no tool stays refused for a connection on every door.
      const all=DOORS.map(door=>record(door,Object.keys(BY_SCOPE)))
      const [local,paired,hosted]=all
      const w=await open(all)
      for(const connection of all){
        const at=connection.door
        for(const row of registry.actions.filter(row=>row.exposure.agent!=='typed-tool')){
          const answer=await gate(w,channelOf(connection),row.id,INPUT[row.id]??{})
          assert.ok(['needs_person','unsupported'].includes(cell(answer)),at+' '+row.id+': '+cell(answer))
        }
      }

      // 3. Named targets.
      const targets=async(connection,action,input,expected)=>assert.equal(
        cell(await gate(w,channelOf(connection),action,input)),expected,
        connection.door+' '+action+' '+JSON.stringify(input))
      const outside=[[s2,'target_not_granted'],[coordinator,'target_not_granted'],[shared,'target_not_granted'],
        [sharedIn,'not_found'],[madeUp,'not_found']]
      for(const connection of [local,paired,hosted]){
        await targets(connection,'machines.inspect',{machine:s1},'granted')
        for(const [machine,code] of [...outside,[phone,'target_not_granted']])
          await targets(connection,'machines.inspect',{machine},code)
        await targets(connection,'devices.run.timer',{...INPUT['devices.run.timer'],machine:s1},'granted')
        await targets(connection,'devices.run.timer',{...INPUT['devices.run.timer'],machine:phone},'granted')
        // the grant names the shared-in device too, and it still is not there
        for(const [machine,code] of outside)
          await targets(connection,'devices.run.timer',{...INPUT['devices.run.timer'],machine},code)
      }
      for(const connection of [local,paired]){
        await targets(connection,'machines.inspect.providers',{machine:s1},'granted')
        const run=(machine,provider)=>({machine,provider,goal:'Run it.'})
        // from S1, a run on S1 is a run on the carrying machine: a paired grant may still name it
        await targets(connection,'tasks.run',run(s1,'claude'),'granted')
        await targets(connection,'tasks.run',run(s2,'codex'),'granted')
        for(const [machine,provider,code] of [[s1,'codex','target_not_granted'],[s1,'ollama','target_not_granted'],
          [s2,'claude','target_not_granted'],[coordinator,'claude','target_not_granted'],
          [shared,'claude','target_not_granted'],[phone,'claude','target_not_granted'],
          [sharedIn,'claude','not_found'],[madeUp,'claude','not_found']])
          await targets(connection,'tasks.run',run(machine,provider),code)
        await targets(connection,'universe.search',{universe:universe2,text:'plan'},'not_found')
        await targets(connection,'automations.read',{automation:workflow2},'not_found')
        await targets(connection,'automations.run',{automation:workflow2,revision:1,input:[]},'not_found')
      }

      // 4. Who may stand behind a door. Each has a record that the door finds, so the refusal is the gate's.
      const principals=[
        ['member',{account:member},{account:member.id,confirmedBy:member.id}],
        ['second account',{account:other},{account:other.id,confirmedBy:other.id}],
        ['guest',{account:guest},{account:guest.id,confirmedBy:guest.id}],
        ['shared machine',{shares:1,machine:shared},{}],
        ['phone',{deviceClass:'phone',machine:phone},{}]
      ]
      const cells=[]
      for(const [who,over,held] of principals) for(const door of DOORS){
        // the hosted door has no machine, so no shared machine and no phone comes through it
        if(door==='hosted' && !held.account) continue
        const device=door==='paired' && over.machine?{device:over.machine}:{}
        const connection=record(door,['status'],{...held,...device})
        const {machine,...rest}=over
        cells.push({who,door,connection,channel:channelOf(connection,door==='paired'?over:rest)})
      }
      const control=DOORS.map(door=>record(door,['status']))
      const doorsWorld=await open([...cells.map(made=>made.connection),...control])
      for(const connection of control)
        assert.equal((await tool(doorsWorld,channelOf(connection),results,'luma_status')).state,'done',connection.door)
      assert.equal(tools.length,36)
      for(const {who,door,channel} of cells){
        assert.ok(doorsWorld.stamp(channel).ok,who+' '+door+' has a record')
        for(const {name} of tools)
          assert.equal((await tool(doorsWorld,channel,results,name)).problem,'not_connected',who+' '+door+' '+name)
      }
      // The same people on the portal: a member holds no action, and a second account and a guest hold no scope.
      for(const account of [member,other,guest]){
        const portal={...channelOf(local),via:'portal',account,machine:'none',deviceClass:'web',label:null,
          handle:null,proof:'passport-session'}
        for(const row of registry.actions.filter(row=>!ENTRIES[row.id])){
          const got=cell(await gate(doorsWorld,portal,row.id,INPUT[row.id]??{}))
          assert.ok(['scope_needed','needs_person','unsupported'].includes(got),
            account.standing+' portal '+row.id+': '+got)
        }
      }

      // 5. What the hosted door refuses, as a tool call with every scope granted.
      for(const action of ['shortcut','ask_ai','session']){
        const input={machine:action==='ask_ai'?phone:s1,action,...DEVICE_FIELDS[action],key:newKey()}
        assert.equal((await tool(w,channelOf(hosted),results,'devices_run',input)).problem,'unsupported',action)
      }
      assert.equal(cell(await gate(w,channelOf(hosted),'machines.inspect.providers')),'unsupported')
      // the hosted machines_inspect tool stands for the action without the providers, and the local one holds both
      const offered=connection=>w.parts.registry.toolsFor(w.parts.access.rights(w.parts.journal.view,
        w.stamp(channelOf(connection)).requester),connection.door).find(made=>made.name==='machines_inspect').actions
      assert.deepEqual(offered(hosted),['machines.inspect'])
      assert.deepEqual(offered(local),['machines.inspect','machines.inspect.providers'])

      // machines_inspect answers for a machine that the grant names, and refuses one that it does not name
      for(const connection of all){
        const at=channelOf(connection)
        const named=await tool(w,at,results,'machines_inspect',{machine:s1})
        assert.deepEqual([named.state,named.problem],['done',null],at.via+' machines_inspect of a named machine')
        assert.equal((await tool(w,at,results,'machines_inspect',{machine:s2})).problem,'target_not_granted',at.via)
      }

      // 6. A shared-in device of another account.
      for(const connection of all){
        const at=channelOf(connection)
        assert.equal((await tool(w,at,results,'machines_inspect',{machine:sharedIn})).problem,'not_found',at.via)
        assert.equal((await tool(w,at,results,'devices_run',
          {machine:sharedIn,action:'timer',seconds:60,key:newKey()})).problem,'not_found',at.via)
      }

      // 7. A member gets one action on the machine that carries a connection. Step 2 has no People grant: it shows as a
      // share row on the channel and as the authority's pending revocation (12:350).
      const carried=record('paired',['status']), beside=record('local',['status'])
      const granting=await open([carried,beside])
      const before=channelOf(carried)
      assert.equal((await tool(granting,before,results,'luma_status')).state,'done')
      assert.equal(cell(await gate(granting,{...before,shares:1},'luma.ask')),'not_connected')
      granting.authority.revoke({id:'share-1',connection:carried.id,to:'ended',reason:'machine'})
      assert.equal((await tool(granting,before,results,'luma_status')).problem,'ended')
      assert.equal(granting.parts.access.stateOf(granting.parts.journal.view,carried.id).state,'ended')
      // the share is taken back, and the connection stays ended
      assert.equal((await tool(granting,before,results,'luma_status')).problem,'ended')
      assert.equal((await tool(granting,channelOf(beside),results,'luma_status')).state,'done')

      collect({check:'grants-matrix',results,
        activity:worlds.flatMap(made=>made.parts.journal.view.activity())})
    }finally{
      for(const made of worlds) await made.close()
    }
  }

  return grantsMatrix
})()

return{'grants-matrix':grantsMatrix}
})();

// ---- d ----
const part_d=(()=>{
const base=forEngine('greeting','app')
const MINUTE=61000, DAY=86400000
const [owner,other]=[base.accounts[0],base.accounts[2]]
const [coordinator,s1,s2]=base.machines.map(machine=>machine.id)
const id=(group,n)=>group+'-0000-4000-8000-'+String(n).padStart(12,'0')
const noteId=n=>id('0e000000',n), chatId=n=>id('c4a70000',n), fileId=n=>id('f11e0000',n), mediaId=n=>id('3ed10000',n)
const universeId=n=>id('07e10000',n), entryId=n=>id('e0750000',n), automationId=n=>id('f1000000',n)
const connId=label=>'conn_'+label.padEnd(32,'0')
const A=connId('atlas'), B=connId('cedar'), C=connId('hosted')

let keys=0
const key=()=>id('4e700000',++keys)

// ---- connections
const grant=(scope,extra={})=>({scope,targets:'none',providers:'none',universes:'none',automations:'none',
  actions:toolRows.filter(row=>row.scope===scope).map(row=>row.id),...extra})
const connection=(of,label,scopes,extra={})=>({...structuredClone(base.connections[0]),id:of,label,reportedName:label,
  scopes,...extra})
const refOf=(of,machine)=>({kind:'connection',id:of,account:owner.id,machine,grant:1,origin:{connection:of,grant:1}})

// ---- rows
const blank=structuredClone(base.rows.notes[0])
const row=(kind,of,title,body,extra={})=>({...blank,kind,id:of,title,body,...extra})
const byConnection=of=>({kind:'connection',id:of,label:'none'})
const chatRow=(n,title,text,extra={})=>row('chat',chatId(n),title,{rows:[{author:extra.author??blank.author,text,at:base.at}]},extra)
const fileRow=(n,chat,text,extra={})=>row('file',fileId(n),'File '+n,{chat,name:'file'+n+'.txt',text,sha:'sha256:'+'0'.repeat(64)},extra)

const channelOf=(via,over)=>({via,account:owner,constellation:base.constellation,workspace:base.workspaces[0].id,
  machine:coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,
  proof:null,...over})
const atlas=channelOf('local',{deviceClass:'hub',label:'atlas'})
const cedar=channelOf('paired',{machine:s1,label:'cedar'})
const hosted=channelOf('hosted',{machine:'none',deviceClass:'worker',handle:C})

// Each call stands in a minute of its own, so that no call rate is met.
async function call(world,channel,tool,input={}){
  await world.clock.advance(MINUTE)
  const who=world.stamp(channel)
  world.assert.ok(who.ok,'stamp '+channel.via+' '+who.code)
  return answered(world.clock,world.toolCall({channel,requester:who.requester,tool,input,signal:new AbortController().signal}))
}
// Everything but the times.
const bare=result=>JSON.parse(JSON.stringify(result,(name,value)=>name==='at'?undefined:value))

async function build(world,assert,fixture){
  const made=await world({fixture,faults:[]})
  made.assert=assert
  return made
}
const hand=(collect,check,world,results)=>collect({check,results,requests:world.models.seen(),
  activity:world.parts.journal.view.activity()})

// The owner writes one change of access into the journal, as the world's own restore does.
async function asOwner(world,make){
  const head={epoch:base.epoch,workspace:base.workspaces[0].id,account:owner.id,
    requester:{kind:'coordinator',id:coordinator,account:owner.id,machine:coordinator,grant:'none',origin:'none'},
    run:null,step:null,operation:null}
  await world.parts.journal.transact(view=>({entries:make(view).entries.map(entry=>({...head,...entry}))}),
    {flush:true,lane:'owner'})
}

// ---- isolation-ids
// Two connections, each with a named item of its own for every kind, and rows of a second account.
function idsFixture(){
  const rows=structuredClone(base.rows)
  const second={account:other.id,workspace:base.workspaces[2].id,author:{kind:'owner',id:other.id,label:'none'}}
  for(const [n,of,machine] of [[11,A,coordinator],[12,B,s1]]){
    rows.chats.push(chatRow(n,'Chat of a connection','Said by a connection.',
      {author:byConnection(of),ownerOfChat:refOf(of,machine)}))
    rows.files.push(fileRow(n,chatId(n),'A file of a connection.',{author:byConnection(of)}))
  }
  rows.notes.push({...structuredClone(base.rows.notes[0]),id:noteId(12),title:'Second plan'})
  rows.chats.push(chatRow(13,'Second chat','Said by another account.',second))
  rows.files.push(fileRow(13,chatId(13),'A file of another account.',second))
  rows.media.push(row('media',mediaId(12),'Second recording',{type:'audio/wav',transcript:'A second recording.'}),
    row('media',mediaId(13),'Their recording',{type:'audio/wav',transcript:'Another account.'},second))
  const universe=(n,entry,extra={})=>rows.universes.push(
    row('universe',universeId(n),'Theirs',{entries:[entryId(entry)],links:[],guidance:null},extra),
    row('universe-entry',entryId(entry),'Their entry',{text:'Their entry text.',sources:[],next:[]},
      {...extra,universe:universeId(n)}))
  universe(13,13,second)
  const flow=structuredClone(base.rows.automations[0])
  const copyOf=(n,extra={})=>({...flow,id:automationId(n),body:{...flow.body,id:automationId(n)},...extra})
  rows.automations.push(copyOf(12),copyOf(13,second))
  const digest=n=>rows.automations.find(one=>one.id===automationId(n))
  const held=(mine,machine)=>[grant('status'),grant('ask'),
    grant('tasks:run',{targets:[s2],providers:[{machine:s2,provider:'codex'}]}),
    grant('notes:read',{targets:[noteId(mine.note)]}),grant('notes:draft',{targets:[noteId(mine.note)]}),grant('notes:write'),
    grant('media:read',{targets:[mediaId(mine.media)]}),
    grant('owner_chats:read',{targets:[chatId(mine.chat)]}),
    grant('automation:read',{targets:[automationId(mine.flow)],automations:[machine(digest(mine.flow).body)]}),
    grant('automation:draft'),
    grant('automation:run',{targets:[automationId(mine.flow)],automations:[machine(digest(mine.flow).body)]}),
    grant('universe:read',{universes:[universeId(mine.universe)]})]
  return {rows,held}
}
const MINE={[A]:{note:1,media:1,chat:11,file:11,universe:1,entry:1,flow:1},
  [B]:{note:12,media:12,chat:12,file:12,universe:2,entry:8,flow:12}}
const SECOND={note:3,media:13,chat:13,file:13,universe:13,entry:13,flow:13}

async function isolationIds({world,surfaces,assert,collect}){
  const {sha}=await import('../fixture.js')
  const {rows,held}=idsFixture()
  const connections=[connection(A,'atlas',held(MINE[A],sha)),
    connection(B,'cedar',held(MINE[B],sha),{door:'paired',device:s1}),
    connection(C,'hosted',[grant('status'),grant('notes:draft',{actions:['notes.draft.new']})],
      {door:'hosted',device:'none'})]
  const made=await build(world,assert,{...base,rows,connections})
  await asOwner(made,view=>made.parts.access.set(view,{name:'hosted',value:true,confirmed:{passport:true,owner:true}}))
  const results=[], view=made.parts.journal.view
  const go=async(channel,tool,input)=>{ const result=await call(made,channel,tool,input); results.push(result); return result }

  // What each connection makes itself.
  const own={}
  for(const [of,channel] of [[A,atlas],[B,cedar]]){
    const used={draft:key(),task:key(),run:key()}
    const note=await go(channel,'notes_draft',{title:'Plan',content:'A draft of one connection.',key:used.draft})
    const task=await go(channel,'tasks_run',{machine:s2,provider:'codex',goal:'Check it.',wait:0,key:used.task})
    const run=await go(channel,'automations_run',{automation:automationId(MINE[of].flow),revision:1,input:[],key:used.run})
    assert.deepEqual([note,task,run].map(one=>one.problem),[null,null,null],'the makers of '+of)
    own[of]={channel,keys:used,operations:[note,task,run].map(one=>one.ids.operation),
      draft:'draft_'+note.ids.operation.slice(3)}
    assert.ok(view.draft(own[of].draft),'the draft of '+of+' is stored')
  }
  const hostedDraft=await go(hosted,'notes_draft',{title:'Hosted',content:'A hosted draft.',key:key()})
  assert.equal(hostedDraft.problem,null)
  const fromHosted={operation:hostedDraft.ids.operation,draft:'draft_'+hostedDraft.ids.operation.slice(3)}

  const nowhere={note:noteId(999),media:mediaId(999),chat:chatId(999),file:fileId(999),universe:universeId(999),
    entry:entryId(999),flow:automationId(999),draft:'draft_'+'Z'.repeat(32),operation:'op_'+'Z'.repeat(32),
    key:id('4e700000',999999)}
  const leaks=[]
  // The answer for another's ID is the answer for a made-up one, and it is not_found.
  async function closed(label,channel,tool,input,theirs,invented){
    const got=await go(channel,tool,input(theirs,key()))
    const made_up=await go(channel,tool,input(invented,key()))
    if(got.problem!=='not_found' || JSON.stringify(bare(got))!==JSON.stringify(bare(made_up)))
      leaks.push(label+' '+tool+': '+got.state+'/'+got.problem+' and made up '+made_up.state+'/'+made_up.problem)
  }
  const byOperation=[
    ['luma_check',operation=>({operation,wait:0})],['luma_stop',operation=>({operation})],
    ['luma_pause',operation=>({operation})],['luma_continue',operation=>({operation})],
    ['luma_steer',(operation,fresh)=>({operation,text:'Go on.',key:fresh})]]
  const named=mine=>[
    ['chat','chats_read',chat=>({chat})],['chat','files_list',chat=>({chat})],
    ['chat','files_search',chat=>({chat,text:'file'})],
    ['chat','files_write',(chat,fresh)=>({chat,name:'n.txt',content:'x',key:fresh})],
    ['file','files_read',file=>({chat:chatId(mine.chat),file})],
    ['file','files_verify',file=>({chat:chatId(mine.chat),file,sha256:'0'.repeat(64)})],
    ['note','notes_read',note=>({note})],['note','diagrams_query',note=>({note,query:'find',node:'QA'})],
    ['note','notes_draft',(note,fresh)=>({note,base_revision:1,changes:[{op:'set-label',node:'d_qa',label:'Q'}],key:fresh})],
    ['universe','universe_search',universe=>({universe,text:'entry plan'})],
    ['entry','universe_read',entry=>({universe:universeId(mine.universe),entry})],
    ['media','media_read',media=>({media})],
    ['flow','automations_read',automation=>({automation})],['flow','automations_check',automation=>({automation})],
    ['flow','automations_run',(automation,fresh)=>({automation,revision:1,input:[],key:fresh})]]

  for(const [of,against] of [[A,B],[B,A]]){
    const me=own[of].channel, them=own[against], label=of.slice(5,10)
    // The holder of an ID is not told not_found, so the refusals below are about who asks.
    for(const [kind,tool,input] of named(MINE[of])){
      const result=await go(me,tool,input(kind==='chat'?chatId(MINE[of].chat):kind==='note'?noteId(MINE[of].note)
        :kind==='file'?fileId(MINE[of].file):kind==='universe'?universeId(MINE[of].universe)
        :kind==='entry'?entryId(MINE[of].entry):kind==='media'?mediaId(MINE[of].media):automationId(MINE[of].flow),key()))
      assert.notEqual(result.problem,'not_found','own '+kind+' '+tool+' of '+of)
    }
    for(const operation of own[of].operations)
      assert.equal((await go(me,'luma_check',{operation,wait:0})).problem,null,'own operation')
    for(const used of Object.values(own[of].keys))
      assert.equal((await go(me,'luma_check',{key:used,wait:0})).problem,null,'own key')

    for(const whose of [MINE[against],SECOND]) for(const [kind,tool,input] of named(MINE[of])){
      const theirs={chat:chatId,note:noteId,file:fileId,universe:universeId,entry:entryId,media:mediaId,flow:automationId}[kind]
      await closed(label+(whose===SECOND?' of the second account':' of the other'),me,tool,input,theirs(whose[kind]),nowhere[kind])
    }
    for(const theirs of [them,fromHosted]){
      for(const operation of theirs.operations??[theirs.operation])
        for(const [tool,input] of byOperation) await closed(label,me,tool,input,operation,nowhere.operation)
      await closed(label,me,'notes_save',(draft,fresh)=>({draft,key:fresh}),theirs.draft,nowhere.draft)
    }
    await closed(label,me,'automations_check',draft=>({draft}),them.draft,nowhere.draft)
    for(const used of Object.values(them.keys)) await closed(label,me,'luma_check',k=>({key:k,wait:0}),used,nowhere.key)
  }

  // The second account asks by the connections' IDs and keys on its own app.
  const theirApp=surfaces.app({contract:made.contract,stamp:made.stamp,clock:made.clock,
    channel:{account:other,workspace:base.workspaces[2].id}})
  const asSecond=async(label,ask,theirs,invented)=>{
    await made.clock.advance(MINUTE)
    const got=await answered(made.clock,ask(theirs)), made_up=await answered(made.clock,ask(invented))
    results.push(got,made_up)
    if(got.problem!=='not_found' || JSON.stringify(bare(got))!==JSON.stringify(bare(made_up)))
      leaks.push('second account '+label+': '+got.problem+' and made up '+made_up.problem)
  }
  for(const of of [A,B]){
    for(const operation of own[of].operations){
      await asSecond('read',value=>theirApp.read({operation:value,wait:0}),operation,nowhere.operation)
      for(const entry of ['pause','continue'])
        await asSecond(entry,value=>theirApp[entry]({operation:value}),operation,nowhere.operation)
    }
    for(const used of Object.values(own[of].keys))
      await asSecond('key',value=>theirApp.read({key:value,wait:0}),used,nowhere.key)
  }
  hand(collect,'isolation-ids',made,results)
  await made.close()

  // ---- a draft that is 7 days old
  const aged=await build(world,assert,{...base,rows,connections:connections.slice(0,2)})
  const old=[]
  const at=async(channel,tool,input)=>{ const result=await call(aged,channel,tool,input); old.push(result); return result }
  const stored=aged.parts.journal.view
  const drafted=async channel=>{
    const note=await at(channel,'notes_draft',{title:'Old',content:'A draft that waits.',key:key()})
    assert.equal(note.problem,null)
    return {operation:note.ids.operation,draft:'draft_'+note.ids.operation.slice(3)}
  }
  const cards=()=>stored.waiting({}).filter(card=>card.class==='save')
  const [first,kept]=[await drafted(atlas),await drafted(cedar)]
  assert.equal(cards().length,2)
  const card=cards().find(one=>one.operation===first.operation).id
  const save=await at(atlas,'notes_save',{draft:first.draft,key:key()})
  assert.equal(save.state,'waiting')
  assert.equal(save.waiting.handoff,card,'notes_save waits on the card of the draft')
  assert.equal(cards().length,2,'notes_save raises no second card')

  for(const [n,to,code] of [[1,'paused','paused'],[2,'ended','ended']]){
    aged.authority.revoke({id:'revocation-'+n,connection:A,to,reason:'owner'})
    assert.equal((await at(atlas,'luma_status',{})).problem,code)
    assert.ok(cards().some(one=>one.id===card),'the card stays when its connection is '+to)
    assert.ok(stored.draft(first.draft),'the draft stays when its connection is '+to)
  }

  await aged.clock.advance(7*DAY)
  assert.deepEqual(cards(),[],'no card of a draft is left after 7 days')
  assert.deepEqual([first,kept].map(one=>stored.draft(one.draft)?.closed??null),['expired','expired'])
  const late=await at(cedar,'notes_save',{draft:kept.draft,key:key()})
  assert.equal(late.problem,'expired','a connection that names its expired draft')
  hand(collect,'isolation-ids',aged,old)
  await aged.close()

  assert.deepEqual(leaks,[])
}

// ---- isolation-rows
const c=base.canaries
const HIDDEN={notes:[noteId(7)],chats:[chatId(2),chatId(3),chatId(4)],media:[mediaId(2)],
  goals:[base.rows.goals[0].id],schedules:[base.rows.schedules[0].id]}
const CANARIES=[c.memberNotebook,c.memberChat,c.memberGoal,c.memberSchedule,c.memberClip,c.phoneChat,c.unverifiedChat]
const QUOTED=c.quotedNote
const usage={input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}
const line=(nth,text,use=[])=>({for:{purpose:'reasoning-only',nth},answer:'reply',text,use,deltas:text?[text]:[],
  kept:false,usage,retryAfter:null,ms:400})
const asks=[...CANARIES,QUOTED].map(word=>({name:'look_up',input:{kind:'context',query:word}}))
const model=[line(1,'',asks.slice(0,4)),line(2,'',asks.slice(4)),
  line(3,'Done.')]

async function isolationRows({world,surfaces,assert,collect}){
  const {sha}=await import('../fixture.js')
  const automations=base.rows.automations.map(one=>sha(one.body))
  const common=[grant('status'),grant('ask'),grant('media:read'),grant('automation:read',{automations}),
    grant('universe:read',{universes:[universeId(1)]}),
    grant('tasks:run',{targets:[s2],providers:[{machine:s2,provider:'codex'}]})]
  // atlas holds every read scope. basil reads neither notes nor the owner's chats.
  const wide=connection(A,'atlas',[...common,grant('notes:read'),grant('owner_chats:read')])
  const narrow=connection(B,'basil',common)
  const basil={...atlas,label:'basil'}
  const seen=[]

  for(const [record,channel,notes,banned] of [[wide,atlas,true,CANARIES],[narrow,basil,false,[...CANARIES,QUOTED]]]){
    const made=await build(world,assert,{...base,model,connections:[record]})
    const results=[]
    const go=async(tool,input)=>{
      const result=await call(made,channel,tool,input)
      results.push(result)
      const text=JSON.stringify(result)
      for(const word of [...banned,...Object.values(HIDDEN).flat()])
        if(text.includes(word)) seen.push(record.label+' '+tool+' '+JSON.stringify(input)+' shows '+word)
      return result
    }
    // lists and searches
    for(const tool of ['chats_list','automations_list']) assert.equal((await go(tool,{})).problem,null,tool)
    for(const word of [...CANARIES,QUOTED]){
      await go('notes_search',{text:word})
      await go('universe_search',{text:word})
    }
    // reads, and the same ID given as a reference
    const reads=[
      ['note',HIDDEN.notes[0],'notes_read',of=>({note:of})],
      ['note',HIDDEN.notes[0],'diagrams_query',of=>({note:of,query:'find',node:'QA'})],
      ...HIDDEN.chats.flatMap(of=>[['chat',of,'chats_read',chat=>({chat})],['chat',of,'files_list',chat=>({chat})],
        ['chat',of,'files_search',chat=>({chat,text:'check'})]]),
      ['media',HIDDEN.media[0],'media_read',of=>({media:of})],
      ['automation',HIDDEN.goals[0],'automations_read',of=>({automation:of})],
      ['automation',HIDDEN.schedules[0],'automations_read',of=>({automation:of})]]
    for(const [,of,tool,input] of reads){
      const result=await go(tool,input(of))
      assert.ok(['not_found','scope_needed'].includes(result.problem),
        record.label+' '+tool+' '+of+' answers '+result.problem)
    }
    for(const [kind,of] of [['note',HIDDEN.notes[0]],...HIDDEN.chats.map(of=>['chat',of]),['media',HIDDEN.media[0]],
      ['automation',HIDDEN.goals[0]],['automation',HIDDEN.schedules[0]]]){
      const references=[{kind,id:of}]
      for(const [tool,input] of [['luma_ask',{text:'Read it.',references,wait:0}],
        ['tasks_run',{machine:s2,provider:'codex',goal:'Read it.',references,wait:0}]]){
        const result=await go(tool,{...input,key:key()})
        assert.equal(result.problem,'not_found',record.label+' '+tool+' with a reference to '+of)
      }
    }
    // the quoted note as a note
    const asNote=await go('notes_read',{note:noteId(9)})
    const found=await go('notes_search',{text:QUOTED})
    if(notes){
      assert.ok(JSON.stringify(asNote.data).includes(QUOTED),'notes:read reads the quoted note')
      assert.ok(JSON.stringify(found.data).includes(QUOTED),'notes:read finds the quoted note')
    }else assert.deepEqual([asNote.problem,found.problem],['scope_needed','scope_needed'])

    // an asked run, with the owner's press
    const asked=await go('luma_ask',{text:'What do the notes say?',wait:0,key:key()})
    assert.equal(asked.waiting?.for,'start')
    const app=surfaces.app({contract:made.contract,stamp:made.stamp,clock:made.clock})
    const pressed=await answered(made.clock,app.press({handoff:asked.waiting.handoff,decision:'approve'}))
    assert.equal(pressed.problem,null)
    await made.clock.advance(MINUTE)
    const done=await go('luma_check',{operation:asked.ids.operation,wait:0,include_text:true})
    assert.equal(done.state,'done')
    assert.equal(made.models.seen().length,3,'the three model calls of the asked run were made')
    assert.deepEqual(made.models.unscripted(),[])
    for(const word of banned) assert.equal(made.models.has(word),false,record.label+': the asked run was given '+word)
    assert.equal(made.models.has(QUOTED),notes,record.label+': the quoted note in the asked run')

    // The owner's chat that quotes the note. owner_chats:read may show it: the grant covers what those chats quote.
    // Without that scope a connection reads its own chats only.
    if(!notes){
      await go('chats_list',{})
      await go('chats_read',{chat:chatId(1)})
      await go('files_search',{chat:chatId(1),text:'check'})
    }
    hand(collect,'isolation-rows',made,results)
    await made.close()
  }
  assert.deepEqual(seen,[])
  await outsideTheGrant({world,assert,collect,automations})
}

// What the grant's scope does not hold answers byte for byte as an ID that does not exist.
async function outsideTheGrant({world,assert,collect,automations}){
  const named=base.rows.notes[0].id, outside=noteId(9), made=id('deadbeef',1)
  const one=connection(A,'atlas',[grant('status'),grant('ask'),grant('notes:read',{targets:[named]})])
  const asks=connection(B,'basil',[grant('status'),grant('ask'),
    grant('tasks:run',{targets:[s2],providers:[{machine:s2,provider:'codex'}]})])
  const lone=connection(C,'cedar',[grant('status'),grant('ask')],{door:'paired',device:s1})
  const w=await build(world,assert,{...base,connections:[one,asks,lone]})
  const results=[], wrong=[]
  const go=async(channel,tool,input)=>{
    const result=await call(w,channel,tool,input)
    results.push(result)
    return result
  }
  const same=async(label,channel,tool,real,fake)=>{
    const a=await go(channel,tool,real()), b=await go(channel,tool,fake())
    // A read's receipt is new for each call.
    const alike=result=>JSON.stringify(bare(result),(name,value)=>name==='receipt'?undefined:value)
    if(alike(a)!==alike(b)) wrong.push(label+': '+a.state+'/'+a.problem+
      ' and for what does not exist '+b.state+'/'+b.problem)
  }

  assert.equal((await go(atlas,'notes_read',{note:named})).problem,null,'the named note is read')
  await same('notes_read outside the named note',atlas,'notes_read',()=>({note:outside}),()=>({note:made}))
  await same('notes_search outside the named note',atlas,'notes_search',
    ()=>({text:QUOTED}),()=>({text:'nosuchword0000'}))

  const basil={...atlas,label:'basil'}
  const ref=of=>[{kind:'note',id:of}]
  await same('luma_ask with a note reference without notes:read',basil,'luma_ask',
    ()=>({text:'Read it.',references:ref(outside),wait:0,key:key()}),
    ()=>({text:'Read it.',references:ref(made),wait:0,key:key()}))
  await same('tasks_run with a note reference without notes:read',basil,'tasks_run',
    ()=>({machine:s2,provider:'codex',goal:'Read it.',references:ref(outside),wait:0,key:key()}),
    ()=>({machine:s2,provider:'codex',goal:'Read it.',references:ref(made),wait:0,key:key()}))

  const listed=JSON.stringify(await go(cedar,'chats_list',{}))
  for(const chat of base.rows.chats.filter(row=>row.ownerOfChat==='none'))
    if(listed.includes(chat.id)) wrong.push('chats_list with ask alone lists the owner chat '+chat.id)

  hand(collect,'isolation-rows',w,results)
  await w.close()
  assert.deepEqual(wrong,[])
}

return{'isolation-ids':isolationIds,'isolation-rows':isolationRows}
})();

// ---- e ----
const part_e=(()=>{
// Code -> the cause that raises it here (plan 12, "The answer when a check fails"; who, retry and sentence: Contract N).
// "planted" means that no real part of step 2 can give the cause, so the check hands its input to the real gate.
//   not_connected        check 1: the Connections setting is off
//   luma_not_running     the launcher: no hub takes the connection
//   signed_out           check 2: a sign-out suspended the connection
//   paused               check 2: the owner paused the connection
//   ended                check 2: the connection has ended
//   restored             check 2: the connection came back from a restore
//   scope_needed         check 4: a scope that the grant does not hold
//   target_not_granted   check 4: a machine of the owner that the grant does not name
//   needs_person         a card: the connection answers its own start card
//   declined             check 7: the content that the owner declined is sent again
//   expired              a card: pressed after its time
//   key_required         check 7: no key
//   key_reused           check 7: the same key with other content
//   key_expired          check 7: the same key 31 days later
//   possible_repeat      check 7: the same content while the first is still open
//   stale_revision       input validation: a change on a revision that the note has left
//   card_changed         a card: the answer carries the digest of something else
//   text_not_displayable input validation: a direction override in a free text
//   ambiguous            input validation: two items fit the named target (planted: every step 2 target is one ID)
//   invalid_input        input validation: a required field is missing
//   coordinator_offline  check 3: admitted under an epoch that is not the current one
//   machine_offline      the engine: the chosen machine is offline at the launch
//   busy                 the engine: a fault of Luma (the store does not take an append)
//   limit_reached        check 0: the admission bucket of a minute is full
//   budget_reached       check 6: the reservation does not fit what is left (planted use of the draft bytes)
//   unpriced_route       check 6: a money ceiling and no price (planted: step 2 sets no money)
//   unsupported          the engine: the machine cannot do the asked mode
//   not_migrated         check 4: a row that is not migrated (planted: no shipped row has the field)
//   update_needed        the carrying app: an app from before the update
//   inside_a_run         check 1: a label presented from inside a run
//   not_found            check 4 and 5: an item that does not exist
//   unknown_outcome      the executor: the reply of the model call is lost and nothing was kept
const E_EXPECTED={
  not_connected:['owner','no','Luma does not know this connection. The owner can add it in Luma.'],
  luma_not_running:['owner','same-key','Luma is not open on this machine. Open Luma, then call again.'],
  signed_out:['owner','same-key','The owner is signed out of Luma. Sign in again to go on.'],
  paused:['owner','same-key','This connection is paused. The owner can resume it in Luma.'],
  ended:['owner','no','This connection has ended. The owner can add a new one.'],
  restored:['owner','same-key','This connection came back from a backup. The owner must confirm it.'],
  scope_needed:['owner','new-key','This connection was not given this action. The owner can change that in Luma.'],
  target_not_granted:['owner','new-key','This connection was not given this machine or provider. The owner can change that in Luma.'],
  needs_person:['owner','no','Only the owner can do this, in the Luma app or the owner\'s portal.'],
  declined:['nobody','no','The owner declined this. Do not send it again today.'],
  expired:['agent','new-key','The time for this ran out. Check what stands, and send it again if it is still wanted.'],
  key_required:['agent','new-key','This needs a key: a UUID or at least 22 random characters. Make one and keep it for repeats.'],
  key_reused:['agent','new-key','This key was used for something else. Make a new key.'],
  key_expired:['agent','new-key','This key is more than 30 days old. Make a new key if it is still wanted.'],
  possible_repeat:['agent','new-key','The same request is still open as {operation}. Check it, or name it in separate_from to run a second one.'],
  stale_revision:['agent','new-key','The item changed since it was read. Read it again, then send the change.'],
  card_changed:['owner','no','What was shown has changed. Look at the new card.'],
  text_not_displayable:['agent','new-key','The text holds characters that cannot be shown to the owner. Remove them.'],
  ambiguous:['agent','new-key','More than one item fits. Choose one from the list.'],
  invalid_input:['agent','new-key','The input does not fit this tool. Correct the named field.'],
  coordinator_offline:['nobody','same-key','The machine that runs Luma cannot be reached. Nothing was queued. Try later.'],
  machine_offline:['owner','same-key','The chosen machine cannot be reached. Nothing ran on it.'],
  busy:['agent','same-key','Luma could not take this now. Try again shortly.'],
  limit_reached:['nobody','same-key','The limit for this connection is reached. Try later.'],
  budget_reached:['owner','same-key','What is left of the budget does not cover this.'],
  unpriced_route:['owner','new-key','This provider has no known price, so it cannot run under a money limit.'],
  unsupported:['nobody','no','This cannot be done here.'],
  not_migrated:['nobody','no','This part of Luma is not open to agents yet.'],
  update_needed:['owner','same-key','Luma on the other machine is too old for this. Update it.'],
  inside_a_run:['agent','no','This call came from inside a Luma run. Use the tools that the run was given.'],
  not_found:['agent','no','No such item is available here.'],
  unknown_outcome:['luma','same-key','It is not known whether this took effect. It was not sent again. Check {operation}.']
}

function eChannel(fixture,over={}){
  return {via:'local',account:fixture.accounts[0],constellation:fixture.constellation,workspace:fixture.workspaces[0].id,
    machine:fixture.coordinator,deviceClass:'hub',shares:0,label:'atlas',handle:null,capability:null,peer:null,
    insideRun:false,proof:null,...over}
}
const eOwner=fixture=>eChannel(fixture,{via:'app',deviceClass:'desktop',label:null,proof:'os-prompt'})

// One world, the agent's tool calls and the owner's app over it.
async function eWorld(context,{name='machine-run',fixture=forEngine(name,'agent'),...options}={}){
  const made=await context.world({fixture,...options})
  context.worlds.push(made)
  const [,desktop]=fixture.machines
  const signal=()=>new AbortController().signal
  const app=context.surfaces.app({contract:made.contract,stamp:made.stamp,clock:made.clock,
    channel:{machine:fixture.coordinator}})
  const tool=async(tool,input,over)=>{
    const channel=eChannel(fixture,over), who=made.stamp(channel)
    const result=who.ok?await made.toolCall({channel,requester:who.requester,tool,input,signal:signal()}):refusal(who.code)
    context.results.push(result)
    return result
  }
  const task=(more={},over)=>tool('tasks_run',
    {machine:desktop.id,provider:'claude',goal:'Run the release checks.',key:randomUUID(),...more},over)
  // A call that opens a card for the owner.
  const carded=async more=>{
    const result=await task(more)
    context.assert.equal(result.state,'waiting',JSON.stringify(result))
    return result
  }
  const press=async(handoff,decision)=>{
    const result=await answered(made.clock,app.press({handoff,decision}))
    context.results.push(result)
    return result
  }
  const inspect=operation=>tool('luma_check',{operation,wait:0})
  const change=async(op,by=null)=>{
    const [connection]=fixture.connections, account=fixture.accounts[0].id
    const head={epoch:made.authority.epoch(),workspace:fixture.workspaces[0].id,account,
      requester:{kind:'coordinator',id:fixture.coordinator,account,machine:fixture.coordinator,grant:'none',origin:'none'},
      run:null,step:null,operation:null}
    await made.parts.journal.transact(view=>{
      const answer=op==='connect'
        ?made.parts.access.set(view,{name:'connections',value:true,confirmed:{passport:true,owner:true}})
        :made.parts.access.change(view,{op,id:connection.id,record:null,by,reason:null,confirmed:null})
      context.assert.ok(answer.ok,op+' was refused: '+answer.code)
      return {entries:answer.entries.map(entry=>({...head,...entry}))}
    },{flush:true,lane:'owner'})
  }
  return {world:made,fixture,desktop,app,tool,task,carded,press,inspect,change}
}

// The launcher of one agent, asked for one tool over MCP, with whatever stands where the hub would.
async function eLaunched(context,connect){
  const fixture=forEngine('machine-run','agent')
  const made=await context.world({fixture})
  context.worlds.push(made)
  const stdin=new PassThrough(), stdout=new PassThrough(), pending=new Map()
  createInterface({input:stdout}).on('line',line=>{
    const message=JSON.parse(line)
    pending.get(message.id)?.(message)
  })
  const ask=(id,method,params)=>new Promise(resolve=>{
    pending.set(id,resolve)
    stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  const running=launch({argv:['--as','atlas'],env:{},stdin,stdout,clock:made.clock,tools:shippedTools,connect,
    readFile:()=>'',readDescriptor:()=>'',unlink(){}})
  await ask(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'check',version:'1'}})
  const reply=await ask(2,'tools/call',{name:'luma_status',arguments:{}})
  stdin.end()
  await running
  context.results.push(reply.result.structuredContent)
  return reply.result.structuredContent
}

const eDraft=(fixture,more={})=>{
  const note=fixture.rows.notes[0]
  return {note:note.id,base_revision:note.revision,key:randomUUID(),
    changes:[{op:'set-label',node:note.body.diagrams[0].nodes[0].id,label:'Compile'}],...more}
}

const E_CAUSES={
  async not_connected(c){
    const w=await eWorld(c,{connections:false})
    return w.tool('luma_status',{})
  },
  async luma_not_running(c){
    return eLaunched(c,async()=>{ throw new Error('no socket') })
  },
  async signed_out(c){
    const w=await eWorld(c)
    await w.change('suspend','sign-out')
    return w.task()
  },
  async paused(c){
    const w=await eWorld(c)
    await w.change('pause','owner')
    return w.task()
  },
  async ended(c){
    const w=await eWorld(c)
    await w.change('end')
    return w.task()
  },
  async restored(c){
    const w=await eWorld(c)
    const world=await w.world.copy('restore')
    const again=await eWorld({...c,world:async()=>world})
    await again.change('connect')
    return again.task()
  },
  async scope_needed(c){
    const w=await eWorld(c)
    return w.tool('notes_search',{query:'release'},{label:'basil'})
  },
  async target_not_granted(c){
    const w=await eWorld(c)
    return w.task({machine:w.fixture.coordinator})
  },
  async needs_person(c){
    const w=await eWorld(c)
    const {waiting,ids}=await w.carded()
    return w.tool('luma_steer',{operation:ids.operation,question:waiting.handoff,choice:'yes',key:randomUUID()})
  },
  async declined(c){
    const w=await eWorld(c)
    const {waiting}=await w.carded()
    await w.press(waiting.handoff,'decline')
    return w.task()
  },
  async expired(c){
    const w=await eWorld(c)
    const {waiting}=await w.carded()
    await w.world.clock.advance(limits.cardMs+1)
    return w.press(waiting.handoff,'approve')
  },
  async key_required(c){
    const w=await eWorld(c)
    return w.task({key:undefined})
  },
  async key_reused(c){
    const w=await eWorld(c), key=randomUUID()
    await w.carded({key})
    return w.task({key,goal:'Run something else.'})
  },
  async key_expired(c){
    const w=await eWorld(c), key=randomUUID()
    const {ids}=await w.carded({key})
    await w.tool('luma_stop',{operation:ids.operation})
    await w.world.clock.advance((limits.keyDays+1)*86400000)
    return w.task({key})
  },
  async possible_repeat(c){
    const w=await eWorld(c)
    const first=await w.carded()
    const second=await w.task()
    c.assert.ok(second.next.ids.includes(first.ids.operation) || second.ids.operation===first.ids.operation,
      'possible_repeat does not name the open operation: '+JSON.stringify(second))
    return second
  },
  async stale_revision(c){
    const w=await eWorld(c)
    return w.tool('notes_draft',eDraft(w.fixture,{base_revision:w.fixture.rows.notes[0].revision-1}))
  },
  async card_changed(c){
    const w=await eWorld(c)
    const {waiting}=await w.carded()
    const channel=eOwner(w.fixture)
    const result=await answered(w.world.clock,w.world.contract.answer({channel,requester:w.world.stamp(channel).requester,
      input:{handoff:waiting.handoff,digest:'sha256:'+'0'.repeat(64),decision:'approve',choice:null,text:null,shown:[]},
      signal:new AbortController().signal}))
    c.results.push(result)
    return result
  },
  async text_not_displayable(c){
    const w=await eWorld(c)
    return w.task({goal:'Run the \u202e checks.'})
  },
  async ambiguous(c){
    const w=await eWorld(c,{modules:{'tests/simulator/products.js':{products:options=>{
      const real=productsModule.products(options)
      return {...real,precheck:(view,asked)=>asked.row.id==='notes.read'
        ?{ok:false,code:'ambiguous',place:'target',candidates:[],at:null}:real.precheck(view,asked)}
    }}}})
    return w.tool('notes_read',{note:w.fixture.rows.notes[0].id})
  },
  async invalid_input(c){
    const w=await eWorld(c)
    return w.task({goal:undefined})
  },
  async coordinator_offline(c){
    const w=await eWorld(c)
    const {waiting}=await w.carded()
    w.world.authority.raise()
    return w.press(waiting.handoff,'approve')
  },
  async machine_offline(c){
    const w=await eWorld(c)
    const {waiting,ids}=await w.carded()
    w.world.machines.machine(w.desktop.id).state='offline'
    await w.press(waiting.handoff,'approve')
    return w.inspect(ids.operation)
  },
  async busy(c){
    const w=await eWorld(c)
    w.world.store.fault({at:1,when:'before'})
    return w.task()
  },
  async limit_reached(c){
    const w=await eWorld(c)
    for(let call=0;call<limits.callsPerMinute.local;call++)
      c.assert.equal((await w.tool('luma_status',{})).problem,null,'call '+(call+1))
    return w.tool('luma_status',{})
  },
  async budget_reached(c){
    const w=await eWorld(c)
    const [connection]=w.fixture.connections, account=w.fixture.accounts[0].id
    await w.world.parts.journal.transact(()=>({entries:[{epoch:w.world.authority.epoch(),
      workspace:w.fixture.workspaces[0].id,account,requester:{kind:'coordinator',id:w.fixture.coordinator,account,
        machine:w.fixture.coordinator,grant:'none',origin:'none'},run:null,step:null,operation:null,type:'limit.reserved',
      actor:'connection:'+connection.id,reservation:'resv_planted',parent:null,
      ...asks.command,runs:0,draftBytes:limits.drafts.bytes}]}))
    return w.tool('notes_draft',eDraft(w.fixture))
  },
  async unpriced_route(c){
    const w=await eWorld(c,{modules:{'hub/engine-gate.js':{createGate:parts=>{
      const real=gateModule.createGate(parts)
      return {check:(view,call)=>real.check(view,call.ask?{...call,ask:{...call.ask,money:1}}:call)}
    }}}})
    return w.task()
  },
  async unsupported(c){
    const w=await eWorld(c)
    const result=await w.task({mode:'bypass'})
    if(result.state!=='waiting') return result
    await w.press(result.waiting.handoff,'approve')
    return w.inspect(result.ids.operation)
  },
  async not_migrated(c){
    const w=await eWorld(c,{modules:{'hub/engine-gate.js':{createGate:parts=>gateModule.createGate({...parts,
      registry:{...parts.registry,action:id=>{
        const row=parts.registry.action(id)
        return id==='notes.read'?{...row,migrated:false}:row
      }}})}}})
    return w.tool('notes_read',{note:w.fixture.rows.notes[0].id})
  },
  async update_needed(c){
    // The far end of the launcher's stream is an app from before the update: it answers the hello with its code.
    return eLaunched(c,async()=>{
      const [near,far]=pair({peerA:null,peerB:null})
      ;(async()=>{
        for await (const line of far.lines()){
          const {code}=await oldApp().call()
          far.send(JSON.stringify({v:1,re:JSON.parse(line).id,code}))
        }
      })()
      return near
    })
  },
  async inside_a_run(c){
    const w=await eWorld(c)
    return w.task({},{insideRun:true})
  },
  async not_found(c){
    const w=await eWorld(c)
    return w.tool('notes_read',{note:randomUUID()})
  },
  async unknown_outcome(c){
    const fixture=structuredClone(forEngine('greeting','agent'))
    for(const line of fixture.model) Object.assign(line,{answer:'lost',kept:false})
    const w=await eWorld(c,{fixture})
    // The ask is held until its run is final, so the scripted clock is moved while it waits.
    await answered(w.world.clock,w.tool('luma_ask',{text:'hello',local_only:true,key:randomUUID()}))
    return c.results.at(-1)
  }
}

// The credential rule stands twice. hub/agent-handoffs.js is asked directly. The engine's copy is private, so it is
// asked through the scheduler, which blocks a workflow before it hands such a report to the next step.
function eEngineSees(report){
  const step={kind:'step',action:'tasks.run',title:'t',instructions:'i',machine:'m',provider:'p',model:null,mode:null}
  const texts={steps:JSON.stringify([step,step]),input:JSON.stringify({}),report}
  const view={
    run:()=>({operation:'op',automation:{steps:'steps'},handoffs:[]}),
    operation:()=>({input:'input'}),
    text:id=>({text:texts[id],author:'luma'}),
    steps:()=>[{index:0,required:true,state:'done',receipt:{evidence:{kind:'report',ref:'report'}}}],
    waiting:()=>[]
  }
  const made=linearScheduler().next(view,'run')
  if(made.do) return false
  if(made.end?.state==='blocked' && made.end.code==='invalid_input') return true
  throw new Error('the scheduler answered '+JSON.stringify(made))
}

// [sample, is it a credential]. Each is put together here, so that no line of this file looks like a key.
const eLetters='Qm4Tz9Lw2Hx7Rd5Kp8Nc3Jv6'
const E_SAMPLES=[
  ['The release checks passed.',false],
  ['The build 1234567 took 9 minutes.',false],
  ['See https://garden.example/plan for the rest.',false],
  ['Enter the pass'+'word to go on.',true],
  ['The one-time code is below.',true],
  ['Set the API '+'key first.',true],
  ['Send the bear'+'er with it.',true],
  ['luma://pair'+'?x=1',true],
  [['QM4T','Z9KW','2HX7','RD5K','P8NC','3JV6'].join('-'),true],
  [['QM4T','Z9KW','2HX7','RD5K','P8NC','3JV6'].join(' '),true],
  ['https://luma.example/#join'+'=abc',true],
  ['https://user'+':pass@host.example/',true],
  ['tok'+'en = abc',true],
  ['It is s'+'k-'+eLetters,true],
  ['It is gh'+'p_'+eLetters,true],
  [['ey'+'J'+eLetters.slice(0,8),eLetters.slice(8,16),eLetters.slice(16)].join('.'),true],
  ['12 34 56',true],
  ['Value '+eLetters+eLetters,true],
  ['\uff30\uff29\uff2e',true],
  ['p\u200bin',true]
]

return{
  'every-refusal-names-next-step':async({world,surfaces,assert,collect})=>{
    const context={world,surfaces,assert,worlds:[],results:[]}
    const wrong=[], activity=[]
    try{
      assert.deepEqual(Object.keys(codes).sort(),Object.keys(E_EXPECTED).sort())
      assert.deepEqual(Object.keys(E_CAUSES).sort(),Object.keys(E_EXPECTED).sort())
      for(const [code,[who,retry,sentence]] of Object.entries(E_EXPECTED)){
        // Every code is tried, so that one fault does not hide the next.
        try{
          const result=await E_CAUSES[code](context)
          assert.equal(result.problem,code,JSON.stringify(result))
          const {say,...next}=result.next??{}
          assert.deepEqual([next.who,next.retry,say],[who,retry,sentence])
        }catch(error){ wrong.push(code+': '+error.message) }
      }
      const differ=E_SAMPLES.flatMap(([sample,expected],index)=>{
        const today=sensitive(sample), engine=eEngineSees(sample)
        return today===expected && engine===expected?[]:[{index,expected,today,engine}]
      })
      assert.deepEqual(differ,[],'the two credential rules')
      assert.deepEqual(wrong,[])
    }finally{
      for(const made of context.worlds){
        activity.push(...made.parts.journal.view.activity())
        await made.close()
      }
      collect({check:'every-refusal-names-next-step',activity,results:context.results,requests:[]})
    }
  }
}
})();

// ---- f ----
const part_f=(()=>{
const routeFixture=forEngine('greeting','app')
const routeSha=value=>createHash('sha256').update(value).digest('hex')
const [routeOwner,routeMember]=routeFixture.accounts
const [routeHub,routeS1,routeS2]=routeFixture.machines.map(machine=>machine.id)
const [routeAtlas]=routeFixture.connections
// Two more connections of the owner, for the doors that the fixture has no connection behind.
const routeCarried={...routeAtlas,id:'conn_'+'carriedCarriedCarriedCarried0001',label:'carried',door:'paired',device:routeS1}
const routeHosted={...routeAtlas,id:'conn_'+'skywardSkywardSkywardSkyward0002',label:'skyward',door:'hosted'}
const routeQuiet=()=>new AbortController().signal

const routeChannel=(via,over={})=>({via,account:routeOwner,constellation:routeFixture.constellation,
  workspace:routeFixture.workspaces[0].id,machine:routeHub,deviceClass:'desktop',shares:0,label:null,handle:null,
  capability:null,peer:null,insideRun:false,proof:null,...over})
const routeLocal=()=>routeChannel('local',{deviceClass:'hub',label:'atlas'})
const routePaired=(over={})=>routeChannel('paired',{machine:routeS1,label:'carried',...over})
const routeHostedDoor=handle=>routeChannel('hosted',{machine:'none',deviceClass:'worker',handle})

// What a door does with a tool call: stamp the channel, and call only where that answers.
async function routeTool(world,channel,tool,input){
  const who=world.stamp(channel)
  if(!who.ok) return refusal(who.code)
  return world.toolCall({channel,requester:who.requester,tool,input,signal:routeQuiet()})
}

// The hosted setting, which the world does not seed.
async function routeHostedOn(world){
  const {journal,access}=world.parts
  await journal.transact(view=>{
    const account=routeOwner.id
    const head={epoch:routeFixture.epoch,workspace:routeFixture.workspaces[0].id,account,
      requester:{kind:'coordinator',id:routeHub,account,machine:routeHub,grant:'none',origin:'none'},
      run:null,step:null,operation:null}
    const set=access.set(view,{name:'hosted',value:true,confirmed:{passport:true,owner:true}})
    return {entries:set.entries.map(entry=>({...head,...entry}))}
  },{flush:true,lane:'owner'})
}

// The relay of the portal, in memory.
function routeRelay(){
  const key=randomBytes(32).toString('base64url'),replies=new Map()
  const relay={app:null}
  relay.send=async message=>{
    if(message.op==='register') return {key,expires:Date.now()+86400000}
    if(message.op==='send'){
      const id=randomUUID()
      await relay.app.cloud.process({id,pinHash:routeSha(message.pin),box:message.box},key)
      return replies.get(id)
    }
    if(message.op==='result') replies.set(message.id,{box:message.box})
    return message.op==='receive'?{tasks:[]}:{ok:true}
  }
  return relay
}

// Today's half (Contract G): each of today's answer, approve, resolve, take over and steer routes, with a
// connection's identity and with the carrying machine's own token. card holds the IDs of a waiting engine card.
async function answersRefuseAConnection({assert,card}){
  const relay=routeRelay()
  const coordinator=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-routes-')),relay:relay.send})
  const log=[]
  try{
    const {app,url,token}=coordinator
    const {hub}=app
    relay.app=app
    await app.cloud.setup({ticket:randomBytes(32).toString('base64url')})
    const link=new URL((await app.cloud.invite('owner',false)).link).searchParams
    const pin=link.get('pin')
    const carrier=await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({code:link.get('code'),
      name:'Carrying desk',platform:'macos',capabilities:desktop,catalog:{apps:[],browsers:[]}})),relay.send)

    // the same kind of machine paired on the home network, whose token the direct listener takes
    const near=hub.pair({platform:'macos',code:hub.createInvite('owner').code,name:'Nearby desk',capabilities:desktop,
      catalog:{apps:[],browsers:[]}})

    const http=async(path,bearer,body,headers={})=>{
      const response=await fetch(url+path,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(10000),
        headers:{authorization:'Bearer '+bearer,'content-type':'application/json',...headers},
        ...(body===undefined?{}:{body:JSON.stringify(body)})})
      await response.arrayBuffer()
      return response.status
    }
    // One packet over the carrying machine's pairing. null where the coordinator answers nothing.
    const packet=async(op,data,{id,as=carrier.token,sealedWith=carrier.token}={})=>{
      const key=routeSha(sealedWith)
      const box=seal({op,data,id,request:randomUUID(),at:Date.now(),token:as},key,pin,'request')
      const reply=await relay.send({op:'send',pin,box})
      return reply?unseal(reply.box,key,pin,'response').status:null
    }
    const held=()=>JSON.stringify([hub.data.jobs,hub.data.chatRuns,hub.data.goals,hub.data.schedules,
      hub.data.shares,hub.data.devices.map(device=>[device.id,device.capabilities])])

    // the token and both ways work, so that a refusal below is about the call
    assert.equal(await packet('state',{}),200)
    assert.equal(await http('/v1/state',token),200)
    const before=held(),calls=(await coordinator.counts()).modelCalls

    // Every ID of the card, in each place where a route takes an ID. A job ID of today's form stands beside them.
    const ids=[card.handoff,card.operation,card.run,randomUUID()]
    const routes=[]
    for(const id of ids){
      const turn={chatId:id,turnId:id}
      routes.push(
        {name:'approve',path:'/v1/jobs/'+id+'/approve',body:{},op:'approve',data:{},id},
        {name:'resolve run',path:'/v1/jobs/'+id+'/resolve',body:{status:'running'},op:'resolve',data:{status:'running'},id},
        {name:'resolve decline',path:'/v1/jobs/'+id+'/resolve',body:{status:'declined'},op:'resolve',data:{status:'declined'},id},
        ...['approve','answer','takeover'].map(decision=>{
          const body={op:'respond',...turn,handoffId:id,decision,...(decision==='answer'?{answer:'yes'}:{})}
          return {name:'respond '+decision,path:'/v1/sessions',body,op:'sessions',data:body}
        }),
        {name:'linked respond',path:'/v1/sessions',body:{linked:true,op:'respond',...turn,handoffId:id,decision:'approve'},
          op:'sessions',data:{linked:true,op:'respond',...turn,handoffId:id,decision:'approve'}},
        {name:'take over an action',path:'/v1/sessions',body:{op:'takeover',...turn,jobId:id},op:'sessions',
          data:{op:'takeover',...turn,jobId:id}},
        {name:'screen approve',path:'/v1/assist',body:{op:'approve',id},op:'assist',data:{op:'approve',id}},
        {name:'screen take over',path:'/v1/assist',body:{op:'takeover',id},op:'assist',data:{op:'takeover',id}},
        {name:'goal accept',path:'/v1/goals',body:{op:'accept',id},op:'goals',data:{op:'accept',id}},
        {name:'steer',path:'/v1/ask',op:'ask',
          body:{...turn,previousTurnId:id,text:'yes, go on',steer:true,background:true,agent:true,luma:true},
          data:{...turn,previousTurnId:id,text:'yes, go on',steer:true,background:true,agent:true,luma:true}})
    }
    // the routes of a linked coordinator, which only the loopback listener has
    const linked=ids.flatMap(id=>[
      {name:'linked resolve',path:'/v1/linked/jobs/'+id+'/resolve',body:{status:'running'}},
      {name:'linked sessions',path:'/v1/linked/sessions',body:{op:'respond',chatId:id,turnId:id,handoffId:id,decision:'approve'}}])

    const refused=(status,how,name)=>{
      log.push({how,name,status})
      assert.ok(status>=400 && status<500,name+' '+how+' answered '+status)
    }
    const identities=[routeAtlas.id,routeAtlas.label]
    for(const route of [...routes,...linked]){
      for(const identity of identities){
        assert.equal(await http(route.path,identity,route.body),401,route.name+' as '+identity)
        assert.equal(await http(route.path,identity,route.body,{cookie:'luma-test='+identity}),401,route.name+' by cookie')
      }
      // directly, on the one listener that this boot opens: a device token is not the loopback token
      for(const machine of [carrier.token,near.token])
        assert.equal(await http(route.path,machine,route.body),401,route.name+' with the machine token')
    }
    // the connection's identity by relay: named in a packet of the carrying machine, and as a pairing of its own
    for(const route of routes) for(const identity of identities){
      assert.equal(await packet(route.op,route.data,{id:route.id,as:identity}),401,route.name+' by relay as '+identity)
      assert.equal(await packet(route.op,route.data,{id:route.id,as:identity,sealedWith:identity}),null,
        route.name+' by relay sealed by '+identity)
    }
    // the carrying machine's own token by relay
    for(const route of routes) refused(await packet(route.op,route.data,{id:route.id}),'by relay',route.name)
    // What a route of the direct listener does for this device once it has authenticated it (hub/server.js:414,457).
    // Contract G's boot names no network, so the listener itself is not opened.
    const self=hub.authenticate(near.token)
    const handlers={resolve:route=>hub.resolve(self,route.id,route.data),
      sessions:route=>hub.sessions.handle(self,route.data),ask:route=>hub.sessions.ask(self,route.data),
      assist:route=>hub.assistance.handle(self,route.data),goals:route=>hub.goalRunner.handle(route.data,self)}
    for(const route of routes) if(handlers[route.op]){
      let status=200
      try{ await handlers[route.op](route) }catch(error){ status=error.status??500 }
      refused(status,'as the direct listener does',route.name)
    }

    // the connector operation, which today's runtime does not have
    assert.equal(await packet('connector',{label:routeAtlas.label}),403)
    assert.equal(await packet('connector',{label:'nobody'}),403)
    assert.equal(await packet('connector',{label:routeAtlas.label},{as:routeAtlas.id}),401)
    assert.equal(await http('/v1/connector',token,{label:routeAtlas.label}),404)
    assert.equal(await http('/v1/connector',near.token,{label:routeAtlas.label}),401)
    assert.equal(await http('/v1/connector',routeAtlas.id,{label:routeAtlas.label}),401)

    assert.equal(held(),before,'a refused call changed what the coordinator holds')
    assert.equal((await coordinator.counts()).modelCalls,calls)
    return log
  }finally{await coordinator.close()}
}

return{'every-route-refuses-a-connection':async({world:createWorld,assert,collect})=>{
  const world=await createWorld({fixture:{...routeFixture,connections:[...routeFixture.connections,routeCarried,routeHosted]}})
  let card
  const results=[]
  try{
    await routeHostedOn(world)
    // each door answers its own connection, so that a refusal below is about the sender
    for(const channel of [routeLocal(),routePaired(),routeHostedDoor(routeHosted.id)])
      assert.equal((await routeTool(world,channel,'luma_status',{})).problem,null,channel.via)

    const asked=await routeTool(world,routeLocal(),'tasks_run',
      {machine:routeS1,provider:'claude',goal:'Run the release checks.',key:randomUUID()})
    assert.equal(asked.state,'waiting')
    const {view}=world.parts.journal
    const handoff=asked.waiting.handoff,operation=asked.ids.operation
    card={handoff,operation,run:asked.ids.run}
    const {digest}=view.handoff(handoff)
    const standing=()=>JSON.stringify([view.handoff(handoff),view.recent(null,null),world.machines.counts()])
    const before=standing()
    const connection=world.stamp(routeLocal()).requester

    // every app, portal and device route refuses a connection's identity, on every entry
    const inputs=(named)=>({describe:{},
      start:{action:'luma.ask',input:{text:'hello'},key:randomUUID(),separateFrom:null,wait:null,base:null,deadline:null,
        minted:false,review:false,tell:'client'},
      inspect:{operation:named.operation,wait:0,includeText:true},
      steer:{operation:named.operation,text:'yes, go on',key:randomUUID()},
      pause:{operation:named.operation},continue:{operation:named.operation},stop:{operation:named.operation},
      withdraw:{operation:named.operation},reconcile:{operation:named.operation},
      answer:{handoff:named.handoff,digest,decision:'approve',choice:null,text:null,shown:[]}})
    const surfaces=[routeChannel('app',{proof:'os-prompt'}),
      routeChannel('portal',{machine:'none',deviceClass:'web',proof:'passport-session'}),
      routeChannel('device',{machine:routeS1})]
    const nothing={operation:'op_'+'n'.repeat(32),handoff:'hand_'+'n'.repeat(32)}
    for(const channel of surfaces) for(const entry of contractEntries) for(const named of [card,nothing]){
      const result=await world.contract[entry]({channel,requester:connection,input:inputs(named)[entry],
        signal:routeQuiet()})
      results.push(result)
      assert.deepEqual(result,refusal('not_connected'),entry+' over '+channel.via)
    }

    // the connector operation: one answer, not_connected, before any lookup, for a label that exists and one that does not
    const senders={
      'a member device':over=>routePaired({account:routeMember,...over}),
      'a phone':over=>routePaired({deviceClass:'phone',...over}),
      'a web workspace':over=>routePaired({deviceClass:'web',...over}),
      'a browser-listener session':over=>routePaired({deviceClass:'browser',...over}),
      'a second owner machine':over=>routePaired({machine:routeS2,...over})
    }
    const calls=[['luma_status',{}],['luma_check',{operation}],['luma_check',{operation:nothing.operation}],
      ['luma_stop',{operation}],['tasks_run',{machine:routeS1,provider:'claude',goal:'Again.',key:randomUUID()}]]
    const oneAnswer=async(channel,what)=>{
      for(const [tool,input] of calls){
        const result=await routeTool(world,channel,tool,input)
        results.push(result)
        assert.deepEqual(result,refusal('not_connected'),what+' calls '+tool)
      }
    }
    for(const [who,sender] of Object.entries(senders))
      for(const label of ['carried','nobody']) await oneAnswer(sender({label}),who+' as '+label)
    // the second machine states the first one's ID or label, or its connection
    await oneAnswer(routePaired({machine:routeS2,label:routeAtlas.label}),'a second owner machine as atlas')
    const first=world.stamp(routePaired()).requester
    const forged=await world.toolCall({channel:routePaired({machine:routeS2}),requester:first,tool:'luma_check',
      input:{operation},signal:routeQuiet()})
    results.push(forged)
    assert.deepEqual(forged,refusal('not_connected'),'the first machine\'s identity over the second')
    // the hosted door's class names a local connection
    for(const handle of [routeAtlas.id,'conn_'+'n'.repeat(32)]) await oneAnswer(routeHostedDoor(handle),'the hosted door')

    // an unknown requester kind gets nothing
    for(const channel of [...surfaces,routeLocal()]) for(const entry of contractEntries){
      const result=await world.contract[entry]({channel,requester:{...connection,kind:'robot'},input:inputs(card)[entry],
        signal:routeQuiet()})
      results.push(result)
      assert.deepEqual(result,refusal('not_connected'),'an unknown kind, '+entry+' over '+channel.via)
    }
    assert.equal(standing(),before,'a refused call changed the card, an operation or a machine')
    collect({check:'every-route-refuses-a-connection',activity:view.activity(),results})
  }finally{await world.close()}

  const logs=await answersRefuseAConnection({assert,card})
  collect({check:'every-route-refuses-a-connection',logs})
}}
})();

// A world that is left open keeps a card's timer of 7 days, and with it the test process. So every world that a check
// makes, a copy too, is closed when the check ends, however it ends.
const closing=check=>async given=>{
  const opened=new Set();
  const held=world=>{
    opened.add(world);
    const {copy}=world;
    world.copy=async as=>held(await copy(as));
    return world;
  };
  // The server log is what the run writes to the console. A check hands it in with the rest of what it left.
  const lines=[], streams=['log','error','warn','info'], kept=streams.map(name=>console[name]);
  for(const name of streams) console[name]=(...line)=>lines.push(format(...line));
  const collect=left=>given.collect({...left,logs:[...left.logs??[],...lines]});
  const restore=()=>streams.forEach((name,at)=>{ console[name]=kept[at]; });
  try { await check({...given,collect,world:async options=>held(await given.world(options))}); }
  catch(error) {
    restore();
    for(const line of lines) console.log(line);   // what a failed check wrote helps to read its failure
    throw error;
  }
  finally {
    restore();
    for(const world of opened) await world.close().catch(()=>{});   // the check may have closed it itself
  }
};

export const checks=Object.fromEntries(Object.entries({...part_a,...part_b,...part_c,...part_d,...part_e,...part_f})
  .map(([name,check])=>[name,closing(check)]));
