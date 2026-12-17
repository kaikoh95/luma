// Deterministic response fixtures only. Every request gets an injected transport.
import test from 'node:test'
import assert from 'node:assert/strict'
import {complete,listModels,ProviderError,supportsImageInput} from '../hub/providers.js'
import {localModels} from '../hub/intelligence.js'

const key='synthetic_fixture_key'
const prompt={system:'System fixture',user:'A short fixture question'}
const schema={type:'object',properties:{reply:{type:'string'}},required:['reply'],additionalProperties:false}
const structured={...prompt,format:schema}
const base={openai:'https://api.openai.com/v1/',anthropic:'https://api.anthropic.com/v1/',
  gemini:'https://generativelanguage.googleapis.com/v1beta/',xai:'https://api.x.ai/v1/'}
const local={provider:'ollama',local:true,endpoint:'http://127.0.0.1:11434/api/',model:'model:3b'}
const cfg=(provider,model)=>({provider,model,apiKey:key,endpoint:'https://override.invalid/api/'})
const openai=cfg('openai','gpt-4.1-mini')
const claude=cfg('anthropic','claude-sonnet-4-6')
const gemini=cfg('gemini','gemini-2.5-flash')
const grok=cfg('xai','grok-4')

const desktopImage='data:image/jpeg;base64,/9j/2Q=='
test('image transport is available for supported HTTP adapters and their saved or local routes',()=>{
  for(const provider of ['openai','anthropic','gemini','xai','ollama','ollama-custom','compatible','lmstudio','llamacpp']){
    assert.equal(supportsImageInput({provider}),true)
    assert.equal(supportsImageInput({provider,enabled:false}),false)
  }
  for(const config of [null,undefined,{},'openai',{provider:'apple'},{provider:'claude'},{provider:'unknown'}])
    assert.equal(supportsImageInput(config),false)
})
test('desktop image input uses one private OpenAI request and never falls through to a different adapter',async()=>{
  const fetcher=transport({status:'completed',output_text:'{}'})
  await complete(openai,{...structured,desktopImage},fetcher)
  const body=fetcher.calls[0].json
  assert.equal(body.store,false)
  assert.deepEqual(body.input,[{role:'user',content:[{type:'input_text',text:prompt.user},
    {type:'input_image',image_url:desktopImage,detail:'auto'}]}])
  for(const [provider,image] of [[{...claude,enabled:false},desktopImage],[openai,'https://example.com/'],[openai,desktopImage+'a'.repeat(650000)],
    [openai,desktopImage+'\n'],[openai,'data:image/jpeg;base64,/9j/AAAA'],[openai,desktopImage.replace('2Q','2R')]]){
    await assert.rejects(complete(provider,{...structured,desktopImage:image},fetcher),ProviderError)
  }
  assert.equal(fetcher.calls.length,1)
})
test('each adapter carries one bounded inline screenshot in its user message and preserves the JSON response schema',async()=>{
  const compatible={provider:'ollama',endpoint:'https://fixture.invalid/v1/',model:'local-vision'}
  const native={...compatible,endpoint:'https://fixture.invalid/api/'}
  const data=desktopImage.split(',')[1],message={role:'assistant',content:'{}'}
  for(const [config,path,response] of [
    [claude,'messages',{content:[{type:'text',text:'{}'}]}],
    [gemini,'models/'+gemini.model+':generateContent',{candidates:[{content:{parts:[{text:'{}'}]}}]}],
    [grok,'chat/completions',{choices:[{message}]}],
    [compatible,'chat/completions',{choices:[{message}]}],
    [native,'chat',{done:true,message}]
  ]){
    const fetcher=transport(response)
    assert.equal((await complete(config,{...structured,desktopImage},fetcher)).text,'{}')
    assert.equal(fetcher.calls.length,1)
    const body=inspect(fetcher,config,path)
    assert.equal(fetcher.calls[0].body.split(data).length,2)
    if(config===claude){
      assert.deepEqual(body.messages,[{role:'user',content:[{type:'image',source:{type:'base64',media_type:'image/jpeg',data}},
        {type:'text',text:prompt.user}]}])
      assert.ok(body.system.includes(JSON.stringify(schema)))
    }else if(config===gemini){
      assert.deepEqual(body.contents,[{role:'user',parts:[{inlineData:{mimeType:'image/jpeg',data}},{text:prompt.user}]}])
      assert.deepEqual(body.generationConfig.responseJsonSchema,schema)
    }else if(config===native){
      assert.deepEqual(body.messages[1],{role:'user',content:prompt.user,images:[data]})
      assert.deepEqual(body.format,schema)
    }else{
      assert.deepEqual(body.messages[1],{role:'user',content:[{type:'text',text:prompt.user},{type:'image_url',image_url:{url:desktopImage}}]})
      assert.ok(body.messages[0].content.includes(JSON.stringify(schema)))
    }
    await assert.rejects(complete(config,{...structured,desktopImage:'https://other.invalid/image.jpeg'},fetcher),safeFailure(400))
    assert.equal(fetcher.calls.length,1)
  }
})
test('large valid desktop JPEGs fit without raising the text budget, and rejected image requests never retry as text',async()=>{
  const image='data:image/jpeg;base64,/9j/'+('A'.repeat(540000))+'/9j/2Q=='
  const fetcher=transport({output_text:'{}'},Response.json({error:{message:desktopImage}},{status:400}))
  await complete(openai,{...structured,desktopImage:image},fetcher)
  assert.equal(fetcher.calls[0].json.input[0].content[1].image_url,image)
  await assert.rejects(complete(claude,{...structured,desktopImage:image,user:'x'.repeat(128*1024)},fetcher),safeFailure(413))
  await assert.rejects(complete(openai,{...structured,desktopImage},fetcher),safeFailure(400))
  assert.equal(fetcher.calls.length,2)
})

