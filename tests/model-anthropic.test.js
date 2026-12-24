// Contract 5.9, THE ADAPTERS OVER HTTP, anthropic and gemini against the fake server.
// Every key, name and count here is made up.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createAnthropic} from '../hub/model-anthropic.js'
import {createGemini} from '../hub/model-gemini.js'
import {startProviderServer} from './simulator/provider-server.js'

const PROVIDERS={
  anthropic:{create:createAnthropic,key:'sk-ant-made-up-canary',
    url:'https://api.anthropic.com/v1/messages'},
  gemini:{create:createGemini,key:'gm-made-up-canary',
    url:'https://generativelanguage.googleapis.com/v1beta/models/model-1:streamGenerateContent?alt=sse'}
}
const names=Object.keys(PROVIDERS)
const TOOLS=[
  {name:'notes.add',description:'Add a note',schema:{type:'object',properties:{title:{type:'string'}}}},
  {name:'look_up',description:'Look something up',schema:{type:'object',properties:{query:{type:'string'}}}}
]
const spec=(provider,fields={},route={})=>({call:'call_1',purpose:'reasoning-only',
  route:{id:'route-1',provider,connection:'conn-1',type:'api',host:'machine-1',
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
// A base that a row holds is never used for these two.
const adapterFor=(provider,fetcher,open)=>PROVIDERS[provider].create({fetcher,
  open:open??(async()=>({key:PROVIDERS[provider].key,base:'https://elsewhere.invalid/v1/'}))})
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
const usageEvent=(input,cacheRead,cacheWrite,output,reasoning)=>
  ({type:'usage',input,cacheRead,cacheWrite,output,reasoning,source:'provider'})
const bytes=values=>new TextEncoder().encode(values.map(v=>'data: '+JSON.stringify(v)+'\n\n').join(''))
// A fetcher that answers with server-sent events of the test's own.
const streamed=values=>async()=>new Response(bytes(values))
const refused=(code,retryAfter=null)=>({type:'refused',code,retryAfter})

const USAGE={input:30,cacheRead:4,cacheWrite:2,output:12,reasoning:3}

test('both: text in pieces, two uses in one reply, usage with cache reads and writes, and the first delta before the last piece',async t=>{
  // Anthropic tells the input first, with the output still to come. The fake server writes it no count of reasoning.
  // Gemini has no count of cache writes, so that one is unknown and not 0.
  const usage={
    anthropic:[usageEvent(30,4,2,'unknown','unknown'),usageEvent(30,4,2,12,'unknown')],
    gemini:[usageEvent(30,4,'unknown',12,3)]
  }
  for(const provider of names){
    const server=await served(t,{cut:7,script:[{answer:'reply',text:'Adding both now.',usage:USAGE,
      use:[{name:'notes_add',input:{title:'first €'}},{name:'look_up',input:{query:'second'}}]}]})
    const events=await ask(adapterFor(provider,server.fetcher),spec(provider))
    const deltas=events.filter(e=>e.type==='delta')
    assert.ok(deltas.length>1,provider)
    assert.equal(deltas.map(e=>e.text).join(''),'Adding both now.',provider)
    assert.deepEqual(events.at(-1),{type:'reply',text:'Adding both now.',
      use:[{name:'notes.add',input:{title:'first €'}},{name:'look_up',input:{query:'second'}}]},provider)
    assert.deepEqual(events.filter(e=>e.type==='usage'),usage[provider],provider)
    assert.equal(server.seen().length,1,provider)
    assert.equal(server.seen()[0].stream,true,provider)
  }

  const pieces={
    anthropic:[[{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'one'}}],
      [{type:'message_delta',delta:{stop_reason:'end_turn'}},{type:'message_stop'}]],
    gemini:[[{candidates:[{content:{parts:[{text:'one'}]}}]}],
      [{candidates:[{content:{parts:[]},finishReason:'STOP'}]}]]
  }
  for(const provider of names){
    const [first,rest]=pieces[provider]
    let controller
    const fetcher=async()=>new Response(new ReadableStream({start(c){
      controller=c
      c.enqueue(bytes(first))
    }}))
    const events=adapterFor(provider,fetcher).ask(spec(provider),{signal:new AbortController().signal})
    // The rest is not sent yet: an adapter that waited for it would never give this.
    assert.deepEqual((await events.next()).value,{type:'delta',text:'one'},provider)
    controller.enqueue(bytes(rest))
    controller.close()
    assert.deepEqual(await all(events),[{type:'reply',text:'one',use:[]}],provider)
  }
})

test('the ten ends of s5c-compatible, each with the same code',async t=>{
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
  for(const provider of names){
    for(const [entry,end] of cases){
      const what=provider+' '+entry.answer+' '+(entry.status??'')
      const server=await served(t,{script:[entry,{answer:'reply',text:'a second ask'}]})
      const events=await ask(adapterFor(provider,server.fetcher),spec(provider))
      assert.deepEqual(events.at(-1),end,what)
      assert.equal(events.filter(e=>['reply','refused','lost'].includes(e.type)).length,1,what)
      // What was reported before a refusal is kept.
      if(end.code==='too_long' || end.code==='tool_refused') assert.equal(events.at(-2).type,'usage',what)
      assert.equal(server.seen().length,1,what)
    }
    // A key that may not be opened sends nothing, and a signal ends the adapter with no further event.
    const wire=recording(async()=>assert.fail('sent'))
    assert.deepEqual(await ask(adapterFor(provider,wire.fetcher,async()=>{ throw new Error('no consent') }),spec(provider)),
      [refused('signed_out')],provider)
    assert.equal(wire.sent.length,0,provider)
    const server=await served(t,{script:[{answer:'silent'}]})
    const end=new AbortController()
    const done=ask(adapterFor(provider,server.fetcher),spec(provider),end.signal)
    setTimeout(()=>end.abort(),50)
    assert.deepEqual(await done,[],provider)
  }
})

test('the key is in a header and never in the address',async t=>{
  const [add,look]=TOOLS
  const schema={type:'object',properties:{title:{type:'string'}}}
  const sent={
    anthropic:{
      headers:key=>({'x-api-key':key,'anthropic-version':'2023-06-01'}),
      body:{model:'model-1',system:[{type:'text',text:'Rule one.'}],
        messages:[{role:'user',content:[{type:'text',text:'Earlier words.'},{type:'text',text:'Add two notes.'}]}],
        max_tokens:8192,stream:true,
        tools:[{name:'notes_add',description:add.description,input_schema:add.schema},
          {name:'look_up',description:look.description,input_schema:look.schema}]},
      // The effort and the output schema, each in the provider's own field.
      asked:body=>({...body,output_config:{effort:'low',format:{type:'json_schema',schema}}})
    },
    gemini:{
      headers:key=>({'x-goog-api-key':key}),
      body:{systemInstruction:{parts:[{text:'Rule one.'}]},
        contents:[{role:'user',parts:[{text:'Earlier words.'},{text:'Add two notes.'}]}],
        generationConfig:{maxOutputTokens:8192},
        tools:[{functionDeclarations:[
          {name:'notes_add',description:add.description,parametersJsonSchema:add.schema},
          {name:'look_up',description:look.description,parametersJsonSchema:look.schema}]}]},
      asked:body=>({...body,generationConfig:{maxOutputTokens:8192,thinkingConfig:{thinkingLevel:'low'},
        responseMimeType:'application/json',responseJsonSchema:schema}})
    }
  }
  for(const provider of names){
    const {key,url}=PROVIDERS[provider],{headers,body,asked}=sent[provider]
    const server=await served(t,{script:[{answer:'reply',text:'ok'},{answer:'reply',text:'{}'}]})
    const wire=recording(server.fetcher),opened=[]
    const adapter=adapterFor(provider,wire.fetcher,async connection=>{ opened.push(connection); return {key,base:null} })
    await ask(adapter,spec(provider,{},{effort:'high'}))
    await ask(adapter,spec(provider,{schema},{effort:'low',efforts:['low','high']}))
    assert.deepEqual(opened,['conn-1','conn-1'],provider)
    for(const {url:to,headers:with_,body:text,method} of wire.sent){
      assert.equal(to,url,provider)
      assert.equal(to.includes(key),false,provider)
      assert.equal(text.includes(key),false,provider)
      assert.equal(method,'POST',provider)
      assert.deepEqual(with_,{'content-type':'application/json',accept:'text/event-stream',...headers(key)},provider)
    }
    // An effort that the route does not offer is left out.
    assert.deepEqual(JSON.parse(wire.sent[0].body),body,provider)
    assert.deepEqual(JSON.parse(wire.sent[1].body),asked(body),provider)
  }
})

test('Gemini\'s reply with a blocked reason and no text is refused invalid_answer and is no empty answer',async()=>{
  const gemini=(...values)=>ask(adapterFor('gemini',streamed(values)),spec('gemini'))
  const invalid=refused('invalid_answer')
  assert.deepEqual(await gemini({promptFeedback:{blockReason:'SAFETY'}}),[invalid])
  assert.deepEqual(await gemini({promptFeedback:{blockReason:'OTHER'},usageMetadata:{promptTokenCount:9}}),
    [usageEvent(9,'unknown','unknown','unknown','unknown'),invalid])
  assert.deepEqual(await gemini({candidates:[{finishReason:'SAFETY'}]}),[invalid])
  assert.deepEqual(await gemini({error:{message:'made up'}}),[invalid])
  // The same holds for an Anthropic answer that declines, errs in the stream or ends with no stop reason.
  const anthropic=(...values)=>ask(adapterFor('anthropic',streamed(values)),spec('anthropic'))
  assert.deepEqual(await anthropic({type:'message_delta',delta:{stop_reason:'refusal'}},{type:'message_stop'}),[invalid])
  assert.deepEqual(await anthropic({type:'error',error:{message:'made up'}}),[invalid])
  assert.deepEqual(await anthropic({type:'message_stop'}),[invalid])
})
