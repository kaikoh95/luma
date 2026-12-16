// A read-only view across one enrolled coordinator and its bound owner
// workspace. Source turns and their controls always stay with their sender.
import {createHash} from 'node:crypto'
import {requestText} from '../web/workflows.js'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {interactive} from './local-work.js'

const pageRows=24,pageBytes=192*1024
const enrolled=id=>typeof id==='string' && /^[0-9a-f]{32}$/.test(id)
const uuid=id=>typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
const active=state=>state==='running'||state==='queued'||state==='waiting'
const states=new Set(['running','queued','waiting','complete','stopped','failed','review'])
const readable=row=>interactive(row) && !row.historyCleared && states.has(row.state) && uuid(row.chatId) && uuid(row.turnId) &&
  (row.target===baseId || uuid(row.target)) && Number.isFinite(Date.parse(row.updatedAt)) &&
  typeof row.text==='string' && row.text.length<=10000 && !!row.text.trim()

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

// Avoid a new portal transfer for every progress tick. Only the visible
// state and answer matter, never the tool trace, checkpoint, or live receipt.
const cache=new WeakMap()
function answer(row,state){
  if(active(state)) return state==='waiting'?'Waiting for input.':'Running on the other device.'
  if(state==='stopped') return 'Stopped.'
  if(row.engine?.name==='tmux' || row.liveQuery?.kind==='tmux' || row.agent?.steps?.some(step=>step.tool==='live.tmux'))
    return 'Check tmux on the original device.'
  if(row.jobId || row.offerId) return state==='failed'?'Action failed.':'Check the action on the original device.'
  if(typeof row.reply==='string' && row.reply.trim()) return row.reply.slice(0,10000)
  return state==='failed'?'Task failed.':'Finished.'
}

function visible(sessions,row){
  const {chatId,turnId,target}=row
  const raw=row.jobId || row.offerId?sessions.summary(row,true).state:row.state
  const state=raw==='queued'?'running':raw
  const last=cache.get(row)
  const time=active(state)?last?.runningSince||row.updatedAt:row.updatedAt
  const reply=answer(row,state),luma=row.luma===true
  if(last && last.time===time && last.text===row.text && last.value.reply===reply && last.value.state===state &&
      last.value.target===target && last.value.luma===luma && last.value.chatId===chatId && last.value.turnId===turnId)
    return last
  const value={chatId,turnId,text:requestText(row.text),reply,state,updatedAt:new Date(time).toISOString(),target,luma}
  const digest=createHash('sha256').update(JSON.stringify(value)).digest('base64url')
  const entry={value,digest,text:row.text,time,runningSince:active(state)?time:undefined}
  cache.set(row,entry)
  return entry
}

export function linkedHistory(sessions,self){
  const link=binding(sessions.hub,self)
  if(!link) return
  const {other,scope}=link
  // Hide the whole conversation in both directions. Even the merge anchors
  // for a mixed chat would otherwise disclose local IDs and turn order.
  const held=new Set(sessions.hub.data.cloud.localWork?.chatIds)
  const rows=[],older=new Map(),newer=new Map(),ordinals=new Map()
  const anchors=[],hash=createHash('sha256').update(JSON.stringify(['luma.history.v1',...scope]))
  // Source order is admission order. A long task can finish later than its
  // neighbors, and device clocks need not agree. Supply both local anchors.
  for(const row of sessions.rows){
    if(row.account!=='owner' || row.self!==self && row.self!==other || held.has(row.chatId) || !readable(row)) continue
    const {chatId,turnId}=row
    const order=ordinals.get(chatId)||0
    ordinals.set(chatId,order+1)
    if(row.self===self){
      newer.set(chatId,turnId)
      anchors.push(row)
    }else{
      const {value,digest}=visible(sessions,row),after=newer.get(chatId)
      const item={...value,order,...(after?{after}:{})}
      anchors.push(item)
      rows.push(item)
      hash.update(digest)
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
  return {revision:hash.digest('base64url'),rows}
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

export function checkLinkedTurn(sessions,self,chatId,turnId,retiredId){
  const link=binding(sessions.hub,self)
  if(!link) return
  const {other}=link
  const duplicate='This turn was already sent.',key=turnId.toLowerCase()
  for(const row of sessions.rows){
    if(row.self!==other || row.account!=='owner') continue
    requireThat(!uuid(row.turnId) || row.turnId.toLowerCase()!==key,409,duplicate)
    if(row.chatId===chatId) requireThat(!active(sessions.summary(row,true).state),409,
      'This conversation is active on the other device. Wait for it to finish there.')
  }
  const proof=retiredId(other,turnId)
  requireThat(!sessions.hub.data.retiredTurns?.some(([id,until])=>id===proof && until>Date.now()),409,duplicate)
}