test('routed owner Chat retains envelope accounting after errors, stale routes and malformed answers',async()=>{
  const usage={input:22,output:11,cached:4}
  for(const [provider,kind] of [['claude','worker'],['claude','cli'],['codex','worker'],['geminiCLI','worker']]){
    const route={id:kind==='worker'?'worker:'+provider:provider,kind,name:'Fixture',local:false,provider}
    const data={profile:{},devices:[{id:'remote',accountId:'owner',platform:'windows'}],chatRoute:route}
    let response
    const hub={data,agent:{model:()=>({...route,enabled:true}),[kind]:()=>response()}}
    const generate=localModels(hub,null,{store:{all:()=>({})}}).engine()
    const reply=JSON.stringify({commands:['Note test'],usage:{input:9000},reportedCost:500})
    for(const type of ['success','invalid','provider error','route changed']){
      response=()=>{
        if(type==='provider error') throw new ProviderError('Private details',502,usage,0.025)
        if(type==='route changed') delete data.chatRoute
        return {text:type==='invalid'?'Private reply':reply,usage,reportedCost:0.025}
      }
      const result=await generate({text:'Test',context:''},['--outline'],undefined,'remote')
      assert.deepEqual(result.usage,usage)
      assert.equal(result.reportedCost,provider==='claude'?0.025:undefined)
      if(type==='success') assert.deepEqual(result.commands,['Note test'])
      else assert.ok(result.error && !result.commands)
      assert.doesNotMatch(JSON.stringify(result),/Private|9000|500/)
    }
  }
})

test('an Agent API answer rejected after completion retains its counts without leaking content',async()=>{
  const store={all:()=>({openai:{model:openai.model,sealed:true}}),open:()=>key}
  const fetcher=transport({status:'completed',output_text:key,usage:{input_tokens:14,output_tokens:8}})
  const ai=localModels({data:{profile:{}}},null,{store,fetcher})
  await assert.rejects(ai.agentCompletion('saved:openai',prompt,undefined,'mac'),safeFailure(502,{input:14,output:8}))
})

