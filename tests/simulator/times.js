// The times of an engine outcome on the real clock (Contract Z, THE TIMES), for the three case files. Everything comes
// from the stored entries but `began`. A case that restarts does not call this: it says 'not-timed'.
//
//   timesOf({entries, run, began, script}) -> {total, model, added}
//
// entries: every stored entry. run: the ID of the case's run, or a list of IDs where one case goes on in a second run
// (a notes.save after its draft). began: the clock port's now() before the caller's first message. script: scripts[name]
// of fixture-scripts.js, for the provider's time. A time in which none of the runs was going, as between a finished run
// and the caller's next message, is the caller's and counts nowhere.

const PURPOSES=['reasoning-only','machine-run']

// The stretches in which the run was going: from its start to the entry that gave it its last state, without the time
// in which it stood at waiting. A run that ends at waiting ends there.
function going(entries,run,from){
  const states=entries.filter(entry=>entry.run===run &&
    (entry.type==='run.opened' || entry.type==='state' && entry.of==='run'))
  const spans=[]
  let since=from??states[0]?.at
  for(const entry of states){
    if(entry.type!=='state') continue
    if(entry.to==='waiting'){
      if(since!==null) spans.push([since,entry.at])
      since=null
    }else since??=entry.at
  }
  const last=states.at(-1)
  if(since!==null && last) spans.push([since,last.at])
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

// The turn's own calls. A call that a stop ended counts up to the stop.
function calls(entries){
  const settled=new Map(entries.filter(entry=>entry.type==='call.settled').map(entry=>[entry.call,entry.at]))
  return entries.filter(entry=>entry.type==='call.intended' && PURPOSES.includes(entry.purpose)).reduce((sum,call)=>{
    const stop=entries.find(entry=>entry.type==='stop.asked' && entry.run===call.run && entry.at>=call.at)?.at
    const end=Math.min(settled.get(call.call)??Infinity,stop??Infinity)
    return end===Infinity?sum:sum+end-call.at
  },0)
}

// The provider's time: the afterMs of the events that were played, up to the report or the stop. The nth launch that
// reached a machine plays the nth line of the script. A withdrawn launch ran nothing.
function provider(entries,runs,script){
  const withdrawn=new Set(entries.filter(entry=>entry.type==='withdrawn').map(entry=>entry.launch))
  const launches=entries.filter(entry=>entry.type==='launch.intended' && !withdrawn.has(entry.launch.operation))
  let sum=0
  for(const [i,launch] of launches.entries()){
    if(!runs.includes(launch.run)) continue
    const events=script?.provider?.find(line=>line.for.nth===i+1)?.events??[]
    const stop=entries.find(entry=>entry.type==='stop.asked' && entry.run===launch.run && entry.at>=launch.at)?.at
    let played=0
    for(const event of events){
      if(stop!==undefined && played+event.afterMs>stop-launch.at) break
      played+=event.afterMs
      if(event.type==='report' || event.type==='stopped') break
    }
    sum+=played
  }
  return sum
}

export function timesOf({entries,run,began,script}){
  const runs=[...new Set([run].flat())]
  const total=length(runs.flatMap((id,i)=>going(entries,id,i===0?began:null)))
  const model=calls(entries.filter(entry=>runs.includes(entry.run)))+provider(entries,runs,script)
  return {total,model,added:Math.max(0,total-model)}
}
