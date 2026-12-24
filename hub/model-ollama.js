// Contract 5.9, THE ADAPTERS OVER HTTP, ollama: the Ollama on this machine and a saved address, by api/chat. A saved
// address that ends in /v1/ is called by chat completions, as today, and the compatible adapter does that.
// No list of models is asked for before a call. No word of an error that a server sends leaves this file.
import {post,records,names,use,prompt,maxOutput} from './model-wire.js'
import {count} from './model-anthropic.js'
import {createCompatible} from './model-compatible.js'

const refused=(code,retryAfter=null)=>({type:'refused',code,retryAfter})
const invalid=()=>new Error('invalid_answer')

const loopback=host=>host==='localhost' || host==='[::1]' || /^127(\.\d+){3}$/.test(host)

// Whether this route may use the address that open() gave. The Ollama of this machine is on loopback and by api/chat.
// A saved address was checked when it was saved, and its key goes over HTTPS or loopback alone.
function allowed(provider,{key},url){
  const near=loopback(url.hostname)
  if(provider!=='ollama-custom') return near && !url.pathname.endsWith('/v1/')
  return url.protocol==='https:' || !key || near
}

function request({route,parts,schema},tools){
  const {system,user}=prompt(parts)
  return {model:route.model,
    messages:[...(system?[{role:'system',content:system}]:[]),{role:'user',content:user}],
    stream:true,think:false,options:{num_predict:maxOutput},
    ...(tools.length?{tools:tools.map(({name,description,schema})=>
      ({type:'function',function:{name,description,parameters:schema}}))}:{}),
    ...(schema?{format:schema}:{})}
}

// The last record alone has the counts.
function usageOf(record){
  const usage={input:count(record.prompt_eval_count),cacheRead:count(record.prompt_eval_cached_count),
    cacheWrite:'unknown',output:count(record.eval_count),reasoning:'unknown'}
  return Object.values(usage).some(Number.isSafeInteger)?{type:'usage',...usage,source:'provider'}:null
}

export function createOllama({fetcher,open}){
  // Chat completions, for a saved address that ends in /v1/. The connection is the one read for this call. The name
  // is that of the server whose request has today's form: max_tokens.
  const chat=(spec,connection,signal)=>createCompatible('llamacpp',{fetcher,open:async()=>connection})
    .ask({...spec,route:{...spec.route,provider:'llamacpp'}},{signal})

  async function* ask(spec,{signal}){
    const {route}=spec
    let connection
    // open() rejects where the key may not be opened, and nothing is sent then.
    try{connection=await open(route.connection)}
    catch{
      if(!signal.aborted) yield refused('signed_out')
      return
    }
    if(signal.aborted) return
    const url=URL.parse(connection.base??'')
    if(!url || !allowed(route.provider,connection,url)){
      yield refused('unsupported')
      return
    }
    const offered=route.takes?.tools===true?spec.tools:[]
    if(url.pathname.endsWith('/v1/')){
      yield* chat({...spec,tools:offered},connection,signal)
      return
    }
    const tools=names(offered)
    let answer
    try{
      answer=await post({url:connection.base+'chat',body:request(spec,tools.out),signal,fetcher,
        headers:{accept:'application/x-ndjson',
          ...(route.provider==='ollama-custom' && connection.key?{authorization:'Bearer '+connection.key}:{})}})
      if(!answer.ok){
        yield refused(answer.code,answer.retryAfter)
        return
      }
      const calls=[]
      let text='',last=null
      for await(const record of records(answer.lines)){
        if(!record || typeof record!=='object' || record.error) throw invalid()
        const message=record.message
        for(const call of message?.tool_calls??[]) calls.push(call.function)
        const delta=message?.content
        const told=typeof delta==='string' && delta!==''
        if(told){
          text+=delta
          yield {type:'delta',text:delta}
        }
        if(record.done===true){
          last=record
          break
        }
        // Thinking, a tool use and a sign of life: the model is still working.
        if(!told) yield {type:'working'}
      }
      if(!last){
        yield {type:'lost'}
        return
      }
      const usage=usageOf(last)
      if(usage) yield usage
      const reason=last.done_reason
      if(reason!==undefined && reason!=='stop'){
        yield refused(reason==='length'?'too_long':'invalid_answer')
        return
      }
      const uses=[]
      for(const call of calls){
        const own=tools.back(call?.name)
        if(own===null){
          yield refused('tool_refused')
          return
        }
        uses.push({name:own,input:use(JSON.stringify(call.arguments??{}))})
      }
      yield {type:'reply',text,use:uses}
    }catch(error){
      if(signal.aborted) return
      yield ['invalid_answer','unavailable'].includes(error.message)?refused(error.message):{type:'lost'}
    }finally{
      answer?.close?.()
    }
  }
  return {ask}
}
