// Contract 5.9, THE PORT: the model port of Contract E over the adapters. Whatever an adapter does, a call ends with
// exactly one terminal event, or with none once the caller's signal has ended it.
const SILENCE=90000, DELTA_BYTES=512*1024, KEPT=64, KEPT_MS=600000
// The refusals that say something about the route itself, and which of its values they put in doubt.
const MARKS={signed_out:'ready',unavailable:'available'}
// The programs and a paired machine answer whole, with no delta before it, so their own time bounds them and the silence
// does not: a program its 120 s, a paired call its lease and its host's port. ADAPTER has no field that says so.
const WHOLE=new Set(['codex','claude','gemini-cli'])
// What ends the wait for an adapter's next event in its place.
const CUT=Symbol('cut')

const refused=(code,retryAfter=null)=>({type:'refused',code,retryAfter})

export function createModels({adapters,own,clock,failed}){
  const replies=new Map(), inHand=new Set()
  let closed=false

  const keep=(call,{text,use})=>{
    replies.delete(call)
    replies.set(call,{at:clock.now(),reply:structuredClone({text,use})})
    if(replies.size>KEPT) replies.delete(replies.keys().next().value)
  }
  const kept=call=>{
    const held=replies.get(call)
    return held && clock.now()-held.at<KEPT_MS?structuredClone(held.reply):null
  }
  const mark=(route,code)=>{
    // A mark that cannot be written changes nothing about how the call ends.
    try{ if(Object.hasOwn(MARKS,code)) failed(route.id,MARKS[code]) }catch{}
  }
  // A route on another machine is the paired adapter's, and no route of this one is.
  const adapterFor=route=>route.host!==own()?adapters.paired:
    route.provider!=='paired' && Object.hasOwn(adapters,route.provider)?adapters[route.provider]:undefined

  async function* call(spec,signal){
    if(signal?.aborted) return
    if(closed){ yield refused('unavailable'); return }
    const adapter=spec.purpose==='reasoning-only'?adapterFor(spec.route):undefined
    if(!adapter){ yield refused('unsupported'); return }

    const ended=new AbortController()
    let wake
    const cut=new Promise(resolve=>{ wake=resolve })
    // The wait is left first, so that nothing the adapter does about its signal is taken as an event.
    const end=()=>{ wake(CUT); ended.abort() }
    signal?.addEventListener('abort',end,{once:true})
    inHand.add(end)

    const whole=spec.route.host!==own() || WHOLE.has(spec.route.provider)
    let iterator, usage=null, last={type:'lost'}, bytes=0
    try{
      iterator=adapter.ask(spec,{signal:ended.signal})[Symbol.asyncIterator]()
      for(;;){
        const quiet=new AbortController()
        if(!whole)
          clock.sleep(SILENCE,quiet.signal).then(()=>{ if(!quiet.signal.aborted) end() })
        let next
        try{ next=await Promise.race([cut,iterator.next()]) }
        finally{ quiet.abort() }
        if(next===CUT || next.done) break
        const event=next.value
        if(event.type==='usage') usage=event
        else if(event.type==='delta'){
          bytes+=Buffer.byteLength(event.text)
          if(bytes>DELTA_BYTES){ last=refused('too_large'); break }
          yield {type:'delta',text:event.text}
          if(signal?.aborted) return
        }
        else if(event.type==='reply'){
          keep(spec.call,event)
          last={type:'reply',text:event.text,use:event.use}
          break
        }
        // Only these three fields go on: no word of an error body may.
        else if(event.type==='refused'){
          last=refused(event.code,event.retryAfter??null)
          mark(spec.route,event.code)
          break
        }
        else if(event.type==='lost') break
      }
    }catch{
      last={type:'lost'}
    }finally{
      signal?.removeEventListener('abort',end)
      inHand.delete(end)
      ended.abort()
      // Not awaited: an adapter that never answers would hold the call.
      try{ iterator?.return?.()?.catch(()=>{}) }catch{}
    }

    if(signal?.aborted) return
    if(usage){
      yield usage
      if(signal?.aborted) return
    }
    yield last
  }

  function close(){
    closed=true
    for(const end of inHand) end()
    replies.clear()
  }

  return Object.freeze({call,kept,close})
}
