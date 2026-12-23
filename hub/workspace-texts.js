// Contract 5.11, 2 and Contract 4G, EARLIER TEXTS. Pure functions over strings, rows and a view.
//
// The text of a texts row prev_<operation> is the whole body before that edit. A row with a span has none: its span
// makes it from the body that the edit made. start and end are places in body.text of that body, and span.text is the
// JSON of [the text that stood there, the other fields of the earlier body, its block index as [head, tail, middle]
// over that of the later one, or null where either has none]. Nothing else of the later body is used: the finish of an
// upload changes its files and its time and keeps no text, and must not break the walk back.
import {createHash} from 'node:crypto'
import {sha} from './engine-identity.js'
import {canonical} from '../web/workspace-crypto.js'

const spansInARow=31
const isObject=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const isText=value=>typeof value==='string'
// Over the quoted string, so that no two texts share the bytes: a lone surrogate is written out.
const textSha=text=>createHash('sha256').update(JSON.stringify(text)).digest('hex')
const bytesSha=text=>sha(Buffer.from(text))

// The one span between the equal head and the equal tail, in UTF-16 units.
function cut(before,after){
  const most=Math.min(before.length,after.length)
  let start=0, tail=0
  while(start<most && before[start]===after[start]) start++
  while(tail<most-start && before[before.length-1-tail]===after[after.length-1-tail]) tail++
  return {start, end:before.length-tail, text:after.slice(start,after.length-tail)}
}
const inside=(text,{start,end})=>Number.isInteger(start) && Number.isInteger(end) && start>=0 && start<=end && end<=text.length
const splice=(text,span)=>text.slice(0,span.start)+span.text+text.slice(span.end)

export const spanOf=(before,after)=>({of:textSha(before), ...cut(before,after), sha:textSha(after)})

export function fromSpan(before,span){
  if(!span || !isText(span.text) || !inside(before,span) || span.of!==textSha(before)) return null
  const after=splice(before,span)
  return span.sha===textSha(after) ? after : null
}

// ---------------------------------------------------------------- the block index as a difference
function blocksOf(from,to){
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  const most=Math.min(from.length,to.length)
  let head=0, tail=0
  while(head<most && equal(from[head],to[head])) head++
  while(tail<most-head && equal(from[from.length-1-tail],to[to.length-1-tail])) tail++
  return [head, tail, to.slice(head,to.length-tail)]
}

function spanOfBody(before,after){
  const {text,...rest}=before
  let blocks=null
  if(Array.isArray(before.blocks) && Array.isArray(after.blocks)){
    blocks=blocksOf(after.blocks,before.blocks)
    delete rest.blocks
  }
  const {start,end,text:replaced}=cut(after.text,text)
  return {start, end, text:JSON.stringify([replaced,rest,blocks])}
}

// The earlier body, or null where the span does not fit the later one.
function bodyFrom(later,span){
  let parts
  try{ parts=JSON.parse(span.text) }catch{ return null }
  const [text,rest,blocks]=Array.isArray(parts) ? parts : []
  if(!isText(text) || !isObject(rest) || !isText(later.text) || !inside(later.text,span)) return null
  const body={...rest, text:splice(later.text,{...span, text})}
  if(blocks===null) return body
  const [head,tail,middle]=Array.isArray(blocks) ? blocks : []
  if(!Array.isArray(later.blocks) || !Array.isArray(middle) || !inside(later.blocks,{start:head, end:later.blocks.length-tail}))
    return null
  body.blocks=[...later.blocks.slice(0,head), ...middle, ...later.blocks.slice(later.blocks.length-tail)]
  return body
}

// ---------------------------------------------------------------- the history of one item
// The texts that were kept, newest first, as {revision, kept}: the revision is the one that the edit made. An edit that
// made none, such as a discard, bears a revision too and has no text. The engine names its text without 'op_'.
function history(view,id){
  const found=new Map()
  for(const edit of view.rows('edits')){
    if(edit.item!==id || edit.outcome!=='applied' && edit.outcome!=='merged') continue
    const kept=view.text('prev_'+edit.id) ?? view.text('prev_'+edit.id.replace(/^op_/,''))
    if(kept) found.set(edit.revision,kept)
  }
  return [...found].map(([revision,kept])=>({revision,kept})).sort((a,b)=>b.revision-a.revision)
}

export function pack(view,{id,operation,before,after}){
  const text=canonical(before.body)
  const whole={id:'prev_'+operation, author:before.author, text, bytes:Buffer.byteLength(text), sha:bytesSha(text),
    span:null}
  if(after.status==='deleted' || !isText(before.body.text) || !isText(after.body.text)) return whole
  const kept=history(view,id)
  if(kept.length>=spansInARow && kept.slice(0,spansInARow).every(one=>one.kept.span)) return whole
  const span=spanOfBody(before.body,after.body)
  return Buffer.byteLength(JSON.stringify(span))<whole.bytes/2 ? {...whole, text:null, span} : whole
}

export function textAt(view,{id,revision}){
  const row=view.row('notes',id) ?? view.row('media',id)
  if(!row) return null
  if(revision===row.revision) return {body:row.body, revision}
  const later=history(view,id).filter(one=>one.revision>revision).reverse()
  if(later[0]?.revision!==revision+1) return null
  // Back from the next whole text, or from the present row, one span at a time.
  const end=later.findIndex(one=>!one.kept.span)
  const spans=end<0 ? later : later.slice(0,end)
  let body=row.body, text=null
  if(end>=0){
    text=later[end].kept.text
    if(!isText(text)) return null
    try{ body=JSON.parse(text) }catch{ return null }
  }
  for(let k=spans.length-1;k>=0 && body;k--) body=bodyFrom(body,spans[k].kept.span)
  if(!body) return null
  if(spans.length) text=canonical(body)
  return bytesSha(text)===later[0].kept.sha ? {body,revision} : null
}
