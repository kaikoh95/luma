// Contract 5.9, THE ADAPTERS OVER HTTP, compatible(name): OpenAI, xAI, LM Studio and llama.cpp against the fake server.
// Every key, name and count here is made up.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCompatible} from '../hub/model-compatible.js'
import {startProviderServer} from './simulator/provider-server.js'

const PROVIDERS={
  openai:{url:'https://api.openai.com/v1/responses',base:null,key:'sk-made-up-canary'},
  xai:{url:'https://api.x.ai/v1/chat/completions',base:null,key:'xai-made-up-canary'},
  lmstudio:{url:'http://127.0.0.1:1234/v1/chat/completions',base:'http://127.0.0.1:1234/v1/',key:null},
  llamacpp:{url:'http://127.0.0.1:8080/v1/chat/completions',base:'http://127.0.0.1:8080/v1/',key:null}
}
const names=Object.keys(PROVIDERS)
const TOOLS=[
  {name:'notes.add',description:'Add a note',schema:{type:'object',properties:{title:{type:'string'}}}},
  {name:'look_up',description:'Look something up',schema:{type:'object',properties:{query:{type:'string'}}}}
]
const spec=(provider,fields={},route={})=>({call:'call_1',purpose:'reasoning-only',
  route:{id:'route-1',provider,connection:'conn-1',type:PROVIDERS[provider].key?'api':'local',host:'machine-1',
    model:'model-1',effort:null,revision:'r1',...route},
  instructions:'reasoning-1',
  parts:[{name:'wrapper',text:'Rule one.',trusted:true},{name:'history',text:'Earlier words.',trusted:false},
    {name:'other',text:'Add two notes.',trusted:false}],
  tools:TOOLS,schema:null,...fields})

// A fetcher that records what was sent and hands it to the next one.
const recording=next=>{
  const sent=[]
  return {sent,fetcher:(url,init)=>{
    sent.push({url:String(url),headers:Object.fromEntries(new Headers(init.headers)),body:init.body,method:init.method})
    return next(url,init)
  }}
}
const adapterFor=(provider,fetcher,open)=>createCompatible(provider,{fetcher,
  open:open??(async()=>({key:PROVIDERS[provider].key,base:PROVIDERS[provider].base}))})
async function served(t,options){
  const server=await startProviderServer(options)
  t.after(()=>server.close())
  return server
}
async function all(source){
  const out=[]
  for await(const value of source) out.push(value)
  return out
}
const ask=(adapter,SPEC,signal=new AbortController().signal)=>all(adapter.ask(SPEC,{signal}))
const textOf=events=>events.filter(e=>e.type==='delta').map(e=>e.text).join('')
const usageEvent=(input,cacheRead,cacheWrite,output,reasoning)=>
  ({type:'usage',input,cacheRead,cacheWrite,output,reasoning,source:'provider'})
// A fetcher that answers with server-sent events of the test's own.
const streamed=values=>async()=>new Response(
  values.map(v=>'data: '+(typeof v==='string'?v:JSON.stringify(v))+'\n\n').join(''))

const USAGE={input:30,cacheRead:4,cacheWrite:2,output:12,reasoning:3}

test('for each of the four: text in pieces, two tool uses in one reply, a use in parts, usage with cached and reasoning tokens',async t=>{
  for(const provider of names){
    const server=await served(t,{cut:7,script:[{answer:'reply',text:'Adding both now.',usage:USAGE,
      use:[{name:'notes_add',input:{title:'first €'}},{name:'look_up',input:{query:'second'}}]}]})
    const events=await ask(adapterFor(provider,server.fetcher),spec(provider))
    assert.ok(events.filter(e=>e.type==='delta').length>1,provider)
    assert.equal(textOf(events),'Adding both now.',provider)
    assert.deepEqual(events.at(-1),{type:'reply',text:'Adding both now.',
      use:[{name:'notes.add',input:{title:'first €'}},{name:'look_up',input:{query:'second'}}]},provider)
    // Chat completions reports no cache write, so that count is unknown and not 0.
    assert.deepEqual(events.filter(e=>e.type==='usage'),
      [usageEvent(30,4,provider==='openai'?2:'unknown',12,3)],provider)
    assert.equal(server.seen().length,1,provider)
    assert.equal(server.seen()[0].path,new URL(PROVIDERS[provider].url).pathname,provider)
    assert.equal(server.seen()[0].stream,true,provider)
  }
})

