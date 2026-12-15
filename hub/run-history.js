// A finished recurrence and a finished task are independent. Older writing
// runs can also be reopened for revision after the next scheduled date.
export const inFlight=g=>g && ['active','blocked'].includes(g.state)
export const activeRun=(goals,scheduleId)=>goals.find(g=>g.scheduleId===scheduleId && inFlight(g))

export function runDescription(g){
  if(g.state==='active') return 'Running · '+g.index+' of '+g.steps.length
  if(g.state==='blocked') return g.steps[g.index]?.detail||'Needs help'
  if(g.state==='cancelled') return 'Stopped'
  if(g.state==='review') return 'Ready for review'
  return 'Complete'
}

// Called before persisting the goal transition, including removal. A later
// tick cannot reliably reconstruct an accepted or deleted previous run.
export function recordRun(data,goal){
  if(!goal.scheduleId) return
  const schedule=data.schedules.find(s=>s.id===goal.scheduleId && s.owner===goal.owner)
  const entry=schedule?.history.find(h=>h.id===goal.id)
  if(!entry) return
  entry.result=runDescription(goal)
  if(schedule.lastGoalId===goal.id) schedule.lastResult=entry.result
}
