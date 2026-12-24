// Keep the decision with this cloud registration. Originals never move,
// and an ordinary LAN pairing keeps its existing policy.
import {createHash,randomBytes} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem} from './core.js'

export const interactive=row=>!row.parentChatId && !row.parentTurnId && !row.scheduleId && !row.agentGoalId && !row.goalId
const localChat=row=>row.self===baseId && row.account==='owner' && interactive(row) && !row.historyCleared && row.chatId

// Notes on the new rows (Contract 5.11, 4). No key `notes` in hub.adapters means today's notes. null, or an
// adapter with a fault, means that no note can be read or written, and no old one is read in its place.
export const notesOffline=hub=>hub.adapters?.notes===null || hub.adapters?.notes?.offline===true
// The chats of the engine stand in place of those of today's store (Contract 5.13). null: they cannot be read now.
const engineChats=hub=>hub.adapters?.chat===undefined?undefined:hub.adapters.chat?.localChats()??null
const ownNotes=hub=>{
  const adapter=hub.adapters?.notes
  return adapter===undefined?hub.data.notes:adapter?adapter.notebook(hub,null):[]
}
export const inApp=(hub,self)=>self===baseId || hub.data.devices?.some(d=>d.id===self && !d.cloudPin)
// Saved workflows, goals and schedules on the new rows (Contract 5.18, 8). No key `workflows` in hub.adapters means
// today's lists. null, or an adapter with a fault: no row can be read, and no old one is read in its place.
export const plansOffline=hub=>hub.adapters?.workflows===null || hub.adapters?.workflows?.offline===true
export function plans(hub,kind,self=null){
  const way=hub.adapters?.workflows
  return way===undefined?hub.data[kind]||[]:plansOffline(hub)?[]:way.rows(hub,kind,self)
}

// Without a previous list, one that cannot be read must not pass for an empty
// one: that would say that there is nothing to hold.
function heldChats(hub,chats,previous){
  if(previous){
    const held=previous.chatIds||[]
    return chats?held.filter(id=>!hub.adapters.chat.gone(id)):[...held]
  }
  if(!chats) throw new Problem(503,'Luma can’t read your chats right now. Restart Luma, then try again.')
  return [...new Set(chats.map(row=>row.chatId).filter(Boolean))]
}

// No prior decision means this is the initial snapshot. Keep only live IDs
// when refreshing a previous choice (clear history, deletes and retention).
// A chat of the engine stays until it is gone: it can be listed before its
// first turn stands, and one that is dropped too soon shows.
export function localInventory(hub,previous){
  const collect=(rows,key,include,id='id')=>{
    const held=previous && new Set(previous[key])
    const ids=new Set()
    for(const row of rows||[]){
      if(row[id] && (!held || held.has(row[id])) && (!include || include(row))) ids.add(row[id])
    }
    return [...ids]
  }
  const {chatRuns}=hub.data,chats=engineChats(hub)
  // Rows that cannot be read keep the IDs as they stand.
  const kept=(kind,key,include)=>plansOffline(hub)?[...previous?.[key]||[]]:collect(plans(hub,kind),key,include)
  return {
    chatIds:chats===undefined?collect(chatRuns,'chatIds',localChat,'chatId'):
      heldChats(hub,chats,previous),
    noteIds:notesOffline(hub)?[...previous?.noteIds||[]]:collect(ownNotes(hub),'noteIds'),
    workflowIds:kept('workflows','workflowIds'),
    goalIds:kept('goals','goalIds',g=>(g.owner||baseId)===baseId && !g.scheduleId),
    scheduleIds:kept('schedules','scheduleIds',s=>s.owner===baseId),
    reviewed:previous?.reviewed===true
  }
}

function mark(hub,self,kind,id){
  const {cloud}=hub.data
  // A setup ticket is itself enrollment. Later additions remain shared
  // unless this owner explicitly signs out on the desktop.
  if(self!==baseId || !cloud?.signedOut) return
  const work=localInventory(hub,cloud.localWork)
  if(!work[kind].includes(id)){
    work[kind].push(id)
    work.reviewed=false
  }
  cloud.localWork=work
}

// Called in the same synchronous transaction as the original write.
export function markLocalNote(hub,self,id){
  mark(hub,self,'noteIds',id)
}
export function markLocalWorkflow(hub,self,id){
  mark(hub,self,'workflowIds',id)
}
export function markLocalGoal(hub,owner,id){
  mark(hub,owner,'goalIds',id)
}
export function markLocalSchedule(hub,owner,id){
  mark(hub,owner,'scheduleIds',id)
}
export function markLocalChat(hub,row){
  // Agent goals are committed alongside their first turn in sessions.ask.
  if(row.agentGoalId && !row.scheduleId) markLocalGoal(hub,row.self,row.agentGoalId)
  else if(localChat(row)) mark(hub,row.self,'chatIds',row.chatId)
}

