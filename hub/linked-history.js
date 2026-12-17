// One enrolled coordinator and its bound owner workspace share a projection.
// Only the exact current turn can expose live activity and owner reviews.
import {createHash} from 'node:crypto'
import {requestText} from '../web/workflows.js'
import {execution} from '../web/usage-report.js'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {interactive} from './local-work.js'
import {agentHost,runUsage} from './metrics.js'
import {delegateActivity,linkedSteps} from './run-events.js'
import {sensitive} from './agent-handoffs.js'
import {publicPage} from './agent-public-page.js'
import {macConnection} from '../web/desktop-button.js'

const pageRows=24,pageBytes=192*1024
const enrolled=id=>typeof id==='string' && /^[0-9a-f]{32}$/.test(id)
const uuid=id=>typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
const active=state=>state==='running'||state==='queued'||state==='waiting'
const states=new Set(['running','queued','waiting','complete','stopped','failed','review'])
const readable=row=>!row.historyCleared && states.has(row.state) && uuid(row.chatId) && uuid(row.turnId) &&
  (row.target===baseId || uuid(row.target)) && Number.isFinite(Date.parse(row.updatedAt)) &&
  typeof row.text==='string' && row.text.isWellFormed() && !!row.text.trim()

function binding(hub,self){
  const {cloud,devices}=hub.data
  if(!enrolled(cloud?.machineId) || cloud.signedOut || !(cloud.expires>Date.now()) ||
    !hub.workspaceOwner || !hub.workspacePool) return
  const candidates=devices.filter(d=>d.accountId==='owner' && d.platform==='web' && d.cloudPin &&
    Date.parse(d.expiresAt)>Date.now() && hub.workspaceOwner(d.id))
  if(candidates.length!==1) return
  const {id,cloudPin}=candidates[0]
  if(!uuid(id) || self!==baseId && self!==id || cloud.removals?.includes(cloudPin) || cloud.unverifiedChatLinks?.includes(id)) return
  const pool=hub.workspacePool(id)
  if(!enrolled(pool) || hub.identity(self).role!=='owner') return
  return {other:self===baseId?id:baseId,scope:[self,id,pool,cloud.machineId]}
}

// Linked plans never become local goals or timers. A title is the first
// line only, without the embedded copies or note names from a reference.
function workTitle(value,fallback){
  if(typeof value!=='string') return fallback
  const title=requestText(value).split(/[\r\n]/,1)[0]
    .replace(/@(Workflow|Goal|Schedule|Note|Machine|Tool|Diagram)\[[^\]]*\]/gu,'@$1')
    .replace(/[\p{C}\s]+/gu,' ').trim()
  return Array.from(title).slice(0,80).join('')||fallback
}
export function linkedWork(hub,self){
  const link=binding(hub,self)
  if(!link) return
  const {other}=link,{cloud,goals,schedules}=hub.data
  const heldGoals=new Set(cloud.localWork?.goalIds),heldSchedules=new Set(cloud.localWork?.scheduleIds)
  return {
    goals:goals.filter(g=>(g.owner||baseId)===other && !g.scheduleId && uuid(g.id) && !heldGoals.has(g.id) &&
      ['planned','active','blocked','review','complete','cancelled'].includes(g.state)).map(g=>{
      // A routine's brief can be the entire body of a note command.
      const title=g.steps?.some(step=>step.action==='note')?'Note routine':workTitle(g.brief,'Goal')
      return {id:g.id,title,state:g.state}
    }),
    schedules:schedules.filter(s=>s.owner===other && uuid(s.id) && !heldSchedules.has(s.id) &&
      ['active','paused','finished'].includes(s.status)).map(s=>{
      const next=typeof s.nextAt==='string'?Date.parse(s.nextAt):NaN
      return {id:s.id,title:workTitle(s.name,'Schedule'),status:s.status,
        ...(Number.isFinite(next)?{nextAt:new Date(next).toISOString()}:{})}
    })
  }
}

// Publish labels from the coordinator's operation vocabulary. A step's raw
// title, detail, file manifest or tool result can include private content.
const providers=new Set(['Codex agent','Claude Code agent','Gemini agent','Codex CLI','Claude Code','Gemini CLI',
  'Apple Intelligence','Gemini Nano','OpenAI','Claude','Gemini','Grok','Ollama','Ollama endpoint','LM Studio','llama.cpp'])
