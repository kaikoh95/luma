// Provider transport only. Model output remains untrusted until the planner validates it.
// Commercial origins are fixed. Only the owner-configured Ollama adapter accepts a base URL.
const origins={
  openai:'https://api.openai.com/v1/',
  anthropic:'https://api.anthropic.com/v1/',
  gemini:'https://generativelanguage.googleapis.com/v1beta/',
  xai:'https://api.x.ai/v1/'
}
const localBase='http://127.0.0.1:11434/api/'
const maxRequest=128*1024, maxResponse=512*1024, maxModels=256, maxPages=6
const invalid='The model returned an unusable response. Check the model and try again.'
const unavailable='The model service is unavailable. Check the connection and selected model.'
const truncated='The model reached its output limit. Try a shorter request.'
const blocked='The model declined this request. Try rephrasing it.'
const badSettings='Check the model and provider settings.'
const count=n=>Number.isSafeInteger(n) && n>=0
const validCost=n=>Number.isFinite(n) && n>=0 && n<=1e6

export class ProviderError extends Error {
  constructor(message,status=502,usage,reportedCost){
    super(message)
    this.name='ProviderError'
    this.status=status
    if(usage) this.usage=usage
    if(validCost(reportedCost)) this.reportedCost=reportedCost
  }
}

// The native worker and the text-only CLI share Claude Code's final result
// envelope. Only its outer metadata is accounting data, never the model text.
export function claudeCodeReport(result){
  if(result?.type!=='result') return {}
  const usage=usageFor('anthropic',result),cost=result.total_cost_usd
  return {...(usage?{usage}:{}),...(validCost(cost)?{reportedCost:cost}:{})}
}
function failure(status,usage){
  const message={
    400:'The service rejected the request. Check the model and request format.',
    401:'The service rejected the API key. Check the provider settings.',
    402:'The provider requires billing or available credits.',
    403:'The provider denied access. Check the key and model permissions.',
    404:'The model or endpoint is unavailable. Check the provider settings.',
    408:'The model request timed out.',
    413:'This request is too large. Try a shorter message.',
    429:'The provider’s rate or usage limit was reached. Check your quota or try later.',
    529:'The provider is busy. Try again later.'
  }[status]
  return new ProviderError(message||unavailable,status,usage)
}

// Input always includes cache reads and writes. Output includes reasoning once.
// An absent or malformed usage report lets the coordinator use its own estimate.
function usageFor(kind,body){
  const u=body?.usage
  let input,output,cached=0,cacheWrite=0
  switch(kind){
    case 'openai':
      input=u?.input_tokens
      output=u?.output_tokens
      cached=u?.input_tokens_details?.cached_tokens??0
      cacheWrite=u?.input_tokens_details?.cache_write_tokens??0
      break
    case 'anthropic':
      cached=u?.cache_read_input_tokens??0
      cacheWrite=u?.cache_creation_input_tokens??0
      if(!count(u?.input_tokens) || !count(cached) || !count(cacheWrite)) return
      input=u.input_tokens+cached+cacheWrite
      output=u.output_tokens
      break
    case 'gemini': {
      const meta=body?.usageMetadata
      input=meta?.promptTokenCount
      cached=meta?.cachedContentTokenCount??0
      const thoughts=meta?.thoughtsTokenCount??0
      if(!count(meta?.candidatesTokenCount) || !count(thoughts)) return
      output=meta.candidatesTokenCount+thoughts
      break
    }
    case 'ollama':
      input=body?.prompt_eval_count
      cached=body?.prompt_eval_cached_count??0
      output=body?.eval_count
      break
    default: {
      input=u?.prompt_tokens
      cached=u?.prompt_tokens_details?.cached_tokens??0
      output=u?.completion_tokens
      // Grok chat counts visible completion tokens separately from reasoning.
      // OpenAI-compatible endpoints normally count reasoning in completion_tokens.
      const reasoning=u?.completion_tokens_details?.reasoning_tokens??0
      if(!count(input) || !count(output) || !count(reasoning)) return
      if(kind==='xai' || u.total_tokens===input+output+reasoning) output+=reasoning
    }
  }
  if(![input,output,cached,cacheWrite].every(n=>count(n) && n<1e9) || cached+cacheWrite>input) return
  return {input,output,...(cached?{cached}:{}),...(cacheWrite?{cacheWrite}:{})}
}

