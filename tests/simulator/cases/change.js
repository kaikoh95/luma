// The engine's side of the draft edit and of the three lost acknowledgements (Contracts V and Z). Today's side is
// tests/simulator/today-chat.js. Each case is played by one requester through its surface, and every press is the
// owner's: the app and the portal press themselves, and for the agent the app presses.
import {limits} from '../../../hub/engine-contract.js'
import {sha} from '../../../hub/engine-identity.js'
import * as codec from '../../../hub/connector-mcp.js'
import * as launcher from '../../../hub/luma-mcp.js'
import * as channel from '../../../hub/connector-channel.js'
import {fixture} from '../fixture.js'
import {forEngine,scripts,fixtureSha,scriptSha,executorSha} from '../fixture-scripts.js'
import {createWorld,answered} from '../world.js'
import {createStore} from '../store.js'
import {app,portal,agent,used} from '../surfaces.js'
import {realClock} from '../clock.js'
import {noting,timesOf} from '../times.js'

const change=fixture.requests['draft-edit'].input
const WAIT=limits.waitMs.usual

// ---- what a script does with a surface

const call=(world,reply)=>answered(world.clock,reply)
const itemOf=(result,kind)=>result.data.find(item=>item.kind===kind)
const cardsOf=async(owner,kind)=>(await owner.waiting()).filter(card=>card.class===kind)
const noteRow=world=>world.parts.journal.view.row('notes',change.note)
const read=(world,who,at)=>call(world,who.read({...at,wait:0}))
// The script's own wait, as for a person who answers late. It is nothing on the scripted clock, where lag is 0.
const late=lag=>lag?new Promise(resolve=>setTimeout(resolve,lag)):null
const press=async(world,owner,card,decision='save',lag=0)=>{
  await late(lag)
  return call(world,owner.press({handoff:card.handoff,decision}))
}

// A message that was answered counts as lost when the schedule took its reply.
function lossCounter(seen){
  return reply=>{
    if(reply.lost) seen.lost++
    return reply
  }
}

// The change, staged: the draft and, for a connection or an asked review, its open card.
async function stage({world,who,owner,requester,input=change,review=requester!=='agent'}){
  const first=await call(world,who.command({action:'notes.draft.change',input,review,wait:WAIT}))
  const result=await read(world,who,{operation:first.ids.operation})
  const draft=itemOf(result,'draft')
  return {result,operation:first.ids.operation,draftId:draft.source.id,patchDigest:draft.source.sha,
    cards:await cardsOf(owner,'save')}
}

// The agent asks for the Save, which waits on the draft's own card. The app and the portal have nothing to send.
const askSave=(world,who,requester,draftId)=>requester==='agent'
  ?call(world,who.command({action:'notes.save',input:{draft:draftId},wait:0})):null

// A second covered change by the app, without a review: it commits at once.
async function moveNote(world,owner){
  const [node]=noteRow(world).body.diagrams[0].nodes
  const moved=await call(world,owner.command({action:'notes.draft.change',review:false,wait:WAIT,
    input:{note:change.note,base_revision:noteRow(world).revision,
      changes:[{op:'set-label',node:node.id,label:node.label+' and test'}]}}))
  await read(world,owner,{operation:moved.ids.operation})
  return noteRow(world)
}

// ---- the scripts. Each fills `seen`, and `seen.result` is the last state of the request that the case is about

async function draftEdit({world,who,owner,requester,seen,lag}){
  seen.before=noteRow(world)
  const staged=await stage({world,who,owner,requester})
  Object.assign(seen,staged)
  if(requester==='agent') await late(lag)
  const asked=await askSave(world,who,requester,staged.draftId)
  seen.before=noteRow(world)
  seen.saved=await press(world,owner,staged.cards[0],'save',lag)
  if(asked) seen.saved=await read(world,who,{operation:asked.ids.operation})
  await late(lag)
  seen.result=seen.saved
  seen.after=noteRow(world)
  seen.notes=world.parts.journal.view.rows('notes').length
}