function activity(row,settings,live=false){
  const agent=row.agent
  if(!agent) return
  const steps=linkedSteps(agent.steps)
  if(!live && !steps.length && !agent.usage && !agent.startedAt && !agent.stepCount)
    return settings?{execution:settings}:undefined
  const host=agentHost(row),out={steps,files:[],stepCount:steps.length}
  if(settings) out.execution=settings
  if(agent.usage) out.usage=runUsage(agent.usage)
  if(agent.modelLed===true) out.modelLed=true
  if(host===baseId || uuid(host)) out.host=host
  const provider=typeof agent.provider==='string' && agent.provider.split(' · ',1)[0]
  if(providers.has(provider)) out.provider=provider
  for(const key of ['rounds','elapsedMs','inputWaitMs'])
    if(Number.isSafeInteger(agent[key]) && agent[key]>=0) out[key]=agent[key]
  if(Number.isSafeInteger(agent.stepCount) && agent.stepCount>steps.length) out.stepCount=agent.stepCount
  if(typeof agent.startedAt==='string' && Number.isFinite(Date.parse(agent.startedAt)))
    out.startedAt=new Date(agent.startedAt).toISOString()
  return out
}
const requested=row=>row.requestedTarget!==row.target && (row.requestedTarget===baseId || uuid(row.requestedTarget))?
  row.requestedTarget:undefined
// Progress belongs to the current state snapshot. Only finished activity
// goes in the paged transcript, so ticks cannot invalidate an in-flight page.
const cache=new WeakMap()
function answer(row,state){
  // A live task has no assistant reply yet. Its current stage comes from state.
  if(active(state)) return state==='waiting'?'Waiting for input.':''
  if(state==='stopped') return 'Stopped.'
  if(row.parentChatId) return state==='complete'?'Delegated task finished.':'Delegated task needs attention.'
  if(row.engine?.name==='tmux' || row.liveQuery?.kind==='tmux' || row.agent?.steps?.some(step=>step.tool==='live.tmux'))
    return 'Check tmux on the original device.'
  if(row.jobId || row.offerId) return state==='failed'?'Action failed.':'Check the action on the original device.'
  if(typeof row.reply==='string' && row.reply.trim()) return row.reply.slice(0,10000)
  return state==='failed'?'Task failed.':'Finished.'
}

function visible(sessions,row){
  const {chatId,turnId,target}=row,requestedTarget=requested(row)
  const raw=row.jobId || row.offerId?sessions.summary(row,true).state:row.state
  const state=raw==='queued'?'running':raw
  const last=cache.get(row)
  const time=active(state)?last?.runningSince||row.updatedAt:row.updatedAt
  const reply=answer(row,state),luma=row.luma===true
  const settings=row.parentChatId?undefined:execution(row.agent?.execution)
  if(last && last.time===time && last.text===row.text && last.value.reply===reply && last.value.state===state &&
      JSON.stringify(last.value.agent?.execution)===JSON.stringify(settings) &&
      last.value.target===target && last.value.requestedTarget===requestedTarget && last.value.luma===luma &&
      last.value.chatId===chatId && last.value.turnId===turnId)
    return last
  const agent=row.parentChatId?undefined:active(state)?settings && {execution:settings}:activity(row,settings)
  const value={chatId,turnId,text:row.parentChatId?'Delegated task':requestText(row.text),reply,state,updatedAt:new Date(time).toISOString(),target,luma,
    ...(requestedTarget?{requestedTarget}:{}),...(agent?{agent}:{})}
  const digest=createHash('sha256').update(JSON.stringify(value)).digest('base64url')
  const entry={value,digest,text:row.text,time,runningSince:active(state)?time:undefined}
  cache.set(row,entry)
  return entry
}

// Hide the whole conversation in both directions. Even the merge anchors
// and archive flags for a mixed chat could disclose local IDs and turn order.
function* sharedRows(sessions,self,other){
  const held=new Set(sessions.hub.data.cloud.localWork?.chatIds)
  const rows=sessions.rows.filter(row=>row.account==='owner' && (row.self===self || row.self===other) &&
    !held.has(row.chatId) && readable(row))
  const parentKey=(sender,chat,turn)=>JSON.stringify([sender,chat,turn])
  const parents=new Set(rows.filter(row=>interactive(row) && row.luma && row.delegating).map(row=>parentKey(row.self,row.chatId,row.turnId)))
  const owned=parents.size && new Set(sessions.hub.devices(self).filter(device=>!device.shared && device.accountId==='owner').map(device=>device.id))
  for(const row of rows) if(interactive(row) || (!row.scheduleId && !row.agentGoalId && !row.goalId &&
    owned && owned.has(row.target) && parents.has(parentKey(row.self,row.parentChatId,row.parentTurnId)))) yield row
}

