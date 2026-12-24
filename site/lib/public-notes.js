import {randomBytes} from 'node:crypto'
import {mkdirSync,readdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {noteRows} from '../../web/note-lines.js'
import {parse as references,plain as referenceLabels} from '../../web/references.js'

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
const hideUniverse=text=>text.replace(/@Universe\[(?:system|[a-f0-9-]{36})(?:;[^\]\r\n]*)?\]/gi,'[Universe reference]')

// Under every setting a v1 reference goes out as its label: its address holds private IDs.
// What parse does not match, or a stored title that was cut short, loses the address alone.
function withoutForms(text){
  let out='',at=0
  for(const {start,end,raw,form} of references(text)){
    if(form==='today') continue
    out+=text.slice(at,start)+referenceLabels(raw)
    at=end
  }
  return (out+text.slice(at)).replace(/\]\(luma:ref\/[^)\r\n]*(?:\)|$)/g,']')
}
// The switches of Contract 5.11, at today's way. A change of one is Kai's.
function switches({publicBlocks='today',diagramReader='whole'}={}){
  if(!['today','list'].includes(publicBlocks) || !['whole','labels'].includes(diagramReader)) throw Error('invalid_switch')
  const list=publicBlocks==='list',labels=diagramReader==='labels'
  return {list,labels,on:list || labels,name:publicBlocks+'/'+diagramReader}
}
// What goes out with publicBlocks list. A table is lines of text. A Luma block that the
// read renderer does not draw is 'unknown' and stays back.
const listedBlocks=new Set(['text','code','diagram'])
function* publicSegments(text){
  const rows=Array.from(noteRows(text))
  const at=i=>rows[i]?.offset??text.length
  let start=0
  for(let i=0;i<rows.length;i++){
    if(!rows[i].opensFence) continue
    let end=i+1
    while(end<rows.length && !rows[end].closesFence) end++
    if(at(i)>start) yield {type:'text',value:text.slice(start,at(i))}
    const info=rows[i].raw.trimStart().replace(/^(?:\x60{3,}|~{3,})[ \t]*/,'').toLowerCase()
    const drawn=rows[i].raw==='\x60\x60\x60luma-diagram' && rows[end]?.raw==='\x60\x60\x60'
    start=at(end+1)
    yield {type:drawn?'diagram':info.startsWith('luma')?'unknown':'code',drawing:info.startsWith('luma-diagram'),
      value:text.slice(at(i),start),rows:rows.slice(i,end+1)}
    i=end
  }
  if(start<text.length) yield {type:'text',value:text.slice(start)}
}
// The rows of web/diagram.js, without importing its page code.
const shapeHead=/^[A-Z][0-9]{0,2} (?:(?:line|arrow) (?:[A-Z][0-9]{0,2}|\d{1,3},\d{1,3}) (?:--|->) (?:[A-Z][0-9]{0,2}|\d{1,3},\d{1,3})(?: via \d{1,3},\d{1,3})?|(?:box|text|oval|circle|diamond|human|luma|machine|phase|result)(?: \d{1,3}){4}(?: (?:macos|windows|linux|ios|ipados|android))?) $/
const shapeText=/^("(?:[^"\\]|\\.)*")(?: instructions ("(?:[^"\\]|\\.)*"))?[ \t]*$/
function shapeRow(raw,{list,labels}){
  const start=raw.indexOf('"'),head=raw.slice(0,start)
  const text=start>0 && shapeHead.test(head) && shapeText.exec(raw.slice(start))
  if(!text) return null
  const quoted=value=>{
    const words=JSON.parse(value)
    return JSON.stringify(list?hideUniverse(referenceLabels(words)):words)
  }
  try{return head+quoted(text[1])+(labels || !text[2]?'':' instructions '+quoted(text[2]))}
  catch{return null}
}
// A drawing with a row that cannot be read goes out empty: the reader shows it as unavailable.
function diagramBlock({value,rows},mode){
  const shapes=rows.slice(2,-1).map(row=>shapeRow(row.raw,mode))
  const readable=rows[1].raw==='canvas 960 600' && shapes.every(row=>row!==null)
  const lines=[rows[0].raw,...(readable?[rows[1].raw,...shapes]:[]),rows.at(-1).raw]
  const eol=value.slice(rows[0].raw.length,rows[1].offset-rows[0].offset)
  return lines.join(eol)+value.slice(rows.at(-1).offset-rows[0].offset+rows.at(-1).raw.length)
}
function exported(text,mode){
  let out=''
  for(const segment of publicSegments(text)){
    if(mode.list?!listedBlocks.has(segment.type):segment.type==='unknown' && segment.drawing) continue
    if(segment.type==='diagram') out+=diagramBlock(segment,mode)
    else out+=mode.list?hideUniverse(referenceLabels(segment.value)):segment.value
  }
  return out
}
// A snapshot that was made under other switches, or that holds a v1 reference, is cut down again each time it is read.
function served(note,mode){
  if(!note) return note
  const cut=mode.on && note.as!==mode.name
  if(!cut && ![note.title,note.description,...note.parts].some(value=>value.includes('](luma:ref/'))) return note
  const clean=note.parts.map(withoutForms)
  const parts=cut?clean.map(part=>exported(part,mode)):clean,body=parts.join('')
  // Its title may be a heading that the parts no longer hold.
  const named=withoutForms(note.title)
  const title=preview(cut && mode.list?hideUniverse(referenceLabels(named)):named).title
  const {description}=preview(preview(body).title===title?body:title+'\n'+body)
  return {...note,title,description,parts}
}
export function notesStore(storage,settings){
  const mode=switches(settings)
  return {
    labels:mode.labels,
    read:slug=>served(storage.read(slug),mode),
    manage(op,source,text){
      const slug=storage.find(source)
      if(op==='publicNoteStatus') return {slug:slug||null}
      if(op==='revokePublicNote'){
        if(slug) storage.remove(slug,source)
        return {slug:null}
      }
      const id=slug||randomBytes(18).toString('base64url')
      // A public snapshot includes note text, without private workspace reference IDs.
      const clean=withoutForms(text)
      const value=mode.on?exported(mode.list?clean:hideUniverse(clean),mode):hideUniverse(clean)
      const metadata=preview(value)
      const heading=/^#[ \t]+([^\r\n]+)(?:\r\n?|\n|$)/.exec(value)
      const body=heading?.[1].trim()===metadata.title?value.slice(heading[0].length):value
      storage.write(id,source,{...metadata,revision:randomBytes(8).toString('hex'),parts:chunks(body),...(mode.on && {as:mode.name})})
      return {slug:id}
    }
  }
}
export function sqlitePublicNotes(sql,settings){
  sql.exec('CREATE TABLE IF NOT EXISTS luma_public_notes (slug TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, payload TEXT NOT NULL)')
  return notesStore({
    read:id=>{const row=[...sql.exec('SELECT payload FROM luma_public_notes WHERE slug=?',id)][0];return row && JSON.parse(row.payload)},
    find:source=>[...sql.exec('SELECT slug FROM luma_public_notes WHERE source=?',source)][0]?.slug,
    write:(id,source,row)=>sql.exec('INSERT INTO luma_public_notes(slug,source,payload) VALUES (?,?,?) ON CONFLICT(source) DO UPDATE SET payload=excluded.payload',id,source,JSON.stringify(row)),
    remove:id=>sql.exec('DELETE FROM luma_public_notes WHERE slug=?',id)
  },settings)
}
export function filePublicNotes(dir,settings){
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
  },settings)
}
export function publicNoteResponse(store,route,{origin,template}){
  const note=store.read(route.slug)
  if(!note) return {status:404,type:'text/plain; charset=utf-8',body:'This shared note is unavailable.'}
  if(route.part!==undefined){
    if(route.revision && route.revision!==note.revision) return {status:409,type:'text/plain; charset=utf-8',body:'This note was updated. Reload to view the latest version.'}
    if(note.parts[route.part]===undefined) return {status:404,type:'text/plain; charset=utf-8',body:'This section is unavailable.'}
    return {status:200,type:'application/json; charset=utf-8',body:JSON.stringify({text:note.parts[route.part],revision:note.revision,next:route.part+1<note.parts.length,...(store.labels && {labels:true})})}
  }
  const fields={TITLE:escape(note.title),DESCRIPTION:escape(note.description),URL:origin+publicNotePath+route.slug}
  const body=template.replace(/__(TITLE|DESCRIPTION|URL)__/g,(_,key)=>fields[key])
  return {status:200,type:'text/html; charset=utf-8',body}
}