function transport(...fixtures){
  const calls=[]
  async function fetcher(url,init){
    calls.push({url,...init,headers:new Headers(init.headers),json:init.body?JSON.parse(init.body):null})
    const answer=fixtures.shift()
    if(answer instanceof Error) throw answer
    return answer instanceof Response?answer:Response.json(answer)
  }
  fetcher.calls=calls
  return fetcher
}
function inspect(fetcher,config,path,method='POST',i=0){
  const call=fetcher.calls[i]
  const {headers,url,signal,json}=call
  const origin=config.provider==='ollama'?config.endpoint:base[config.provider]
  assert.equal(url,origin+path)
  assert.equal(call.method,method)
  assert.equal(call.redirect,'error')
  assert.equal(call.credentials,'omit')
  assert.equal(call.cache,'no-store')
  assert.ok(signal instanceof AbortSignal)
  assert.ok(!url.includes(key))
  assert.ok(!String(call.body).includes(key))
  if(config.provider==='anthropic'){
    assert.equal(headers.get('x-api-key'),key)
    assert.equal(headers.get('anthropic-version'),'2023-06-01')
  }else if(config.provider==='gemini') assert.equal(headers.get('x-goog-api-key'),key)
  else if(config.apiKey) assert.equal(headers.get('authorization'),'Bearer '+key)
  else assert.ok(!headers.has('authorization'))
  if(['gemini','anthropic'].includes(config.provider)) assert.ok(!headers.has('authorization'))
  if(method==='POST'){
    assert.equal(headers.get('content-type'),'application/json')
    assert.ok(!('tools' in json))
    assert.ok(!('functions' in json))
    assert.ok(!('previous_response_id' in json))
  }
  return json
}
const safeFailure=(status,usage)=>error=>{
  assert.ok(error instanceof ProviderError)
  assert.equal(error.status,status)
  assert.deepEqual(error.usage,usage)
  for(const value of [error.stack,JSON.stringify(error)]){
    assert.ok(!value.includes(key))
    assert.ok(!value.includes(prompt.user))
    assert.ok(!value.includes('override.invalid'))
  }
  assert.equal(error.cause,undefined)
  return true
}

test('fixed provider discovery only sends the key in the documented header and deduplicates model IDs',async()=>{
  for(const config of [openai,claude,grok]){
    const fetcher=transport({data:[{id:config.model},{id:'text-embedding-3-small'},null,{id:'\ninvalid'},{id:config.model}]})
    assert.deepEqual(await listModels(config,fetcher),[config.model])
    assert.equal(fetcher.calls.length,1)
    assert.equal(inspect(fetcher,config,'models','GET'),null)
  }
})

test('Gemini uses generateContent models only and follows bounded, encoded pagination on the same origin',async()=>{
  const model=name=>({name:'models/'+name,supportedGenerationMethods:['generateContent']})
  const fetcher=transport({models:[model('gemini-2.5-pro'),model('gemini-2.5-pro'),
    {name:'models/embedding',supportedGenerationMethods:['embedContent']},model('../bogus'),model('imagen-3')],
    nextPageToken:'a/b?&='},{models:[model('gemini-2.5-flash')]})
  assert.deepEqual(await listModels(gemini,fetcher),['gemini-2.5-pro','gemini-2.5-flash'])
  inspect(fetcher,gemini,'models','GET')
  inspect(fetcher,gemini,'models?pageToken=a%2Fb%3F%26%3D','GET',1)
  const loop={models:[],nextPageToken:'repeated'}
  const repeated=transport(loop,loop)
  await assert.rejects(listModels(gemini,repeated),safeFailure(502))
  assert.equal(repeated.calls.length,2)
  const invalid=transport()
  await assert.rejects(complete({...gemini,model:'../other'},prompt,invalid),safeFailure(400))
  assert.equal(invalid.calls.length,0)
})

