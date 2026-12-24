import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRegistry,rowProblems,toolRows} from '../hub/action-registry.js'
import {todayRows} from '../hub/action-rows-today.js'
import {actions} from './simulator/today-actions.js'
import {answered,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import * as shipped from '../hub/connector-tools.js'
import {effects,scopes,proofs,doors} from '../hub/engine-contract.js'

const rows=[...toolRows,...todayRows]
const full=createRegistry(rows)
const GROUPS=['tool','device','desktop','live-browser','beam','screen','ui-command','connector','internal']
const entry=id=>actions.find(action=>action.id===id)
const everything={scopes:new Set(scopes),actions:new Set(rows.map(row=>row.id))}
const owner={kind:'coordinator',account:{id:'a1',standing:'owner'},origin:'none'}
const connection={kind:'connection',account:{id:'a1',standing:'owner'},origin:{connection:'conn_1',grant:1}}

// Printed by the build's reading tool (--ids) for the files that declare or name today's tools:
// hub/agent-tools.js, hub/agent.js, hub/luma-agent.js, hub/agent-live.js, hub/run-events.js,
// hub/sessions.js, hub/agent-checks.js, hub/desktop-task.js, hub/linked-history.js, hub/pool.js,
// hub/intelligence.js, hub/workflow-run.js and hub/Intelligence.swift. The tool is not in the
// repository, so the list is committed here. Names of files, bundles, symbols and events are left out.
const LISTED=['agents.delegate','apps.search','data.query','desktop.activate','desktop.inspect',
  'files.edit','files.list','files.read','files.search','files.verify','files.write','live.model',
  'live.resources','live.tmux','live.tools','luma.navigate','machines.act','machines.inspect',
  'math.calculate','native.run','notes.create','notes.search','schedules.list','sessions.create',
  'sessions.list','shortcuts.list','workflows.create']

test('the closed list and the registry match both ways',()=>{
  assert.equal(new Set(actions.map(action=>action.id)).size,actions.length,'an ID stands twice')
  for(const action of actions){
    assert.deepEqual(Object.keys(action).sort(),['group','id','registry'],action.id)
    assert.ok(GROUPS.includes(action.group),action.id)
    assert.ok(full.action(action.registry),action.id+' names no row: '+action.registry)
  }
  const named=new Set(actions.map(action=>action.registry))
  // notes.undo is new in step 2 and is the one named exception.
  assert.deepEqual(rows.map(row=>row.id).filter(id=>!named.has(id)),['notes.undo'])
})

test('every tool ID the reading tool lists is in the closed list',()=>{
  assert.deepEqual(LISTED.filter(id=>!entry(id)),[])
})

test('the action in English never reaches a connection',()=>{
  assert.equal(entry('machines.act').registry,'machines.command')
  const {agent,models}=full.action('machines.command').exposure
  assert.deepEqual({agent,models},{agent:'not-in-v1',models:'owner-turns'})
  const listed=requester=>full.summaryFor(everything,requester).some(item=>item.id==='machines.command')
  assert.equal(listed(owner),true)
  assert.equal(listed(connection),false)
  assert.equal(listed({...owner,origin:connection.origin}),false)
  assert.equal(full.schemaFor('machines.command',everything,connection),null)
  for(const door of doors)
    assert.equal(full.toolsFor(everything,door).some(tool=>tool.actions.includes('machines.command')),false,door)
})

test('the device action that saves a note points to notes_draft',()=>{
  assert.equal(entry('note').registry,'devices.run.note')
  const row=full.action('devices.run.note')
  assert.equal(row.review.connection,'person')
  assert.equal(row.exposure.agent,'person')
  assert.match(row.exposure.reason,/notes_draft/)
  const tool=full.toolsFor(everything,'local').find(item=>item.name==='devices_run')
  assert.equal(tool.actions.includes('devices.run.note'),false)
})

test('read, draft, commit, execute and publish are separate rows, and save, activate and run of a workflow too',()=>{
  const effectOf=id=>full.action(id)?.effect
  assert.deepEqual(['notes.read','notes.draft.new','notes.save','tasks.run','notes.publish'].map(effectOf),effects)
  const workflow=['workflows.save','workflows.activate','automations.run']
  assert.deepEqual(workflow.map(effectOf),['commit','commit','execute'])
  assert.deepEqual(workflow.map(id=>actions.some(action=>action.registry===id)),[true,true,true])
})

test('every row has every field and no other, over both files',()=>{
  assert.ok(todayRows.length>0,'no row of today')
  const fields=Object.keys(toolRows[0]).sort()
  for(const row of rows) assert.deepEqual(Object.keys(row).sort(),fields,row.id)
  assert.equal(new Set(rows.map(row=>row.id)).size,rows.length)
  assert.deepEqual(rowProblems(rows,{effects,scopes,proofs,doors}),[])
  for(const row of todayRows){
    assert.match(row.id,/^[a-z_]+(\.[a-z_]+)*$/)
    assert.ok(['person','through-ask','not-in-v1'].includes(row.exposure.agent),row.id)
    assert.deepEqual(row.result,toolRows[0].result,row.id)
  }
})

// Verdict 0061, note 2. The operations that hub/'s dispatchers name, held here by their place.
const DISPATCHED={
  // hub/beam.js:357
  beam:['handback'],
  // hub/assist.js:486-716 and hub/desktop-task.js:261-538
  screen:['goal','stopGoal','moveGoal','takeover','resumeGoal','plan','run','discard','stop','request','approve','access',
    'upstream','terminalAccess','terminalAttach','terminalDetach','terminalFrame','terminalInput'],
  // hub/goals.js:35-131
  goals:['saveWorkflow','removeWorkflow','createAgent','fromJob','create','start','retarget','revise','retry','accept','cancel','remove'],
  // hub/schedules.js:54-125
  schedules:['create','createAgent','edit','remove','skip','pause','resume','run'],
  // hub/sessions.js:558-700
  chatSessions:['status','watch','history','stop','pause','respond','takeover','archive','forget','openSite','browserPreview',
    'browserSurface','phonePreview','requestPhoneScreen','phoneScreen','phoneFrame'],
  // hub/organizer.js:108-290 and hub/note-files.js:199
  organizer:['list','create','edit','remove','pin','toggle','publish','published','draft','publicNoteStatus','sharePublicNote',
    'revokePublicNote','selectWriter','insights','previewStart','previewHistory','previewRead','previewDelete'],
  attachment:['write','cancel','uploadStatus','read','transcript','saveTranscript','transcribe','speechStatus','cancelSpeech'],
  // hub/agent.js:614-720 and hub/feature-routes.js:72
  agent:['goalProviders','chatProviders','machinePoll','machineWatch','import','read','files','describe','check','scan','routes',
    'setChat','set','add','remove'],
  // hub/cloud.js:579-640, hub/remote-clips.js:26-89 and hub/server.js:479-545
  relay:['devicePairing','catalog','approve','resolve','destinations','shares','outline','placement','resources','unpair',
    'universeClassify','universeEnrollment'],
  clips:['list','read','share','delete','set','begin','write','cancel'],
  host:['accounts','invite','inviteCancel','browserAccess','browserInvite','trust','permissions','edit','pool','intelligence',
    'cloudSignIn','cloudSignOut','cloudWorkspace','localWork','move','appTask'],
  localUniverse:['status','key','delete','read','begin','cancel','chunk','commit'],
  // hub/workspace-terminal.js:15-53
  terminal:['inventory','create','kill']
}

test('the operations that the dispatchers name are in the closed list',()=>{
  const wanted=Object.entries(DISPATCHED).flatMap(([area,ops])=>ops.map(op=>area+'.'+op))
  assert.deepEqual(wanted.filter(id=>!entry(id)),[])
})

// Step 3 gives browser.act its fields (Contract R, as changed). The values here are copied from the contract.
const MACHINE='a11ce000-0000-4000-8000-000000000002'
const STEP={op:'type',role:'textbox',name:'Name',text:'Ada'}
const TASK={machine:MACHINE,tab:'tab_1',revision:1,address:'http://127.0.0.1:4000/form',goal:'Send the form.',
  steps:[{op:'click',role:'textbox',name:'Name'},STEP]}
const act=()=>full.action('browser.act')

test('browser.act has version 2 and the fields of the contract, and no other row of today changed',()=>{
  const {input,...row}=act()
  assert.deepEqual(row,{id:'browser.act',version:2,title:'Act in a browser',
    line:'Open, move, click and fill in a browser that the owner granted.',result:toolRows[0].result,
    effect:'execute',scope:'interactive:propose',second:'none',target:'tab',executors:['machine'],
    review:{connection:'press',owner:'today'},timeoutMs:60000,cancel:'before-effect',retry:'keyed',proof:['dispatched'],
    size:'usual',limit:'live',exposure:{agent:'through-ask',models:'all',reason:'Reached through luma_ask (plan 12, Inventory).'},
    door:{local:'yes',paired:'yes',hosted:'no'},family:'none',freeText:['goal','steps']})
  const chars=maxLength=>({type:'string',maxLength})
  const word=values=>({type:'string',enum:values,maxLength:Math.max(...values.map(value=>value.length))})
  assert.deepEqual(input,{type:'object',additionalProperties:false,
    properties:{machine:chars(64),tab:chars(64),revision:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},
      address:chars(2000),goal:chars(2000),
      steps:{type:'array',minItems:1,maxItems:20,items:{type:'object',additionalProperties:false,
        properties:{op:word(['click','type']),
          role:word(['button','link','checkbox','radio','tab','textbox','searchbox']),name:chars(200),text:chars(2000)},
        required:['op','role','name']}},
      key:chars(64),separate_from:chars(64)},
    required:['machine','tab','revision','address','goal','steps','key']})
  assert.deepEqual(full.validate(act(),TASK),{ok:true,input:TASK})
  // The digest of every other row of today, taken from the step's branch before this change.
  const others=todayRows.filter(row=>row.id!=='browser.act')
  assert.equal(createHash('sha256').update(JSON.stringify(others)).digest('hex'),'05c87ae0aa6a35db0786fad8ea2cb6f351746b8a9aac04600b3bdbb55a86775b')
})

