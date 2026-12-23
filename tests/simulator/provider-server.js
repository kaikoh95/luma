// THE FAKE SERVER of Contract 5.9: the five forms of a model provider on 127.0.0.1, by a script.
//
// script = [{answer, text, use:[{name,input}], usage, status, retryAfter, gapMs}], one entry for each request in
// turn. A request past the end gets status 500.
//   answer     'reply' the whole answer. 'length' the same, stopped by the provider's length limit. 'status' the
//              status, with text in its error body. 'cut' half of the answer, then the connection ends.
//              'oversize' more than 2 MiB. 'malformed' a 200 that is no answer. 'silent' a 200 and nothing more
//   use        tool calls under the names they have on the wire
//   usage      {input, cacheRead, cacheWrite, output, reasoning}, input with both cache counts and output with
//              reasoning. It is written in the provider's own fields, and a count left out is left out there
//   retryAfter the text of the header retry-after
//   gapMs      the wait between the events or lines of the answer
import {createServer} from 'node:http'
import {setTimeout as sleep} from 'node:timers/promises'

const origins={'https://api.openai.com':'openai','https://api.anthropic.com':'anthropic',
  'https://generativelanguage.googleapis.com':'gemini','https://api.x.ai':'xai'}
const ports={11434:'ollama',1234:'lmstudio',8080:'llamacpp'}
const loopback=new Set(['127.0.0.1','localhost','[::1]'])
const origin='x-made-up-origin'

const event=(data,name)=>(name?'event: '+name+'\n':'')+'data: '+JSON.stringify(data)+'\n\n'
const halves=text=>{
  const letters=[...text],middle=Math.ceil(letters.length/2)
  return [letters.slice(0,middle).join(''),letters.slice(middle).join('')].filter(Boolean)
}
// A sum or a difference of counts that is left out where the first is.
const less=(a,b=0)=>a===undefined?undefined:a-b

// Each form gives its answer as a list of pieces: one event or line each.
const writers={
  responses({text='',use=[],usage},{long}){
    const named=(type,data={})=>event({type,...data},type)
    const out=[named('response.created',{response:{status:'in_progress'}})]
    for(const delta of halves(text)) out.push(named('response.output_text.delta',{delta}))
    use.forEach(({name,input},i)=>{
      const item={type:'function_call',id:'fc_'+i,call_id:'call_'+i,name},args=JSON.stringify(input)
      out.push(named('response.output_item.added',{output_index:i,item:{...item,arguments:''}}))
      for(const delta of halves(args)) out.push(named('response.function_call_arguments.delta',{output_index:i,item_id:item.id,delta}))
      out.push(named('response.output_item.done',{output_index:i,item:{...item,arguments:args}}))
    })
    const counts=usage && {input_tokens:usage.input,output_tokens:usage.output,
      input_tokens_details:{cached_tokens:usage.cacheRead,cache_write_tokens:usage.cacheWrite},
      output_tokens_details:{reasoning_tokens:usage.reasoning}}
    out.push(long?named('response.incomplete',{response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},usage:counts}}):
      named('response.completed',{response:{status:'completed',usage:counts}}))
    return out
  },
  chat({text='',use=[],usage},{long,provider,body}){
    const choice=(delta,finish_reason=null)=>event({choices:[{index:0,delta,finish_reason}]})
    const out=halves(text).map(content=>choice({content}))
    use.forEach(({name,input},index)=>{
      out.push(choice({tool_calls:[{index,id:'call_'+index,type:'function',function:{name,arguments:''}}]}))
      for(const args of halves(JSON.stringify(input))) out.push(choice({tool_calls:[{index,function:{arguments:args}}]}))
    })
    out.push(choice({},long?'length':use.length?'tool_calls':'stop'))
    // Grok counts reasoning beside the completion tokens.
    if(usage && body?.stream_options?.include_usage) out.push(event({choices:[],usage:{prompt_tokens:usage.input,
      completion_tokens:provider==='xai'?less(usage.output,usage.reasoning):usage.output,
      total_tokens:usage.output===undefined?undefined:less(usage.input,-usage.output),prompt_tokens_details:{cached_tokens:usage.cacheRead},
      completion_tokens_details:{reasoning_tokens:usage.reasoning}}}))
    out.push('data: [DONE]\n\n')
    return out
  },
  anthropic({text='',use=[],usage},{long}){
    const named=(type,data={})=>event({type,...data},type)
    const out=[named('message_start',{message:{role:'assistant',content:[],stop_reason:null,
      ...(usage?{usage:{input_tokens:less(usage.input,(usage.cacheRead??0)+(usage.cacheWrite??0)),
        cache_read_input_tokens:usage.cacheRead,cache_creation_input_tokens:usage.cacheWrite,output_tokens:1}}:{})}})]
    let index=0
    const block=(content_block,deltas)=>{
      out.push(named('content_block_start',{index,content_block}))
      for(const delta of deltas) out.push(named('content_block_delta',{index,delta}))
      out.push(named('content_block_stop',{index:index++}))
    }
    if(text) block({type:'text',text:''},halves(text).map(part=>({type:'text_delta',text:part})))
    use.forEach(({name,input},i)=>block({type:'tool_use',id:'toolu_'+i,name,input:{}},
      halves(JSON.stringify(input)).map(partial_json=>({type:'input_json_delta',partial_json}))))
    out.push(named('message_delta',{delta:{stop_reason:long?'max_tokens':use.length?'tool_use':'end_turn'},
      ...(usage?{usage:{output_tokens:usage.output}}:{})}))
    out.push(named('message_stop'))
    return out
  },
  gemini({text='',use=[],usage},{long}){
    const chunk=(parts,more={},finishReason)=>event({candidates:[{content:{role:'model',parts},finishReason}],...more})
    const out=halves(text).map(part=>chunk([{text:part}]))
    for(const {name,input} of use) out.push(chunk([{functionCall:{name,args:input}}]))
    out.push(chunk([],usage?{usageMetadata:{promptTokenCount:usage.input,cachedContentTokenCount:usage.cacheRead,
      thoughtsTokenCount:usage.reasoning,candidatesTokenCount:less(usage.output,usage.reasoning)}}:{},long?'MAX_TOKENS':'STOP'))
    return out
  },
  ollama({text='',use=[],usage},{long}){
    const line=data=>JSON.stringify(data)+'\n'
    const message=(content,more={})=>({role:'assistant',content,...more})
    const out=halves(text).map(content=>line({message:message(content),done:false}))
    if(use.length) out.push(line({message:message('',{tool_calls:use.map(({name,input})=>({function:{name,arguments:input}}))}),done:false}))
    out.push(line({message:message(''),done:true,done_reason:long?'length':'stop',
      prompt_eval_count:usage?.input,prompt_eval_cached_count:usage?.cacheRead,eval_count:usage?.output}))
    return out
  }
}

