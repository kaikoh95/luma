// Local menu and setup status only. The native host never needs to download
// messages, clip history, devices, usage, model names or a full dashboard.
import {baseId} from './coordinator.js'

export function hostStatus(hub,assistance,linked){
  hub.maintain()
  const screen=assistance.status(baseId),model=hub.providerLink?.state(),peer=linked.info
  const now=Date.now(),reviews=new Map()
  let pending=(peer?.pending||0)+Number(screen.session?.active===false && screen.session?.hosting!==false && !screen.session.connecting && !screen.session.resumesAfterPermissions)
  for(const job of hub.data.jobs){
    if(job.status!=='pending') continue
    if(job.target===baseId) pending++
    if(!(job.approvedUntil>now)) reviews.set(job.id,job.from)
  }
  let working=0,waiting=0
  const sessions=hub.sessions
  if(sessions && !sessions.closed){
    for(const [row,controller] of sessions.active){
      if(!row.agent || row.account!=='owner' || controller.signal.aborted ||
        (row.state!=='running' && row.state!=='queued')) continue
      if(sessions.handoffs?.has(row) || (row.agent.pending && reviews.get(row.agent.pending)===row.self)) waiting++
      else working++
    }
  }
  const agent=!model?.on?'off':model.external===null?'ready':model.external?'external':'local'
  return {pending,working,waiting,sharing:screen.session?.active===true && screen.session?.hosting!==false,linked:!!peer,agent,
    ...(screen.granted?{granted:screen.granted}:{}),
    ...(screen.controlReview?.some(d=>!d.unverified)?{controlReview:screen.controlReview.filter(d=>!d.unverified).length}:{}),
    ...((screen.hostAvailable??screen.available)?{screenAccounts:screen.accounts.length+Number(!!screen.upstream?.enabled)}:{})}
}
