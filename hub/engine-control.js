// Contract O, THE OTHER ENTRIES and RECOVER: what steer, pause, continue and withdraw write, and what is open after a
// restart. Every function is synchronous over a view with the functions of Contract J. It performs no effect and writes
// no state entry and no limit.settled: the run owner adds them for the state that is answered here.
import {actorKey, fromConnection} from './engine-contract.js'
import {sha} from './engine-identity.js'

const singleStep=['step','bridge','commit']
const goingOn=['running','waiting']
const over=['done','denied','stopped','failed']

const answered=(state, entries=[], changes=[], start=null)=>({ok:true, state, entries, changes, start})
const refused=code=>({ok:false, code, at:null, entries:[]})
const refOf=r=>({kind:r.kind, id:r.id, account:r.account.id, machine:r.machine, grant:r.grant, origin:r.origin})
// Only the owner starts another attempt of a dispatch, from the app or the portal.
const ownerSurface=r=>(r.kind==='coordinator' || r.kind==='web') && r.origin==='none' && r.account.standing==='owner'
const draftIdOf=operation=>'draft_'+operation.slice(3)
const stepOf=(view, op)=>view.steps(op.run).find(step=>step.index===op.step) ?? null
const lastDelivery=(view, operation)=>view.intents(operation).filter(intent=>intent.type!=='call.intended').at(-1) ?? null
// A later attempt has a reservation of its own, newer than what was delivered for the one before it. It stands under
// the dispatch's operation, or for a workflow under the run's. Another step's reservation says nothing about it.
const reservedSince=(view, run, operation, at)=>(run.kind==='workflow' ? [operation, run.operation] : [operation])
  .some(id=>view.reservations(id).some(row=>row.at>at))

