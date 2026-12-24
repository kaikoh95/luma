// The hub and each page hold a note whole in memory, and the hub keeps its earlier texts too. It crosses in parts,
// which hub/notes-door.js has room for. Writing previews have their own budget.
export const noteDocumentBytes=8*1024*1024
const noteEncoder=new TextEncoder()
export function noteWireBytes(text){
  return noteEncoder.encode(JSON.stringify(text)).byteLength
}
export function fitsNoteDocument(text){
  // A UTF-16 unit uses no more than six bytes in escaped JSON.
  return text.length<=(noteDocumentBytes-2)/6 || noteWireBytes(text)<=noteDocumentBytes
}
// Very long documents render in sections. This threshold only controls mounting the visual editor.
export const longNoteSource=text=>text.length>64_000 || text.split(/\r\n?|\n/,600).length===600

export const noteDocumentMessage='This note is over 8 MB. Split it into two notes.'
export const notePreviewRequest=data=>['insights','previewStart'].includes(data?.op) && typeof data.text==='string'
export const noteDocumentWrite=data=>data?.kind==='notes' && ['create','edit'].includes(data.op) &&
  typeof data.text==='string'

// Shared by the note editor, library and coordinator. Line numbers and
// offsets always refer to the original string, including CRLF and indentation.
export function* noteRows(text){
  let offset=0,line=0,fence=''
  for(const raw of text.split(/\r\n?|\n/)){
    const marker=/^[ \t]*(\x60{3,}|~{3,})/.exec(raw)
    const opensFence=!fence && !!marker, fenced=!!fence || !!marker
    if(marker){
      const run=marker[1]
      if(!fence) fence=run
      else if(run[0]===fence[0] && run.length>=fence.length && !raw.slice(marker[0].length).trim()) fence=''
    }
    let task
    if(!fenced){
      const prefix=/^([ \t]*(?:[-*][ \t]+)?\[)([ xX])\][ \t]+/.exec(raw)
      if(prefix){
        const title=raw.slice(prefix[0].length).trim()
        if(title) task={index:offset+prefix[1].length,checked:prefix[2]!==' ',text:title}
      }
    }
    yield {line,raw,offset,fenced,task,opensFence,closesFence:fenced && !fence}
    line++
    offset+=raw.length
    offset+=text[offset]==='\r' && text[offset+1]==='\n'?2:1
  }
}

export function noteLines(text){
  const tasks=[]
  for(const {line,task} of noteRows(text)){
    if(task) tasks.push({line,checked:task.checked,text:task.text})
  }
  return tasks
}

// Anchors refer to UTF-16 positions in the original note, just like the
// editor's selection. Keep old, unpositioned files out of the text.
export function moveNoteAnchor(anchor,before,after){
  if(!Number.isSafeInteger(anchor) || anchor<0 || anchor>before.length) return
  if(before===after) return anchor
  let start=0,end=before.length,next=after.length
  // Stop the prefix at the anchor so a new line starting with the same
  // letters can't steal the attachment from the unchanged suffix.
  while(start<anchor && start<next && before[start]===after[start]) start++
  while(end>start && next>start && before[end-1]===after[next-1]){end--;next--}
  // Typing a new line after a file leaves it on the line just completed.
  // Inserting a line before the original text moves the file with that text.
  if(anchor===start && (start===before.length || /[\r\n]/.test(before[start]))){
    const newline=after.slice(start,next).search(/[\r\n]/)
    if(newline>=0) return start+newline
  }
  return anchor>=end ? next+(anchor-end) : Math.min(anchor,next)
}

const fold=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()

// Only complete tags. A long tag cannot be matched through its prefix.
function* tags(text){
  for(const match of text.matchAll(/(?:^|[^\p{L}\p{N}\p{M}_#])(#[\p{L}\p{N}_][\p{L}\p{N}\p{M}_-]*)/gu)){
    if(match[1].length<=120) yield match
  }
}

export function noteTagSpans(text){
  return Array.from(tags(text),match=>({tag:match[1],offset:match.index+match[0].length-match[1].length}))
}

export function noteTags(text){
  const seen=new Map()
  for(const [,tag] of tags(text)){
    const key=fold(tag)
    if(!seen.has(key)) seen.set(key,tag)
  }
  return [...seen.values()]
}

// Compile only the small search query. Note contents are never interpreted as
// patterns, and matching keeps no per-note search index or excerpts.
export function noteSearch(query){
  const terms=new Set(),wanted=new Set()
  for(const part of query.trim().split(/\s+/u)){
    if(!part) continue
    const key=fold(part)
    if(!key) return ()=>false
    if(key.startsWith('#') && key.length>1) wanted.add(key)
    else terms.add(key)
  }
  return text=>{
    if(terms.size){
      const value=fold(text)
      for(const term of terms) if(!value.includes(term)) return false
    }
    if(!wanted.size) return true
    const missing=new Set(wanted)
    for(const [,tag] of tags(text)){
      missing.delete(fold(tag))
      if(!missing.size) return true
    }
    return false
  }
}
