// Registered local MCP servers use Streamable HTTP. Do not import credentials
// or commands from other applications, or follow redirects from a connector.
import {createHash,randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'

const versions=['2025-11-25','2025-06-18','2025-03-26']
const fail=()=>new Problem(502,'The local connector did not return a usable response.')
const clean=(text,limit)=>String(text||'').replace(/[\p{C}]/gu,' ').trim().slice(0,limit)
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,24)
const object=x=>x && !Array.isArray(x) && typeof x==='object'
const plain=/^[\w.-]{1,64}$/
export function localConnector(value){
  const bad='Use a trusted local MCP server, for example http://127.0.0.1:8200/mcp.'
  requireThat(typeof value==='string' && value.length<=300 &&
    /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{4,5}(?:\/[a-z0-9_./-]*)?$/i.test(value) && !value.includes('..'),400,bad)
  let url
  try{url=new URL(value)}catch{throw new Problem(400,bad)}
  requireThat(Number(url.port)>=1024 && Number(url.port)<=65535,400,bad)
  if(url.hostname==='localhost') url.hostname='127.0.0.1'
  return url.href
}

async function readReply(response,id){
  const sse=response.headers.get('content-type')?.startsWith('text/event-stream')
  let size=0,buffer=''
  const decoder=new TextDecoder('utf-8',{fatal:true})
  const unpack=text=>{
    const packet=JSON.parse(text)
    if(packet?.jsonrpc!=='2.0' || packet.id!==id || !object(packet.result) || packet.error) throw fail()
    return packet.result
  }
  for await(const bytes of response.body){
    size+=bytes.byteLength
    // Held in memory whole.
    if(size>64*1024*1024) throw fail()
    buffer+=decoder.decode(bytes,{stream:true})
    if(!sse) continue
    const parts=buffer.split(/\r?\n\r?\n/)
    buffer=parts.pop()
    for(const event of parts){
      const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trim()).join('\n')
      if(!data) continue
      if(JSON.parse(data)?.id===id) return unpack(data)
    }
  }
  if(sse) throw fail()
  return unpack(buffer+decoder.decode())
}

// Finding a server and its tools has this long. A call of a tool has as long as a machine task.
async function connect(endpoint,work,{fetcher=fetch,signal}={}){
  const url=localConnector(endpoint)
  const timeout=AbortSignal.timeout(12000)
  const bounded=limit=>signal?AbortSignal.any([signal,limit]):limit
  const abort=bounded(timeout)
  const headers={'content-type':'application/json',accept:'application/json, text/event-stream'}
  const request=async(method,params,notice=false)=>{
    const id=notice?undefined:randomUUID()
    const response=await fetcher(url,{method:'POST',redirect:'error',credentials:'omit',headers:{...headers},
      signal:method==='tools/call'?bounded(AbortSignal.timeout(600000)):abort,
      body:JSON.stringify({jsonrpc:'2.0',method,id,params})})
    if(!response.ok){await response.body?.cancel();throw fail()}
    if(notice){await response.body?.cancel();return}
    if(method==='initialize'){
      const sid=response.headers.get('mcp-session-id')
      if(sid && /^[\x21-\x7e]{1,256}$/.test(sid)) headers['mcp-session-id']=sid
    }
    return readReply(response,id)
  }
  try{
    const hello=await request('initialize',{protocolVersion:versions[0],clientInfo:{name:'Luma',version:'0.5.0'},capabilities:{}})
    if(!versions.includes(hello.protocolVersion) || !object(hello.capabilities?.tools)) throw fail()
    headers['mcp-protocol-version']=hello.protocolVersion
    await request('notifications/initialized',{},true)
    return await work(request)
  }catch(error){
    if(error instanceof Problem) throw error
    throw fail()
  }finally{
    if(headers['mcp-session-id']){
      try{
        const end=await fetcher(url,{method:'DELETE',headers,signal:AbortSignal.timeout(1200),redirect:'error',credentials:'omit'})
        await end.body?.cancel()
      }catch{}
    }
  }
}
// Hints come from the trusted registered server and never grant access by
// themselves. Changing a description or input contract invalidates approval.
function describe(entry,tool){
  const schema=tool?.inputSchema
  if(tool?.annotations?.readOnlyHint!==true || tool.annotations.destructiveHint===true || typeof tool.name!=='string' ||
    !plain.test(tool.name) || !object(schema) || schema.type!=='object' || (schema.properties!==undefined && !object(schema.properties)) ||
    (schema.required!==undefined && !Array.isArray(schema.required))) return
  const fields=Object.entries(schema.properties||{})
  const types=['boolean','integer','number','string']
  if(fields.some(([key,s])=>!plain.test(key) || ['constructor','__proto__','prototype'].includes(key) ||
     !types.includes(s?.type) || (s.enum && !Array.isArray(s.enum)))) return
  if((schema.required||[]).some(k=>typeof k!=='string'||!Object.hasOwn(schema.properties||{},k))) return
  const args=fields.map(([k,s])=>k+(schema.required?.includes(k)?'':'?')+':'+s.type).join(',')
  const name=entry.name+' · '+tool.name
  const signature=hash([entry.id,entry.endpoint,tool.name,tool.description,tool.annotations,schema])
  return {id:'mcp.'+signature,name,description:clean(tool.description)+' {'+args+'}',fields,
    required:schema.required||[],method:tool.name,group:'Connectors'}
}
async function catalog(entry,request){
  const all=[],names=new Set(),seen=new Set()
  let cursor
  do{
    const result=await request('tools/list',cursor?{cursor}:{})
    if(!Array.isArray(result.tools)) throw fail()
    for(const t of result.tools){
      if(names.has(t?.name)) throw fail()
      names.add(t?.name)
      const item=describe(entry,t)
      if(item) all.push(item)
    }
    cursor=result.nextCursor
    // A cursor that came before would go round for ever.
    if(seen.has(cursor)) break
    seen.add(cursor)
  }while(typeof cursor==='string' && cursor)
  return all
}
export async function listConnector(entry,options){
  return connect(entry.endpoint,async request=>(await catalog(entry,request)).map(({id,name,description,group})=>({id,name,description,group})),options)
}
export async function callConnector(entry,id,input,options){
  return connect(entry.endpoint,async request=>{
    const def=(await catalog(entry,request)).find(item=>item.id===id)
    requireThat(def,409,'This connector changed. Refresh its tools and approve the new version.')
    const fields=new Map(def.fields)
    requireThat(object(input) && def.required.every(k=>Object.hasOwn(input,k)) && Object.entries(input).every(([k,v])=>{
      const spec=fields.get(k)
      return spec && (spec.type==='integer'?Number.isSafeInteger(v):typeof v===spec.type) &&
        (typeof v!=='number'||Number.isFinite(v)) && (!spec.enum || spec.enum.includes(v))
    }),400,'Use the listed connector fields and their types.')
    const response=await request('tools/call',{name:def.method,arguments:input})
    if(response.isError) throw new Problem(422,'The connector could not complete this request.')
    const text=response.content?.filter(x=>x?.type==='text' && typeof x.text==='string').map(x=>x.text).join('\n') ||
      (object(response.structuredContent)?JSON.stringify(response.structuredContent):'')
    return {text:text||'The connector returned no text.'}
  },options)
}

