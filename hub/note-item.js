import {createHash} from 'node:crypto'

const stamp=row=>createHash('sha256').update(JSON.stringify(row)).digest('base64url')
export function item(kind,row,includeFiles=true){
  const data=kind==='notes'
    ? {id:row.id,text:row.text,createdAt:row.createdAt,updatedAt:row.updatedAt}
    : {id:row.id,seconds:row.seconds,endsAt:row.endsAt}
  // Legacy notes are already published. Preserve their optimistic versions.
  if(kind==='notes' && row.draft===true){
    data.draft=true
    data.hasPublished=!!row.published
  }
  if(kind==='notes' && row.pinned===true) data.pinned=true
  if(kind==='notes' && row.attachments?.length) data.attachments=row.attachments.map(
    ({id,name,kind,mime,size,fingerprint,anchor,sound,duration,transcript})=>({id,name,kind,mime,size,fingerprint,
      ...(sound===undefined?{}:{sound,duration}),...(transcript?{transcript:transcript.id}:{}),
      ...(anchor===undefined?{}:{anchor})}))
  const version=stamp(data)
  if(!includeFiles) delete data.attachments
  return {...data,version}
}