// After draft-edit: the note moves and the Save is sent once more. It is no step of the case, whose counts are those
// of one Save.
async function secondSave(context){
  const {world,who,owner,requester,seen}=context
  seen.moved=await moveNote(world,owner)
  seen.again=requester==='agent'
    ?await call(world,who.command({action:'notes.save',input:{draft:seen.draftId},wait:WAIT}))
    :await press(world,owner,seen.cards[0])
  seen.afterAgain=noteRow(world)
}

async function noReview({world,who,owner,requester,seen}){
  const staged=await stage({world,who,owner,requester,review:false})
  Object.assign(seen,staged)
  seen.after=noteRow(world)
}

async function stale({world,who,owner,requester,seen,lag}){
  const staged=await stage({world,who,owner,requester})
  Object.assign(seen,staged)
  await late(lag)
  seen.moved=await moveNote(world,owner)
  seen.refused=await press(world,owner,staged.cards[0],'save',lag)
  seen.stillOpen=await cardsOf(owner,'save')
  seen.draft=world.parts.journal.view.draft(staged.draftId)
  seen.result=seen.refused
  seen.after=noteRow(world)
  await late(lag)
}

// The request in words. A connection's turn waits for the owner to let it start, and then for the Save.
async function inWords({world,who,owner,requester,seen,lag}){
  seen.before=noteRow(world)
  const first=await call(world,who.ask({text:fixture.requests['draft-edit-in-words'].input.text,
    review:requester!=='agent',wait:WAIT}))
  for(const card of await cardsOf(owner,'start')) await press(world,owner,card,'approve',lag)
  const [card]=await cardsOf(owner,'save')
  const staged=await read(world,who,{operation:first.ids.operation})
  seen.patchDigest=itemOf(staged,'draft').source.sha
  seen.before=noteRow(world)
  await press(world,owner,card,'save',lag)
  seen.result=await read(world,who,{operation:first.ids.operation})
  seen.after=noteRow(world)
  await late(lag)
}

// A lost acceptance: the same message goes again under its ID, before and after a restart.
async function lostTurn({world,who,owner,requester,seen,kept}){
  const lost=lossCounter(seen)
  const hello=fixture.requests['lost-turn-reply'].input
  const sent=call(world,who.ask({...hello,wait:kept?0:WAIT}))
  const first=lost(await sent)
  // The model has the call and its reply is kept: the coordinator dies before it reads it.
  const die=async()=>{
    await untilCalled(world)
    seen.openAtRestart=openCalls(world)
    await world.restart({crash:true})
  }
  if(kept && requester!=='agent') await die()
  let again=await call(world,who.resend())
  if(requester==='agent'){
    const [card]=await cardsOf(owner,'start')
    const going=owner.press({handoff:card.handoff,decision:'approve'})
    if(kept) await die()
    await call(world,going)
  }
  const operation=first.lost?again.ids.operation:first.ids.operation
  seen.result=await read(world,who,{operation})
  if(!kept) await world.restart({crash:true})
  again=await call(world,who.resend())
  seen.resent.push(again)
}

// The calls that the store holds as sent to the model and not yet as settled.
const openCalls=world=>{
  const entries=entriesOf(world)
  const settled=new Set(entries.filter(entry=>entry.type==='call.settled').map(entry=>entry.call))
  return entries.filter(entry=>entry.type==='call.intended' && !settled.has(entry.call)).length
}

async function untilCalled(world){
  for(let i=0;i<200 && !world.report().modelCalls;i++) await new Promise(resolve=>setImmediate(resolve))
}