export function createControl({handoffs, limits}){
  const found=(view, operation)=>{
    const op=view.operation(operation)
    return op && {op, run:view.run(op.run)}
  }

  // 'next' only where a turn of the run has still to make a call. Nothing rides a press of a connection's run.
  function applied(view, run, requester){
    if(run.stop || !(goingOn.includes(run.state) || (run.state==='blocked' && run.reason===null))) return 'held'
    if(view.operation(run.operation)?.action!=='luma.ask' && !run.calls.length) return 'held'
    if(run.launches.length || run.calls.length>=limits.turnCalls) return 'held'
    const newest=run.calls.length ? view.call(run.calls.at(-1)) : null
    // A turn whose newest call is settled has ended, unless a pause ended it: continue begins it again.
    if(newest?.settled && !run.paused) return 'held'
    if(fromConnection(requester) && run.handoffs.some(id=>view.handoff(id).class==='start')) return 'held'
    return 'next'
  }

  function steer(view, {operation, requester, text, own}){
    const at=found(view, operation)
    if(!at) return refused('not_found')
    const id='text_'+own.slice(3), stored=view.text(id)
    if(stored){
      const same=stored.text===text && at.run.steers.some(row=>row.text===id)
      return same ? answered(at.run.state) : refused('key_reused')
    }
    const bytes=Buffer.from(text)
    return answered(at.run.state,
      [{type:'steered', run:at.run.id, operation, text:id, applied:applied(view, at.run, requester)}],
      [{table:'texts', id, value:{id, author:requester.author, text, bytes:bytes.length, sha:sha(bytes)}}])
  }

  function pause(view, {operation, requester}){
    const at=found(view, operation)
    if(!at) return refused('not_found')
    const {run}=at
    // A run that has ended takes no pause.
    if(run.stop || !['running','waiting','blocked','unavailable'].includes(run.state)) return answered(run.state)
    const paused=()=>[{type:'paused', run:run.id, operation, by:refOf(requester)}]
    if(run.paused){
      // The owner's pause takes the place of a connection's, so that the connection cannot lift it.
      const over=ownerSurface(requester) && fromConnection(run.pausedBy)
      return answered(run.state, over ? paused() : [])
    }
    if(!goingOn.includes(run.state)) return answered(run.state)
    // With no open step no driver is halted later, so the run moves alone and now.
    const open=view.steps(run.id).some(step=>goingOn.includes(step.state))
    return answered(run.state==='running' && !open ? 'blocked' : run.state, paused())
  }

  function resume(view, {operation, requester}){
    const at=found(view, operation)
    if(!at) return refused('not_found')
    const {op, run}=at
    if(run.stop || over.includes(run.state)) return answered(run.state)
    const continued=[{type:'continued', run:run.id, operation, by:refOf(requester)}]
    if(run.paused){
      if(fromConnection(requester) && actorKey(run.pausedBy)!==actorKey(requester)) return refused('needs_person')
      return run.state==='blocked' && run.reason===null
        ? answered('running', continued, [], run.id)
        : answered(run.state, continued)
    }
    const steps=view.steps(run.id)
    const step=run.kind==='workflow'
      ? steps.findLast(row=>['blocked','unavailable'].includes(row.state))
      : steps.find(row=>row.index===op.step)
    const dispatch=step && ['blocked','unavailable'].includes(step.state) && step.reason!==null
      && step.action==='tasks.run'
    return dispatch && ownerSurface(requester) ? answered('running', continued, [], run.id) : answered(run.state)
  }

  const namedDraft=(view, op)=>view.draft(JSON.parse(view.text(op.input).text).draft)

  // Contract H: a Save that a refusal left blocked still counts as waiting, while the card of its draft is open.
  function refusedSave(view, {op, run}, own){
    const blocked=view.steps(run.id).some(step=>(!own || step.index===op.step)
      && step.action==='notes.save' && step.state==='blocked' && step.reason!==null)
    if(!blocked) return false
    if(view.waiting({run:run.id}).some(card=>card.class==='save')) return true
    if(op.action!=='notes.save') return false
    const draft=namedDraft(view, op)
    return !!draft && view.waiting({operation:draft.operation}).some(card=>card.class==='save')
  }

  function withdraw(view, {operation}){
    const at=found(view, operation)
    if(!at) return refused('not_found')
    const {op, run}=at
    let single=singleStep.includes(op.origin)
    if(op.origin==='commit'){
      // A run in a final state has nothing to withdraw, and its stored text may be gone.
      if(!['running','waiting','blocked'].includes(run.state)) return answered(run.state)
      // Contract O answers a Save with its commit, so naming that of the owner's own draft names the run it was made in.
      const draft=namedDraft(view, op)
      if(draft && !fromConnection(draft.requester) && view.operation(draft.operation).run===run.id) single=false
      // A run made for the commit alone stays while the card is open: a later Save takes it up again.
      else if(run.operation===operation) return answered(stepOf(view, op)?.state)
    }
    const standing=single ? stepOf(view, op)?.state : run.state
    if(standing!=='waiting' && !(standing==='blocked' && refusedSave(view, at, single))) return answered(standing)
    const cards=view.waiting({run:run.id}).filter(card=>!single || card.step===op.step)
    // A run that waits on a provider's prompt is stopped, not withdrawn: the provider has begun.
    if(cards.some(card=>card.class==='provider-prompt')) return answered(standing)
    const waitsForSave=!single && view.steps(run.id)
      .some(step=>step.action==='notes.save' && ['waiting','blocked'].includes(step.state))
    const entries=[], changes=[]
    for(const card of cards){
      if(card.class!=='save'){
        entries.push(...handoffs.withdraw(view, card.id, 'withdrawn').entries)
        continue
      }
      // Only the owner's own draft goes with its run. A connection's draft keeps its card.
      const draft=view.draft(draftIdOf(card.operation))
      if(!waitsForSave || !draft || draft.closed!==null || fromConnection(draft.requester)) continue
      entries.push(...handoffs.withdraw(view, card.id, 'withdrawn').entries,
        {type:'draft.closed', run:card.run, step:card.step, operation:card.operation, draft:draft.draft, how:'discarded'})
      changes.push({table:'drafts', id:draft.draft, value:null})
    }
    return answered('stopped', entries, changes)
  }

  // The operations with something to settle, and the runs whose next step has no intent yet. Waits are in memory only
  // and are gone with the old process: nothing is written for them, and their handoffs stand.
  function recover(view){
    const reconcile=[], runs=new Map()
    for(const op of view.recent(null, 0)){
      const run=runs.get(op.run) ?? view.run(op.run)
      runs.set(op.run, run)
      const step=stepOf(view, op)
      // An unknown outcome was looked at once. It is looked at again only while it still holds a reservation.
      const open=view.intents(op.operation).some(intent=>!intent.settled)
        && (step?.state!=='unknown' || view.reservations(op.operation).length>0)
      // A launch or a command that is settled or withdrawn while its step is not final.
      const delivery=lastDelivery(view, op.operation)
      const unended=goingOn.includes(step?.state) && delivery?.settled
        && !reservedSince(view, run, op.operation, delivery.at)
      if(open || unended) reconcile.push(op.operation)
    }
    const resume=[...runs.values()].filter(run=>{
      if(run.state!=='running' || run.operations.some(id=>reconcile.includes(id))) return false
      // Its driver is gone before it was halted. The next one is halted at its first record, before any call or effect.
      if(run.paused || run.stop) return true
      const steps=view.steps(run.id).filter(step=>goingOn.includes(step.state))
      return !steps.length || steps.some(step=>{
        if(step.state!=='running') return false
        if(!view.intents(step.operation).length) return true
        const delivery=lastDelivery(view, step.operation)
        return !!delivery?.settled && reservedSince(view, run, step.operation, delivery.at)
      })
    }).map(run=>run.id)
    return {entries:[], reconcile, resume}
  }

  // Every run that runs or waits, for a readiness check, a drain or a new epoch to act on.
  function open(view){
    const ids=[...new Set(view.recent(null, null).map(op=>op.run))]
    return ids.map(id=>view.run(id)).filter(run=>goingOn.includes(run.state)).map(run=>{
      let handoff=null, draft=null
      if(run.state==='waiting'){
        const steps=view.steps(run.id)
        const cards=view.waiting({run:run.id})
        let card=cards.find(row=>steps.some(step=>step.index===row.step && step.state==='waiting')) ?? cards[0]
        const save=steps.find(step=>step.state==='waiting' && step.action==='notes.save')
        const input=save && view.operation(save.operation)?.input
        // A notes_save waits on the card of its draft, which stands in another run.
        const named=input ? JSON.parse(view.text(input).text).draft : null
        if(!card && named) card=view.waiting({operation:view.draft(named).operation})[0]
        handoff=card?.id ?? null
        draft=card?.class==='save' ? draftIdOf(card.operation) : named ?? null
      }
      const {requester}=run
      return {run:run.id, operation:run.operation, epoch:run.epoch, state:run.state, handoff, draft,
        connection:fromConnection(requester) ? actorKey(requester).slice('connection:'.length) : null}
    })
  }

  return {steer, pause, continue:resume, withdraw, recover, open}
}
