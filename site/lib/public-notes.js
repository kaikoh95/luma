import {randomBytes} from 'node:crypto'
import {mkdirSync,readdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {noteRows} from '../../web/note-lines.js'

export const publicNotePath='/workspace/public/notes/'
const slugPattern=/^[\w-]{24}$/
export function publicNoteRoute(path){
  const match=/^([\w-]{24})(?:\/part\/(?:([a-f0-9]{16})\/)?(0|[1-9][0-9]{0,4}))?$/.exec(path.slice(publicNotePath.length))
  if(path.startsWith(publicNotePath) && match) return {slug:match[1],revision:match[2],part:match[3]===undefined?undefined:Number(match[3])}
}
const escape=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
function preview(text){
  const lines=text.split(/\r?\n/).filter(line=>line.trim())
  const plain=value=>value.replace(/!?(?:\[([^\]]*)\]\([^)]*\))/g,'$1').replace(/^[#>*\s]+|[\x60*_]/g,'').trim()
  const title=plain(lines[0]||'').slice(0,100).toWellFormed()||'Shared note'
  const description=plain((lines.slice(1).join(' ')||title).replace(/\s+/g,' ')).slice(0,160).toWellFormed()
  return {title,description}
}
function chunks(text){
  const sections=[]
  let start=0,count=0
  const rows=Array.from(noteRows(text))
  for(const [i,row] of rows.entries()){
    if((count>=40 || row.offset-start>=12_000) && (!row.fenced || row.opensFence) &&
       !(row.raw.includes('|') && rows[i-1]?.raw.includes('|'))){
      sections.push(text.slice(start,row.offset))
      start=row.offset
      count=0
    }
    count++
  }
  sections.push(text.slice(start))
  return sections
}
export function notesStore(storage){
  return {
    read:slug=>storage.read(slug),
    manage(op,source,text){
      const slug=storage.find(source)
      if(op==='publicNoteStatus') return {slug:slug||null}
      if(op==='revokePublicNote'){
        if(slug) storage.remove(slug,source)
        return {slug:null}
      }
      const id=slug||randomBytes(18).toString('base64url')
      // A public snapshot includes note text, without private workspace reference IDs.
      const value=text.replace(/@Universe\[(?:system|[a-f0-9-]{36})(?:;[^\]\r\n]*)?\]/gi,'[Universe reference]')
      const metadata=preview(value)
      const heading=/^#[ \t]+([^\r\n]+)(?:\r\n?|\n|$)/.exec(value)
      const body=heading?.[1].trim()===metadata.title?value.slice(heading[0].length):value
      storage.write(id,source,{...metadata,revision:randomBytes(8).toString('hex'),parts:chunks(body)})
      return {slug:id}
    }
  }
}
export function sqlitePublicNotes(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS luma_public_notes (slug TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, payload TEXT NOT NULL)')
  return notesStore({
    read:id=>{const row=[...sql.exec('SELECT payload FROM luma_public_notes WHERE slug=?',id)][0];return row && JSON.parse(row.payload)},
    find:source=>[...sql.exec('SELECT slug FROM luma_public_notes WHERE source=?',source)][0]?.slug,
    write:(id,source,row)=>sql.exec('INSERT INTO luma_public_notes(slug,source,payload) VALUES (?,?,?) ON CONFLICT(source) DO UPDATE SET payload=excluded.payload',id,source,JSON.stringify(row)),
    remove:id=>sql.exec('DELETE FROM luma_public_notes WHERE slug=?',id)
  })
}
export function filePublicNotes(dir){
  const folder=join(dir,'public-notes')
  mkdirSync(folder,{recursive:true,mode:0o700})
  const sources=new Map(),ids=new Map()
  for(const name of readdirSync(folder)){
    const match=/^([\w-]{24})\.([a-f0-9]{64})\.json$/.exec(name)
    if(match){sources.set(match[2],match[1]);ids.set(match[1],match[2])}
  }
  const path=(id,source)=>join(folder,id+'.'+source+'.json')
  return notesStore({
    read:id=>slugPattern.test(id) && ids.has(id)?JSON.parse(readFileSync(path(id,ids.get(id)),'utf8')):undefined,
    find:source=>sources.get(source),
    write(id,source,row){
      const target=path(id,source),temp=target+'.'+randomBytes(8).toString('hex')
      writeFileSync(temp,JSON.stringify(row),{flag:'wx',mode:0o600})
      try{renameSync(temp,target)}catch(error){unlinkSync(temp);throw error}
      sources.set(source,id)
      ids.set(id,source)
    },
    remove(id,source){
      unlinkSync(path(id,source))
      sources.delete(source)
      ids.delete(id)
    }
  })
}
export function publicNoteResponse(store,route,{origin,template}){
  const note=store.read(route.slug)
  if(!note) return {status:404,type:'text/plain; charset=utf-8',body:'This shared note is unavailable.'}
  if(route.part!==undefined){
    if(route.revision && route.revision!==note.revision) return {status:409,type:'text/plain; charset=utf-8',body:'This note was updated. Reload to view the latest version.'}
    if(note.parts[route.part]===undefined) return {status:404,type:'text/plain; charset=utf-8',body:'This section is unavailable.'}
    return {status:200,type:'application/json; charset=utf-8',body:JSON.stringify({text:note.parts[route.part],revision:note.revision,next:route.part+1<note.parts.length})}
  }
  const fields={TITLE:escape(note.title),DESCRIPTION:escape(note.description),URL:origin+publicNotePath+route.slug}
  const body=template.replace(/__(TITLE|DESCRIPTION|URL)__/g,(_,key)=>fields[key])
  return {status:200,type:'text/html; charset=utf-8',body}
}
