import test from 'node:test'
import assert from 'node:assert/strict'
import {retireOwnerPlans} from '../hub/agent-goals.js'

test('retire owner fixed plans once and withdraw their pending work, keeping other accounts, chat and agent prompts',()=>{
  const data={devices:[{id:'browser',platform:'web',accountId:'owner',cloudPin:'fixture'},
    {id:'guest',platform:'web',accountId:'guest',cloudPin:'other'}],
    goals:[{mode:'write',steps:[]},{mode:'routine',owner:'browser',steps:[{jobId:'draft'}]},
      {mode:'agent',owner:'mac'},{mode:'write',owner:'guest'}],
    jobs:[{id:'draft',status:'pending'},{id:'receipt',status:'done'},{id:'new',status:'pending'}],
    schedules:[{owner:'mac',template:{mode:'write'}},{owner:'browser',template:{mode:'agent'}},
      {owner:'guest',template:{mode:'routine'}}],chatRuns:[{state:'complete'}],notes:[{text:'Fixture'}]}
  let saves=0
  const hub={data,save:()=>saves++}
  retireOwnerPlans(hub)
  retireOwnerPlans(hub)
  assert.equal(saves,1)
  assert.deepEqual(data.goals.map(g=>g.owner),['mac','guest'])
  assert.deepEqual(data.schedules.map(s=>s.owner),['browser','guest'])
  assert.deepEqual(data.jobs.map(j=>j.status),['cancelled','done','pending'])
  assert.deepEqual(data.chatRuns,[{state:'complete'}])
  assert.deepEqual(data.notes,[{text:'Fixture'}])
})