test('Claude model cursors stay in the after_id parameter',async()=>{
  const fetcher=transport({has_more:true,last_id:'one',data:[{id:'one'}]},{has_more:false,data:[{id:'two'}]})
  assert.deepEqual(await listModels(claude,fetcher),['one','two'])
  inspect(fetcher,claude,'models?after_id=one','GET',1)
})

test('OpenAI Responses keeps reasoning in the output total and cache in the prompt total',async()=>{
  const fetcher=transport({status:'completed',output:[
    {type:'reasoning',summary:[{text:'internal'}]},
    {type:'message',role:'assistant',content:[{type:'output_text',text:'{"reply": '},{type:'output_text',text:'"OK"}'}]}],
    usage:{input_tokens:100,input_tokens_details:{cached_tokens:30,cache_write_tokens:8},
      output_tokens:23,output_tokens_details:{reasoning_tokens:20}}})
  assert.deepEqual(await complete(openai,structured,fetcher),{
    text:'{"reply":"OK"}',usage:{input:100,cached:30,cacheWrite:8,output:23}})
  const body=inspect(fetcher,openai,'responses')
  assert.equal(body.model,openai.model)
  assert.equal(body.store,false)
  assert.equal(body.instructions,prompt.system)
  assert.equal(body.input,prompt.user)
  assert.deepEqual(body.text.format.schema,schema)
  assert.equal(body.text.format.type,'json_schema')
  assert.ok(body.max_output_tokens>0)
})

test('model and effort come from transport metadata and never come from response text',async()=>{
  const response={status:'completed',output:[{type:'message',role:'assistant',content:[
    {type:'output_text',text:'{"model":"fake","permission":"fake","effort":"low"}'}]}]}
  assert.equal((await complete(openai,prompt,transport(response))).execution,undefined)
  const answer=await complete(openai,prompt,transport({...response,model:'gpt-test-42',reasoning:{effort:'medium'}}))
  assert.deepEqual(answer.execution,{model:'gpt-test-42',effort:'medium',reported:{model:true,effort:true}})
  for(const model of ['api.openai.com',openai.apiKey,'/Users/private/model.gguf','https://example.org'])
    assert.equal((await complete(openai,prompt,transport({...response,model}))).execution,undefined)
})

test('Claude Messages adds input, cache reads and writes, while omitting hidden thinking',async()=>{
  const fetcher=transport({content:[{type:'thinking',thinking:'private'},{type:'text',text:'```json\n{"reply":"OK"}\n```'}],
    stop_reason:'end_turn',usage:{input_tokens:10,output_tokens:21,cache_read_input_tokens:5,cache_creation_input_tokens:17}})
  assert.deepEqual(await complete(claude,structured,fetcher),{
    text:'{"reply":"OK"}',usage:{input:32,output:21,cached:5,cacheWrite:17}})
  const body=inspect(fetcher,claude,'messages')
  assert.equal(body.model,claude.model)
  assert.deepEqual(body.messages,[{role:'user',content:prompt.user}])
  assert.ok(body.system.startsWith(prompt.system))
  assert.ok(body.system.includes(JSON.stringify(schema)))
  assert.ok(body.max_tokens>0)
})

test('Gemini strips models/ before generating and counts thought tokens without showing them',async()=>{
  const fetcher=transport({candidates:[{finishReason:'STOP',content:{parts:[
    {thought:true,text:'private'},{text:'{"reply":"OK"}'}]}}],
    usageMetadata:{promptTokenCount:21,cachedContentTokenCount:13,candidatesTokenCount:6,thoughtsTokenCount:9}})
  assert.deepEqual(await complete({...gemini,model:'models/'+gemini.model},structured,fetcher),{
    text:'{"reply":"OK"}',usage:{input:21,cached:13,output:15}})
  const body=inspect(fetcher,gemini,'models/'+gemini.model+':generateContent')
  assert.deepEqual(body.systemInstruction.parts,[{text:prompt.system}])
  assert.deepEqual(body.contents,[{role:'user',parts:[{text:prompt.user}]}])
  assert.equal(body.generationConfig.responseMimeType,'application/json')
  assert.deepEqual(body.generationConfig.responseJsonSchema,schema)
})