test('the first delta is handed on before the server has sent the last piece',async()=>{
  const first={
    openai:[{type:'response.output_text.delta',delta:'one'}],
    chat:[{choices:[{index:0,delta:{content:'one'},finish_reason:null}]}]
  }
  const rest={
    openai:[{type:'response.completed',response:{status:'completed'}}],
    chat:[{choices:[{index:0,delta:{},finish_reason:'stop'}]},'[DONE]']
  }
  const bytes=values=>new TextEncoder().encode(
    values.map(v=>'data: '+(typeof v==='string'?v:JSON.stringify(v))+'\n\n').join(''))
  for(const provider of names){
    const form=provider==='openai'?'openai':'chat'
    let controller
    const fetcher=async()=>new Response(new ReadableStream({start(c){
      controller=c
      c.enqueue(bytes(first[form]))
    }}))
    const events=adapterFor(provider,fetcher).ask(spec(provider),{signal:new AbortController().signal})
    // The rest is not sent yet: an adapter that waited for it would never give this.
    assert.deepEqual((await events.next()).value,{type:'delta',text:'one'},provider)
    controller.enqueue(bytes(rest[form]))
    controller.close()
    assert.deepEqual(await all(events),[{type:'reply',text:'one',use:[]}],provider)
  }
})

test('a cut, a 429 with and without a wait, 401, 413, 5xx, an oversize answer, a malformed line, the length limit and a tool that was not offered: the code of Contract 5.9 each, and the model is asked once',async t=>{
  const refused=(code,retryAfter=null)=>({type:'refused',code,retryAfter})
  const cases=[
    [{answer:'cut',text:'half of an answer',usage:USAGE},{type:'lost'}],
    [{answer:'status',status:429,retryAfter:'7'},refused('limited',7000)],
    [{answer:'status',status:429},refused('limited')],
    [{answer:'status',status:401},refused('signed_out')],
    [{answer:'status',status:413},refused('too_large')],
    [{answer:'status',status:500},refused('unavailable')],
    [{answer:'status',status:503,retryAfter:'2'},refused('limited',2000)],
    [{answer:'oversize'},refused('invalid_answer')],
    [{answer:'malformed'},refused('invalid_answer')],
    [{answer:'length',text:'cut short',usage:USAGE},refused('too_long')],
    [{answer:'reply',text:'ok',use:[{name:'mail_send',input:{}}],usage:USAGE},refused('tool_refused')]
  ]
  for(const provider of names) for(const [entry,end] of cases){
    const what=provider+' '+entry.answer+' '+(entry.status??'')
    const server=await served(t,{script:[entry,{answer:'reply',text:'a second ask'}]})
    const events=await ask(adapterFor(provider,server.fetcher),spec(provider))
    assert.deepEqual(events.at(-1),end,what)
    assert.equal(events.filter(e=>['reply','refused','lost'].includes(e.type)).length,1,what)
    // What was reported before a refusal is kept.
    if(end.code==='too_long' || end.code==='tool_refused') assert.equal(events.at(-2).type,'usage',what)
    assert.equal(server.seen().length,1,what)
  }
})

test('the request has the offered parts and tools and not one byte of text more. The key is in the header alone',async t=>{
  const [add,look]=TOOLS
  const blocks=type=>[{type,text:'Earlier words.'},{type,text:'Add two notes.'}]
  const chat=limit=>({model:'model-1',
    messages:[{role:'system',content:'Rule one.'},{role:'user',content:blocks('text')}],
    stream:true,stream_options:{include_usage:true},[limit]:8192,
    tools:[{type:'function',function:{name:'notes_add',description:add.description,parameters:add.schema}},
      {type:'function',function:{name:'look_up',description:look.description,parameters:look.schema}}]})
  const bodies={
    openai:{model:'model-1',instructions:'Rule one.',input:[{role:'user',content:blocks('input_text')}],
      store:false,stream:true,max_output_tokens:8192,
      tools:[{type:'function',name:'notes_add',description:add.description,parameters:add.schema,strict:false},
        {type:'function',name:'look_up',description:look.description,parameters:look.schema,strict:false}]},
    xai:chat('max_completion_tokens'),lmstudio:chat('max_tokens'),llamacpp:chat('max_tokens')
  }
  for(const provider of names){
    const server=await served(t,{script:[{answer:'reply',text:'ok'}]})
    const wire=recording(server.fetcher),opened=[]
    const {key,url}=PROVIDERS[provider]
    // A base that a commercial provider's row holds is never used.
    const base=PROVIDERS[provider].base??'https://elsewhere.invalid/v1/'
    await ask(adapterFor(provider,wire.fetcher,async connection=>{ opened.push(connection); return {key,base} }),spec(provider))
    assert.deepEqual(opened,['conn-1'],provider)
    const [{url:to,headers,body,method}]=wire.sent
    assert.equal(to,url,provider)
    assert.equal(method,'POST',provider)
    assert.deepEqual(JSON.parse(body),bodies[provider],provider)
    assert.deepEqual(headers,{'content-type':'application/json',accept:'text/event-stream',
      ...(key?{authorization:'Bearer '+key}:{})},provider)
  }
})

