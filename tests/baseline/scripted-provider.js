// A model that answers from a script. It knows the three request shapes of hub/providers.js and nothing else.
export const answerText='Hello from the scripted model.'

// Stored seed: spread(n) and its order never change between runs or machines.
const seed=20261223
function seeded(value){
  let a=value>>>0
  return ()=>{
    a=a+0x6d2b79f5|0
    let t=Math.imul(a^a>>>15,1|a)
    t=t+Math.imul(t^t>>>7,61|t)^t
    return ((t^t>>>14)>>>0)/4294967296
  }
}
export function spread(n){
  if(!Number.isInteger(n) || n<1) throw new RangeError('spread takes a whole number of 1 or more.')
  if(n===1) return [1870]
  const times=Array.from({length:n},(_,i)=>Math.round(400+i*(2940/(n-1)))),random=seeded(seed)
  for(let i=n-1;i>0;i--){
    const j=Math.floor(random()*(i+1))
    ;[times[i],times[j]]=[times[j],times[i]]
  }
  return times
}

const shapes={
  openai:{
    at:url=>url==='https://api.openai.com/v1/responses',
    schema:body=>body.text?.format?.schema,
    reply:text=>({status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]}]}),
    usage:u=>({usage:{input_tokens:u.input,output_tokens:u.output,input_tokens_details:{cached_tokens:u.cached}}}),
    limited:{error:{message:'Rate limit reached.',type:'rate_limit_error',code:'rate_limit_exceeded'}}
  },
  anthropic:{
    at:url=>url==='https://api.anthropic.com/v1/messages',
    // hub/providers.js puts the schema on the last line of the system text.
    schema:body=>{
      const system=typeof body.system==='string'?body.system:''
      try{return JSON.parse(system.slice(system.lastIndexOf('\n')+1))}catch{}
    },
    reply:text=>({type:'message',role:'assistant',content:[{type:'text',text}],stop_reason:'end_turn'}),
    // This shape reports cached tokens beside the input. The other two report them inside it.
    usage:u=>({usage:{input_tokens:u.input-u.cached,output_tokens:u.output,cache_read_input_tokens:u.cached}}),
    limited:{type:'error',error:{type:'rate_limit_error',message:'Rate limit reached.'}}
  },
  gemini:{
    at:url=>/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/[^/?#]+:generateContent$/.test(url),
    schema:body=>body.generationConfig?.responseJsonSchema,
    reply:text=>({candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}]}),
    usage:u=>({usageMetadata:{promptTokenCount:u.input,candidatesTokenCount:u.output,cachedContentTokenCount:u.cached}}),
    limited:{error:{code:429,message:'Rate limit reached.',status:'RESOURCE_EXHAUSTED'}}
  }
}
const object=value=>typeof value==='object' && value!==null && !Array.isArray(value)
// The product asks for a decision {tool, input, answer} or a direct answer {action, value, reply}.
const words={tool:'finish',action:'chat',answer:answerText,reply:answerText}
const blank={string:'',number:0,integer:0,boolean:false,array:[],object:{}}
function satisfy(schema){
  const out={}
  for(const [name,rule] of Object.entries(schema.properties)){
    const value=Object.hasOwn(words,name)?words[name]:rule.enum?rule.enum[0]:blank[rule.type]
    out[name]=value===undefined?null:value
  }
  return out
}
function replyText(entry,schema){
  // As it stands, whatever was asked for: no JSON around it.
  if(entry.kind==='text') return entry.value
  if(entry.kind==='json') return JSON.stringify(entry.value)
  // JSON the adapter accepts and no decision: it has no tool.
  if(entry.kind==='invalid') return '{}'
  return object(schema) && object(schema.properties)?JSON.stringify(satisfy(schema)):answerText
}
const refused=()=>Promise.reject(new TypeError('fetch failed'))
function pause(ms,signal){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted) return reject(signal.reason)
    const stop=()=>{
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer=setTimeout(()=>{
      signal?.removeEventListener('abort',stop)
      resolve()
    },ms)
    signal?.addEventListener('abort',stop,{once:true})
  })
}
const json=(value,status,headers)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json',...headers}})

export function scriptedProvider({times=[0],script=[]}={}){
  if(!Array.isArray(times) || !times.length || times.some(ms=>!Number.isFinite(ms) || ms<0)) throw new TypeError('times is a list of waits in milliseconds.')
  if(!Array.isArray(script) || script.some(entry=>!object(entry))) throw new TypeError('script is a list of entries.')
  let calls=0
  return async function scripted(url,init={}){
    const shape=Object.values(shapes).find(item=>item.at(String(url)))
    let body
    try{body=shape && init.method==='POST'?JSON.parse(init.body):undefined}catch{}
    if(!object(body)) return refused()
    const i=calls++,entry=script[i]||{}
    await pause(times[i%times.length],init.signal)
    const usage=entry.usage?shape.usage(entry.usage):{}
    if(entry.kind==='limited') return json({...shape.limited,...usage},429,{'retry-after':String(entry.retryAfter)})
    return json({...shape.reply(replyText(entry,shape.schema(body))),...usage},200)
  }
}