test('Grok Chat Completions adds separate billed reasoning tokens exactly once',async()=>{
  const fetcher=transport({choices:[{finish_reason:'stop',message:{content:'{"reply":"OK"}',reasoning_content:'private'}}],
    usage:{prompt_tokens:32,prompt_tokens_details:{cached_tokens:6},completion_tokens:9,
      completion_tokens_details:{reasoning_tokens:94},total_tokens:135}})
  assert.deepEqual(await complete(grok,structured,fetcher),{
    text:'{"reply":"OK"}',usage:{input:32,cached:6,output:103}})
  const body=inspect(fetcher,grok,'chat/completions')
  assert.equal(body.model,grok.model)
  assert.equal(body.messages[1].content,prompt.user)
  assert.ok(body.messages[0].content.includes(JSON.stringify(schema)))
  assert.ok(body.max_completion_tokens>0)
})

test('classic Ollama rechecks every tag before chatting and rejects cloud replacements',async()=>{
  const installed={name:'model:3b',size:2300000000}
  const tags={models:[installed,{...installed},null,{name:'tiny',size:1024*1024},
    {...installed,name:'service:cloud'},{...installed,name:'brand-cloud:latest'},
    {...installed,name:'bad/../entry'},{...installed,name:'proxy',remote_host:'remote'},
    {...installed,name:'mirrored',remote_model:'remote'}]}
  const fetcher=transport(tags,tags,{done:true,message:{content:'Local'},prompt_eval_count:24,
    prompt_eval_cached_count:5,eval_count:12},{models:[{...installed,remote_model:'remote'}]})
  assert.deepEqual(await listModels(local,fetcher),[local.model])
  assert.deepEqual(await complete(local,prompt,fetcher),{text:'Local',usage:{input:24,cached:5,output:12}})
  const body=inspect(fetcher,local,'chat','POST',2)
  assert.equal(body.format,undefined)
  assert.equal(body.think,false)
  assert.equal(body.stream,false)
  await assert.rejects(complete(local,prompt,fetcher),safeFailure(404))
  assert.deepEqual(fetcher.calls.map(c=>c.url.slice(local.endpoint.length)),['tags','tags','chat','tags'])
})

test('custom Ollama accepts native and compatible endpoints with no implicit discovery',async()=>{
  const model='my-group/other:cloud'
  const custom={provider:'ollama',apiKey:key,endpoint:'https://fixture.invalid/team/api/',local:false,model}
  const fetcher=transport({done:true,message:{content:'{"reply":"OK"}'}},{models:[{name:model,remote_model:'remote'}]})
  const result=await complete(custom,structured,fetcher)
  assert.equal(result.text,'{"reply":"OK"}')
  assert.equal(result.usage,undefined)
  assert.deepEqual(inspect(fetcher,custom,'chat').format,schema)
  assert.deepEqual(await listModels(custom,fetcher),[model])
  const compatible={...custom,endpoint:'https://fixture.invalid/team/v1/'}
  const open=transport({choices:[{message:{role:'assistant',content:'Hello'}}],
    usage:{prompt_tokens:8,completion_tokens:10,completion_tokens_details:{reasoning_tokens:8},total_tokens:18}},
    {data:[{id:model}]})
  assert.deepEqual(await complete(compatible,prompt,open),{text:'Hello',usage:{input:8,output:10}})
  assert.equal(inspect(open,compatible,'chat/completions').model,model)
  assert.deepEqual(await listModels(compatible,open),[model])
  inspect(open,compatible,'models','GET',1)
})

