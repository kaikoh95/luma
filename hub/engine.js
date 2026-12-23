// The run owner (Contract O): the one place that calls the parts. It imports no part, only the words of the engine
// and its identities. Everything it must remember goes through the journal, so a restart reads it back.
import {asks, actorKey, contractVersion, fromConnection, limits, refusal, requesterOf, result, resultOf, whole} from './engine-contract.js'
import {canonical, keyed, operationId, sha} from './engine-identity.js'

const PARTS=['journal','access','isolation','registry','operations','limits','activity','gate','handoffs','cards','context',
  'turns','routes','machine','bridge','scheduler','control','reconcile']
const UNAVAILABLE=['machine_offline','coordinator_offline']

const refOf=r=>({kind:r.kind,id:r.id,account:r.account.id,machine:r.machine,grant:r.grant,origin:r.origin})
const connectionOf=r=>r.origin!=='none'?r.origin.connection:r.kind==='connection'?r.id:'none'
const routeOf=via=>via==='app' || via==='local'?'direct':via==='hosted' || via==='bridge'?via:via==='schedule'?'none':'relay'
const draftIdOf=operation=>'draft_'+operation.slice(3)
const isTypedRead=row=>row?.effect==='read' && row.retry!=='keyed'
// A result that nothing goes on from by itself. A blocked run with no problem is a paused one.
const isFinal=shown=>!['running','waiting'].includes(shown.state) && !(shown.state==='blocked' && !shown.problem)

const stepOpened=(index,row,target,input,required=true)=>({type:'step.opened',index,action:row.id,title:row.title,required,
  machine:input.machine??null,provider:input.provider??null,inputRevision:target.revision??null})

// The bound that is handed to the gate, filled as if no press were needed (Contract N).
function askFor(row,input){
  if(!row) return asks.command
  if(isTypedRead(row)) return null
  if(row.id==='luma.ask') return input.local_only?{...asks.words,localMs:limits.localOnly.askMs}:asks.words
  if(row.id==='tasks.run') return asks.dispatch
  if(row.effect==='draft') return {...asks.draft,draftBytes:Buffer.byteLength(canonical(input))}
  if(row.id==='web.read') return asks.address
  return asks.command
}

const callOf=fields=>({point:'admit',channel:null,requester:null,entry:'start',action:null,input:null,key:null,fresh:null,
  separateFrom:null,chat:null,base:null,deadline:null,minted:false,review:false,run:null,origin:null,operation:null,
  handoff:null,admission:null,ask:null,...fields})