function adapter({provider,endpoint,apiKey,local}){
  const ollama=provider==='ollama'
  if(!ollama && !Object.hasOwn(origins,provider)) throw new ProviderError(badSettings,400)
  const headers={'content-type':'application/json',accept:'application/json'}
  let base=origins[provider],kind=provider
  if(ollama){
    base=endpoint||localBase
    let url
    try{url=new URL(base)}catch{throw new ProviderError(badSettings,400)}
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password ||
      url.href!==base || url.search || url.hash || !base.endsWith('/') ||
      (local && base!==localBase)) throw new ProviderError(badSettings,400)
    if(url.pathname.endsWith('/v1/')) kind='compatible'
  }
  if((!ollama || apiKey) && (typeof apiKey!=='string' || !apiKey.trim() || /[\r\n]/.test(apiKey)))
    throw new ProviderError('Check the provider API key.',400)
  if(kind==='anthropic'){
    headers['x-api-key']=apiKey
    headers['anthropic-version']='2023-06-01'
  }else if(kind==='gemini') headers['x-goog-api-key']=apiKey
  else if(apiKey && !(ollama && local)) headers.authorization='Bearer '+apiKey
  return {base,kind,headers,local:ollama && local===true}
}

async function request(client,path,payload,fetcher,signal){
  let body
  if(payload){
    try{body=JSON.stringify(payload)}catch{throw new ProviderError(badSettings,400)}
    if(Buffer.byteLength(body)>maxRequest) throw failure(413)
  }
  let response,data
  try{
    signal.throwIfAborted()
    response=await fetcher(client.base+path,{method:body?'POST':'GET',body,headers:client.headers,
      redirect:'error',credentials:'omit',cache:'no-store',signal})
    if(response.redirected || (response.status>=300 && response.status<400) ||
       Number(response.headers?.get('content-length'))>maxResponse){
      await response.body?.cancel()
      throw new ProviderError(invalid)
    }
    const chunks=[]
    let size=0
    for await(const chunk of response.body){
      size+=chunk.byteLength
      if(size>maxResponse) throw new ProviderError(invalid)
      chunks.push(chunk)
    }
    data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  }catch(error){
    if(signal.aborted || error?.name==='TimeoutError' || error?.name==='AbortError') throw failure(408)
    if(response && !response.ok && response.status>=400) throw failure(response.status)
    // Discard response bodies, fetch errors and their causes. They can contain secrets.
    throw new ProviderError(response?invalid:unavailable)
  }
  const usage=usageFor(client.kind,data)
  if(!response.ok){
    const error=failure(response.status,usage)
    // Only an explicit error envelope and a short delay in seconds can
    // qualify. Never forward a raw header, error body or a partial result.
    if(body && response.status===429 && !usage && data?.error &&
      Object.keys(data).every(k=>['error','type','request_id'].includes(k)) &&
      (typeof data.error==='string' || (typeof data.error==='object' &&
        typeof data.error.message==='string' &&
        Object.keys(data.error).every(k=>['message','type','code','status','param'].includes(k)))) &&
      ![data.error.type,data.error.code].includes('insufficient_quota')){
      const hint=response.headers?.get('retry-after')
      if(typeof hint==='string' && /^\d{1,3}$/.test(hint) && Number(hint)<=120)
        error.retrySeconds=Math.max(1,Number(hint))
    }
    throw error
  }
  if(!data || typeof data!=='object' || Array.isArray(data) || data.error)
    throw new ProviderError(invalid,502,usage)
  return data
}

const validId=id=>typeof id==='string' && id.length<=256 && !!id.trim() && id===id.trim() && !/[\p{C}]/u.test(id)
const localName=id=>/^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(id) && !id.includes('..') && !id.includes('//') &&
  !/(?:^|[.:/_-])cloud(?:$|[.:/_-])/i.test(id)
