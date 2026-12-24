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
