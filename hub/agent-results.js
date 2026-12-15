// Keep each page a complete JSON value within this provider's observation
// budget. Materialize only the visible records, even for a large note library.
import {requireThat} from './core.js'

export function resultPage(key,items,offset=0,budget=1250,project=value=>value){
  requireThat(Number.isSafeInteger(offset) && offset>=0,400,'Use a nonnegative offset from nextOffset.')
  const rows=[]
  let total=0,used=128,full=false
  for(const item of items){
    if(total++<offset || full) continue
    const row=project(item)
    const size=JSON.stringify(row).length+1
    if(used+size>budget){
      requireThat(rows.length,422,'A matching item is too large. Try a narrower search.')
      full=true
      continue
    }
    rows.push(row)
    used+=size
  }
  requireThat(offset===0 || offset<total,400,'The results changed. Start this search again without offset.')
  const end=offset+rows.length
  return {
    text:JSON.stringify({total,offset,...(end<total?{nextOffset:end}:{}),[key]:rows}),
    detail:total?(offset+1)+'–'+end+' of '+total:'No matches'
  }
}

// Return just enough text around a literal match to identify its context.
// Find the index in the original string so Unicode case folding cannot move it.
export function* noteMatches(notes,query){
  const escaped=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const phrase=new RegExp(escaped,'iu')
  for(const note of notes){
    const at=note.text.search(phrase)
    if(at!==-1) yield {text:note.text,at}
  }
}

export function noteExcerpt({text,at}){
  const from=Math.min(Math.max(0,at-100),Math.max(0,text.length-360))
  const part=text.slice(from,from+360).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'')
  return (from?'…':'')+part.replace(/[\p{C}]/gu,' ')+(from+360<text.length?'…':'')
}
