// Contract 5.27, part 4: one set of tests for whatever keeps the portal's record. Every value is made up.
//
// make({clock, workspace}) -> {port, root, disconnect, state, unlink(), other(), restart(), close()}, itself or a Promise.
//   port         PORTAL PORT of Contract 4C with tell, for the owner of the workspace named to make. It is read anew at
//                each use, so restart() may put another one in its place
//   disconnect, state    as SIMULATED of Contract 4C. Their answers may be Promises. The row is read from port.read
//   unlink()     the account link of the owner to the computer ends
//   other()      a port on the same record for another owner
// missing: what port.read answers before the first transfer. The simulated portal answers epoch 0 for it.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {hostKeys,verify} from '../../hub/engine-fence.js'

const TITLES={
  base:'base: each rule and code of PORTAL PORT, the same call twice, the same promotion twice, an old epoch at applied that leaves the rows',
  restart:'restart: every answer that was given stands after restart()',
  owner:'owner: another owner gets record_missing for each op, equal in every byte to that of an unknown workspace',
  tell:'tell and link: the whole set replaces the last one. unlink writes ended for hosted and suspended for the rest and deletes nothing',
  race:'race: two promotes from one epoch, one yes and one epoch_moved, 50 times'
}
const GROUPS=['base','restart','owner','tell','link','race']

const yes={ok:true}
const no=code=>({ok:false,code})
const workspace='ws_portal_suite'
const connection=letter=>'conn_'+letter.repeat(22)
const computer=()=>({machine:randomUUID(),key:hostKeys().publicKey})
const byConnection=(a,b)=>a.connection.localeCompare(b.connection)

// What a read says of the record. The real record says ok and root beside it, and the simulated one neither.
async function seen(made){
  const {epoch,host,statement,tombstones,pending}=await made.port.read({workspace})
  return {epoch,host,statement,tombstones:[...tombstones].sort(),pending:[...pending].sort(byConnection)}
}
const rows=async made=>(await seen(made)).pending.map(({connection,to,reason})=>({connection,to,reason}))

const opening=(transfer,from,destination,kind='move')=>({workspace,transfer,kind,from,destination})
const promotion=(transfer,from,destination,to=from+1)=>({workspace,transfer,from,to,destination})

// The first start of a host, which makes the record. Answers what was asked and what came back.
async function first(made,destination=computer()){
  const transfer='first_'+destination.machine
  const opened=opening(transfer,0,destination,'first'), promoted=promotion(transfer,0,destination)
  assert.deepEqual(await made.port.open(opened),yes)
  const answer=await made.port.promote(promoted)
  assert.deepEqual([answer.ok,answer.epoch],[true,1])
  return {destination,opened,promoted,answer}
}

