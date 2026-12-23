// The wire of Contract 5.9 for every adapter over HTTP, and the fake server that speaks the five forms.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {connect} from 'node:net'
import {post,events,records,names,use,prompt,maxOutput} from '../hub/model-wire.js'
import {startProviderServer} from './simulator/provider-server.js'

const forms=[
  {form:'openai responses',url:'https://api.openai.com/v1/responses',read:events},
  {form:'chat completions',url:'https://api.x.ai/v1/chat/completions',read:events},
  {form:'anthropic messages',url:'https://api.anthropic.com/v1/messages',read:events},
  {form:'gemini',url:'https://generativelanguage.googleapis.com/v1beta/models/made-up:streamGenerateContent?alt=sse',read:events},
  {form:'ollama',url:'http://127.0.0.1:11434/api/chat',read:records}
]

async function all(source){
  const out=[]
  for await(const value of source) out.push(value)
  return out
}
async function served(t,options){
  const server=await startProviderServer(options)
  t.after(()=>server.close())
  return server
}
const ask=(server,more={})=>post({url:forms[0].url,headers:{},body:{stream:true},
  signal:new AbortController().signal,fetcher:server?.fetcher,...more})
// A fetcher that answers with a made-up body and notes whether it was cancelled.
function made(chunks,init){
  const seen={cancelled:false}
  let at=0
  const fetcher=async()=>new Response(new ReadableStream({
    pull(controller){ at<chunks.length?controller.enqueue(chunks[at++]):controller.close() },
    cancel(){ seen.cancelled=true }
  },{highWaterMark:0}),init)
  return {fetcher,seen}
}

test('an answer of each form cut into pieces of 1, 7 and 4,096 bytes gives the same events, with a letter of three bytes across a cut',async t=>{
  const text='Ten € and a second € here.'
  const entry={answer:'reply',text,use:[{name:'note_add',input:{title:'€'}}],
    usage:{input:30,cacheRead:4,cacheWrite:2,output:12,reasoning:3}}
  for(const {form,url,read} of forms){
    const results=[]
    for(const cut of [1,7,4096,1e6]){
      const server=await served(t,{script:[entry],cut})
      const answer=await ask(server,{url})
      assert.equal(answer.ok,true,form)
      const sizes=[]
      const lines=(async function*(){ for await(const chunk of answer.lines){ sizes.push(chunk.byteLength); yield chunk } })()
      results.push(await all(read(lines)))
      assert.ok(Math.max(...sizes)<=cut,form+' was not cut into '+cut)
      answer.close()
    }
    for(const result of results) assert.deepEqual(result,results.at(-1),form)
    assert.ok(results[0].length>1,form)
    assert.match(JSON.stringify(results[0]),/€/,form)
  }
})

test('a request of 131,073 bytes is not sent. An answer over 2 MiB and a line over 262,144 bytes end the connection',async t=>{
  const server=await served(t,{script:[{answer:'reply',text:'ok'},{answer:'oversize'}]})
  const sized=bytes=>'"'+'a'.repeat(bytes-2)+'"'
  assert.deepEqual(await ask(server,{body:sized(131073)}),{ok:false,code:'too_large',retryAfter:null})
  assert.equal(server.seen().length,0)
  const within=await ask(server,{body:sized(131072)})
  assert.equal(within.ok,true)
  await all(within.lines)
  assert.equal(server.seen()[0].bytes,131072)

  const large=await ask(server)
  let total=0
  await assert.rejects(async()=>{ for await(const chunk of large.lines) total+=chunk.byteLength },{message:'invalid_answer'})
  assert.ok(total<=2*1024*1024)

  const line=bytes=>[Buffer.from('a'.repeat(1000)),Buffer.from('a'.repeat(bytes-1000)),Buffer.from('\n'),Buffer.from('more\n')]
  const fits=made(line(262144))
  const fine=await ask(server,{fetcher:fits.fetcher})
  await all(fine.lines)
  const long=made(line(262145))
  const answer=await ask(server,{fetcher:long.fetcher})
  await assert.rejects(all(answer.lines),{message:'invalid_answer'})
  assert.equal(long.seen.cancelled,true)

  const declared=made([Buffer.from('a')],{headers:{'content-length':String(2*1024*1024+1)}})
  assert.deepEqual(await ask(server,{fetcher:declared.fetcher}),{ok:false,code:'invalid_answer',retryAfter:null})
  assert.equal(declared.seen.cancelled,true)
})

