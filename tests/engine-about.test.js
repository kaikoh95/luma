import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { createStore } from './simulator/store.js'

// Plain data of Contracts Q and J.
const moves = { running:['done'], done:[] }
const requester = { kind:'coordinator', id:'m-0', account:'acct-1', machine:'m-0', grant:'none', origin:'none' }
const head = (entry, extra={}) => ({ epoch:1, workspace:'ws-1', account:'acct-1', requester, run:null, step:null, operation:null, ...entry, ...extra })
const runOpened = (run, x={}) => head({ type:'run.opened', chat:'chat_1', turn:'turn_1', kind:'command', parent:null, contract:1,
  registry:1, asked:[0], deadline:null, automation:null, draftedBy:null, ...x }, {run, operation:'op_'+run})
const connection = (id, base, holds) => head({ type:'connection', record:{ v:1, id, account:'acct-1', confirmedBy:'acct-1',
  constellation:'c-1', door:'local', device:'none', label:'mine', reportedName:'agent', scopes:[], registryRevision:1,
  grantRevision:1, limits:{}, switches:{version:1, reasoning_start:'press', task_and_workflow_start:'press', device_action:'press',
    own_note_save:'press', web_address:'press'}, approved:null, lastUse:null, base, holds } })

const fresh = () => {
  let now=0
  const clock={ now:()=>++now, sleep:async()=>{} }, store=createStore({clock})
  const open = () => openJournal({ store, clock, moves, versions:[1,0] })
  return { open, journal:open() }
}
const write = (journal, entries) => journal.transact(()=>({entries, changes:[]}), {flush:true})

test('an entry run.opened with about, one without the field and one with a wrong kind: read, read as null, refused', async () => {
  const {open, journal}=fresh()
  const about={kind:'goal', id:'goal_1'}
  await write(journal, [runOpened('run_1', {about}), runOpened('run_2'), runOpened('run_3', {about:null})])
  for(const bad of [{kind:'note', id:'n'}, {kind:'goal'}, {kind:'goal', id:null}, {...about, more:1}, 'goal_1', undefined])
    await assert.rejects(write(journal, [runOpened('run_4', {about:bad})]), /invalid_entry/, JSON.stringify(bad))
  const read = view => ['run_1','run_2','run_3'].map(id=>view.run(id).about)
  assert.deepEqual(read(journal.view), [about, null, null])
  assert.equal(journal.view.run('run_4'), null)
  await journal.close()
  const again=open()
  assert.deepEqual(read(again.view), [about, null, null])
  await again.close()
})

test('runsAbout and lastHeld equal a walk over 2,000 made-up entries, also after a restart', async () => {
  const {open, journal}=fresh()
  // A fixed seed: the same entries in every run.
  let seed=7
  const pick = list => list[(seed=(seed*48271)%2147483647)%list.length]
  // One ID stands under both kinds. The last connection is never held.
  const abouts=[{kind:'goal', id:'a'}, {kind:'goal', id:'b'}, {kind:'schedule', id:'a'}, {kind:'schedule', id:'c'}]
  const pairs=[['pause','owner'], ['pause','connection'], ['suspension','sign-out'], ['restore','backup']]
  const ids=['conn_a','conn_b','conn_c','conn_never']
  const made=Array.from({length:2000}, (_,i)=>{
    if(pick([true,false])){
      const about=pick([...abouts, null, undefined])
      return runOpened('run_'+i, about===undefined ? {} : {about})
    }
    const id=pick(ids)
    if(id==='conn_never') return connection(id, pick(['pending','active']), [])
    return connection(id, pick(['pending','active','active','active','active','ended']),
      pairs.filter(()=>pick([0,1,2,3])===0).map(([kind,by])=>({kind, by, at:i})))
  })
  for(let i=0; i<made.length; i+=5) await write(journal, made.slice(i, i+5))

  const check = ({view, after}) => {
    for(const {kind,id} of [...abouts, {kind:'goal', id:'none'}]){
      const wanted=made.filter(e=>e.type==='run.opened' && e.about?.kind===kind && e.about.id===id).map(e=>e.run)
      assert.deepEqual(view.runsAbout(kind, id), wanted, kind+' '+id)
    }
    const stored=after(null, 0)
    for(const id of [...ids, 'conn_none']){
      let last=null, wanted=null
      for(const {record, at} of stored.filter(e=>e.record.id===id)){
        const added=record.holds.some(hold=>!last?.holds.some(old=>old.kind===hold.kind && old.by===hold.by))
        if(added || (record.base==='ended' && last?.base!=='ended')) wanted=at
        last=record
      }
      assert.equal(view.lastHeld(id), wanted, id)
    }
  }
  check(journal)
  assert.equal(journal.view.lastHeld('conn_never'), null)
  journal.view.runsAbout('goal', 'a').push('changed')
  check(journal)
  await journal.close()
  const again=open()
  check(again)
  await again.close()
})