async function base(made,{clock,missing}){
  const a=computer(), b=computer(), c=computer()
  const before=await made.port.read({workspace})
  if(missing==='record_missing') assert.deepEqual(before,no('record_missing'))
  else assert.deepEqual(await seen(made),{epoch:0,host:null,statement:null,tombstones:[],pending:[]})

  const start=opening('first_'+a.machine,0,a,'first')
  assert.deepEqual(await made.port.open(start),yes)
  assert.deepEqual(await made.port.open(start),yes)
  for(const change of [{destination:b},{from:1},{kind:'move'}]){
    assert.deepEqual(await made.port.open({...start,...change}),no('transfer_used'))
  }
  assert.deepEqual(await made.port.promote(promotion(randomUUID(),0,a)),no('transfer_unknown'))
  assert.deepEqual(await made.port.promote(promotion(start.transfer,0,b)),no('transfer_used'))
  assert.deepEqual(await made.port.promote(promotion(start.transfer,0,a,0)),no('epoch_moved'))
  assert.equal((await seen(made)).epoch,0)

  const taken=await made.port.promote(promotion(start.transfer,0,a))
  assert.deepEqual([taken.ok,taken.epoch],[true,1])
  assert.equal(verify(taken.statement,made.root),true)
  assert.deepEqual([taken.statement.workspace,taken.statement.epoch,taken.statement.machine,taken.statement.key],
    [workspace,1,a.machine,a.key])
  const after=await made.port.read({workspace})
  if('root' in after) assert.equal(after.root,made.root)
  assert.deepEqual(await seen(made),{epoch:1,host:a,statement:taken.statement,tombstones:[],pending:[]})
  assert.deepEqual(await made.port.promote(promotion(start.transfer,0,a)),taken)
  assert.equal((await made.port.promote(promotion(start.transfer,0,a,2))).ok,false)

  const [won,late,dropped]=[randomUUID(),randomUUID(),randomUUID()]
  for(const [transfer,to] of [[won,b],[late,c],[dropped,b]]) assert.deepEqual(await made.port.open(opening(transfer,1,to)),yes)
  assert.deepEqual(await made.port.abort({workspace,transfer:dropped}),yes)
  assert.deepEqual(await made.port.abort({workspace,transfer:dropped}),yes)
  assert.deepEqual(await made.port.promote(promotion(dropped,1,b)),no('transfer_aborted'))
  assert.deepEqual(await made.port.abort({workspace,transfer:start.transfer}),no('transfer_promoted'))
  assert.equal((await made.port.promote(promotion(won,1,b))).epoch,2)
  assert.deepEqual(await made.port.promote(promotion(late,1,c)),no('epoch_moved'))
  assert.deepEqual(await made.port.promote(promotion(start.transfer,0,a)),taken)
  // Opened from an epoch that the record has left, and promoted from the one it stands at.
  const stale=randomUUID()
  assert.deepEqual(await made.port.open(opening(stale,1,c)),yes)
  assert.deepEqual(await made.port.promote(promotion(stale,2,c)),no('transfer_used'))
  assert.equal((await seen(made)).epoch,2)

  const [ended,gone,suspended]=[connection('a'),connection('b'),connection('c')]
  assert.deepEqual(await made.port.end({workspace,connection:ended}),yes)
  assert.deepEqual(await made.port.end({workspace,connection:ended}),yes)
  assert.deepEqual((await seen(made)).tombstones,[ended])

  assert.equal(await made.state(gone),'none')
  await made.disconnect(gone)
  await made.disconnect(suspended,{to:'suspended',reason:'account-link'})
  const waiting=await seen(made)
  assert.deepEqual(waiting.tombstones,[ended,gone])
  assert.deepEqual(await rows(made),[{connection:gone,to:'ended',reason:'owner'},
    {connection:suspended,to:'suspended',reason:'account-link'}])
  for(const row of waiting.pending) assert.deepEqual([typeof row.id,typeof row.at],['string','number'])
  assert.equal(await made.state(gone),'not yet reached')
  assert.equal(await made.state(suspended),'not yet reached')

  const ids=waiting.pending.map(row=>row.id)
  assert.deepEqual(await made.port.applied({workspace,ids,epoch:1}),no('epoch_moved'))
  assert.deepEqual(await seen(made),waiting)
  assert.equal(await made.state(suspended),'not yet reached')
  assert.deepEqual(await made.port.applied({workspace,ids,epoch:2}),yes)
  assert.deepEqual(await made.port.applied({workspace,ids,epoch:2}),yes)
  const done=await seen(made)
  assert.deepEqual([done.pending,done.tombstones],[[],[ended,gone]])
  assert.equal(await made.state(gone),'applied')
  assert.equal(await made.state(suspended),'applied')
}

async function restart(made){
  const {destination,opened,promoted,answer}=await first(made)
  const next=computer()
  const [moved,dropped]=[randomUUID(),randomUUID()]
  assert.deepEqual(await made.port.open(opening(moved,1,next)),yes)
  assert.deepEqual(await made.port.open(opening(dropped,1,destination)),yes)
  assert.deepEqual(await made.port.abort({workspace,transfer:dropped}),yes)
  const [ended,applied,waiting]=[connection('a'),connection('b'),connection('c')]
  assert.deepEqual(await made.port.end({workspace,connection:ended}),yes)
  await made.disconnect(applied,{to:'paused'})
  const ids=(await seen(made)).pending.map(row=>row.id)
  assert.deepEqual(await made.port.applied({workspace,ids,epoch:1}),yes)
  await made.disconnect(waiting)
  const record=await seen(made), root=made.root
  const states=async()=>[await made.state(ended),await made.state(applied),await made.state(waiting)]
  const said=await states()

  await made.restart()
  assert.equal(made.root,root)
  assert.deepEqual(await seen(made),record)
  assert.deepEqual(await states(),said)
  assert.deepEqual(await made.port.open(opened),yes)
  assert.deepEqual(await made.port.promote(promoted),answer)
  assert.deepEqual(await made.port.open(opening(moved,1,destination)),no('transfer_used'))
  assert.deepEqual(await made.port.promote(promotion(dropped,1,destination)),no('transfer_aborted'))
  // A transfer that was open and not yet promoted is still open.
  assert.equal((await made.port.promote(promotion(moved,1,next))).epoch,2)
}

