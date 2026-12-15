import {createHash,randomUUID} from 'node:crypto'
import {noteWriter,previewNote} from './note-writing.js'
import {requireThat} from './core.js'

// Only the coordinator's built-in Luma items. Project explicit fields and page
// the response so unrelated records and large histories never enter the relay.
const size=10
const stamp=row=>createHash('sha256').update(JSON.stringify(row)).digest('base64url')
function item(kind,row){
  const data=kind==='notes'
    ? {id:row.id,text:row.text,createdAt:row.createdAt,updatedAt:row.updatedAt}
    : {id:row.id,seconds:row.seconds,endsAt:row.endsAt}
  return {...data,version:stamp(data)}
}
function pageIndex(value){
  requireThat(value===undefined || (Number.isSafeInteger(value) && value>=0),400,'Choose a valid page.')
  return value??0
}
function page(rows,index,kind){
  const n=Math.min(index,Math.max(0,Math.ceil(rows.length/size)-1))
  return {index:n,items:rows.slice(n*size,(n+1)*size).map(row=>item(kind,row))}
}
export function handleOrganizer(hub,self,data,metrics){
  requireThat(hub.identity(self).id==='owner',403,'Only the pool owner can manage the coordinator’s notes and timers.')
  requireThat(data && typeof data==='object' && !Array.isArray(data),400,'Choose an organizer action.')
  const {kind,op,id,text,seconds,version}=data
  if(op==='insights') return previewNote(hub,self,data,metrics)
  if(op==='draft'){
    const note=id!==undefined && hub.data.notes.find(row=>row.id===id)
    requireThat(id===undefined || note,404,'This note is no longer available.')
    return {writing:noteWriter(hub,self),...(note?{note:item('notes',note)}:{})}
  }
  let notePage=pageIndex(data.notePage),timerPage=pageIndex(data.timerPage)
  const now=Date.now()
  if(op!=='list'){
    requireThat(kind==='notes' || kind==='timers',400,'Choose notes or timers.')
    requireThat(['create','edit','remove'].includes(op),400,'Choose a supported organizer action.')
    const rows=hub.data[kind]
    const index=op==='create'?-1:rows.findIndex(row=>row.id===id)
    if(op!=='create'){
      requireThat(typeof id==='string' && index>=0,404,'This item no longer exists. Refresh the organizer.')
      requireThat(version===item(kind,rows[index]).version,409,'This item changed on another device. Refresh and check it before continuing.')
    }
    if(op==='remove') rows.splice(index,1)
    else if(kind==='notes'){
      requireThat(typeof text==='string' && text.trim() && text.length<=5000,400,'Write a note of up to 5,000 characters.')
      const time=new Date(now).toISOString()
      if(op==='edit') Object.assign(rows[index],{text:text.trim(),updatedAt:time})
      else {
        rows.unshift({id:randomUUID(),text:text.trim(),createdAt:time})
        notePage=0
      }
    }else{
      requireThat(Number.isInteger(seconds) && seconds>=1 && seconds<=86400,400,'Choose a timer between one second and 24 hours.')
      // Restart with a new ID so the native notification is cancelled and replaced.
      if(op==='edit') rows.splice(index,1)
      rows.unshift({id:randomUUID(),seconds,endsAt:now+seconds*1000})
      timerPage=0
    }
    hub.save()
  }
  const notes=page(hub.data.notes,notePage,'notes')
  const timers=page(hub.data.timers,timerPage,'timers')
  return {now,writing:noteWriter(hub,self),pageSize:size,notes:notes.items,notePage:notes.index,totalNotes:hub.data.notes.length,
    timers:timers.items,timerPage:timers.index,totalTimers:hub.data.timers.length}
}