// Only links between exact rows already visible in this owner projection.
// Keep prompts, provider settings and job details in their original turns.
function delegationLinks(sessions,rows,other){
  const visible=new Map(rows.filter(row=>row.self===other).map(row=>[row.turnId,row]))
  const links=new Map()
  for(const row of visible.values()){
    if(!row.luma || !row.delegating) continue
    const delegates=sessions.delegates(row,child=>visible.get(child.turnId)===child).map(task=>({
      chatId:task.chatId,turnId:task.turnId,target:task.target,state:task.state,detail:task.detail,
      ...(task.needsInput?{needsInput:true}:{})}))
    if(!delegates.length) continue
    links.set(row,{delegates})
    for(const {turnId} of delegates) links.set(visible.get(turnId),{parentChatId:row.chatId,parentTurnId:row.turnId})
  }
  return links
}

// Admission order, not timestamps, determines the head. A newer private
// turn or competing worker must never let a stale control reach older work.
function linkedControls(sessions,self,other,shared=[...sharedRows(sessions,self,other)]){
  const seen=new Set(),controls=new Map()
  if(sessions.closed) return controls
  const visible=new Set(shared)
  const pending=row=>row.jobId && row.state!=='stopped' &&
    ['pending','running'].includes(sessions.references(row).job?.status)
  for(const row of sessions.liveRows){
    if(row.account!=='owner' || row.self!==self && row.self!==other) continue
    const {chatId}=row
    if(seen.has(chatId)){
      const candidate=controls.get(chatId)
      if(candidate && (candidate.turnId===row.turnId || active(row.state) || pending(row)))
        controls.delete(chatId)
      continue
    }
    seen.add(chatId)
    if(row.self!==other || !visible.has(row) || row.browserOnly || row.goalSelection?.paired) continue
    const running=active(row.state) && sessions.active.get(row)?.signal.aborted===false
    if(running || pending(row)) controls.set(chatId,row)
  }
  return controls
}

export function linkedTurnForControl(sessions,self,chatId,turnId){
  const link=binding(sessions.hub,self)
  requireThat(link,403,'Open the linked owner workspace.')
  const row=linkedControls(sessions,self,link.other).get(chatId)
  requireThat(row && row.turnId===turnId,409,'The linked task changed. Refresh the chat and try again.')
  return row
}

export function linkedViewer(sessions,self,row){
  const link=binding(sessions.hub,self)
  return !!link && linkedControls(sessions,self,link.other).get(row.chatId)===row
}

function browserReview(prompt){
  const {kind,origin,action,browserMode,canOpenWindow,liveTab,website,canControl,canPreview,impact,alternative}=prompt
  if(!['approval','browser'].includes(kind) || !origin) return
  const address=liveTab?origin:website || /^(?:Open|Read) (https:\/\/\S+)$/u.exec(action)?.[1]
  if(!address) return
  try{
    const page=publicPage(address)
    if(page.origin!==origin || sensitive(decodeURIComponent(page.href))) return
  }catch{return}
  const mode=['background','visible'].includes(browserMode)
  if(!mode && !website) return
  return {origin,...(website?{website}:{}),...(mode?{browserMode}:{}),
    ...(canOpenWindow===true?{canOpenWindow:true}:{}),...(liveTab?{liveTab}:{}),
    ...(canControl===true?{canControl:true}:{}),...(canPreview===true?{canPreview:true}:{}),
    ...(impact?{impact}:{}),...(alternative?{alternative}:{})}
}