test('a redirect is refused, a secret in an error body is in no result, and retry-after in seconds, as a date, absent and as nonsense gives ms or null',async t=>{
  const secret='canary-made-up-secret'
  const date=new Date(Date.now()+3_600_000).toUTCString()
  const limited=retryAfter=>({answer:'status',status:429,retryAfter,text:secret})
  const server=await served(t,{script:[{answer:'status',status:302,text:secret},limited(7),limited(date),limited(),limited('soon -5'),limited('9'.repeat(400)),
    {answer:'status',status:500,text:secret}]})
  const results=[]
  for(let i=0;i<7;i++) results.push(await ask(server))
  assert.deepEqual(results[0],{ok:false,code:'unavailable',retryAfter:null})
  assert.equal(server.seen().length,7,'the redirect was followed')
  assert.deepEqual(results[1],{ok:false,code:'limited',retryAfter:7000})
  assert.ok(results[2].retryAfter>3_000_000 && results[2].retryAfter<=3_600_000 && Number.isInteger(results[2].retryAfter))
  for(const i of [3,4,5]) assert.deepEqual(results[i],{ok:false,code:'limited',retryAfter:null})
  assert.ok(!JSON.stringify(results).includes(secret))
  // A fetcher's own error can quote the address or the key.
  const failed=await ask(server,{fetcher:async()=>{ throw new Error(secret) }})
  assert.deepEqual(failed,{ok:false,code:'unavailable',retryAfter:null})
})

test('names: a dot, two that fall together, 64 characters, and back of a name that was not offered',()=>{
  const long='x'.repeat(70)
  const tools=['note.add','note_add','note add',long,long+'y','é😀'].map(name=>({name,description:'d '+name,schema:{type:'object'}}))
  const {out,back}=names(tools)
  assert.deepEqual(out.map(tool=>tool.name),['note_add','note_add_2','note_add_3','x'.repeat(64),'x'.repeat(62)+'_2','__'])
  for(const tool of out) assert.match(tool.name,/^[A-Za-z0-9_-]{1,64}$/)
  assert.deepEqual(out[0],{name:'note_add',description:'d note.add',schema:{type:'object'}})
  out.forEach((tool,i)=>assert.equal(back(tool.name),tools[i].name))
  assert.equal(back('note.add'),null)
  assert.equal(back('other'),null)
  assert.equal(back('constructor'),null)
})

test('the fake server binds 127.0.0.1 alone and close leaves no open socket',async t=>{
  const server=await served(t,{script:[{answer:'silent'}]})
  const base=new URL(server.base)
  assert.equal(base.hostname,'127.0.0.1')
  const reach=host=>new Promise(resolve=>{
    const socket=connect({host,port:Number(base.port)})
    socket.on('connect',()=>{ socket.destroy(); resolve('open') })
    socket.on('error',()=>resolve('refused'))
  })
  assert.equal(await reach('::1'),'refused')
  const held=connect({host:'127.0.0.1',port:Number(base.port)})
  await new Promise(resolve=>held.on('connect',resolve))
  const ended=new Promise(resolve=>{ held.on('error',()=>{}); held.on('close',resolve); held.resume() })
  const answer=await ask(server)
  const reading=assert.rejects(all(answer.lines),{message:'unavailable'})
  await server.close()
  await ended
  await reading
  assert.equal(await reach('127.0.0.1'),'refused')
})

test('lines are read as server-sent events and as JSON lines, and one that does not parse is an invalid answer',async()=>{
  const from=text=>(async function*(){ yield Buffer.from(text) })()
  assert.deepEqual(await all(events(from(': beat\r\nevent: a\r\ndata: 1\r\ndata:2\r\n\r\nid: 3\n\ndata: [DONE]\n\ndata: cut off'))),
    [{event:'a',data:'1\n2'},{event:'message',data:'[DONE]'}])
  assert.deepEqual(await all(records(from(': beat\r\n{"a":1}\r\n\n{"b":2}'))),[{a:1},{b:2}])
  await assert.rejects(all(events(from('<html>\n\n'))),{message:'invalid_answer'})
  await assert.rejects(all(records(from('{not json\n'))),{message:'invalid_answer'})
  await assert.rejects(all(events((async function*(){ yield Buffer.from([0x64,0x3a,0xff,0x0a]) })())),{message:'invalid_answer'})
})

test('tool input, the two texts of a prompt and the output bound',()=>{
  assert.deepEqual(use(''),{})
  assert.deepEqual(use('{"a":1}'),{a:1})
  for(const bad of ['[]','1','null','"a"','{']) assert.throws(()=>use(bad),{message:'invalid_answer'},bad)
  const parts=[{name:'a',text:'one',trusted:true},{name:'b',text:'two',trusted:false},{name:'c',text:'three',trusted:true},{name:'d',text:'four',trusted:false}]
  assert.deepEqual(prompt(parts),{system:'one\n\nthree',user:'two\n\nfour'})
  assert.equal(maxOutput,8192)
})

