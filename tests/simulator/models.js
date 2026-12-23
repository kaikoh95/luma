// The model port of Contract E over a script (Contract P). A line is picked by the call's purpose and by nth,
// counted in this instance. Its `case` is not read.
import {createHash} from 'node:crypto'
import {playerOf} from './evidence.js'

const sha=text=>'sha256:'+createHash('sha256').update(text).digest('hex')

export function models(script,{clock,schedule}={}){
  const faults=playerOf(schedule), counts=new Map(), kept=new Map(), seen=[], texts=[], unscripted=[]
  const whole=line=>({type:'reply',text:line.text,use:structuredClone(line.use??[])})

  // What the call does to the script and the record happens here, when it is made. The events follow.
  function call(request,signal){
    seen.push({call:request.call,route:structuredClone(request.route),
      parts:request.parts.map(part=>({name:part.name,bytes:Buffer.byteLength(part.text),sha:sha(part.text)})),
      tools:request.tools.map(tool=>tool.name)})
    texts.push(JSON.stringify(request))
    const row=faults.play('hub-model','call')
    // a dropped request never reached the model, so it takes no line
    if(row?.what==='drop-request') return play(row,null,signal)
    const nth=(counts.get(request.purpose)??0)+1
    counts.set(request.purpose,nth)
    const line=script.find(one=>one.for.purpose===request.purpose && one.for.nth===nth)
    if(!line) unscripted.push({call:request.call,purpose:request.purpose,nth})
    else if(line.kept) kept.set(request.call,whole(line))
    return play(row,line,signal,request.purpose+' '+nth)
  }

  async function* play(row,line,signal,which){
    if(line===null){ if(!signal?.aborted) yield {type:'lost'}; return }
    if(!line) throw new Error('There is no script line for model call '+which+'.')
    if(row?.what==='delay') await clock?.sleep(row.ms,signal)
    if(line.ms && !signal?.aborted) await clock?.sleep(line.ms,signal)
    if(signal?.aborted) return
    const lost=line.answer==='lost' || row?.what==='drop-reply' || row?.what==='cut'
    const events=(line.deltas??[]).map(text=>({type:'delta',text}))
    if(lost) events.push({type:'lost'})
    else{
      // a refusal with no usage reported is the one that is tried again (Contract E, RETRY)
      if(line.usage) events.push({type:'usage',...line.usage})
      if(line.answer==='refused') events.push({type:'refused',code:line.code??'limit_reached',retryAfter:line.retryAfter})
      else events.push(line.answer==='invalid'?{...whole(line),text:''}:whole(line))
    }
    for(const event of events){
      if(signal?.aborted) return
      yield event
    }
  }

  return {
    call,
    kept:id=>structuredClone(kept.get(id)??null),
    seen:()=>structuredClone(seen),
    has(canary){
      const inside=JSON.stringify(canary).slice(1,-1)
      return texts.some(text=>text.includes(inside))
    },
    unscripted:()=>structuredClone(unscripted)
  }
}