function review(sessions,self,row,prompt){
  const {hub}=sessions
  if(!hub.agent?.canConfigure(self) || prompt.localButton ||
    !['question','manual','approval','computer','browser'].includes(prompt.kind)) return
  const browser=browserReview(prompt)
  if((prompt.kind==='browser' || prompt.browserMode || prompt.origin || row.browserStart) && !browser) return
  const devices=hub.devices(self),target=devices.find(d=>d.id===row.target)
  if(!target || target.shared || target.accountId!=='owner' || target.platform==='web') return
  const {id,kind,message,action,machineId,nativeStep}=prompt
  if(kind==='approval' && (!action || sensitive(message) || sensitive(action))) return
  if(browser && (!target.online || requested(row) || prompt.liveTab && (sensitive(message) || sensitive(action)))) return
  const result={id,kind,message,...browser}
  if(machineId){
    if(!target.online || machineId!==target.id || requested(row)) return
    // The same host has different display names in its two owner views.
    Object.assign(result,{machineId,machine:target.name})
  }else if(prompt.machine){
    // A workflow can ask to change provider on a different machine.
    // Don't guess which target an ambiguous label refers to.
    const matches=hub.devices(row.self).filter(d=>!d.shared && d.platform!=='web' && d.name===prompt.machine)
    if(matches.length!==1) return
    result.machine=devices.find(d=>d.id===matches[0].id)?.name
    if(!result.machine) return
  }
  if(action) result.action=action
  if(nativeStep) result.nativeStep=true
  if(kind==='computer'){
    const access=self!==target.id && hub.assistance?.status(self)
    result.canRequestScreen=!!(access && (access.targets?.some(t=>t.id===target.id && t.canRequest===true) ??
      (target.id===baseId && access.canRequest===true)))
  }
  if(machineId===row.target && self!==row.target && macConnection(prompt,target.platform))
    result.canRequestScreen=true
  return result
}

// A linked handoff can enter the existing manual viewer after ordinary
// screen grants are checked. Recheck the exact authorized turn each time.
export function linkedManualScreen(sessions,self,row,prompt){
  return linkedViewer(sessions,self,row) &&
    review(sessions,self,row,prompt)?.canRequestScreen===true
}

function deviceReview(sessions,self,row){
  const {hub}=sessions,id=row.agent?.pending
  if(!id || row.state!=='running' || row.agent?.handoff || !hub.agent.canConfigure(self)) return
  const job=hub.data.jobs.find(j=>j.id===id && j.from===row.self && j.target===row.target &&
    j.status==='pending' && !j.approvedUntil)
  const step=row.agent.steps.find(s=>s.jobId===id && s.state==='running' && s.target===row.target)
  const device=hub.devices(self).find(d=>d.id===row.target)
  if(!job || !step || !sessions.handoffs.canReviewAction(row,job) || requested(row) || !device?.online || device.shared || device.accountId!=='owner' ||
    !device.capabilities.includes(job.action) || typeof job.value!=='string' || !job.value.trim() || job.value.length>500 ||
    sensitive(job.value) || typeof job.summary!=='string' || !job.summary.trim() || job.summary.length>1000 || sensitive(job.summary)) return
  try{hub.reviewTarget(row.self,job)}catch{return}
  return {id,kind:'approval',message:job.summary,action:job.value,machine:device.name,machineId:device.id,
    deviceAction:true,canTakeover:sessions.handoffs.takeoverJob(row)===id}
}

export async function respondLinkedDevice(sessions,self,row,{handoffId,decision,...extra}){
  const proposal=deviceReview(sessions,self,row)
  if(proposal?.id!==handoffId) return
  requireThat(!Object.keys(extra).length && (['approve','decline'].includes(decision) ||
    decision==='takeover' && proposal.canTakeover),400,'Choose a supported action for this request.')
  if(decision==='takeover') return sessions.handoffs.takeAction(row,handoffId)
  if(decision==='approve') await sessions.hub.approveOwn(row.self,handoffId)
  else await sessions.hub.resolve(row.self,handoffId,{status:'cancelled'})
  return {ok:true}
}