test('a status says which refusal it is, and a connection that ends says whether an answer had begun',async t=>{
  const statuses=[[401],[403],[413],[429],[529,2],[503,2],[529],[503],[500],[400]]
  const server=await served(t,{script:[...statuses.map(([status,retryAfter])=>({answer:'status',status,retryAfter})),{answer:'cut',text:'half of this'}]})
  const codes=[]
  for(const _ of statuses) codes.push((await ask(server)).code)
  assert.deepEqual(codes,['signed_out','signed_out','too_large','limited','limited','limited','unavailable','unavailable','unavailable','invalid_answer'])
  const cut=await ask(server)
  await assert.rejects(all(cut.lines),{message:'lost'})

  const stuck=async(url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  assert.deepEqual(await ask(server,{fetcher:stuck,connectMs:20}),{ok:false,code:'unavailable',retryAfter:null})
  const stop=new AbortController()
  const asked=ask(server,{fetcher:stuck,signal:stop.signal})
  stop.abort(new Error('stopped'))
  await assert.rejects(asked,{message:'stopped'})
  // The headers come at once however busy the machine is, so the bound can only end the reading.
  const mute=async(url,{signal})=>new Response(new ReadableStream({start(controller){
    signal.addEventListener('abort',()=>controller.error(signal.reason))
  }}))
  const slow=await ask(server,{fetcher:mute,whole:40})
  assert.equal(slow.ok,true)
  await assert.rejects(all(slow.lines),{message:'unavailable'})
})

test('the fake server keeps what it was asked, sends known addresses alone to itself and waits between pieces',async t=>{
  const server=await served(t,{script:[{answer:'reply',text:'ab',gapMs:5},{answer:'length',text:'ab'},{answer:'malformed'}]})
  const started=Date.now()
  const first=await ask(server,{headers:{authorization:'Bearer canary-key'},body:{stream:true,tools:[{type:'function',name:'note_add'}]}})
  await all(events(first.lines))
  assert.ok(Date.now()-started>=10)
  const second=await ask(server,{url:'http://localhost:1234/v1/chat/completions',body:{stream:true,tools:[{type:'function',function:{name:'a'}}]}})
  assert.match(JSON.stringify(await all(events(second.lines))),/"finish_reason\\":\\"length/)
  const third=await ask(server,{url:forms[4].url,body:{stream:false}})
  await assert.rejects(all(records(third.lines)),{message:'invalid_answer'})
  assert.deepEqual(server.seen().map(({provider,path,tools,stream})=>({provider,path,tools,stream})),[
    {provider:'openai',path:'/v1/responses',tools:['note_add'],stream:true},
    {provider:'lmstudio',path:'/v1/chat/completions',tools:['a'],stream:true},
    {provider:'ollama',path:'/api/chat',tools:[],stream:false}])
  assert.equal(server.has('canary-key'),true)
  assert.equal(server.has('canary-other'),false)
  for(const url of ['https://example.invalid/v1/responses','http://10.0.0.1:11434/api/chat','http://api.openai.com/v1/responses'])
    await assert.rejects(server.fetcher(url,{method:'POST'}),TypeError,url)
})

test('a count that the script leaves out is left out of the totals too',async t=>{
  const server=await served(t,{script:[{answer:'reply',text:'ab',usage:{input:3}}]})
  const answer=await ask(server,{url:forms[1].url,body:{stream:true,stream_options:{include_usage:true}}})
  const usages=(await all(events(answer.lines))).filter(({data})=>data.includes('"usage"'))
  assert.deepEqual(usages.map(({data})=>JSON.parse(data).usage),[{prompt_tokens:3,prompt_tokens_details:{},completion_tokens_details:{}}])
})

test('with no connectMs given, headers that come after 29 s are read, and with none after 30 s the call ends unavailable',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const headersAfter=ms=>async(url,{signal})=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>resolve(new Response('data: 1\n\n')),ms)
    signal.addEventListener('abort',()=>{ clearTimeout(timer); reject(signal.reason) })
  })
  const asked=ask(null,{fetcher:headersAfter(29_000)})
  t.mock.timers.tick(29_000)
  const answer=await asked
  assert.equal(answer.ok,true)
  assert.deepEqual(await all(events(answer.lines)),[{event:'message',data:'1'}])

  const late=ask(null,{fetcher:headersAfter(30_001)})
  t.mock.timers.tick(30_000)
  t.mock.timers.tick(1)
  assert.deepEqual(await late,{ok:false,code:'unavailable',retryAfter:null})
})

test('a 404 is unavailable, 400, 402, 408 and every other 4xx without a code of its own are invalid_answer, and a 3xx is unavailable',async()=>{
  const codeOf=async status=>(await ask(null,{fetcher:async()=>new Response(null,{status})})).code
  assert.equal(await codeOf(404),'unavailable')
  const own=new Set([401,403,404,413,429])
  for(let status=400;status<500;status++)
    if(!own.has(status)) assert.equal(await codeOf(status),'invalid_answer',String(status))
  for(const status of [300,301,302,303,304,307,308]) assert.equal(await codeOf(status),'unavailable',String(status))
})
