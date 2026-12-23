// The simulator's cases and checks over the container of Contract 4A instead of the simulated store. All of it is
// synthetic and lies in new temporary folders, which are removed by their exact paths.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {realStore,synthetic} from './simulator/real-store.js'
import {answered,createWorld} from './simulator/world.js'
import * as surfaces from './simulator/surfaces.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {fixture} from './simulator/fixture.js'
import {side as reading} from './simulator/cases/read.js'
import {cases as changes,side as changing} from './simulator/cases/change.js'
import {cases as runs,side as running} from './simulator/cases/machine.js'
import {checks} from './simulator/checks/repeat.js'

const DAY=86400000
const folders=[]
test.after(()=>{ for(const folder of folders) rmSync(folder,{recursive:true,force:true}) })
function container(){
  const dir=mkdtempSync(join(tmpdir(),'luma-real-store-'))
  folders.push(dir)
  return realStore({dir,key:synthetic.key})
}
const overContainer=options=>createWorld({...options,store:container()})
const named=(cases,name)=>cases.find(one=>one.name===name)

// A surface makes a random key for each message, so the operation IDs differ between any two runs, on one store too.
// They are numbered in the order in which they appear. Everything else is compared as it is.
function numbered(outcome){
  const seen=[]
  const of=id=>seen.includes(id)?seen.indexOf(id):seen.push(id)-1
  return {...outcome,receipts:outcome.receipts.map(receipt=>({...receipt,operation:of(receipt.operation)}))}
}

test('the greeting, the diagram read, the draft change, its Save and the machine run have the same OUTCOME over both stores',async()=>{
  const plays={
    greeting:store=>reading('greeting',{store}),
    'diagram-read':store=>reading('diagram-read',{store}),
    'draft-edit':store=>changing(named(changes,'draft-edit'),{store}),
    'machine-run':store=>running(named(runs,'machine-run'),{store})
  }
  for(const [name,play] of Object.entries(plays)){
    const simulated=await play(undefined), store=container()
    const real=await play(store)
    assert.ok(store.counts().appends>0,name+' did not write into the container')
    assert.equal(real.completed,true,name)
    assert.deepEqual(numbered(real),numbered(simulated),name)
    // the draft change and its Save are one case
    if(name==='draft-edit')
      assert.deepEqual(real.receipts.map(receipt=>receipt.action).sort(),['notes.draft.change','notes.save'])
  }
})

// The restart half of 12:702: a connection, its keys, its counters, a waiting card and a finished receipt.
async function survivesRestart(){
  const built=forEngine('draft-edit','agent')
  const world=await overContainer({fixture:built})
  try{
    const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock}
    const owner=surfaces.app(deps)
    const bot=surfaces.agent({...deps,label:built.connections[0].label},
      {codec:world.parts.codec,launcher:world.parts.launcher,channel:world.parts.channel})
    const id=built.connections[0].id, actor='connection:'+id
    const view=()=>world.parts.journal.view

    const changed=await bot.command({action:'notes.draft.change',input:fixture.requests['draft-edit'].input})
    assert.equal(changed.state,'done',changed.problem)
    const read=await answered(world.clock,bot.read({operation:changed.ids.operation,wait:0}))
    const draft=read.data.find(item=>item.kind==='draft').source.id
    const asked=await bot.command({action:'notes.save',input:{draft},wait:0})
    assert.equal(asked.state,'waiting',asked.problem)

    const stands=async()=>structuredClone({connection:view().connection(id),
      counters:view().used(actor,world.clock.now()-DAY),cards:await owner.waiting(),
      receipts:view().receipts(changed.ids.run)})
    const before=await stands()
    assert.equal(before.cards.length,1)
    assert.equal(before.receipts.length,1)
    await world.restart({crash:true})
    assert.deepEqual(await stands(),before)

    // the same key is still the same operation, and the card that waited can be pressed
    assert.equal((await bot.resend()).ids.operation,asked.ids.operation)
    await answered(world.clock,owner.press({handoff:before.cards[0].handoff,decision:'save'}))
    const saved=await answered(world.clock,bot.read({operation:asked.ids.operation,wait:0}))
    assert.equal(saved.state,'done',saved.problem)
    assert.ok(saved.ids.receipt)
  }finally{ await world.close() }
}

test('same-key-same-receipt, limits-hold and the restart half of survives-restart-and-move of tests/simulator/checks pass over the container',async()=>{
  const deps={world:overContainer,surfaces,assert,collect:()=>{}}
  await checks['same-key-same-receipt'](deps)
  await checks['limits-hold'](deps)
  await survivesRestart()
})