export function createEngine({ports,parts}){
  const missing=PARTS.filter(name=>!parts?.[name])
  if(missing.length) throw new Error('The engine is missing parts: '+missing.join(', '))
  const {journal,access,isolation,registry,operations,gate,activity,handoffs,products}={...parts,products:ports.products}
  const {clock,newId}=ports
  const view=journal.view
  const inFlight=new Map()
  // The one sleep until the next card runs out.
  let timer=null, timerAt=null, closed=false
  // What the engine writes about runs that no one asked for now stands under Luma's own name.
  const luma={kind:'coordinator',id:ports.machineId,account:{id:'none'},workspace:'none',machine:ports.machineId,grant:'none',origin:'none'}

  // ------------------------------------------------------------------ one append
  // The entries of a part carry their type and body. The head is filled here (Contract J, WHO FILLS AN ENTRY),
  // and the states that this append moves are followed, so that the run's state comes out of whole(steps).
  function writer(at,by){
    const entries=[], changes=[], runs=new Map(), stepsBy=new Map(), owners=new Map()
    const runOf=id=>{
      if(!runs.has(id)){
        const stored=at.run(id)
        runs.set(id,stored && {state:stored.state,asked:stored.asked,requester:stored.requester,workspace:stored.workspace,account:stored.account})
      }
      return runs.get(id)
    }
    const stepsOf=id=>{
      if(!stepsBy.has(id)) stepsBy.set(id,at.steps(id))
      return stepsBy.get(id)
    }
    function add(list,where={}){
      for(const given of list){
        const operation=given.operation??where.operation??null
        const run=given.run??where.run??null
        const step=given.step??where.step??null
        const owner=(operation && (owners.get(operation)??at.operation(operation))) || (run && runOf(run))
        const entry={...given,epoch:ports.authority.epoch(),workspace:owner?owner.workspace:by.workspace,
          account:owner?owner.account:by.account.id,requester:owner?owner.requester:refOf(by),run,step,operation}
        entries.push(entry)
        follow(entry)
      }
    }
    function follow(entry){
      const {type,run,operation}=entry
      if(type==='run.opened'){
        runs.set(run,{state:'running',asked:entry.asked,requester:entry.requester,workspace:entry.workspace,account:entry.account})
        stepsBy.set(run,[])
      }
      else if(type==='operation.reserved'){
        owners.set(operation,{requester:entry.requester,workspace:entry.workspace,account:entry.account})
        const step=run && stepsOf(run).find(s=>s.index===entry.step)
        if(step) step.operation=operation
      }
      else if(type==='step.opened')
        stepsOf(run).push({index:entry.index,action:entry.action,required:entry.required,operation,state:'running',receipt:null})
      else if(type==='effect.settled' || type==='launch.settled' || type==='read'){
        const step=run && stepsOf(run).find(s=>s.index===entry.step)
        if(step) step.receipt=entry.receipt
      }
    }
    // One step to another state. A step that already stands there gets no entry.
    function move(run,index,to,reason=null){
      const step=stepsOf(run).find(s=>s.index===index)
      if(!step || step.state===to) return
      add([{type:'state',of:index,from:step.state,to,reason}],{run,step:index,operation:step.operation})
      step.state=to
    }
    function moveRun(run,to,reason=null){
      const stored=runOf(run)
      if(stored.state===to) return
      add([{type:'state',of:'run',from:stored.state,to,reason}],{run})
      stored.state=to
    }
    // The run's state follows its steps. An asked step that is not opened yet keeps the run from ending.
    function roll(run,reason=null){
      const steps=stepsOf(run)
      let to=whole(steps)
      if((to==='done' || to==='reported') && runOf(run).asked.some(index=>!steps.some(s=>s.index===index))) to='running'
      moveRun(run,to,to==='done' || to==='running' || to==='waiting'?null:reason)
      return to
    }
    return {entries,changes,add,move,moveRun,roll,stepsOf,runOf,ended:[]}
  }

  // One transaction. What fn returns is the answer, and what it put into the writer is appended.
  async function append(by,fn,{flush=true,lane='usual'}={}){
    let ended=[]
    let raised=false
    const value=await journal.transact(at=>{
      const w=writer(at,by)
      const answer=fn(at,w)
      holds(at,w)
      ended=w.ended
      raised=w.entries.some(entry=>entry.type==='handoff.raised')
      return {entries:w.entries,changes:w.changes,value:answer}
    },{flush,lane})
    // The bridge of a run closes after its last append.
    for(const run of ended) parts.bridge.close({run},'ended')
    if(raised) arm()
    return value
  }
  const laneOf=(by,channel)=>!fromConnection(by) && (channel?.via==='app' || channel?.via==='portal')?'owner':'usual'
  const requesterFor=operation=>requesterOf({requester:operation.requester,workspace:operation.workspace},operation.admission)
  const inputOf=operation=>JSON.parse(view.text(operation.input).text)

  // ------------------------------------------------------------------ the end of a step and of a run
  function addressOf(address){
    if(typeof address!=='string') return null
    let host=''
    try{ host=new URL(address).hostname }catch{}
    return {domain:host.split('.').slice(-2).join('.'),digest:keyed(ports.secret,'address',address),length:address.length}
  }
  function activityRow(at,operation,state,receipt,address=operation.input?inputOf(operation).address:undefined){
    return {connection:connectionOf(operation.requester),action:operation.action,target:operation.target.id,state,
      receipt:receipt??'none',route:routeOf(operation.admission?.via),count:1,address:addressOf(address)}
  }
  // Reservations that were settled at their bound, when an unknown run gets its figure after all.
  const settledBefore=(run,operation)=>journal.after(run,0).filter(e=>e.type==='limit.reserved' && e.operation===operation)
    .map(({reservation,actor,parent,runs,dispatches,calls,wallMs,outputBytes,money,raises,asks:asked,drafts,draftBytes,addresses,fetches,webBytes,localMs})=>
      ({reservation,actor,parent,runs,dispatches,calls,wallMs,outputBytes,money,raises,asks:asked,drafts,draftBytes,addresses,fetches,webBytes,localMs}))
  // What was used of each open reservation of the run (Contract L). One that holds only a place used nothing.
  function settle(at,w,run,operationIds,lost=false){
    for(const operation of operationIds){
      const intents=at.intents(operation)
      const open=at.reservations(operation)
      for(const held of open.length || at.run(run)?.state!=='unknown'?open:settledBefore(run,operation)){
        const {reservation,actor,parent,run:_run,at:since,...bound}=held
        const placeOnly=Object.entries(bound).every(([name,value])=>name==='runs'?value===1:!value)
        const count=type=>intents.filter(intent=>intent.type===type).length
        const wallMs=intents.length?clock.now()-intents[0].at:0
        const used=lost?null:{runs:0,dispatches:placeOnly?0:count('launch.intended'),calls:placeOnly?0:count('call.intended'),
          wallMs:placeOnly?0:wallMs,outputBytes:0,money:null,raises:bound.raises,asks:bound.asks,drafts:bound.drafts,
          draftBytes:bound.draftBytes,addresses:bound.addresses,fetches:0,webBytes:0,localMs:bound.localMs && !placeOnly?wallMs:0}
        w.add(parts.limits.settle(at,reservation,used).entries,{run,operation})
      }
    }
  }
  // After a step moved: the run's state follows, and a run that is over gives back what it still holds.
  function close(at,w,runId,{reason=null,lost=false}={}){
    const state=w.roll(runId,reason)
    if(state==='running' || state==='waiting') return
    const open=at.run(runId)?.operations??[]
    const added=w.entries.filter(entry=>entry.type==='operation.reserved' && entry.run===runId).map(entry=>entry.operation)
    settle(at,w,runId,[...new Set([...open,...added])],lost)
    w.ended.push(runId)
  }
  // A step that ends without its effect: refused, stopped or unreachable.
  function end(at,w,operation,state,reason){
    const stored=at.operation(operation)
    w.move(stored.run,stored.step,state,reason)
    w.add(activity.effect(activityRow(at,stored,state)).entries,{run:stored.run,step:stored.step,operation})
    if(stored.origin!=='step' && stored.origin!=='bridge') close(at,w,stored.run,{reason})
  }
  function raise(at,w,where,card){
    const made=handoffs.raise(at,{...where,...card})
    w.add(made.entries,where)
    w.changes.push(...made.changes)
  }
  // A commit that is refused leaves the draft its card: the same one, or the first one the gate gives.
  function cardBack(at,w,operation,given){
    const stored=at.operation(operation)
    if(stored.action!=='notes.save') return
    const draft=at.draft(inputOf(stored).draft)
    if(!draft || draft.closed) return
    const old=at.answered(draft.operation,['save'])
    if(!old){
      if(given) raise(at,w,{run:draft.run??stored.run,step:0,operation:draft.operation},given)
      return
    }
    raise(at,w,{run:old.run,step:old.step,operation:old.operation},{class:'save',reason:null,target:old.target,
      card:JSON.parse(at.text(old.card).text),digest:old.digest,pinned:old.pinned,decline:old.decline,prompt:null,
      expires:old.expires,control:'save-discard',private:false,answerers:'owner',candidates:[]})
  }
  function refuse(at,w,operation,code,card){
    end(at,w,operation,UNAVAILABLE.includes(code)?'unavailable':'blocked',code)
    cardBack(at,w,operation,card)
  }

  // Every waiting step of a run goes back to running, and the run with them.
  function resume(w,run,from='waiting'){
    for(const step of w.stepsOf(run)) if(step.state===from) w.move(run,step.index,'running')
    w.moveRun(run,'running')
  }
  // A run that ends without its effect: the steps that wait and the run go to one state, and it gives back what it holds.
  function endWaiting(at,w,run,state,reason){
    for(const step of w.stepsOf(run)) if(step.state==='waiting' || step.state==='blocked') w.move(run,step.index,state,reason)
    w.moveRun(run,state,reason)
    settle(at,w,run,at.run(run).operations)
    w.ended.push(run)
  }
  const codeOfHold=record=>record.base==='ended'?'ended':record.holds.some(h=>h.kind==='restore')?'restored':
    record.holds.some(h=>h.by==='sign-out')?'signed_out':'paused'
  // A HOLD ON A CONNECTION: the append that ends, pauses or suspends one also closes its cards.
  function holds(at,w){
    const answered=new Set(w.entries.filter(e=>e.type==='handoff.answered').map(e=>e.handoff))
    for(const entry of w.entries.filter(e=>e.type==='connection')){
      const record=entry.record
      if(record.base!=='ended' && !record.holds.length) continue
      const closing=handoffs.closeOf(at,record.id)
      const entries=closing.entries.filter(e=>!answered.has(e.handoff))
      const prompts=new Set(entries.filter(e=>at.handoff(e.handoff)?.class==='provider-prompt').map(e=>e.run))
      w.add(entries)
      for(const run of closing.runs){
        if(prompts.has(run)) resume(w,run)
        else if(w.runOf(run).state==='waiting') endWaiting(at,w,run,'blocked',codeOfHold(record))
      }
    }
  }

  // ------------------------------------------------------------------ cards that run out
  function arm(){
    const due=view.waiting({}).filter(h=>h.class!=='provider-prompt').map(h=>h.expires)
    const next=due.length?Math.min(...due):null
    if(closed || next===timerAt) return
    timer?.abort()
    timerAt=next
    if(next===null) return
    const mine=timer=new AbortController()
    clock.sleep(Math.max(0,next-clock.now()),mine.signal).then(()=>{
      if(mine.signal.aborted) return
      timerAt=null
      return expire()
    }).catch(()=>{})
  }
  async function expire(){
    await append(luma,(at,w)=>{
      const {entries,runs}=handoffs.expire(at)
      w.add(entries)
      for(const entry of entries){
        const gone=at.handoff(entry.handoff)
        if(gone?.class!=='save') continue
        closeDraft(w,gone,'expired')
      }
      for(const run of runs) if(w.runOf(run).state==='waiting') endWaiting(at,w,run,'blocked','expired')
    })
    arm()
  }
  function closeDraft(w,handoff,how){
    const draft=draftIdOf(handoff.operation)
    w.add([{type:'draft.closed',draft,how}],{run:handoff.run,step:handoff.step,operation:handoff.operation})
    w.changes.push({table:'drafts',id:draft,value:null})
  }

  // ------------------------------------------------------------------ results
  // Line 7: the gate at 'send', the result, and delivered once the one who asked has a final one.
  function send(at,w,operation,by,{repeatedAt=null,point='send',channel=null}={}){
    const stored=at.operation(operation)
    const checked=gate.check(at,callOf({point,channel,requester:by,operation,run:stored.run}))
    w.add(checked.entries)
    if(!checked.ok) return refusal(checked.code,{ids:{operation}})
    let shown=resultOf(at,operation)
    if(repeatedAt!==null) shown=result({...shown,repeated:{at:repeatedAt}})
    if(isFinal(shown) && actorKey(by)===actorKey(stored.requester))
      w.add(operations.delivered(at,operation).entries,{run:stored.run,operation})
    return shown
  }
  const reply=(operation,by,options)=>append(by,(at,w)=>send(at,w,operation,by,options),{flush:false})

  // ------------------------------------------------------------------ one change: its effect, then its read-back
  function approverOf(at,operation){
    const draft=operation.action==='notes.save'?at.draft(inputOf(operation).draft):null
    const answered=at.answered(draft?draft.operation:operation.operation,['start','approval','save'])
    return answered && {kind:answered.by.kind,id:answered.by.id,surface:answered.surface,proofClass:answered.proofClass,
      card:answered.id,digest:answered.digest,at:answered.answeredAt}
  }
  // Line 5 for the coordinator: gate at 'effect', and effect.intended with the changed row in one append.
  function intend(at,w,operation){
    const stored=at.operation(operation), {run,step}=stored
    const row=registry.action(stored.action), by=requesterFor(stored)
    const running=at.run(run)
    if(running.stop){ end(at,w,operation,'stopped',null); return false }
    if(running.paused){ w.move(run,step,'blocked'); w.moveRun(run,'blocked'); return false }
    const checked=gate.check(at,callOf({point:'effect',requester:by,operation,run}))
    w.add(checked.entries,{run,step,operation})
    if(!checked.ok){ refuse(at,w,operation,checked.code,checked.raise); return false }
    const input=inputOf(stored), approver=checked.needsApprover?approverOf(at,stored):null
    const saved=stored.action==='notes.save'?input.draft:null
    const item=saved?products.item(at,{kind:'draft',id:saved})
      :stored.target.id==='new' || stored.target.kind==='none'?null:products.item(at,{kind:stored.target.kind,id:stored.target.id})
    const deadline=Math.min(clock.now()+row.timeoutMs,stored.deadline??Infinity)
    const receiptId=newId('rcpt_')
    const command={v:contractVersion,operation,run,step,action:row.id,version:row.version,target:stored.target,
      digest:stored.digest,input,requester:stored.requester,actor:stored.requester,workspace:stored.workspace,base:stored.base,
      policy:stored.admission,epoch:ports.authority.epoch(),deadline,receiptId,attempt:1,needsApprover:!!approver,approver}
    const made=products.change(at,{command,item,author:saved?item.author:{...by.author,label:'none'}})
    if(!made.ok){ refuse(at,w,operation,made.code); return false }
    const staged=row.effect==='draft'
    w.add([{type:'effect.intended',receiptId,digest:stored.digest,target:stored.target,
      draft:staged?draftIdOf(operation):saved,executor:{kind:'coordinator',machine:ports.machineId},deadline,approver}],{run,step,operation})
    w.changes.push(...checked.changes,...made.changes)
    if(staged){
      const written=made.changes.find(c=>c.table==='drafts' && c.value).value
      w.add([{type:'draft.staged',draft:written.id,target:stored.target,base:written.body.base,patch:stored.input,
        patchDigest:written.body.patchDigest,author:{...by.author,label:'none'},expires:written.body.expires}],{run,step,operation})
      // The draft is staged, then its card is raised, and the card lasts as long as the draft.
      if(checked.raise) raise(at,w,{run,step,operation},{...checked.raise,expires:written.body.expires})
    }
    if(saved) w.add([{type:'draft.closed',draft:saved,how:'saved'}],{run,step,operation})
    return true
  }
  // What the read-back shows, as the receipt of the effect. null: nothing carries this operation.
  function receiptOf(at,operation){
    const stored=at.operation(operation)
    const read=products.readBack(at,{operation,target:stored.target})
    if(!read) return null
    const intent=at.intents(operation).findLast(i=>i.type==='effect.intended').body
    const found=products.find(at,operation)
    const staged=registry.action(stored.action).effect==='draft'
    const patch=staged?at.draft(draftIdOf(operation)).patchDigest:null
    return {v:contractVersion,id:intent.receiptId,operation,action:stored.action,version:stored.version,target:stored.target,
      digest:stored.digest,run:stored.run,step:stored.step,epoch:ports.authority.epoch(),executor:intent.executor,attempt:1,
      outcome:'done',proof:'read_back',revision:staged?null:read.revision,
      evidence:staged?{kind:'digest',ref:stored.target.id,sha:patch}:{kind:'revision',ref:found?.target.id??stored.target.id,sha:read.sha},
      approver:intent.approver,requester:stored.requester,at:clock.now()}
  }
  // The last append of an effect: the step is done, and for a draft what follows it stands in the same append.
  // Answers the operation of the commit that goes on at once, or null.
  function conclude(at,w,operation){
    const stored=at.operation(operation), {run,step}=stored
    const row=registry.action(stored.action), by=requesterFor(stored)
    w.move(run,step,'done')
    w.add(activity.effect(activityRow(at,stored,'done',w.stepsOf(run).find(s=>s.index===step).receipt?.id)).entries,{run,step,operation})
    let next=null
    if(row.effect==='draft' && !fromConnection(by) && stored.origin!=='step' && stored.origin!=='bridge'){
      if(!stored.admission.review) next=commitAfter(at,w,stored,by)
      else{
        w.add([stepOpened(1,registry.action('notes.save'),stored.target,{})],{run,step:1,operation})
        w.move(run,1,'waiting')
      }
    }
    if(stored.origin!=='step' && stored.origin!=='bridge') close(at,w,run)
    return next
  }
  // The owner's own covered draft goes on to the commit in the same run, as step 1.
  function commitAfter(at,w,stored,by){
    const {run}=stored
    const draft=at.draft(draftIdOf(stored.operation))
    const save=registry.action('notes.save')
    const origin=['commit',draft.draft,draft.patchDigest]
    const checked=gate.check(at,callOf({requester:by,action:save.id,input:{draft:draft.draft},fresh:newId('op_'),run,origin,
      ask:{...asks.command,runs:0}}))
    const opened=stepOpened(1,save,checked.target??stored.target,{})
    w.add([opened],{run,step:1,operation:checked.operation??stored.operation})
    if(!checked.ok){
      w.add(checked.entries,{run})
      w.move(run,1,UNAVAILABLE.includes(checked.code)?'unavailable':'blocked',checked.code)
      if(checked.raise) raise(at,w,{run,step:0,operation:stored.operation},checked.raise)
      return null
    }
    w.add(checked.entries,{run,step:1,operation:checked.operation})
    w.changes.push(...checked.changes)
    return checked.operation
  }

  async function change(operation){
    const stored=view.operation(operation), by=requesterFor(stored)
    let going
    try{
      going=await append(by,(at,w)=>intend(at,w,operation))
    }catch(error){
      if(error.message!=='not_stored') throw error
      // The effect stands in the same append as its intent, so a row that is found is settled and none ran without it.
      going=!!products.find(view,operation)
      if(!going) await append(by,(at,w)=>refuse(at,w,operation,'busy'))
    }
    if(!going) return
    const last=()=>append(by,(at,w)=>{
      const receipt=receiptOf(at,operation)
      if(!receipt) throw new Error('not_stored')
      w.add([{type:'effect.settled',receipt}],{run:stored.run,step:stored.step,operation})
      return conclude(at,w,operation)
    })
    let next
    try{
      next=await last()
    }catch(error){
      if(error.message!=='not_stored') throw error
      // A draft's last append is in hand and is written once more. A commit's reply is lost: read it back.
      if(registry.action(stored.action).effect==='draft') next=await last()
      else{
        await append(by,(at,w)=>{ w.move(stored.run,stored.step,'unknown','unknown_outcome'); w.roll(stored.run,'unknown_outcome') })
        next=await settleOpen(operation)
      }
    }
    if(next) await change(next)
  }

  // ------------------------------------------------------------------ an operation that may have run
  // Gather and settle once. unknown stays where nothing is found, and it holds no place.
  async function settleOpen(operation){
    const stored=view.operation(operation), {run,step}=stored
    const found=await parts.reconcile.gather(view,operation)
    return append(requesterFor(stored),(at,w)=>{
      const answer=parts.reconcile.settle(at,found)
      if(answer.state==='unknown'){
        if(w.runOf(run).state==='unknown' && !at.reservations(operation).length) return null
        w.move(run,step,'unknown','unknown_outcome')
        w.roll(run,'unknown_outcome')
        settle(at,w,run,at.run(run).operations,true)
        return null
      }
      w.add(answer.entries,{run,step,operation})
      w.changes.push(...answer.changes)
      return conclude(at,w,operation)
    })
  }

  // The step of a run that nothing has begun yet goes on. One that has an intent is left to the reconciler.
  function goOn(run){
    const next=view.steps(run).find(step=>step.state==='running')
    if(next && !view.intents(next.operation).length) drive(next.operation)
  }
  async function recover(){
    await expire()
    const plan=await append(luma,(at,w)=>{
      const answer=parts.control.recover(at)
      w.add(answer.entries)
      return answer
    })
    for(const operation of plan.reconcile){
      const next=await settleOpen(operation)
      if(next) drive(next)
    }
    for(const run of plan.resume) goOn(run)
  }

  // ------------------------------------------------------------------ what goes on by itself
  // A read that waited for a choice keeps what it showed. No model is called.
  async function chosen(operation){
    const stored=view.operation(operation), {run,step}=stored
    const by=requesterFor(stored), row=registry.action(stored.action)
    await append(by,(at,w)=>{
      const running=at.run(run)
      if(running.stop) return end(at,w,operation,'stopped',null)
      const checked=gate.check(at,callOf({point:'effect',requester:by,operation,run}))
      w.add(checked.entries,{run,step,operation})
      if(!checked.ok) return refuse(at,w,operation,checked.code)
      const choice=at.answered(operation,['ambiguity','question'])?.choice??null
      const read=products.read(at,{action:row.id,input:inputOf(stored),target:stored.target,requester:by,choice,
        allowed:item=>isolation.mayRead(at,by,item,[])===true})
      if(!read.ok) return refuse(at,w,operation,read.code)
      const source=read.data[0]?.source
      const textId=newId('text_'), body=canonical(read.data), bytes=Buffer.from(body)
      const receipt={v:contractVersion,id:newId('rcpt_'),operation,action:row.id,version:row.version,target:stored.target,
        digest:stored.digest,run,step,epoch:ports.authority.epoch(),executor:{kind:'coordinator',machine:ports.machineId},
        attempt:1,outcome:'done',proof:'read_back',revision:source && source.id===stored.target.id?source.revision:null,
        evidence:read.evidence,approver:null,requester:stored.requester,at:clock.now()}
      w.changes.push({table:'texts',id:textId,value:{id:textId,author:by.author,text:body,bytes:bytes.length,sha:sha(bytes)}})
      w.add([{type:'read',receipt,data:textId}],{run,step,operation})
      w.move(run,step,'done')
      w.add(activity.read(activityRow(at,stored,'done',receipt.id)).entries,{run,step,operation})
      close(at,w,run)
    })
  }

  function drive(operation){
    if(inFlight.has(operation)) return inFlight.get(operation)
    const row=registry.action(view.operation(operation).action)
    const going=(row.effect==='read'?chosen(operation):change(operation)).finally(()=>inFlight.delete(operation))
    going.catch(()=>{})
    inFlight.set(operation,going)
    return going
  }

  // ------------------------------------------------------------------ a typed read
  function readNow(at,w,checked,row,input,by){
    const operation=checked.operation
    const read=products.read(at,{action:row.id,input,target:checked.target,requester:by,choice:null,
      allowed:item=>isolation.mayRead(at,by,item,[])===true})
    if(!read.ok) return refusal(read.code)
    const source=read.data[0]?.source
    const receipt={v:contractVersion,id:newId('rcpt_'),operation,action:row.id,version:row.version,target:checked.target,
      digest:checked.digest,run:null,step:null,epoch:ports.authority.epoch(),executor:{kind:'coordinator',machine:ports.machineId},
      attempt:1,outcome:'done',proof:'read_back',revision:source && source.id===checked.target.id?source.revision:null,
      evidence:read.evidence,approver:null,requester:refOf(by),at:clock.now()}
    const sent=gate.check(at,callOf({point:'send',requester:by,action:row.id,input,admission:checked.admission}))
    w.add([{type:'read',receipt,data:null}])
    w.add(activity.read(activityRow(at,{requester:refOf(by),action:row.id,target:checked.target,admission:checked.admission},'done',receipt.id)).entries)
    w.add(sent.entries)
    if(!sent.ok) return refusal(sent.code)
    return result({state:'done',proof:'read_back',ids:{operation:null,run:null,chat:null,receipt:receipt.id,cursor:read.cursor,omitted:read.omitted},
      steps:[{index:0,action:row.id,title:row.title,state:'done',proof:'read_back',receipt:receipt.id,problem:null,required:false}],
      waiting:null,problem:null,next:null,repeated:null,error:false,data:read.data})
  }

  // ------------------------------------------------------------------ admission
  function refusalOf(checked){
    const data=checked.candidates?.length?checked.candidates
      :checked.at?[{kind:'field',author:{kind:'luma',id:'none',label:'none'},at:clock.now(),value:checked.at,source:null,
        restrictedTo:'none',partial:false,omitted:0,sources:[]}]:[]
    return refusal(checked.code,{ids:{operation:checked.operation},data})
  }

  async function start({channel=null,requester:by,input:request,signal}){
    const {action,input={},key=null,separateFrom=null,wait,base=null,deadline=null,minted=false,review=false}=request
    const row=registry.action(action)
    const made=await append(by,(at,w)=>{
      const run=newId('run_'), fresh=newId('op_')
      const checked=gate.check(at,callOf({channel,requester:by,action,input,key,fresh,separateFrom,chat:input.chat??null,base,
        deadline,minted,review,run,ask:askFor(row,input)}))
      if(!checked.ok){ w.add(checked.entries); return {answer:refusalOf(checked)} }
      if(checked.repeat){ w.add(checked.entries); return {repeat:checked.repeat,at:checked.at} }
      if(isTypedRead(row) && checked.needs!=='choice') return {answer:(w.add(checked.entries),readNow(at,w,checked,row,input,by))}
      const operation=checked.operation
      w.add([{type:'run.opened',chat:input.chat??newId('chat_'),turn:null,kind:'command',parent:null,contract:contractVersion,
        registry:registry.revision,asked:[0],deadline,automation:null,draftedBy:null}],{run,operation})
      w.add(checked.entries,{run,step:0,operation})
      w.changes.push(...checked.changes)
      w.add([stepOpened(0,row,checked.target,input)],{run,step:0,operation})
      // A press or a choice holds the run. A connection's notes_save waits on the card its draft already has.
      const saves=fromConnection(by) && checked.entries.some(e=>e.type==='operation.reserved' && e.commit)
      if(checked.needs!=='none' || saves){
        if(checked.raise) raise(at,w,{run,step:0,operation},checked.raise)
        w.move(run,0,'waiting')
        w.moveRun(run,'waiting')
        return {operation,waits:true}
      }
      return {operation}
    },{lane:laneOf(by,channel)})
    if(made.answer) return made.answer
    if(made.repeat) return held(made.repeat,by,wait,signal,{repeatedAt:made.at})
    if(!made.waits) drive(made.operation)
    return held(made.operation,by,wait,signal)
  }

  // ------------------------------------------------------------------ the press
  const holdingStep=(at,w,operation)=>{
    const saver=at.operation(operation)
    return w.stepsOf(saver.run).find(s=>s.index===saver.step)
  }
  // Where the commit of a Save stands: with the notes_save that waits on the card while its connection is active,
  // else in step 1 of the owner's own run, else in a run of the owner who pressed.
  function commitPlace(at,w,handoff,draft){
    const saver=at.saves(draft.draft).find(op=>['waiting','blocked'].includes(holdingStep(at,w,op.operation).state))
    if(saver){
      const connection=connectionOf(saver.requester)
      const standing=access.stateOf(at,connection)
      if(standing.state==='active') return {run:saver.run,step:saver.step}
      if(w.runOf(saver.run).state==='waiting') endWaiting(at,w,saver.run,'blocked',standing.code)
    }
    if(!fromConnection(at.operation(handoff.operation).requester)) return {run:handoff.run,step:1}
    const run=newId('run_'), origin=at.run(handoff.run)
    return {run,step:0,opened:{chat:origin.chat,turn:null,kind:'command',parent:handoff.run,contract:contractVersion,
      registry:registry.revision,asked:[0],deadline:null,automation:null,draftedBy:null}}
  }

  function save(at,w,handoff,checked){
    const draft=at.draft(draftIdOf(handoff.operation))
    const commit=checked.operation
    const reserved=checked.entries.find(e=>e.type==='operation.reserved')
    const place=commitPlace(at,w,handoff,draft)
    if(place.opened){
      w.add([{type:'run.opened',...place.opened}],{run:place.run,operation:commit})
      w.add([stepOpened(0,registry.action('notes.save'),reserved.target,{})],{run:place.run,step:0,operation:commit})
    }
    w.add(checked.entries.map(entry=>entry.type==='operation.reserved' || entry.type==='limit.reserved'
      ?{...entry,run:place.run,step:place.step,operation:commit}:entry),{run:place.run,step:place.step,operation:commit})
    w.changes.push(...checked.changes)
    for(const step of w.stepsOf(place.run)) if(step.index===place.step && step.state!=='running') w.move(place.run,step.index,'running')
    w.moveRun(place.run,'running')
    return commit
  }

  function discard(at,w,handoff){
    decline(at,w,handoff)
    const draft=draftIdOf(handoff.operation)
    const waiting=[...at.saves(draft).map(op=>op.run),handoff.run]
    closeDraft(w,handoff,'discarded')
    for(const run of new Set(waiting)) if(['waiting','blocked'].includes(w.runOf(run).state)) endWaiting(at,w,run,'denied','declined')
  }
  function decline(at,w,handoff){
    const {entries,pause}=operations.declined(at,handoff.id)
    w.add(entries,{run:handoff.run,step:handoff.step,operation:handoff.operation})
    if(!pause) return
    const change=access.change(at,{op:'pause',id:pause,record:null,by:'declines',reason:'declined',confirmed:null})
    if(change.ok) w.add(change.entries)
  }

  // Line 3: the gate at 'press', the answer, and the states, in one append.
  function press(at,w,{channel,by,input}){
    const {handoff:id,digest,decision,choice=null,text=null,shown=[]}=input
    const handoff=at.handoff(id)
    const checked=gate.check(at,callOf({point:'press',channel,requester:by,entry:'answer',handoff:id,
      input:{handoff:id,digest,decision,choice,text,shown},operation:handoff?.operation??null}))
    if(!checked.ok){ w.add(checked.entries); return {answer:refusalOf(checked)} }
    if(checked.repeat) return {repeat:checked.repeat,at:checked.at}
    const where={run:handoff.run,step:handoff.step,operation:handoff.operation}
    const no=decision==='decline' || decision==='discard'
    const prompt=handoff.class==='provider-prompt'
    const person=handoff.control==='answer' && !prompt
    if(!no && !prompt && !person && handoff.class!=='save'){
      const route=list=>canonical((list??[]).filter(p=>p.kind==='route'))
      if(handoffs.stale(at,handoff) || (checked.raise && route(checked.raise.pinned)!==route(handoff.pinned))){
        const {card,digest:next,pinned,candidates,decline:remembered,expires}=checked.raise
        const made=handoffs.replace(at,id,{card,digest:next,pinned,candidates,decline:remembered,expires})
        w.add(made.entries,where)
        w.changes.push(...made.changes)
        return {answer:refusal('card_changed',{ids:{operation:handoff.operation}})}
      }
    }
    const answered=handoffs.answer(at,{handoff:id,digest,decision,choice,text,shown,requester:by,channel})
    if(!answered.ok) return {answer:refusal(answered.code,{ids:{operation:handoff.operation}})}
    w.add(answered.entries,where)
    w.changes.push(...answered.changes)
    if(handoff.class==='save'){
      if(no){ discard(at,w,handoff); return {shows:handoff.operation} }
      const commit=save(at,w,handoff,checked)
      return {goes:commit,shows:commit}
    }
    if(no && !prompt){
      endWaiting(at,w,handoff.run,'denied','declined')
      decline(at,w,handoff)
      return {shows:handoff.operation}
    }
    w.add(checked.entries,where)
    w.changes.push(...checked.changes)
    resume(w,handoff.run)
    return {goes:prompt?null:handoff.operation,shows:handoff.operation}
  }

  async function answer({channel=null,requester:by,input,signal}){
    const made=await append(by,(at,w)=>press(at,w,{channel,by,input}),{lane:laneOf(by,channel)})
    if(made.answer) return made.answer
    if(made.repeat) return reply(made.repeat,by,{repeatedAt:made.at,point:'held',channel})
    if(made.goes) drive(made.goes)
    return held(made.shows,by,undefined,signal,{point:'held',channel})
  }

  // ------------------------------------------------------------------ the other entries
  // Each is one flushed transaction: the gate, then what the entry does, then the states it asks for.
  async function other(entry,{channel=null,requester:by,input},act,lane=laneOf(by,channel)){
    const {operation}=input
    const made=await append(by,(at,w)=>{
      const stored=at.operation(operation)
      const checked=gate.check(at,callOf({channel,requester:by,entry,operation:stored?operation:null}))
      w.add(checked.entries)
      if(!checked.ok) return {answer:refusalOf(checked)}
      if(!stored) return {answer:refusal('not_found')}
      return act(at,w,stored,checked)??{}
    },{lane})
    if(made.answer) return made.answer
    // Not named then: a transaction answers through a promise.
    if(made.after) await made.after()
    return reply(operation,by,{point:'held',channel})
  }
  const controlled=(entry,name,args,apply)=>other(entry,args,(at,w,stored,checked)=>{
    const {requester:by,input}=args
    const answer=parts.control[name](at,{operation:stored.operation,requester:by,text:input.text??null,
      own:name==='steer'?checked.operation:null})
    if(!answer.ok) return {answer:refusal(answer.code,{ids:{operation:stored.operation}})}
    w.add(answer.entries,{run:stored.run,step:stored.step,operation:stored.operation})
    w.changes.push(...answer.changes)
    return apply?.(at,w,stored,answer)
  })

  const steer=args=>controlled('steer','steer',args)
  const pause=args=>controlled('pause','pause',args)
  const carryOn=args=>controlled('continue','continue',args,(at,w,stored,answer)=>{
    if(at.run(stored.run).state!=='blocked' || at.run(stored.run).reason) return {}
    resume(w,stored.run,'blocked')
    return {after:answer.start?()=>goOn(answer.start):null}
  })
  // A run that waits and is taken back: its card is closed, nothing starts, and a draft of its own goes with it.
  function takeBack(at,w,stored){
    for(const handoff of at.waiting({run:stored.run})) if(handoff.class==='save' && !fromConnection(stored.requester)) closeDraft(w,handoff,'discarded')
    endWaiting(at,w,stored.run,'stopped',null)
  }
  const withdraw=args=>controlled('withdraw','withdraw',args,(at,w,stored,answer)=>{
    if(answer.state==='stopped') takeBack(at,w,stored)
  })
  const stop=args=>other('stop',args,(at,w,stored)=>{
    const {run}=stored, running=at.run(run)
    const mine={run,step:stored.step,operation:stored.operation}
    for(const id of [run,...running.children])
      if(id===run || ['running','waiting'].includes(at.run(id).state)) w.add([{type:'stop.asked',by:refOf(args.requester)}],{run:id})
    const cards=at.waiting({run})
    const prompt=cards.find(h=>h.class==='provider-prompt')
    if(running.state==='waiting' && prompt){
      w.add([{type:'handoff.closed',handoff:prompt.id,how:'stopped'}],mine)
      resume(w,run)
    }
    else if(running.state==='waiting'){
      for(const handoff of cards) w.add([{type:'handoff.closed',handoff:handoff.id,how:'stopped'}],{...mine,step:handoff.step})
      takeBack(at,w,stored)
    }
    else if(running.state==='blocked' && !running.reason) endWaiting(at,w,run,'stopped',null)
    else if(running.state==='running' && running.launches.length) return {after:()=>parts.machine.stop(handle(stored.operation),stored.operation)}
    return {}
  },'owner')
  const reconcile=args=>other('reconcile',args,(at,w,stored)=>({after:async()=>{
    if(['running','unknown'].includes(at.run(stored.run).state)){
      const next=await settleOpen(stored.operation)
      if(next) drive(next)
    }
  }}))


  // Answers when the run is final or waits, or when wait has passed on the clock port.
  async function held(operation,by,wait=limits.waitMs.usual/1000,signal,options){
    const run=view.operation(operation).run
    // unknown passes while the work on it is still going: the read-back of a lost reply may yet settle it.
    const going=()=>{
      const state=resultOf(view,operation)?.state
      return state==='running' || (state==='unknown' && inFlight.has(operation))
    }
    if(wait>0 && going()){
      const timer=new AbortController()
      const late=clock.sleep(wait*1000,signal?AbortSignal.any([signal,timer.signal]):timer.signal).then(()=>true)
      // When the work has ended nothing more will change, and its fault is the caller's.
      const ended=inFlight.get(operation)?.then(()=>true)??new Promise(()=>{})
      try{
        while(going()){
          // A closed journal refuses at once. That ends the wait with its error.
          const changed=journal.changed(run,timer.signal).then(()=>false)
          if(await Promise.race([late,changed,ended])) break
        }
      }finally{ timer.abort() }
    }
    return reply(operation,by,options)
  }

  return Object.freeze({
    start,steer,pause,continue:carryOn,stop,withdraw,answer,reconcile,recover,
    close(){ closed=true; timer?.abort() }
  })
}
