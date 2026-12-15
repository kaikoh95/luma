import test from 'node:test'
import assert from 'node:assert/strict'
import {scheduledRows} from '../site/public/workspace-progress.js'

const now=Date.parse('2026-12-15T03:30:00Z')
const run=(id,state,overrides={})=>({
  id,state,owner:'viewer',scheduleId:'s',scheduleName:'Morning check',target:'phone',
  createdAt:new Date(now).toISOString(),index:0,steps:[{kind:'action'}],...overrides
})
function fixture(...goals){
  return {self:'viewer',goals,jobs:[],
    devices:[{id:'phone',online:true,name:'Phone',shared:true,accountName:'Mira'}],
    schedules:[{id:'s',name:'New name',owner:'viewer',lastGoalId:'newest'}]}
}

test('scheduled work opens the exact run, including earlier reopened drafts and detached runs',()=>{
  const state=fixture(run('newest','review',{mode:'write'}),run('working','active',{scheduleId:'removed'}),
    run('earlier','blocked'),run('done','complete'),run('stopped','cancelled'),
    run('ad-hoc','active',{scheduleId:null}),run('planned','planned'))
  const rows=scheduledRows(state)
  assert.deepEqual(rows.map(r=>[r.route,r.goalId,r.title,r.badge]),[
    ['schedule','earlier','New name','Blocked'],
    ['schedule','working','Morning check','Running'],
    ['schedule','newest','New name','Review']
  ])
  assert.match(rows[0].detail,/Step 1 of 1/)
  assert.match(rows[2].detail,/Draft from /)
})

test('scheduled work is limited to the viewer and discloses no payloads',()=>{
  const state=fixture(run('other','active',{owner:'elsewhere'}),
    run('missing','active',{owner:undefined}),run('mine','blocked',{steps:[{kind:'action',detail:'private'}],brief:'private'}),
    run('mismatch','review',{scheduleId:'x'}),run('job','active',{steps:[{kind:'action',jobId:'j'}]}))
  state.schedules.push({id:'x',owner:'elsewhere',name:'private'})
  state.jobs.push({id:'j',from:'elsewhere',status:'pending',text:'private'})
  const rows=scheduledRows(state)
  assert.deepEqual(rows.map(r=>r.id),['mine'])
  assert.doesNotMatch(JSON.stringify(rows),/private/)
  assert.deepEqual(scheduledRows({...state,self:undefined}),[])
  assert.deepEqual(scheduledRows(null),[])
})

test('offline, pending, approved and executing jobs update without replacing the destination',()=>{
  const state=fixture(run('active','active',{steps:[{kind:'action',jobId:'j'}]}))
  const job={id:'j',from:'viewer',status:'pending',approvedUntil:now+100}
  state.jobs.push(job)
  const row=()=>scheduledRows(state,now)[0]
  state.devices[0].online=false
  assert.equal(row().machine,'Mira · Phone')
  assert.match(row().detail,/offline/)
  state.devices[0].online=true
  assert.match(row().detail,/Approved/)
  assert.equal(scheduledRows(state,now+101)[0].badge,'Review')
  job.canReview=true
  assert.match(scheduledRows(state,now+101)[0].detail,/in Activity/)
  job.status='running'
  assert.match(row().detail,/Awaiting receipt/)
  assert.equal(row().goalId,'active')
})

test('wait deadlines use the coordinator millisecond timestamp and tolerate missing timing',()=>{
  const step={kind:'wait',until:now+120000}
  const state=fixture(run('wait','active',{steps:[step]}))
  const row=scheduledRows(state)[0]
  assert.equal(row.machine,'Coordinator')
  assert.equal(row.badge,'Waiting')
  assert.match(row.detail,/Resumes /)
  delete step.until
  assert.match(scheduledRows(state)[0].detail,/Scheduled wait/)
})
