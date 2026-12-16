// Only the coordinator's Agent settings can list these services. The owner
// chooses a model using an ID, never a host, path, API key or shell command.
import {createHash} from 'node:crypto'
import http from 'node:http'
import {Readable} from 'node:stream'
import {complete,listModels,ProviderError} from './providers.js'

const services=[
  {id:'ollama',name:'Ollama',port:11434},
  {id:'lmstudio',name:'LM Studio',port:1234},
  {id:'llamacpp',name:'llama.cpp',port:8080}
]
const endpoint=service=>'http://127.0.0.1:'+service.port+(service.id==='ollama'?'/api/':'/v1/')
const maxModels=60,maxResponse=512*1024
const waiting='Start the server on this computer, then scan again.'
const unavailable='This model is unavailable. Check the server and scan again.'
const baseFetch=fetch

// Use a direct numeric loopback socket even when a launcher configured a
// system HTTP proxy. Keep the same fetch interface for injected test servers.
function transport(service,fetcher){
  const base=endpoint(service),ollama=service.id==='ollama'
  return async(url,{method,headers,body,signal,...options})=>{
    if(!((method==='GET' && url===base+(ollama?'tags':'models') && !body) ||
      (method==='POST' && url===base+(ollama?'chat':'chat/completions') && body)) ||
      headers.authorization || options.redirect!=='error' || options.credentials!=='omit') throw new ProviderError(unavailable)
    if(fetcher!==baseFetch) return fetcher(url,{method,headers,body,signal,...options})
    return new Promise((resolve,reject)=>{
      const req=http.request(url,{agent:false,method,signal,headers},stream=>{
        if(stream.statusCode!==200){
          stream.destroy()
          reject(new ProviderError(unavailable))
          return
        }
        const responseHeaders=new Headers()
        for(const key of ['content-length','content-type']) if(stream.headers[key]) responseHeaders.set(key,stream.headers[key])
        resolve(new Response(Readable.toWeb(stream,{strategy:{highWaterMark:1}}),{headers:responseHeaders}))
      })
      req.on('error',reject)
      req.end(body)
    })
  }
}

const textName=id=>typeof id==='string' && id.length<=120 &&
  /^[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)?(?::[a-z0-9][a-z0-9_.-]*)?(?:@q[a-z0-9_.-]+)?$/i.test(id) &&
  !id.includes('..') && !/^(?:sk-|xai-|AIza|gh[pousr]_|github_pat_|hf_|https?:|localhost:|\d+\.\d+\.\d+\.\d+|[a-z0-9.-]+\.[a-z]{2,}(?::\d+|\/))/i.test(id) &&
  !/(?:^|[-_.:/])(?:cloud|remote|embeddings?|embed|rerank(?:er)?|whisper|tts|transcribe|audio|image|video|moderation)(?:$|[-_.:/])/i.test(id)