// The acknowledgement of the Save is lost, the owner's press. It is sent again after a restart.
async function lostSave({world,who,owner,requester,seen}){
  const lost=lossCounter(seen)
  const staged=await stage({world,who,owner,requester})
  Object.assign(seen,staged)
  const asked=await askSave(world,who,requester,staged.draftId)
  lost(await press(world,owner,staged.cards[0]))
  const operation=asked?.ids.operation??staged.operation
  await read(world,who,{operation})
  await world.restart({crash:true})
  seen.resent.push(await call(world,owner.resend()))
  seen.result=await read(world,who,{operation})
  seen.after=noteRow(world)
}

// The reply to the append with the changed note row is lost, and for the agent the reply to notes_save too.
async function lostCommit({world,who,owner,requester,seen}){
  const lost=lossCounter(seen)
  const staged=await stage({world,who,owner,requester})
  Object.assign(seen,staged)
  let operation=staged.operation
  if(requester==='agent'){
    lost(await askSave(world,who,requester,staged.draftId))
    operation=(await read(world,who,{key:who.lastKey()})).ids.operation
  }
  // The journal reads the store back after a lost answer, so the press itself may still be answered.
  lost(await press(world,owner,staged.cards[0]))
  // And then the coordinator starts again.
  await world.restart({crash:true})
  if(requester==='agent') seen.resent.push(await call(world,who.resend()))
  seen.resent.push(await call(world,owner.resend()))
  seen.result=await read(world,who,{operation})
  seen.after=noteRow(world)
}

// ---- the cases

const scripted={
  'draft-edit':draftEdit,'draft-edit-stale':stale,'draft-edit-no-review':noReview,'draft-edit-in-words':inWords,
  'lost-turn-reply':lostTurn,'lost-turn-restart':context=>lostTurn({...context,kept:true}),
  'lost-save-reply':lostSave,'lost-commit-reply':lostCommit
}
const NOT_COMPARED=['draft-edit-in-words']
const owned='The model proposes and the client of a person writes.'
const today=name=>name==='draft-edit-no-review'
  ?{possible:[],notPossible:['a change without a review']}
  :name==='draft-edit-in-words'?{possible:[],notPossible:['a second wording beside the typed change']}
  :{possible:[name.startsWith('draft-edit')?'the preview, then the write of the person’s client. '+owned
    :'the same loss on the nearest channel'],notPossible:[]}

export const cases=Object.entries(scripted).map(([name,steps])=>Object.freeze({
  name,fixtureSha,steps,today:today(name),expect:{compared:!NOT_COMPARED.includes(name)}}))

// ---- one run of one case

const SURFACES={app,portal}

// A world takes no row for the store beside a store that was handed in (Contract V), so that row is armed here, once
// the world has seeded it.
// On the real clock the store notes when each append came back, which the times are taken from (times.js).
async function worldOf(given,clock,handed){
  const real=clock==='real'?realClock():null
  const options=real?{clock:real}:{}
  const store=real?noting(handed??createStore({clock:real}),real):handed
  if(!store) return createWorld({fixture:given,...options})
  const armed=given.faults.filter(row=>row.hop==='hub-store')
  const world=await createWorld({fixture:{...given,faults:given.faults.filter(row=>!armed.includes(row))},store,...options})
  for(const row of armed)
    store.fault({at:row.nth,holds:row.holds,when:row.what==='drop-reply'?'after-flush':'before'})
  return world
}

async function open(name,requester,clock,store){
  const given=forEngine(name,requester)
  const world=await worldOf(given,clock,store)
  const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock,faults:given.faults}
  const owner=(SURFACES[requester]??app)(deps)
  const who=requester!=='agent'?owner
    :agent({...deps,label:given.connections[0].label,ownerPress:owner},{codec,launcher,channel})
  return {world,given,who,owner}
}

const linesOf=world=>world.store.bytes().toString().split('\n').filter(Boolean).map(line=>JSON.parse(line))
const entriesOf=world=>linesOf(world).flatMap(append=>append.entries)

