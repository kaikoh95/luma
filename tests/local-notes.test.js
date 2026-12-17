import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Hub} from '../hub/core.js'
import {Goals} from '../hub/goals.js'
import {handleOrganizer} from '../hub/organizer.js'
import {AgentRuntime} from '../hub/agent.js'

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-local-notes-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir)
  const web=randomUUID(),direct=randomUUID()
  for(const id of [web,direct]) hub.data.devices.push({id,name:'Test browser',accountId:'owner',
    platform:'web',capabilities:[],expiresAt:new Date(Date.now()+3600000).toISOString(),
    ...(id===web?{cloudPin:'b'.repeat(64)}:{})})
  hub.data.cloud={machineId:'a'.repeat(32)}
  const request=(self,data)=>handleOrganizer(hub,self,data)
  const desktop=data=>request('mac',data),portal=data=>request(web,data)
  const create=text=>desktop({op:'create',kind:'notes',checkpoint:true,draftId:randomUUID(),text}).saved
  return {hub,dir,web,direct,request,desktop,portal,create}
}

test('A portal sees only released notes in search, counts, draft retrieval and mutations',async t=>{
  const {hub,web,direct,request,desktop,portal,create}=fixture(t)
  const shared=create('Review the public fixture')
  const draft=create('Review the private fixture\n- [ ] Local task')
  const note=desktop({op:'pin',kind:'notes',id:draft.id,version:draft.version,pinned:true}).notes[0]
  assert.equal(portal({op:'list'}).noteCount,2)
  hub.data.cloud.localWork={chatIds:[],noteIds:[note.id],reviewed:false}
  const list=portal({op:'list'})
  assert.deepEqual(list.notes,[shared])
  assert.deepEqual([list.noteCount,list.totalNotes,list.pinnedCount,list.openTaskCount],[1,1,0,0])
  assert.deepEqual(portal({op:'list',noteQuery:'private'}).notes,[])
  assert.deepEqual(request(direct,{op:'list'}).notes,[note,shared])
  const {id,text,version}=note
  for(const data of [
    {op:'draft'},{op:'published'},{op:'publish'},{op:'draft',checkLine:1},{op:'edit',text:'Replace'},{op:'edit',text,checkpoint:true},
    {op:'pin',pinned:false},{op:'toggle',line:1,checked:true},{op:'remove'}
  ]) assert.throws(()=>portal({kind:'notes',id,version,...data}),e=>e.status===404)
  // A lost-response retry must never return a held record or create a second copy.
  assert.throws(()=>portal({op:'create',kind:'notes',checkpoint:true,draftId:id,text}),e=>e.status===409)
  assert.deepEqual(desktop({op:'list'}).notes,[note,shared])

  const agent=new AgentRuntime(hub,undefined,{scanCLI:async()=>[]})
  const search=async self=>JSON.parse((await agent.perform({self},{},'notes.search',{query:'Review'})).text)
  assert.equal((await search('mac')).total,2)
  const result=await search(web)
  assert.equal(result.total,1)
  assert.doesNotMatch(JSON.stringify(result),/private/)
  const updated=portal({kind:'notes',op:'edit',id:shared.id,version:shared.version,text:'Updated'}).notes[0]
  const added=portal({kind:'notes',op:'create',text:'Portal note'}).notes[0]
  assert.deepEqual(portal({op:'list'}).notes,[added,updated])
  hub.data.cloud.localWork.noteIds=[]
  assert.deepEqual(portal({op:'list'}).notes,[note,added,updated])
  assert.deepEqual(desktop({op:'list'}).notes,[note,added,updated])
})

test('Signed-out desktop saves, edits, checklists, note actions and goal drafts stay local',async t=>{
  const {hub,dir,desktop,portal,create}=fixture(t)
  const original=create('Original'),check=create('- [ ] Local task'),pin=create('Keep visible')
  hub.data.cloud.signedOut=true
  hub.data.cloud.localWork={chatIds:[],noteIds:[],reviewed:false}
  const fresh=create('Local draft')
  desktop({op:'edit',kind:'notes',id:original.id,version:original.version,text:'Revised locally'})
  desktop({op:'toggle',kind:'notes',id:check.id,version:check.version,line:0,checked:true})
  desktop({op:'pin',kind:'notes',id:pin.id,version:pin.version,pinned:true})
  const action={id:randomUUID(),from:'mac',action:'note',value:'Native note'}
  await hub.runLocal(action)
  const goal={id:randomUUID(),owner:'mac',state:'active',index:3,
    steps:[{kind:'draft'},{kind:'check'},{kind:'revise',detail:'Final text'},{kind:'save'}]}
  hub.data.goals.push(goal)
  await new Goals(hub).tick()
  assert.equal(goal.steps[3].state,'done')
  const expected=[fresh.id,original.id,check.id,action.id,goal.id]
  assert.deepEqual(hub.data.cloud.localWork.noteIds.slice().sort(),expected.sort())
  assert.equal(desktop({op:'list'}).noteCount,6)
  const added=portal({op:'create',kind:'notes',text:'Remote work'}).notes.map(n=>n.text)
  assert.deepEqual(added,['Keep visible','Remote work'])
  const restored=new Hub(dir)
  assert.deepEqual(restored.data.cloud.localWork.noteIds.slice().sort(),expected)
})