function visible(hub,self,rows,key){
  const held=hub.data.cloud?.localWork?.[key]
  if(!held?.length || inApp(hub,self)) return rows
  const ids=new Set(held)
  return rows.filter(row=>!ids.has(row.id))
}
export function visibleNotes(hub,self){
  const rows=visible(hub,self,ownNotes(hub),'noteIds')
  // A row can be withheld before the list names it. Only the adapter's notes say so.
  return hub.adapters?.notes && !inApp(hub,self)?rows.filter(row=>!row.withheld):rows
}
export function visibleWorkflows(hub,self){
  return visible(hub,self,plans(hub,'workflows',self),'workflowIds')
}

// What the page by its door or a run by the engine writes while signed out is held back too: they know no sign-in.
// save() calls this before it writes the file, so the save that signs in again holds those rows first. Notes are
// named by the adapter of notes, saved workflows, goals and schedules by that of the workflows (Contract 5.18, 8).
export function markWritten(hub){
  const {cloud}=hub.data,ways=[hub.adapters?.notes,hub.adapters?.workflows].filter(Boolean)
  if(!ways.length || !cloud || !cloud.signedOut && cloud.notesFrom===undefined) return
  const found=ways.map(way=>way.written(cloud.notesFrom??null))
  if(found.some(one=>!one)) return
  if(cloud.notesFrom!==undefined){
    let work=null
    for(const {ids:noteIds,workflowIds,goalIds,scheduleIds} of found)
      for(const [key,ids] of Object.entries({noteIds,workflowIds,goalIds,scheduleIds})){
        if(!ids?.length) continue
        const now=work??localInventory(hub,cloud.localWork)
        const added=ids.filter(id=>!now[key].includes(id))
        if(added.length) work={...now,[key]:[...now[key],...added],reviewed:false}
      }
    if(work) cloud.localWork=work
  }
  if(cloud.signedOut) cloud.notesFrom=Math.max(...found.map(one=>one.n))
  else delete cloud.notesFrom
}

// A dialog from an earlier login must not authorize a later one, even
// when the same registration and same rows are still on this computer.
const epochs=new WeakMap(),noteVersions=new WeakMap()
function noteVersion(note){
  // The attachment list is replaced on every file addition or removal.
  const saved=noteVersions.get(note)
  const {text,attachments,draft,published}=note
  if(saved && saved.text===text && saved.attachments===attachments &&
     saved.draft===draft && saved.published===published) return saved.hash
  const hash=createHash('sha256').update(JSON.stringify([text,attachments,draft,published])).digest('base64url')
  noteVersions.set(note,{text,attachments,draft,published,hash})
  return hash
}
export function localWorkStatus(hub,pool){
  const {cloud,devices,chatRuns}=hub.data
  if(!cloud.localWork || !Object.values(cloud.localWork).some(ids=>ids?.length)) return
  const work=localInventory(hub,cloud.localWork)
  const {chatIds,noteIds,workflowIds,goalIds,scheduleIds,reviewed}=work
  if(!chatIds.length && !noteIds.length && !workflowIds.length && !goalIds.length && !scheduleIds.length) return
  if(!epochs.has(cloud)) epochs.set(cloud,randomBytes(32))
  const recipients=devices.filter(d=>d.cloudPin && d.accountId==='owner').map(d=>d.id)
  const digest=createHash('sha256').update(epochs.get(cloud))
    .update(JSON.stringify([cloud.machineId,pool,recipients,work]))
  const heldChats=new Set(chatIds),heldNotes=new Set(noteIds)
  const chats=engineChats(hub)
  if(chats===undefined){
    for(const row of chatRuns||[]) if(localChat(row) && heldChats.has(row.chatId))
      digest.update(JSON.stringify([row.turnId,row.state]))
  }else for(const {chatId,turns} of chats||[]) if(heldChats.has(chatId))
    digest.update(JSON.stringify([chatId,turns]))
  for(const note of ownNotes(hub)||[]) if(heldNotes.has(note.id))
    digest.update(JSON.stringify([note.id,note.updatedAt,note.createdAt,noteVersion(note)]))
  const heldWorkflows=new Set(workflowIds),heldGoals=new Set(goalIds),heldSchedules=new Set(scheduleIds)
  for(const w of plans(hub,'workflows')) if(heldWorkflows.has(w.id))
    digest.update(JSON.stringify([w.id,w.version]))
  for(const g of plans(hub,'goals')) if(heldGoals.has(g.id))
    digest.update(JSON.stringify([g.id,g.turnId,g.target,g.brief,g.state]))
  for(const s of plans(hub,'schedules')) if(heldSchedules.has(s.id))
    digest.update(JSON.stringify([s.id,s.name,s.firstAt,s.nextAt,s.cadence,s.minutes,s.timeZone,s.status,s.template?.target,s.template?.brief]))
  return {chats:chatIds.length,notes:noteIds.length,workflows:workflowIds.length,goals:goalIds.length,
    schedules:scheduleIds.length,reviewed,revision:digest.digest('base64url')}
}