// The runs of the request: the first, and the run of the commit where the Save went into another one. In the stale
// case the commit is that of the change that moved the note, so it is the first run alone.
function runsOf(entries,name){
  const first=entries.find(entry=>entry.type==='run.opened')?.run
  const saved=name!=='draft-edit-stale' && entries.find(entry=>entry.receipt?.action==='notes.save')
  return saved && saved.run!==first?[first,saved.run]:[first]
}

// A case that ends blocked is not completed (Contract Z).
const endOf=states=>{
  const completed=states.at(-1)!=='blocked'
  return {completed,endedBy:completed?'itself':'simulator',limitMs:completed?null:limits.dispatch.wallMs,states}
}

// The states of the run that the request ended in.
function statesOf(entries,name){
  const run=runsOf(entries,name).at(-1)
  return entries.filter(entry=>entry.run===run && (entry.type==='run.opened' || entry.type==='state' && entry.of==='run'))
    .map(entry=>entry.to??'running')
}

function inputOf(world,entries){
  const {view}=world.parts.journal
  const traces=entries.filter(entry=>entry.type==='run.opened').flatMap(entry=>world.parts.context.trace(view,entry.run))
  const parts=Object.fromEntries(['guidance','owner-instructions','tool-schemas','history','references','knowledge',
    'output-schema','media','wrapper','other'].map(part=>[part,traces.reduce((sum,trace)=>sum+trace.parts[part],0)]))
  const sum=field=>traces.reduce((total,trace)=>total+trace[field],0)
  return {parts,assembledBytes:sum('assembledBytes'),transportBytes:sum('transportBytes'),
    estimatedInput:sum('estimatedInput')}
}

export async function play(made,{requester='app',route='engine',clock='scripted',store,saveAgain=false,lag=0}={}){
  const name=made.name
  if(route!=='engine') throw new RangeError('This side has the route engine alone.')
  const {world,given,who,owner}=await open(name,requester,clock,store)
  try{
    const seen={lost:0,lostAppends:0,resent:[]}
    // The store plays its own row of the schedule, and used() does not name it: the lost append is counted here.
    const {append}=world.store
    world.store.append=async appended=>{
      try{ return await append(appended) }catch(error){
        if(error.message.startsWith('fault: ')) seen.lostAppends++
        throw error
      }
    }
    const began=world.clock.now()
    await made.steps({world,who,owner,requester,seen,lag})
    const report=world.report(), entries=entriesOf(world)
    const receipts=entries.filter(entry=>entry.receipt).map(entry=>entry.receipt)
    const commit=receipts.find(receipt=>receipt.action==='notes.save')
    const restarted=name.startsWith('lost-')
    seen.unused=used(given.faults).map(row=>row.hop+' '+row.message)
    const outcome={side:'engine',case:name,requester,route,fixtureSha,scriptSha:scriptSha(name),
      executorSha:executorSha(name),...endOf(statesOf(entries,name)),receipts,
      effects:report.effects,wrongTargets:report.wrongTargets,duplicates:report.duplicates,
      modelCalls:{luma:report.modelCalls,provider:0,retry:0,background:0},reads:report.reads,probes:report.probes,
      launches:report.launches,cards:report.cards,input:inputOf(world,entries),writes:report.writes,runBytes:report.runBytes,
      ms:clock==='real' && !restarted
        ?timesOf({entries,run:runsOf(entries,name),began,script:scripts[name],stored:world.store.stored}):'not-timed',
      evidence:name.startsWith('draft-edit') || name==='lost-commit-reply'
        ?{revision:noteRow(world).revision,sha:commit?.evidence?.sha??sha(noteRow(world).body)}:null,
      not:restarted?[{what:'ms',why:'A case that restarts is timed by resume-ms.'}]:[]}
    // The second Save comes after the outcome was taken.
    if(saveAgain) await secondSave({world,who,owner,requester,seen})
    return {outcome,seen}
  }finally{await world.close()}
}

export async function side(made,options){
  return (await play(made,options)).outcome
}