export function linkedSession(sessions,self,row,handoffId,delegation){
  const marker=sessions.handoffs.view(row)
  const prompt=marker && sessions.handoffs.view(row,true)
  const allowed=marker?prompt && review(sessions,self,row,prompt):deviceReview(sessions,self,row)
  if(handoffId!==undefined) requireThat(allowed && allowed.id===handoffId,409,
    'The linked request changed. Refresh the chat and review the current step.')
  const {chatId,turnId,target,updatedAt}=row,requestedTarget=requested(row)
  const jobId=row.agent?.pending||row.jobId
  const job=jobId && sessions.hub.data.jobs.find(j=>j.id===jobId && j.from===row.self)
  const pending=job?.status==='pending' && !job.approvedUntil
  const agent=row.parentChatId && row.agent?{steps:linkedSteps(row.agent.steps),files:[],stepCount:row.agent.stepCount}:
    activity(row,execution(row.agent?.execution),true)
  if(agent){
    agent.live=true
    agent.serial=sessions.events.serial(row)
    if(allowed) agent.handoff=handoffId?allowed:{id:allowed.id,kind:allowed.kind}
  }
  const links=delegation??delegationLinks(sessions,[...sharedRows(sessions,self,row.self)],row.self).get(row)
  const delegated=links?.delegates?.some(child=>child.needsInput)
  const linkedReview=pending && !allowed || delegated || marker && !allowed
  const detail=linkedReview || marker || allowed?'Waiting for your input':
    delegateActivity(row,job) || (job?.status==='running'?'Running on the machine':job?'Waiting for the machine':'Working on your request')
  return {chatId,turnId,target,updatedAt,detail,luma:row.luma===true,state:active(row.state)?row.state:'waiting',
    linked:true,linkedControl:true,...(row.browserStart || row.parentChatId?{linkedStopOnly:true}:{}),...(row.browserStart?{browserStart:true}:{}),
    ...(linkedReview?{linkedReview:true}:{}),...links,
    ...(requestedTarget?{requestedTarget}:{}),...(agent?{agent}:{})}
}

// Rebuild only from admitted, public turns. A client can be stale and its
// context may contain private references, local terminals or job results.
export function linkedContext(sessions,self,prior){
  const turns=[]
  for(const row of sharedRows(sessions,self,prior.self)){
    if(row.chatId!==prior.chatId) continue
    const {value}=visible(sessions,row)
    turns.push('User: '+value.text+(row===prior?'':'\nLuma: '+value.reply))
    if(turns.length===4) break
  }
  return turns.reverse().join('\n')
}

// Keep flags with the sender that owns the turn. A linked owner can see
// and change only the same turns as in the history projection. Older IDs
// with no retained turns are private to the submitting device.
const archiveLimit=512
export const archiveId=id=>typeof id==='string' && /^[\w-]{1,128}$/.test(id)

export function forgetArchive(hub,self,id){
  const archives=hub.data.chatArchives
  if(!archives?.[self]) return
  if(id!==undefined) archives[self]=archives[self].filter(item=>item!==id)
  if(id===undefined || !archives[self].length) delete archives[self]
  if(!Object.keys(archives).length) delete hub.data.chatArchives
}

export function archiveChat(sessions,self,data){
  const {chatId,archived}=data,{hub}=sessions
  requireThat(archiveId(chatId) && typeof archived==='boolean' && Object.keys(data).length===3,400,'Choose a chat to archive or restore.')
  const link=binding(hub,self)
  const owners=new Set()
  if(link) for(const row of sharedRows(sessions,self,link.other)) if(row.chatId===chatId) owners.add(row.self)
  if(!owners.size || !archived) owners.add(self)
  if(archived) for(const id of owners) sessions.handoffs?.clearApprovals(id,chatId)
  const previous=hub.data.chatArchives
  const changed=[...owners].filter(id=>Boolean(previous?.[id]?.includes(chatId))!==archived)
  if(changed.length){
    const next={...previous}
    if(archived) for(const id of changed){
      const items=next[id]=[...previous?.[id]||[]]
      if(items.length>=archiveLimit){
        // A transcript can expire without sending a delete. Reclaim the
        // oldest preference without a retained turn before refusing a write.
        const live=new Set(sessions.rows.filter(row=>row.self===id).map(row=>row.chatId))
        const index=items.findIndex(item=>!live.has(item))
        requireThat(index>=0,409,'Restore an archived chat before archiving another.')
        items.splice(index,1)
      }
      items.push(chatId)
    }
    hub.data.chatArchives=next
    if(!archived) for(const id of changed) forgetArchive(hub,id,chatId)
    try{hub.save()}catch(error){
      if(previous) hub.data.chatArchives=previous
      else delete hub.data.chatArchives
      throw error
    }
  }
  return {ok:true,archivedChatIds:historyState(sessions,self).archivedChatIds}
}

export function historyState(sessions,self){
  const ids=new Set(sessions.hub.data.chatArchives?.[self])
  const view=linkedHistory(sessions,self,ids)
  return {archivedChatIds:[...ids],...(view?{linkedChatRevision:view.revision,linkedChatSessions:view.live}:{})}
}

