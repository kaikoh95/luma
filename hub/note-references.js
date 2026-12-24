import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {notesOffline,visibleNotes} from './local-work.js'
import {canAttach} from './note-files.js'
import {item} from './note-item.js'

// Resolve a selection against the same visible revision that the picker showed.
// Neither a filename nor an attachment ID from prompt text authorizes a read.
export async function readNoteReferences(hub,self,revisions){
  const adapter=hub.adapters?.notes
  requireThat(self===baseId || canAttach(hub,self),403,'Open the owner workspace to use this note.')
  requireThat(!notesOffline(hub),503,'coordinator_offline')
  const wanted=new Set(revisions),found=new Map()
  for(const note of visibleNotes(hub,self)){
    const {version}=item('notes',note)
    if(wanted.has(version)) found.set(version,note)
    if(found.size===wanted.size) break
  }
  requireThat(found.size===wanted.size,409,'A referenced note changed or was removed. Select it again.')
  let size=0
  const references=[]
  for(const version of revisions){
    const note=found.get(version),parts=[note.text],media=[]
    const fileRead=(fileId,data)=>adapter===undefined?hub.noteFiles.handle(hub,self,note,{fileId,...data}):
      adapter.handle(hub,self,{op:'attachment',kind:'notes',id:note.id,fileId,...data})
    for(const file of note.attachments||[]){
      size+=file.size
      requireThat(size<=12*1024*1024,413,'Select notes with up to 12 MiB of attachments per request.')
      requireThat((adapter||hub.noteFiles) && canAttach(hub,self),403,'Open the owner workspace to read note attachments.')
      const chunks=[]
      for(let offset=0;offset<file.size;){
        const part=await fileRead(file.id,{action:'read',offset})
        const chunk=Buffer.from(part.bytes,'base64url')
        requireThat(chunk.length && offset+chunk.length<=file.size,409,'Incomplete note attachment.')
        chunks.push(chunk)
        offset+=chunk.length
      }
      const bytes=Buffer.concat(chunks)
      parts.push(file.name)
      if(file.transcript){
        const {text}=await fileRead(file.id,{action:'transcript',revision:file.transcript.id})
        parts.push('Recording transcript\n'+text)
      }
      if(/^(image|audio|video)\/|^application\/pdf$/.test(file.mime)){
        media.push({mime:file.mime.split(';')[0],data:bytes.toString('base64')})
      }else{
        let text
        try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{}
        requireThat(text && !text.includes('\0'),415,'This attachment cannot be read as text. Choose a supported file.')
        parts.push(text)
      }
    }
    references.push({id:note.id,noteRevision:version,title:'Referenced note',text:parts.join('\n\n'),instruction:false,...(media.length?{media}:{})})
  }
  return references
}