test('refusals, tool calls, truncated and malformed outputs keep the provider usage for accounting',async()=>{
  const u={input_tokens:13,output_tokens:16}
  const expected={input:13,output:16}
  for(const [config,data] of [
    [openai,{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},usage:u}],
    [openai,{output:[{type:'message',content:[{type:'refusal',refusal:key}]}],usage:u}],
    [openai,{output:[{type:'function_call',name:key}],usage:u}],
    [openai,{output_text:'{"bad":',usage:u}],
    [claude,{stop_reason:'max_tokens',usage:u}],
    [claude,{stop_reason:'end_turn',usage:u,content:[{type:'tool_use'}]}],
    [gemini,{promptFeedback:{blockReason:'SAFETY'},usageMetadata:{promptTokenCount:13,candidatesTokenCount:16}}],
    [grok,{choices:[{finish_reason:'length',message:{content:key}}],usage:{prompt_tokens:13,completion_tokens:16}}],
    [grok,{choices:[{finish_reason:'stop',message:{tool_calls:[{}],content:key}}],usage:{prompt_tokens:13,completion_tokens:16}}],
    [{...local,local:false},{done:false,message:{content:key},prompt_eval_count:13,eval_count:16}]
  ]){
    const fetcher=transport(data)
    await assert.rejects(complete(config,structured,fetcher),safeFailure(502,expected))
    assert.equal(fetcher.calls.length,1)
  }
})

test('a rejected completion retains safe provider settings but never copies returned text or connection details',async()=>{
  for(const model of ['reported-v2',key,'api.openai.com']){
    const data={model,reasoning:{effort:'medium'},output_text:'private invalid JSON',usage:{input_tokens:13,output_tokens:16}}
    await assert.rejects(complete(openai,structured,transport(data)),error=>{
      assert.deepEqual(error.usage,{input:13,output:16})
      if(model==='reported-v2')
        assert.deepEqual(error.execution,{model,effort:'medium',reported:{model:true,effort:true}})
      else assert.equal(error.execution,undefined)
      assert.doesNotMatch(JSON.stringify(error),/private invalid JSON|synthetic_fixture_key|api\.openai\.com/)
      return error instanceof ProviderError
    })
  }
})

test('invalid numbers fall back to estimates and zero counts are valid',async()=>{
  for(const usage of [undefined,null,{}, {input_tokens:1,output_tokens:'4'},
    {input_tokens:1,output_tokens:-2},{input_tokens:1,output_tokens:4,input_tokens_details:{cached_tokens:12}}]){
    const result=await complete(openai,prompt,transport({output_text:'Valid',usage}))
    assert.equal(result.usage,undefined)
  }
  const result=await complete(openai,prompt,transport({output_text:'Valid',usage:{input_tokens:0,output_tokens:0}}))
  assert.deepEqual(result.usage,{input:0,output:0})
})

test('invalid credentials, transport failures, oversized responses and redirects are safe and never retried',async()=>{
  const privateText=key+prompt.user+'https://override.invalid/'
  for(const [payload,status] of [
    [new Error(privateText),502],
    [new DOMException(privateText,'TimeoutError'),408],
    [Response.redirect('https://override.invalid/'),502],
    [Response.json({error:{message:privateText}},{status:401}),401],
    [new Response(privateText,{status:429}),429],
    [new Response('x'.repeat(512*1024+1)),502],
    [new Response('{',{headers:{'content-length':600000}}),502],
    [new Response(privateText),502],
    [Response.json({error:privateText}),502]
  ]){
    const fetcher=transport(payload)
    await assert.rejects(complete(openai,prompt,fetcher),safeFailure(status))
    assert.equal(fetcher.calls.length,1)
  }
  const noCalls=transport()
  await assert.rejects(complete(openai,{...prompt,user:'a'.repeat(131072)},noCalls),safeFailure(413))
  await assert.rejects(listModels({...openai,apiKey:''},noCalls),safeFailure(400))
  await assert.rejects(listModels({...local,endpoint:'https://override.invalid/api/'},noCalls),safeFailure(400))
  await assert.rejects(listModels({provider:'unknown'},noCalls),safeFailure(400))
  assert.equal(noCalls.calls.length,0)
})