function formOf(pathname){
  if(pathname.endsWith('/responses')) return 'responses'
  if(pathname.endsWith('/chat/completions')) return 'chat'
  if(pathname.endsWith('/messages')) return 'anthropic'
  if(pathname.endsWith(':streamGenerateContent')) return 'gemini'
  if(pathname.endsWith('/api/chat')) return 'ollama'
}

const toolNames=body=>(body?.tools??[]).flatMap(tool=>tool.functionDeclarations??[tool.function??tool]).map(tool=>tool.name)

function rechunk(body,size){
  return body.pipeThrough(new TransformStream({transform(chunk,controller){
    for(let at=0;at<chunk.length;at+=size) controller.enqueue(chunk.slice(at,at+size))
  }}))
}

export async function startProviderServer({script=[],cut}={}){
  const seen=[],received=[]
  let next=0

  async function answer(request,response){
    const chunks=[]
    for await(const chunk of request) chunks.push(chunk)
    const raw=Buffer.concat(chunks),url=new URL(request.url,'http://127.0.0.1')
    const from=request.headers[origin]??'http://'+request.headers.host
    const provider=origins[from]??ports[new URL(from).port]??'local'
    received.push(request.url+'\n'+JSON.stringify(request.headers)+'\n'+raw)
    let body
    try{body=JSON.parse(raw)}catch{}
    const form=formOf(url.pathname)
    seen.push({provider,path:url.pathname+url.search,bytes:raw.length,tools:toolNames(body),
      stream:form==='gemini' || body?.stream===true})
    const entry=script[next++]??{answer:'status',status:500}
    if(!form) return response.writeHead(404).end()
    if(entry.answer==='status'){
      const headers={'content-type':'application/json'}
      if(entry.retryAfter!==undefined) headers['retry-after']=String(entry.retryAfter)
      if(entry.status>=300 && entry.status<400) headers.location='/elsewhere'+url.pathname
      return response.writeHead(entry.status,headers).end(JSON.stringify({error:{message:entry.text??'made-up failure'}}))
    }
    response.writeHead(200,{'content-type':form==='ollama'?'application/x-ndjson':'text/event-stream'})
    response.flushHeaders()
    if(entry.answer==='silent') return
    if(entry.answer==='malformed') return response.end('<html>made up</html>\n\n')
    if(entry.answer==='oversize'){
      const [piece]=writers[form]({text:'a'.repeat(65536)},{provider,body}).filter(part=>part.includes('aaaa'))
      for(let size=0;size<=2*1024*1024 && !response.destroyed;size+=Buffer.byteLength(piece)) response.write(piece)
      return response.end()
    }
    const pieces=writers[form](entry,{long:entry.answer==='length',provider,body})
    if(entry.answer==='cut'){
      const whole=Buffer.from(pieces.join(''))
      return response.write(whole.subarray(0,Math.ceil(whole.length/2)),()=>response.destroy())
    }
    for(const piece of pieces){
      if(entry.gapMs) await sleep(entry.gapMs)
      if(response.destroyed) return
      response.write(piece)
    }
    response.end()
  }

  const server=createServer((request,response)=>answer(request,response).catch(()=>response.destroy()))
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  // Written from what the server says it is bound to.
  const {address,port}=server.address()
  const base='http://'+address+':'+port

  return {
    base,
    async fetcher(input,init={}){
      const url=new URL(input)
      const local=url.protocol==='http:' && loopback.has(url.hostname)
      if(!local && !Object.hasOwn(origins,url.origin)) throw new TypeError('the fake server does not serve this address')
      const headers=new Headers(init.headers)
      headers.set(origin,url.origin)
      const response=await fetch(base+url.pathname+url.search,{...init,headers})
      if(!cut || !response.body) return response
      // The network joins small writes, so the pieces are made here, where the reader gets them.
      return new Response(rechunk(response.body,cut),{status:response.status,headers:response.headers})
    },
    seen:()=>structuredClone(seen),
    has:canary=>received.some(text=>text.includes(canary)),
    close:()=>new Promise(resolve=>{
      server.close(()=>resolve())
      server.closeAllConnections()
    })
  }
}
