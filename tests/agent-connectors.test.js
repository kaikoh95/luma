import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {AgentRuntime} from '../hub/agent.js'
import {Hub} from '../hub/core.js'
import {localConnector,listConnector,callConnector} from '../hub/agent-connectors.js'

const schema={type:'object',required:['topic'],properties:{
  topic:{type:'string',enum:['tea','coffee']},limit:{type:'integer'},score:{type:'number'},
  short:{type:'boolean'},keyword:{type:'string'}
}}
const tool={name:'items.list',description:'List items',annotations:{readOnlyHint:true},inputSchema:schema}
const data={topic:'tea',keyword:'桃 🍑',short:false,score:1.5,limit:3}
const hello={protocolVersion:'2025-06-18',capabilities:{tools:{}}}
const error=status=>e=>{
  assert.equal(e.status,status)
  assert.doesNotMatch(e.message,/fixture-secret|payload-secret|\.private\b/)
  return true
}

async function fixture(t){
  const f={calls:[],deletes:[],tools:[tool],result:{content:[{type:'text',text:'一杯'},{type:'text',text:'Tea 🍑'}]}}
  const server=createServer(async(req,res)=>{
    if(req.method==='DELETE'){
      f.deletes.push(req.headers)
      res.writeHead(204).end()
      return
    }
    let source=''
    req.setEncoding('utf8')
    for await(const line of req) source+=line
    const packet=JSON.parse(source)
    const {id,method,params}=packet
    f.calls.push({packet,headers:req.headers,url:req.url})
    if(f.intercept?.(res,packet)) return
    if(method==='notifications/initialized'){res.writeHead(202).end();return}
    const result=method==='initialize'?hello:method==='tools/list'?
      f.page?.(params)??{tools:f.tools}:f.result
    const body=JSON.stringify({jsonrpc:'2.0',id,result})
    if(method==='initialize') res.setHeader('Mcp-Session-Id','fixture-secret')
    if(f.sse){
      res.setHeader('Content-Type','text/event-stream; charset=utf-8')
      res.write(': hello\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n')
      const bytes=Buffer.from('event: message\r\ndata: '+body+'\r\n\r\n')
      const split=bytes.indexOf('🍑')
      res.write(bytes.subarray(0,split<0?17:split+1))
      setImmediate(()=>res.write(bytes.subarray(split<0?17:split+1)))
      // Stay open. The client should release the stream after the matching id.
      return
    }
    res.writeHead(200,{'content-type':'application/json'}).end(body)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  f.entry={endpoint:'http://127.0.0.1:'+server.address().port+'/mcp',id:randomUUID(),name:'Test shelf'}
  f.executions=()=>f.calls.filter(c=>c.packet.method==='tools/call')
  return f
}

test('only explicit local HTTP endpoints with non-privileged ports can be registered',async()=>{
  assert.equal(localConnector('http://localhost:1024'),'http://127.0.0.1:1024/')
  assert.equal(localConnector('http://[::1]:65535/mcp/v1'),'http://[::1]:65535/mcp/v1')
  assert.equal(localConnector('http://127.0.0.1:8329/m.c_p-1'),'http://127.0.0.1:8329/m.c_p-1')
  for(const endpoint of [null,undefined,4,'http://localhost','http://localhost:65536','http://127.0.0.1:1023',
    'http://127.0.0.1:9000/auth?token=payload-secret','http://127.0.0.1:9000/#here','http://localhost:9000/../file',
    'http://host.private:8000/mcp','http://localhost.private:8000','http://127.0.0.2:8000',
    'http://0.0.0.0:8000','http://[::]:8000','https://127.0.0.1:8000','http://127.1:8000',
    'http://localhost:9000/%2e%2e','http://user@localhost:9000','http://localhost:9000/'+'a'.repeat(300)]){
    assert.throws(()=>localConnector(endpoint),error(400))
    let contacted=false
    await assert.rejects(listConnector({endpoint},{fetcher:()=>{contacted=true}}),error(400))
    assert.equal(contacted,false)
  }
})

for(const sse of [false,true]) test('MCP '+(sse?'SSE':'JSON')+' negotiates protocol, carries the session and closes without disclosing metadata',async t=>{
  const f=await fixture(t)
  f.sse=sse
  const list=await listConnector(f.entry)
  assert.equal(list.length,1)
  assert.match(list[0].id,/^mcp\.[a-f0-9]{24}$/)
  assert.deepEqual(Object.keys(list[0]).sort(),['description','group','id','name'])
  assert.match(list[0].description,/topic:string,limit\?:integer/)
  assert.doesNotMatch(JSON.stringify(list),/fixture-secret|127\.0\.0\.1/)
  const result=await callConnector(f.entry,list[0].id,data)
  assert.deepEqual(result,{text:'一杯\nTea 🍑'})
  const methods=f.calls.map(c=>c.packet.method)
  const discovery=['initialize','notifications/initialized','tools/list']
  assert.deepEqual(methods,[...discovery,...discovery,'tools/call'])
  assert.deepEqual(f.executions()[0].packet.params,{name:tool.name,arguments:data})
  const ids=new Set()
  for(const {headers,packet,url} of f.calls){
    assert.equal(url,'/mcp')
    assert.equal(headers.authorization,undefined)
    assert.equal(headers.cookie,undefined)
    assert.match(headers.accept,/application\/json.*text\/event-stream/)
    assert.equal(packet.jsonrpc,'2.0')
    if(packet.method==='initialize'){
      assert.equal(headers['mcp-session-id'],undefined)
      assert.deepEqual(packet.params.capabilities,{})
    }else{
      assert.equal(headers['mcp-session-id'],'fixture-secret')
      assert.equal(headers['mcp-protocol-version'],hello.protocolVersion)
    }
    if(packet.method==='notifications/initialized') assert.equal(packet.id,undefined)
    else{
      assert.ok(packet.id && !ids.has(packet.id))
      ids.add(packet.id)
    }
  }
  assert.equal(f.deletes.length,2)
  assert.ok(f.deletes.every(h=>h['mcp-session-id']==='fixture-secret'))
})

test('discovery includes only explicitly read-only flat tools, handles pagination and bounds output',async t=>{
  const f=await fixture(t)
  const invalid=[
    {annotations:{}},{annotations:{readOnlyHint:true,destructiveHint:true}},
    {inputSchema:{...schema,required:['unknown']}},
    {inputSchema:{...schema,required:[['topic']]}},
    {inputSchema:{type:'object',properties:null}},
    {inputSchema:{type:'object',properties:{nested:{type:'object'}}}},
    {inputSchema:{type:'object',properties:{key:{type:'array'}}}},
    {inputSchema:{type:'object',properties:{constructor:{type:'string'}}}},
    {inputSchema:{type:'object',properties:Object.fromEntries(Array.from({length:13},(_,i)=>['k'+i,{type:'string'}]))}}
  ].map((bad,i)=>({...tool,name:'bad'+i,...bad}))
  f.page=({cursor})=>cursor?{tools:[tool]}:{tools:invalid,nextCursor:'next'}
  const [item]=await listConnector(f.entry)
  assert.equal(item.name,'Test shelf · items.list')
  assert.equal(f.calls.at(-1).packet.params.cursor,'next')
  f.page=undefined
  f.result={structuredContent:{size:12}}
  assert.equal((await callConnector(f.entry,item.id,data)).text,'{"size":12}')
  f.result={content:[{type:'text',text:'x'.repeat(9000)}]}
  assert.equal((await callConnector(f.entry,item.id,data)).text.length,4500)
  f.tools=Array.from({length:30},(_,i)=>({...tool,name:'item'+i}))
  assert.equal((await listConnector(f.entry)).length,24)
  f.tools=[tool,tool]
  await assert.rejects(listConnector(f.entry),error(502))
})

test('stale descriptions, annotations, registrations and schemas all require a new approval',async t=>{
  const f=await fixture(t)
  const [{id}]=await listConnector(f.entry)
  for(const next of [{description:'Changed'},{annotations:{...tool.annotations,openWorldHint:true}},
    {annotations:{readOnlyHint:false}},{inputSchema:{...schema,required:['topic','limit']}}]){
    f.tools=[{...tool,...next}]
    await assert.rejects(callConnector(f.entry,id,data),error(409))
  }
  f.tools=[tool]
  await assert.rejects(callConnector({...f.entry,id:randomUUID()},id,data),error(409))
  await assert.rejects(callConnector({...f.entry,endpoint:f.entry.endpoint+'/changed'},id,data),error(409))
  assert.equal(f.executions().length,0)
})

test('unknown, missing, unlisted, oversized and mistyped arguments are never sent to the tool',async t=>{
  const f=await fixture(t)
  const [{id}]=await listConnector(f.entry)
  for(const input of [null,[],{},'tea',{topic:'water'},{...data,keyword:'a'.repeat(1025)},
    {...data,unknown:true},{...data,short:'false'},{...data,score:'2'},{...data,score:Infinity},
    {...data,score:NaN},{...data,limit:1.5},{...data,limit:2**53},{...data,keyword:{}},
    JSON.parse('{"topic":"tea","__proto__":"x"}')]){
    await assert.rejects(callConnector(f.entry,id,input),error(400))
  }
  assert.equal(f.executions().length,0)
})

test('bad responses, redirects, unsupported versions and server errors stay local and sanitized',async t=>{
  const f=await fixture(t)
  const [{id}]=await listConnector(f.entry)
  f.result={isError:true,content:[{type:'text',text:'payload-secret'}]}
  await assert.rejects(callConnector(f.entry,id,data),error(422))
  const response=(res,packet,fields)=>res.writeHead(200,{'content-type':'application/json'}).end(
    JSON.stringify({jsonrpc:'2.0',id:packet.id,result:hello,...fields}))
  for(const intercept of [
    res=>res.writeHead(302,{location:f.entry.endpoint+'/redirect'}).end(),
    res=>res.writeHead(401).end('payload-secret'),
    res=>res.writeHead(200).end('payload-secret'),
    res=>res.writeHead(200).end('x'.repeat(262145)),
    (res,p)=>response(res,p,{id:'different'}),
    (res,p)=>response(res,p,{result:{...hello,protocolVersion:'unrecognized'}}),
    (res,p)=>response(res,p,{result:{...hello,capabilities:{}}}),
    (res,p)=>response(res,p,{error:{message:'payload-secret'}})
  ]){
    f.intercept=intercept
    await assert.rejects(listConnector(f.entry),error(502))
  }
  assert.ok(f.calls.every(c=>c.url==='/mcp'))
})

test('cancellation aborts an open stream and terminates the negotiated session', {timeout:4000},async t=>{
  const f=await fixture(t)
  const controller=new AbortController()
  const [{id}]=await listConnector(f.entry)
  const waiting=Promise.withResolvers()
  f.intercept=(res,packet)=>{
    if(packet.method!=='tools/call') return
    res.writeHead(200,{'content-type':'text/event-stream'}).write(': waiting\n\n')
    waiting.resolve()
    return true
  }
  const task=callConnector(f.entry,id,data,{signal:controller.signal})
  await waiting.promise
  controller.abort(new Error('payload-secret'))
  await assert.rejects(task,e=>[409,502].includes(e.status)&&!e.message.includes('payload-secret'))
  assert.equal(f.deletes.length,2)
  assert.equal(f.executions().length,1)
})

test('only the coordinator can register, approve and revoke a connector, with explicit separate consent',async t=>{
  const f=await fixture(t)
  const dir=mkdtempSync(join(tmpdir(),'luma-connectors-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{think:null,execute:null})
  hub.ai={agentModel:()=>({local:true,name:'Fixture',enabled:true}),settings:async()=>({models:[],configs:{}})}
  const runtime=new AgentRuntime(hub,null,{scanCLI:async()=>[]})
  const peer=hub.pair({code:hub.createInvite().code,platform:'windows',name:'Phone',capabilities:['timer']}).deviceId
  const add={op:'add',name:'Shelf',endpoint:f.entry.endpoint}
  await assert.rejects(runtime.handle(peer,{...add,consent:true}),error(403))
  await assert.rejects(runtime.handle('mac',add),error(400))
  assert.equal(f.calls.length,0)
  const found=await runtime.handle('mac',{...add,consent:true})
  const {id}=found.catalog.find(t=>t.id.startsWith('mcp.'))
  assert.ok(!found.tools.includes(id))
  const approve={op:'set',enabled:true,provider:'current',tools:[id],maxSteps:4}
  await assert.rejects(runtime.handle('mac',approve),error(400))
  const enabled=await runtime.handle('mac',{...approve,consent:true})
  assert.deepEqual(enabled.tools,[...found.tools,id])
  f.tools=[{...tool,description:'Changed'}]
  await runtime.handle('mac',{op:'scan'})
  await assert.rejects(runtime.handle('mac',{...approve,consent:true}),error(400))
  const removed=await runtime.handle('mac',{op:'remove',id:found.connectors[0].id})
  assert.deepEqual(removed.connectors,[])
  assert.ok(!removed.tools.includes(id))
  assert.equal(f.executions().length,0)
})

test('removing one server preserves the other consent and new chats contact only approved servers',async t=>{
  const [a,b]=await Promise.all([fixture(t),fixture(t)])
  const dir=mkdtempSync(join(tmpdir(),'luma-servers-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{think:null,execute:null})
  hub.ai={agentModel:()=>({local:true,name:'Fixture',enabled:true}),settings:async()=>({models:[],configs:{}})}
  const runtime=new AgentRuntime(hub,null,{scanCLI:async()=>[]})
  const add=(name,f)=>runtime.handle('mac',{op:'add',name,endpoint:f.entry.endpoint,consent:true})
  await add('First',a)
  const description=await add('Second',b)
  const ids=description.catalog.map(t=>t.id).filter(id=>id.startsWith('mcp.'))
  const approve=tools=>runtime.handle('mac',{op:'set',enabled:true,provider:'current',tools,maxSteps:4,consent:true})
  assert.equal(ids.length,2)
  await approve([ids[1]])
  runtime.cache=null
  const counts=[a.calls.length,b.calls.length]
  await runtime.servicesFor(runtime.settings())
  assert.equal(a.calls.length,counts[0])
  assert.ok(b.calls.length>counts[1])
  await approve(ids)
  const remaining=await runtime.handle('mac',{op:'remove',id:description.connectors[0].id})
  assert.deepEqual(remaining.tools,[...description.tools,ids[1]])
  assert.equal(remaining.enabled,true)
  const empty=await runtime.handle('mac',{op:'remove',id:description.connectors[1].id})
  assert.equal(empty.enabled,true)
  assert.deepEqual(empty.tools,description.tools)
})
