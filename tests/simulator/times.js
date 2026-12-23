// The times of an engine outcome on the real clock (Contract Z, THE TIMES), for the three case files. Everything comes
// from the stored entries but `began`. A case that restarts does not call this: it says 'not-timed'.
//
//   noting(store, clock) -> the same store port, and stored(seq): when the append of that entry came back
//   timesOf({entries, run, began, script, stored}) -> {total, model, added}
//
// entries: every stored entry. run: the ID of the case's run, a list of IDs where one case goes on in a second run
// (a notes.save after its draft), or null for a typed read that opened none. began: the clock port's now() before the
// caller's first message. script: scripts[name] of fixture-scripts.js, for the provider's time. stored: that of the
// noting() store the world ran on. A time in which none of the runs was going, as between a finished run and the
// caller's next message, is the caller's and counts nowhere.
//
// An entry's `at` is stamped before its append is written. What a person or a model can see is stored once the append
// came back, so a stretch ends and a call begins there, and every flush that is waited for is in the figures.

import {realClock} from './clock.js'

// The real clock that starts at the fixture's time: what a script gives as a fixed moment, such as the time at which a
// provider's prompt expires, lies ahead on it as it does on the scripted clock.
export const fixtureClock=at=>realClock().skew(at-Date.now())

const PURPOSES=['reasoning-only','machine-run']

export function noting(store,clock){
  const times=new Map()
  return {...store,
    stored:seq=>times.get(seq),
    async append(given){
      // An append whose answer is lost can still stand, so it is noted too. A later one with its seq notes over it.
      try{ return await store.append(given) }
      finally{
        const now=clock.now()
        for(const entry of given.entries??[]) times.set(entry.seq,now)
      }
    }}
}

// The stretches in which the run was going: from its start to the entry that gave it its last state, without the time
// in which it stood at waiting. A run that ends at waiting ends there.
function going(entries,run,from,when){
  const states=entries.filter(entry=>entry.run===run &&
    (entry.type==='run.opened' || entry.type==='state' && entry.of==='run'))
  const spans=[]
  let since=from??states[0]?.at
  for(const entry of states){
    if(entry.type!=='state') continue
    if(entry.to==='waiting'){
      if(since!==null) spans.push([since,when(entry)])
      since=null
    }else since??=entry.at
  }
  const last=states.at(-1)
  if(since!==null && last) spans.push([since,when(last)])
  return spans
}

// The length of all stretches together, one that two runs share counted once.
function length(spans){
  let sum=0, reached=-Infinity
  for(const [from,to] of [...spans].sort((a,b)=>a[0]-b[0])){
    sum+=Math.max(0,to-Math.max(from,reached))
    reached=Math.max(reached,to)
  }
  return sum
}

// The turn's own calls. The model has answered once the run made something of the answer: a step it opened or a card
// it raised, and else the call is settled. A call that a stop ended counts up to the stop.
const ANSWERED=['step.opened','handoff.raised']
function calls(entries,when){
  return entries.filter(entry=>entry.type==='call.intended' && PURPOSES.includes(entry.purpose)).reduce((sum,call)=>{
    const stop=entries.find(entry=>entry.type==='stop.asked' && entry.run===call.run && entry.at>=call.at)?.at
    const answered=entries.find(entry=>entry.run===call.run && entry.seq>call.seq &&
      (ANSWERED.includes(entry.type) || entry.type==='call.settled' && entry.call===call.call))?.at
    const end=Math.min(answered??Infinity,stop??Infinity)
    return end===Infinity?sum:sum+Math.max(0,end-when(call))
  },0)
}

// The provider's time: the afterMs of the events that were played, up to the report or the stop. The nth launch that
// reached a machine plays the nth line of the script. A withdrawn launch ran nothing.
function provider(entries,runs,script,when){
  const withdrawn=new Set(entries.filter(entry=>entry.type==='withdrawn').map(entry=>entry.launch))
  const launches=entries.filter(entry=>entry.type==='launch.intended' && !withdrawn.has(entry.launch.operation))
  let sum=0
  for(const [i,launch] of launches.entries()){
    if(!runs.includes(launch.run)) continue
    const events=script?.provider?.find(line=>line.for.nth===i+1)?.events??[]
    const stop=entries.find(entry=>entry.type==='stop.asked' && entry.run===launch.run && entry.at>=launch.at)?.at
    let played=0
    for(const event of events){
      if(stop!==undefined && played+event.afterMs>stop-when(launch)) break
      played+=event.afterMs
      if(event.type==='report' || event.type==='stopped') break
    }
    sum+=played
  }
  return sum
}

export function timesOf({entries,run,began,script,stored}){
  const when=entry=>stored?.(entry.seq)??entry.at
  const runs=[...new Set([run].flat())].filter(id=>id!==null && id!==undefined)
  // A typed read that opened no run lasts until its receipt is stored.
  const read=runs.length?null:entries.findLast(entry=>entry.type==='read' && entry.run===null)
  const total=length(read?[[began,when(read)]]:runs.flatMap((id,i)=>going(entries,id,i===0?began:null,when)))
  const model=calls(entries.filter(entry=>runs.includes(entry.run)),when)+provider(entries,runs,script,when)
  return {total,model,added:Math.max(0,total-model)}
}