const refused=(code,status)=>Object.assign(Error(code),{code,status})

/** The owner's servers and the tools allowed of them, in today's hub data. hub() is null before attach. The door
 * says who may call. Nothing answered here holds an address, a secret or a header. */
export function connectorSettings({hub,fetcher}){
  const opened=()=>{
    const found=hub()
    if(!found) throw refused('coordinator_offline',503)
    return found
  }
  const entries=()=>hub()?.data.agentConnectors??[]
  const entryOf=id=>{
    const found=entries().find(entry=>entry.id===id)
    if(!found) throw refused('not_found',404)
    return found
  }
  const offered=async entry=>{
    try{return await listConnector(entry,{fetcher})}catch{throw refused('unreachable',502)}
  }
  // The tools that the owner allowed of a server stand on its entry.
  const store=next=>{
    const found=opened()
    found.data.agentConnectors=next
    found.save()
  }
  return Object.freeze({
    list:()=>entries().map(({id,name})=>({id,name})),
    async tools(id){
      const catalog=await offered(entryOf(id))
      const allowed=entryOf(id).tools??[]
      return {tools:catalog.map(({id:tool,name,description})=>({id:tool,name,description,allowed:allowed.includes(tool)}))}
    },
    async add({name,endpoint}){
      let url
      try{url=localConnector(endpoint)}catch{throw refused('invalid_input',400)}
      const check=()=>{
        if(!name||clean(name,50)!==name||entries().some(e=>e.endpoint===url||e.name===name))
          throw refused('invalid_input',400)
      }
      check()
      const entry={name,endpoint:url,id:randomUUID()}
      await offered(entry)
      check()
      const {data}=opened()
      data.agentConnectors=[...entries(),entry]
      opened().save()
      return {id:entry.id}
    },
    remove(id){
      entryOf(id)
      store(entries().filter(entry=>entry.id!==id))
      return {removed:true}
    },
    // The whole choice of one server. An ID is made of the tool's description, so a changed tool is not among
    // those that are offered and needs a new yes.
    async allow(id,chosen){
      const known=new Set((await offered(entryOf(id))).map(tool=>tool.id))
      if(!chosen.every(tool=>known.has(tool))) throw refused('not_offered',409)
      entryOf(id)
      const mine=[...new Set(chosen)]
      store(entries().map(entry=>entry.id===id?{...entry,tools:mine}:entry))
      return {allowed:mine.length}
    }
  })
}