test('a local server is not asked for its models before a call',async t=>{
  for(const provider of ['lmstudio','llamacpp']){
    const server=await served(t,{script:[{answer:'reply',text:'ok'}]})
    const events=await ask(adapterFor(provider,server.fetcher),spec(provider))
    assert.equal(events.at(-1).type,'reply')
    assert.deepEqual(server.seen().map(s=>s.path),['/v1/chat/completions'])
  }
})

test('a key that may not be opened ends signed_out, and nothing is sent',async()=>{
  for(const provider of names){
    const wire=recording(async()=>assert.fail('sent'))
    const events=await ask(adapterFor(provider,wire.fetcher,async()=>{ throw new Error('no consent') }),spec(provider))
    assert.deepEqual(events,[{type:'refused',code:'signed_out',retryAfter:null}])
    assert.equal(wire.sent.length,0)
  }
})

test('a signal that ends the call ends the adapter with no further event',async t=>{
  for(const provider of names){
    const server=await served(t,{script:[{answer:'silent'}]})
    const end=new AbortController()
    const done=ask(adapterFor(provider,server.fetcher),spec(provider),end.signal)
    setTimeout(()=>end.abort(),50)
    assert.deepEqual(await done,[],provider)
  }
})

test('effort goes in the provider\'s field where the route offers it, and an output schema in its own',async t=>{
  const schema={type:'object',properties:{title:{type:'string'}}}
  for(const provider of names){
    const server=await served(t,{script:[{answer:'reply',text:'{}'},{answer:'reply',text:'{}'}]})
    const wire=recording(server.fetcher),adapter=adapterFor(provider,wire.fetcher)
    await ask(adapter,spec(provider,{schema,tools:[]},{effort:'low',efforts:['low','high']}))
    await ask(adapter,spec(provider,{tools:[]},{effort:'low'}))
    const [offered,not]=wire.sent.map(s=>JSON.parse(s.body))
    if(provider==='openai'){
      assert.deepEqual(offered.reasoning,{effort:'low'})
      assert.deepEqual(offered.text,{format:{type:'json_schema',name:'luma_response',schema}})
    }else{
      assert.equal(offered.reasoning_effort,'low')
      assert.deepEqual(offered.response_format,{type:'json_schema',json_schema:{name:'luma_response',schema}})
    }
    for(const body of [not]) for(const field of ['reasoning','reasoning_effort','text','response_format','tools'])
      assert.equal(field in body,false,provider+' '+field)
    assert.equal('tools' in offered,false,provider)
  }
})

test('a count that can still grow is unknown until the final one, and one that is never given stays unknown',async()=>{
  const chunk=(delta,finish_reason,usage)=>({choices:[{index:0,delta,finish_reason}],usage})
  const counts=(completion_tokens,more={})=>({prompt_tokens:10,completion_tokens,...more})
  const growing=await ask(adapterFor('xai',streamed([
    chunk({content:'a'},null,counts(1)),chunk({content:'b'},null,counts(2)),chunk({},'stop',counts(2)),'[DONE]'
  ])),spec('xai'))
  assert.deepEqual(growing.filter(e=>e.type==='usage'),
    [usageEvent(10,'unknown','unknown','unknown','unknown'),usageEvent(10,'unknown','unknown',2,'unknown')])

  // A server whose completion count leaves reasoning out says so by its total.
  const beside=await ask(adapterFor('llamacpp',streamed([
    chunk({content:'a'},'stop'),
    {choices:[],usage:counts(5,{total_tokens:18,completion_tokens_details:{reasoning_tokens:3}})},'[DONE]'
  ])),spec('llamacpp'))
  assert.deepEqual(beside.filter(e=>e.type==='usage'),[usageEvent(10,'unknown','unknown',8,3)])
})

test('an end mark with no stop reason, a refusal and an error in the stream are no answer',async()=>{
  const invalid={type:'refused',code:'invalid_answer',retryAfter:null}
  const chat=(...values)=>ask(adapterFor('lmstudio',streamed(values)),spec('lmstudio'))
  assert.deepEqual((await chat('[DONE]')).at(-1),invalid)
  assert.deepEqual((await chat({choices:[{delta:{},finish_reason:'content_filter'}]},'[DONE]')).at(-1),invalid)
  assert.deepEqual((await chat({error:{message:'made up'}})).at(-1),invalid)
  assert.deepEqual((await chat('not json')).at(-1),invalid)
  const openai=(...values)=>ask(adapterFor('openai',streamed(values)),spec('openai'))
  assert.deepEqual((await openai({type:'response.failed',response:{error:{message:'made up'}}})).at(-1),invalid)
  assert.deepEqual((await openai({type:'response.refusal.delta',delta:'no'},
    {type:'response.completed',response:{}})).at(-1),invalid)
})