async function owner(made){
  const {destination}=await first(made)
  const open=randomUUID()
  assert.deepEqual(await made.port.open(opening(open,1,destination)),yes)
  await made.disconnect(connection('a'))
  const record=await seen(made)
  const ids=record.pending.map(row=>row.id)
  const theirs=await made.other()
  const asked={
    read:{},
    open:{transfer:open,kind:'move',from:1,destination},
    promote:{transfer:open,from:1,to:2,destination},
    abort:{transfer:open},
    end:{connection:connection('b')},
    applied:{ids,epoch:1},
    tell:{epoch:1,live:[],route:null}
  }
  for(const [op,values] of Object.entries(asked)){
    const known=await theirs[op]({workspace,...values})
    const unknown=await theirs[op]({workspace:'ws_portal_suite_unknown',...values})
    assert.deepEqual(known,no('record_missing'),op)
    assert.equal(JSON.stringify(known),JSON.stringify(unknown),op)
  }
  // Nor does a first start under the same ID take the record over.
  assert.deepEqual(await theirs.open(opening('first_'+destination.machine,0,destination,'first')),no('record_missing'))
  assert.deepEqual(await seen(made),record)
}

async function told(made,{groups}){
  await first(made)
  const [kept,gone,here,away,ended,paused]=['a','b','c','d','e','f'].map(connection)
  const tell=(live,epoch=1)=>made.port.tell({workspace,epoch,live,route:null})
  const replaced=[{connection:kept,door:'local'},{connection:gone,door:'hosted'}]
  const last=[{connection:here,door:'paired'},{connection:away,door:'hosted'}]
  if(groups.includes('tell')){
    assert.deepEqual(await tell(replaced),yes)
    assert.deepEqual(await tell(replaced),yes)
  }
  assert.deepEqual(await tell(last),yes)
  if(groups.includes('tell')) assert.deepEqual(await tell(replaced,0),no('epoch_moved'))
  if(!groups.includes('link')) return

  assert.deepEqual(await made.port.end({workspace,connection:ended}),yes)
  await made.disconnect(paused,{to:'paused'})
  const before=await seen(made)
  await made.unlink()
  const after=await seen(made)
  assert.deepEqual(await rows(made),[{connection:here,to:'suspended',reason:'account-link'},
    {connection:away,to:'ended',reason:'account-link'},{connection:paused,to:'paused',reason:'owner'}])
  assert.deepEqual(after.tombstones,[away,ended])
  assert.deepEqual([after.epoch,after.host,after.statement],[before.epoch,before.host,before.statement])
}

async function race(made){
  await first(made)
  for(let epoch=1;epoch<=50;epoch++){
    const two=[computer(),computer()].map(destination=>({destination,transfer:randomUUID()}))
    for(const {transfer,destination} of two) assert.deepEqual(await made.port.open(opening(transfer,epoch,destination)),yes)
    const answers=await Promise.all(two.map(({transfer,destination})=>made.port.promote(promotion(transfer,epoch,destination))))
    const won=answers.findIndex(answer=>answer.ok)
    assert.deepEqual([answers[won]?.epoch,answers[1-won]],[epoch+1,no('epoch_moved')])
    const record=await seen(made)
    assert.deepEqual([record.epoch,record.host],[epoch+1,two[won].destination])
  }
}

const RUNS={base,restart,owner,tell:told,race}

export function portalSuite({test,name,make,groups=GROUPS,missing='record_missing'}){
  for(const group of groups) assert.ok(GROUPS.includes(group),'no group of the portal suite: '+group)
  // tell and link share one test: what a set replaced shows only at the link.
  const wanted=new Set(groups.map(group=>group==='link'?'tell':group))
  for(const group of wanted){
    test(name?`${TITLES[group]} (${name})`:TITLES[group],async()=>{
      const clock={now:()=>1_800_000_000_000}
      const made=await make({clock,workspace})
      try{ await RUNS[group](made,{clock,missing,groups}) }finally{ await made.close() }
    })
  }
}
