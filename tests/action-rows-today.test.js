import test from 'node:test'
import assert from 'node:assert/strict'
import {createRegistry,rowProblems,toolRows} from '../hub/action-registry.js'
import {todayRows} from '../hub/action-rows-today.js'
import {actions} from './simulator/today-actions.js'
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