test('only a rejected completion with an explicit bounded retry delay and no content or usage is retryable',async()=>{
  const limited={error:{type:'rate_limit_error',message:'private synthetic message'}}
  for(const [hint,data=limited,retrySeconds,status=429] of [
    ['0',limited,1],['15',limited,15],['120',limited,120],['121'],['-1'],['.2'],['1, 9'],
    ['private synthetic header'],[null],['2',{...limited,usage:{input_tokens:7}}],['2',{...limited,output:[]}],
    ['2',{error:{message:'empty balance',code:'insufficient_quota'}}],['2',{error:{...limited.error,usage:{}}}],
    ['2',{message:'failed'}],['2',limited,undefined,503],['2',limited,undefined,408]
  ]){
    const response=Response.json(data,{status,headers:hint?{'Retry-After':hint}:{}})
    const fetcher=transport(response)
    await assert.rejects(complete(openai,prompt,fetcher),error=>{
      assert.equal(error.status,status)
      assert.equal(error.retrySeconds,retrySeconds)
      assert.doesNotMatch(JSON.stringify(error)+error.message,/private synthetic/)
      return true
    })
    assert.equal(fetcher.calls.length,1)
  }
})

test('selected note delivers the complete diagram and original media once, including a recording',async()=>{
  const {readNoteReferences}=await import('../hub/note-references.js')
  const {item}=await import('../hub/note-item.js')
  const {referenceSource,expandReferences,noteRevisions,referenceLabel,referenceMarker}=await import('../web/workflows.js')
  const bytes=[Buffer.from('photo'),Buffer.from('recording'),Buffer.from('content of the file')]
  const note={id:'note',draft:true,text:'@Universe[system;System;Studio%20Space]\n'+'x'.repeat(265822)+'\n```luma-diagram\ncanvas 960 600\n```',
    attachments:['image/png','audio/webm','text/plain'].map((mime,i)=>({id:String(i),mime,name:'test'+i,size:bytes[i].length}))}
  const hub={data:{notes:[note]},noteFiles:{handle(h,self,row,{fileId,offset}){
    assert.equal(row,note)
    return {bytes:bytes[fileId].subarray(offset,offset+3).toString('base64url')}
  }}}
  const projected=item('notes',note)
  const source=referenceSource(()=>({agent:{canConfigure:true},account:{id:'owner'}}),
    async({op})=>op==='list'?{notes:[{...projected,text:note.text.slice(0,5000),excerpt:true}]}:{note:projected})
  const signal=new AbortController().signal
  const [result]=await source.notes('',signal)
  const row=await source.resolve(result,signal)
  assert.equal(row.name,'@System · Studio Space')
  const marker='@Note['+row.name+';v='+row.version+']'
  const prompt=expandReferences(marker+' '+marker,new Map([[marker,row]]))
  assert.equal(referenceLabel([...prompt.matchAll(referenceMarker)][0]),'@System · Studio Space')
  const revisions=noteRevisions(prompt)
  assert.deepEqual(revisions,[projected.version])
  const [context]=readNoteReferences(hub,'mac',revisions)
  assert(context.text.includes('canvas 960 600'))
  assert(context.text.includes('content of the file'))
  const fetcher=transport({candidates:[{content:{parts:[{text:'{}'}]}}]})
  await complete(gemini,{...structured,user:context.text,noteBytes:Buffer.byteLength(context.text),media:context.media},fetcher)
  const parts=fetcher.calls[0].json.contents[0].parts
  assert.deepEqual(parts.slice(1).map(p=>Buffer.from(p.inlineData.data,'base64')),bytes.slice(0,2))
  await assert.rejects(complete(openai,{...structured,media:context.media},fetcher),/recording/)
  assert.equal(fetcher.calls.length,1)
  assert.throws(()=>readNoteReferences(hub,'guest',revisions),/owner workspace/)
  note.text+=' Changed'
  assert.throws(()=>readNoteReferences(hub,'mac',revisions),/changed/)
})