test('its target is the tab with its generation',()=>{
  assert.deepEqual(full.targetOf(act(),{...TASK,revision:3}),{kind:'tab',id:'tab_1',revision:3})
})

test('a step with an unknown op, role or field, 21 steps and a missing address are refused with their place',()=>{
  const at=over=>full.validate(act(),{...TASK,...over})
  const refused=place=>({ok:false,code:'invalid_input',at:place})
  const second=over=>at({steps:[TASK.steps[0],{...STEP,...over}]})
  assert.deepEqual(second({op:'press'}),refused('steps.1.op'))
  assert.deepEqual(second({role:'slider'}),refused('steps.1.role'))
  // The name of an unknown field came from outside, so the place is the step that holds it.
  assert.deepEqual(second({selector:'#name'}),refused('steps.1'))
  assert.equal(at({steps:Array(20).fill(STEP)}).ok,true)
  assert.deepEqual(at({steps:Array(21).fill(STEP)}),refused('steps'))
  const {address,...without}=TASK
  assert.deepEqual(full.validate(act(),without),refused('address'))
})

test('a hidden character in the text of a step is refused before a card is made',async()=>{
  const built=forEngine('greeting','app')
  const world=await createWorld({fixture:built})
  const channel={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const {requester}=world.stamp(channel)
  const answer=await answered(world.clock,world.contract.start({channel,requester,signal:new AbortController().signal,
    input:{action:'browser.act',input:{...TASK,steps:[{...STEP,text:'Ada\u202e'}]},key:'6b8f0d3c-1111-4222-8333-000000000060',
      separateFrom:null,wait:0,base:null,deadline:null,minted:false,review:false,tell:'client'}}))
  assert.equal(answer.problem,'text_not_displayable',JSON.stringify(answer))
  assert.equal(world.report().cards,0)
  await world.close()
})

test('the 36 tool schemas are the same bytes',()=>{
  assert.equal(shipped.tools.length,36)
  assert.equal(JSON.stringify(full.toolsFor(everything,'local')),JSON.stringify(shipped.tools))
  for(const door of doors)
    assert.equal(JSON.stringify(full.toolsFor(everything,door)),
      JSON.stringify(createRegistry(toolRows).toolsFor(everything,door)),door)
})

test('a tab task with no step is refused, and the shipped tool schemas keep their bytes',()=>{
  assert.deepEqual(full.validate(act(),{...TASK,steps:[]}),{ok:false,code:'invalid_input',at:'steps'})
  assert.equal(full.validate(act(),{...TASK,steps:[STEP]}).ok,true)
  assert.equal(JSON.stringify(full.toolsFor(everything,'local')),JSON.stringify(shipped.tools))
})