const fileLabel=/^file-[a-f0-9]{24}$/
function compatibleId(service,row){
  const {id,architecture}=row
  if(row.remote_host || row.remote_model || row.remote || (row.type && row.type!=='llm') ||
    (architecture?.output_modalities && (!Array.isArray(architecture.output_modalities) ||
      !architecture.output_modalities.includes('text')))) return
  // llama-server defaults to advertising its file path. Do not place even the
  // basename in discovery, chat, usage or persistent settings. Resolve it again
  // from the same service in memory immediately before a confirmed model call.
  if(service.id==='llamacpp' && /[\\/]/.test(id) && /\.gguf$/i.test(id) && !id.includes('://') &&
     !/[\p{C}?#]/u.test(id) && !/(?:embed|rerank)/i.test(id))
    return 'file-'+createHash('sha256').update(id).digest('hex').slice(0,24)
  if(textName(id) && !fileLabel.test(id)) return id
}

async function listCompatible(service,fetcher,signal){
  const response=await fetcher(endpoint(service)+'models',{method:'GET',headers:{accept:'application/json'},
    redirect:'error',credentials:'omit',cache:'no-store',signal})
  if(response.status!==200 || response.redirected || Number(response.headers.get('content-length'))>maxResponse ||
    !/^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(response.headers.get('content-type')||'')){
    await response.body?.cancel()
    throw new ProviderError(unavailable)
  }
  let size=0
  const chunks=[]
  for await(const chunk of response.body){
    size+=chunk.byteLength
    if(size>maxResponse) throw new ProviderError(unavailable)
    chunks.push(chunk)
  }
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  if(data?.error || !Array.isArray(data?.data) || (data.object!==undefined && data.object!=='list') ||
    !data.data.every(row=>typeof row?.id==='string' &&
      (row.object===undefined?data.object==='list':row.object==='model'))) throw new ProviderError(unavailable)
  const ids=new Map()
  for(const row of data.data){
    if(row.id.length>256) continue
    const id=compatibleId(service,row)
    if(id) ids.set(id,row.id)
    if(ids.size>=maxModels) break
  }
  return ids
}

export function completeOllama(model,prompt,signal,fetcher=baseFetch){
  return complete({provider:'ollama',local:true,model},prompt,transport(services[0],fetcher),signal)
}

export function serverModel(id){
  if(typeof id!=='string') return
  const service=services.find(s=>s.id!=='ollama' && id.startsWith(s.id+':'))
  if(!service) return
  const model=id.slice(service.id.length+1)
  if(!textName(model) || (fileLabel.test(model) && service.id!=='llamacpp')) return
  const label=fileLabel.test(model)?'Loaded model '+model.slice(5,13):model
  // A compatible API on loopback can forward data elsewhere. Preserve the
  // external warning and unknown price in usage even on a local port.
  return {provider:service.id,model,name:service.name+' · '+label,local:false,enabled:true}
}

export async function discoverServers(fetcher=baseFetch){
  const rows=await Promise.all(services.map(async service=>{
    const local=service.id==='ollama',send=transport(service,fetcher)
    const timeout=AbortSignal.timeout(1000)
    try{
      const ids=local?(await listModels({provider:'ollama',local:true},
        (url,options)=>send(url,{...options,signal:AbortSignal.any([timeout,options.signal])})))
        .filter(textName).slice(0,maxModels):[...(await listCompatible(service,send,timeout)).keys()]
      const count=ids.length
      const detail=count?count+(count===1?' model':' models')+' available.':
        'Server found. Load a text model with a simple name, then scan again.'
      const providers=ids.map(model=>{
        const id=(local?'local':service.id)+':'+model
        const name=local?'Ollama · '+model:serverModel(id).name
        return {id,name,available:true,detected:true,kind:'model',external:!local,service:service.id,serviceName:service.name,
          detail:local?'Installed Ollama model on this computer.':
            'Compatible server on port '+service.port+'. Trust this service before sending. It may forward requests or charge fees.'}
      })
      return {server:{...service,detected:true,count,detail},providers}
    }catch{return {server:{...service,detected:false,count:0,detail:waiting},providers:[]}}
  }))
  return {servers:rows.map(r=>r.server),providers:rows.flatMap(r=>r.providers)}
}

export async function completeFromServer(id,prompt,signal,fetcher=baseFetch){
  const choice=serverModel(id)
  if(!choice) throw new ProviderError(unavailable,400)
  const service=services.find(s=>s.id===choice.provider)
  const send=transport(service,fetcher)
  const timeout=AbortSignal.timeout(2500)
  const check=signal?AbortSignal.any([signal,timeout]):timeout
  let model
  try{
    check.throwIfAborted()
    model=(await listCompatible(service,send,check)).get(choice.model)
    check.throwIfAborted()
  }catch{
    if(check.aborted) throw new ProviderError('The model request stopped or timed out.',408)
  }
  if(!model) throw new ProviderError(unavailable,409)
  return complete({provider:'ollama',local:false,endpoint:endpoint(service),model},prompt,send,signal)
}