export function linkedHistory(sessions,self,archives){
  const link=binding(sessions.hub,self)
  if(!link) return
  const {other,scope}=link
  const shared=[...sharedRows(sessions,self,other)],delegations=delegationLinks(sessions,shared,other)
  const controls=linkedControls(sessions,self,other,shared)
  const archived=archives && new Set(sessions.hub.data.chatArchives?.[other])
  const rows=[],live=[],older=new Map(),newer=new Map(),ordinals=new Map()
  const anchors=[],hash=createHash('sha256').update(JSON.stringify(['luma.history.v1',...scope]))
  // Source order is admission order. A long task can finish later than its
  // neighbors, and device clocks need not agree. Supply both local anchors.
  for(const row of shared){
    const {chatId,turnId}=row
    const order=ordinals.get(chatId)||0
    ordinals.set(chatId,order+1)
    if(row.self===self){
      newer.set(chatId,turnId)
      anchors.push(row)
    }else{
      if(archived?.has(chatId)) archives.add(chatId)
      const {value,digest}=visible(sessions,row),after=newer.get(chatId)
      const links=delegations.get(row)
      const item={...value,...links,order,...(after?{after}:{})}
      if(controls.get(chatId)===row){
        if(archives) live.push(linkedSession(sessions,self,row,undefined,links||{}))
        item.linkedControl=true
        if(row.browserStart || row.parentChatId) item.linkedStopOnly=true
        hash.update(item.linkedStopOnly?'stop':'steer')
      }
      anchors.push(item)
      rows.push(item)
      hash.update(digest)
      if(links) hash.update(JSON.stringify(links))
    }
  }
  for(let i=anchors.length-1;i>=0;i--){
    const row=anchors[i]
    if(row.self===self) older.set(row.chatId,row.turnId)
    else{
      const before=older.get(row.chatId)
      if(before) row.before=before
      hash.update(JSON.stringify([row.order,before,row.after]))
    }
  }
  return {revision:hash.digest('base64url'),rows,live}
}

export function readLinkedHistory(sessions,self,{revision,offset,...rest}){
  const view=linkedHistory(sessions,self)
  requireThat(view,403,'Open the linked owner workspace.')
  requireThat(Object.keys(rest).length===1 && Number.isSafeInteger(offset) && offset>=0,400,'Choose a history page.')
  requireThat(revision===view.revision,409,'Chat history changed. Refresh and try again.')
  const all=view.rows
  let start=0
  do{
    let end=start,size=0
    while(end<all.length && end-start<pageRows){
      size+=Buffer.byteLength(JSON.stringify(all[end]))+1
      if(size>pageBytes) break
      end++
    }
    if(start===offset) return {revision,rows:all.slice(start,end),...(end<all.length?{next:end}:{})}
    start=end
  }while(start<=offset && start<all.length)
  requireThat(false,400,'Choose a current history page.')
}

export function checkLinkedTurn(sessions,self,chatId,turnId,retiredId,prior){
  const link=binding(sessions.hub,self)
  if(!link) return
  const {other}=link
  if(prior){
    requireThat(!prior.parentChatId,409,'Continue delegated work in its original workspace.')
    // A handoff can only extend the exact visible turn the viewer selected.
    // Check admission order, including completed work from the other owner.
    for(const row of sharedRows(sessions,self,other)){
      if(row.chatId!==chatId) continue
      requireThat(row===prior,409,'The chat changed on the other device. Review the latest turn.')
      break
    }
  }
  const duplicate='This turn was already sent.',key=turnId.toLowerCase()
  for(const row of sessions.rows){
    if(row.self!==other || row.account!=='owner') continue
    requireThat(!uuid(row.turnId) || row.turnId.toLowerCase()!==key,409,duplicate)
    if(row.chatId===chatId) requireThat(!row.parentChatId,409,'Continue delegated work in its original workspace.')
    if(row.chatId===chatId && row!==prior) requireThat(!active(sessions.summary(row,true).state),409,
      'This conversation is active on the other device. Wait for it to finish there.')
  }
  const proof=retiredId(other,turnId)
  requireThat(!sessions.hub.data.retiredTurns?.some(([id,until])=>id===proof && until>Date.now()),409,duplicate)
}
