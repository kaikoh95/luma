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
  const references=[]
  for(const version of revisions){
    // Row 14: a mention of the whole note sends its text and its transcripts. A picture, a recording, a video or a
    // file goes only when it is ticked, as a picked file of the turn, and never from here.
    const note=found.get(version),parts=[note.text]
    const fileRead=(fileId,data)=>adapter===undefined?hub.noteFiles.handle(hub,self,note,{fileId,...data}):
      adapter.handle(hub,self,{op:'attachment',kind:'notes',id:note.id,fileId,...data})
    for(const file of note.attachments||[]){
      if(!file.transcript) continue
      requireThat((adapter||hub.noteFiles) && canAttach(hub,self),403,'Open the owner workspace to read note attachments.')
      const {text}=await fileRead(file.id,{action:'transcript',revision:file.transcript.id})
      parts.push(file.name,'Recording transcript\n'+text)
    }
    references.push({id:note.id,noteRevision:version,title:'Referenced note',text:parts.join('\n\n'),instruction:false})
  }
  return references
}