const nonText=/(?:^|[-_.:/])(?:embedding[s]?|whisper|tts|transcribe|realtime|audio|dall-e|image|imagine|imagen|video|sora|veo|moderation)(?:$|[-_.:/])/i
function modelId(client,row){
  const {kind,local}=client
  if(!row || typeof row!=='object') return
  if(kind==='ollama'){
    const id=row.name??row.model
    if(!validId(id)) return
    if(local && (!localName(id) || row.remote_model || row.remote_host ||
        !count(row.size) || row.size<=1024*1024)) return
    return id
  }
  if(kind==='gemini'){
    if(!Array.isArray(row.supportedGenerationMethods) || !row.supportedGenerationMethods.includes('generateContent')) return
    const id=typeof row.name==='string' && row.name.replace(/^models\//,'')
    if(validId(id) && /^[\w.-]+$/.test(id) && !nonText.test(id)) return id
    return
  }
  if(validId(row.id) && (kind==='compatible' || !nonText.test(row.id))) return row.id
}

async function discover(client,fetcher,signal){
  const {kind}=client
  const ids=new Set(),seen=new Set()
  let path=kind==='ollama'?'tags':'models'
  for(let page=0;page<maxPages;page++){
    const data=await request(client,path,null,fetcher,signal)
    const models=['gemini','ollama'].includes(kind)?data.models:data.data
    if(!Array.isArray(models)) throw new ProviderError('The service returned an invalid model list.')
    for(const row of models){
      const id=modelId(client,row)
      if(id) ids.add(id)
      if(ids.size>=maxModels) return [...ids]
    }
    const next=kind==='gemini'?data.nextPageToken:kind==='anthropic' && data.has_more?data.last_id:null
    if(!next) break
    if(typeof next!=='string' || next.length>2048 || seen.has(next)) throw new ProviderError(invalid)
    seen.add(next)
    path='models?'+new URLSearchParams(kind==='gemini'?{pageToken:next}:{after_id:next})
  }
  return [...ids]
}

export async function listModels(config,fetcher=fetch){
  const client=adapter(config)
  return discover(client,fetcher,AbortSignal.timeout(client.local?2500:7500))
}

function buildRequest(kind,model,{system,user,format}){
  if(!validId(model) || typeof system!=='string' || typeof user!=='string' || !user.trim() ||
     (format!=null && (typeof format!=='object' || Array.isArray(format)))) throw new ProviderError(badSettings,400)
  const limit=2048
  // Older Claude models and compatible Ollama endpoints can use a schema in
  // the instructions even when their API doesn't support native JSON mode.
  if(format && ['anthropic','compatible','xai'].includes(kind)){
    let schema
    try{schema=JSON.stringify(format)}catch{throw new ProviderError(badSettings,400)}
    system+='\nReturn only valid JSON matching the following JSON schema. Do not include markdown.\n'+schema
  }
  const messages=[{role:'system',content:system},{role:'user',content:user}]
  switch(kind){
    case 'openai':
      return ['responses',{model,instructions:system,input:user,store:false,max_output_tokens:limit,
        ...(format?{text:{format:{type:'json_schema',name:'luma_response',schema:format,strict:true}}}:{})}]
    case 'anthropic':
      return ['messages',{model,system,messages:[messages[1]],max_tokens:limit}]
    case 'gemini': {
      const id=model.replace(/^models\//,'')
      if(!/^[a-z0-9][\w.-]*$/i.test(id)) throw new ProviderError(badSettings,400)
      return ['models/'+id+':generateContent',{systemInstruction:{parts:[{text:system}]},
        contents:[{role:'user',parts:[{text:user}]}],generationConfig:{maxOutputTokens:limit,
          ...(format?{responseMimeType:'application/json',responseJsonSchema:format}:{})}}]
    }
    case 'ollama':
      return ['chat',{model,stream:false,think:false,messages,format:format??undefined,
        options:{num_predict:700,temperature:0.2}}]
    case 'xai':
      return ['chat/completions',{model,messages,max_completion_tokens:limit,
        ...(format?{response_format:{type:'json_object'}}:{})}]
    case 'compatible':
      return ['chat/completions',{model,messages,max_tokens:limit,stream:false}]
  }
}

function content(kind,data,usage){
  const reject=(message=invalid)=>{throw new ProviderError(message,502,usage)}
  const finish=(value,done)=>{
    if(value===undefined || value===done) return
    if(['length','max_tokens','model_context_window_exceeded','MAX_TOKENS'].includes(value)) reject(truncated)
    if(['refusal','content_filter','SAFETY','PROHIBITED_CONTENT','BLOCKLIST','RECITATION'].includes(value)) reject(blocked)
    reject()
  }
  if(kind==='openai'){
    if(data.status==='incomplete') reject(data.incomplete_details?.reason==='max_output_tokens'?truncated:blocked)
    if(data.status!==undefined && data.status!=='completed') reject()
    if(!Array.isArray(data.output)) return data.output_text
    const blocks=[]
    for(const item of data.output){
      if(item?.type==='reasoning') continue
      if(item?.type!=='message' || (item.role && item.role!=='assistant') ||
        (item.status && item.status!=='completed') || !Array.isArray(item.content)) reject()
      for(const block of item.content){
        if(block?.type==='refusal') reject(blocked)
        if(block?.type!=='output_text' || typeof block.text!=='string') reject()
        blocks.push(block.text)
      }
    }
    return blocks.join('')
  }
  if(kind==='anthropic'){
    finish(data.stop_reason,'end_turn')
    if(!Array.isArray(data.content)) reject()
    const blocks=[]
    for(const block of data.content){
      if(['thinking','redacted_thinking'].includes(block?.type)) continue
      if(block?.type!=='text' || typeof block.text!=='string') reject()
      blocks.push(block.text)
    }
    return blocks.join('')
  }
  if(kind==='gemini'){
    if(data.promptFeedback?.blockReason) reject(blocked)
    const candidate=data.candidates?.[0]
    finish(candidate?.finishReason,'STOP')
    const parts=candidate?.content?.parts
    if(!Array.isArray(parts)) reject()
    const blocks=[]
    for(const part of parts){
      if(part?.thought===true) continue
      if(typeof part?.text!=='string' || part.functionCall) reject()
      blocks.push(part.text)
    }
    return blocks.join('')
  }
  const choice=data.choices?.[0]
  if(kind==='ollama'){
    if(data.done!==true) reject()
    finish(data.done_reason,'stop')
  }else finish(choice?.finish_reason,'stop')
  const message=kind==='ollama'?data.message:choice?.message
  if(message?.refusal) reject(blocked)
  if(message?.tool_calls?.length || message?.function_call || (message?.role && message.role!=='assistant')) reject()
  return message?.content
}

export async function complete(config,prompt,fetcher=fetch,interrupt){
  const client=adapter(config),timeout=AbortSignal.timeout(27000)
  const signal=interrupt?AbortSignal.any([timeout,interrupt]):timeout
  const [path,payload]=buildRequest(client.kind,config.model,prompt)
  if(client.local){
    // A tag can be replaced with a cloud model after the owner chose it.
    const present=await discover(client,fetcher,AbortSignal.any([signal,AbortSignal.timeout(2500)]))
    if(!present.includes(config.model)) throw new ProviderError('This local model is unavailable. Refresh the installed model list.',404)
  }
  const data=await request(client,path,payload,fetcher,signal)
  const usage=usageFor(client.kind,data)
  let text=content(client.kind,data,usage)
  if(typeof text!=='string' || !text.trim()) throw new ProviderError(invalid,502,usage)
  if(prompt.format){
    const fenced=/^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/i.exec(text)
    try{text=JSON.stringify(JSON.parse(fenced?fenced[1]:text))}
    catch{throw new ProviderError('The model returned invalid JSON. Try a shorter request.',502,usage)}
  }
  return {text:text.trim(),usage}
}
