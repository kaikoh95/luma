// Nothing here is live: the model is scripted, every fixture is made up and no request leaves this process.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import {tmpdir,userInfo} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import v8 from 'node:v8'
import vm from 'node:vm'
import {browserDiscovery} from '../hub/agent-browser.js'
import {cloudExchange,site} from '../hub/cloud.js'
import {item} from '../hub/note-item.js'
import {tmuxSnapshot} from '../hub/observations.js'
import {handleOrganizer} from '../hub/organizer.js'
import {linkedHistory} from '../hub/linked-history.js'
import {visibleNotes} from '../hub/local-work.js'
import {complete,ProviderError} from '../hub/providers.js'
import {fitsNoteDocument} from '../web/note-lines.js'
import {expandReferences} from '../web/workflows.js'
import {answerText,scriptedProvider,spread} from './baseline/scripted-provider.js'
import {boot,bootCoordinator,startOptions} from './baseline/coordinator.js'
import {childOf,forkCoordinator} from './baseline/coordinator-process.js'

// A forced collection that works under the plain node --test command.
v8.setFlagsFromString('--expose-gc')
const collect=vm.runInNewContext('gc')

const sha=text=>createHash('sha256').update(text).digest('hex')
// A failing assertion shows a hash and never a reply, a note or a request body.
const same=(text,wanted,message)=>assert.equal(typeof text==='string' && sha(text),sha(wanted),message)

const configs=[
  {provider:'openai',model:'gpt-baseline',apiKey:'synthetic_openai_key'},
  {provider:'anthropic',model:'claude-baseline',apiKey:'synthetic_anthropic_key'},
  {provider:'gemini',model:'gemini-baseline',apiKey:'synthetic_gemini_key'}
]
const addresses=['https://api.openai.com/v1/responses','https://api.anthropic.com/v1/messages',
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-baseline:generateContent']
const lists=['https://api.openai.com/v1/models','https://api.anthropic.com/v1/models',
  'https://generativelanguage.googleapis.com/v1beta/models']
const prompt={system:'System fixture',user:'A short fixture question'}
const text=name=>({type:'string',description:'The '+name+' fixture field.'})
const shape=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
// The two answers the product asks a model for, by key name and type.
const decision=shape({tool:text('tool'),input:text('input'),answer:text('answer')})
const direct=shape({action:{type:'string',enum:['chat','open']},value:text('value'),reply:text('reply')})
const decided=JSON.stringify({tool:'finish',input:'',answer:answerText})
const post=(model,url=addresses[0],init={})=>model(url,{method:'POST',body:'{}',...init})
// The parameter list of start() as text: balanced brackets, top-level commas, the name before '='.
function optionNames(source){
  const head=source.indexOf('export async function start(')
  if(head<0) throw new Error('start() was not found.')
  let depth=0,quote='',piece=''
  const pieces=[]
  for(let i=source.indexOf('{',head);i<source.length;i++){
    const c=source[i]
    if(quote){
      if(c==='\\') piece+=c+source[++i]
      else{
        if(c===quote) quote=''
        piece+=c
      }
    }else if(c==="'" || c==='"' || c==='`'){
      quote=c
      piece+=c
    }else if('{[('.includes(c)){
      if(depth++) piece+=c
    }else if('}])'.includes(c)){
      if(!--depth){
        pieces.push(piece)
        return pieces.map(text=>text.split('=')[0].trim()).filter(Boolean)
      }
      piece+=c
    }else if(c===',' && depth===1){
      pieces.push(piece)
      piece=''
    }else piece+=c
  }
  throw new Error('The parameter list of start() does not close.')
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-baseline-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
async function booted(t,options){
  let c
  t.after(()=>c?.close())
  c=await bootCoordinator({dir:temp(t),...options})
  return c
}
// The reference input of Luma-v1/02-Intelligence.md, with fresh chat and turn IDs.
const greeting=extra=>({chatId:randomUUID(),turnId:randomUUID(),text:'hi',target:'mac',agent:true,luma:true,modelFirst:true,background:true,...extra})
async function finished(hub,turnId){
  for(const from=performance.now();;){
    const row=hub.data.chatRuns.find(run=>run.turnId===turnId)
    if(row && row.state!=='queued' && row.state!=='running') return row
    if(performance.now()-from>10000) throw new Error('The turn did not finish.')
    await wait(5)
  }
}
async function turn(c,input=greeting()){
  await c.app.hub.sessions.ask('mac',input)
  return finished(c.app.hub,input.turnId)
}
async function moved(c,run){
  const before=await c.counts()
  await run()
  const after=await c.counts()
  return Object.fromEntries(Object.keys(after).map(key=>[key,after[key]-before[key]]))
}
async function collected(ref){
  for(let i=0;i<20 && ref.deref();i++){
    await wait(0)
    collect()
  }
  return ref.deref()===undefined
}
// A boot that should be refused. One that is taken by mistake is closed again, so nothing is left running.
const refusedBoot=options=>bootCoordinator(options).then(async c=>{
  await c.close()
  return null
},error=>error)
const countKeys=['stateWrites','transcriptWrites','keyOpens','probes','modelCalls','relayRequests','relayRefused']
const markKinds=['ask','model-start','model-end','turn-stored','save-start','save-end','state-start','state-end']
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const stateRead=c=>fetch(c.url+'/v1/state',{headers:{authorization:'Bearer '+c.token}})
async function elapsed(run){
  const from=performance.now()
  const outcome=await run().then(value=>({value}),error=>({error}))
  return {...outcome,ms:performance.now()-from}
}

test('the module exports the three names of the contract',async()=>{
  const names=Object.keys(await import('./baseline/scripted-provider.js')).sort()
  assert.deepEqual(names,['answerText','scriptedProvider','spread'])
  assert.ok(typeof answerText==='string' && /^[A-Za-z]+(?: [a-z]+)+\.$/.test(answerText),'answerText is not one sentence of plain words')
})

test('spread gives whole milliseconds from 400 to 3,340 in a fixed order',()=>{
  const sorted=list=>[...list].sort((a,b)=>a-b)
  assert.deepEqual(spread(1),[1870])
  assert.deepEqual(sorted(spread(2)),[400,3340])
  assert.deepEqual(sorted(spread(7)),[400,890,1380,1870,2360,2850,3340])
  const fifty=spread(50)
  assert.deepEqual(sorted(fifty),Array.from({length:50},(_,i)=>400+60*i))
  assert.notDeepEqual(fifty,sorted(fifty))
  assert.deepEqual(spread(50),fifty)
})

test('spread refuses anything but a whole number of 1 or more',()=>{
  for(const n of [0,-1,1.5,'2',NaN,undefined]) assert.throws(()=>spread(n),RangeError,'spread took '+String(n))
})

test('the scripted model answers each adapter with and without a schema',async()=>{
  for(const config of configs){
    const model=scriptedProvider()
    same((await complete(config,prompt,model)).text,answerText,config.provider+' without a schema')
    same((await complete(config,{...prompt,format:decision},model)).text,decided,config.provider+' with the decision schema')
    same((await complete(config,{...prompt,format:direct},model)).text,
      JSON.stringify({action:'chat',value:'',reply:answerText}),config.provider+' with the direct schema')
  }
})

test('a limited entry is a rate limit the product would retry',async()=>{
  for(const config of configs){
    const model=scriptedProvider({script:[{kind:'limited',retryAfter:1}]})
    const error=await complete(config,prompt,model).then(()=>null,error=>error)
    assert.ok(error instanceof ProviderError,config.provider+' did not reject with a ProviderError')
    assert.equal(error.status,429)
    assert.equal(error.retrySeconds,1)
    assert.equal(error.usage,undefined)
  }
})

test('an invalid entry is no decision and a json entry is the value given',async()=>{
  for(const config of configs){
    const model=scriptedProvider({script:[{kind:'invalid'},{kind:'json',value:{a:[1,'b']}}]})
    same((await complete(config,{...prompt,format:decision},model)).text,'{}',config.provider+' invalid')
    same((await complete(config,{...prompt,format:decision},model)).text,'{"a":[1,"b"]}',config.provider+' json')
  }
})

test('usage comes out as given and is absent otherwise',async()=>{
  for(const config of configs){
    const model=scriptedProvider({script:[{usage:{input:1000,output:50,cached:200}}]})
    const {usage}=await complete(config,prompt,model)
    assert.deepEqual([usage?.input,usage?.output,usage?.cached],[1000,50,200],config.provider)
    assert.equal((await complete(config,prompt,model)).usage,undefined,config.provider)
  }
})

test('entries are used one per call and then the fixed reply returns',async()=>{
  const model=scriptedProvider({script:[{kind:'json',value:1},{kind:'json',value:2}]}),ask={...prompt,format:decision}
  same((await complete(configs[0],ask,model)).text,'1','call 0')
  same((await complete(configs[1],ask,model)).text,'2','call 1')
  same((await complete(configs[2],ask,model)).text,decided,'call 2')
  same((await complete(configs[0],ask,model)).text,decided,'call 3')
})

test('call i waits times[i % times.length] and honours the abort signal',async()=>{
  const model=scriptedProvider({times:[60,0]})
  const waits=[]
  for(let i=0;i<3;i++) waits.push((await elapsed(()=>post(model))).ms)
  assert.ok(waits[0]>=59,'call 0 took '+waits[0]+' ms')
  assert.ok(waits[1]<40,'call 1 took '+waits[1]+' ms')
  assert.ok(waits[2]>=59,'call 2 took '+waits[2]+' ms')
  const signal=AbortSignal.timeout(30)
  const cut=await elapsed(()=>post(scriptedProvider({times:[5000]}),addresses[0],{signal}))
  assert.ok(cut.error!==undefined && cut.error===signal.reason,'the call did not reject with the signal\'s reason')
  assert.ok(cut.ms<500,'the aborted call took '+cut.ms+' ms')
  const late=AbortSignal.abort()
  const never=await elapsed(()=>post(scriptedProvider({times:[5000]}),addresses[0],{signal:late}))
  assert.ok(never.error===late.reason && never.ms<50,'a signal aborted beforehand was not honoured at once')
})

test('anything else is refused at once and uses no entry',async()=>{
  const others=[
    ...addresses.map(url=>[url,{method:'GET'}]),
    ...addresses.map(url=>[url,undefined]),
    ...lists.map(url=>[url,{method:'GET'}]),
    ['http://127.0.0.1:11434/api/tags',{method:'GET'}],
    [addresses[0],{method:'POST',body:'not json'}],
    [addresses[0],{method:'POST',body:'[]'}],
    [addresses[0],{method:'POST'}],
    ['https://api.openai.com/v1/chat/completions',{method:'POST',body:'{}'}],
    ['https://example.invalid/v1/responses',{method:'POST',body:'{}'}]
  ]
  const waiting=scriptedProvider({times:[5000],script:[{kind:'json',value:7}]})
  const immediate=scriptedProvider({script:[{kind:'json',value:7}]})
  for(const model of [waiting,immediate]) for(const [index,[url,init]] of others.entries()){
    const {error,ms}=await elapsed(()=>model(url,init))
    assert.ok(error instanceof TypeError && error.message==='fetch failed','request '+index+' was not refused as a dead network refuses')
    assert.ok(ms<50,'refusing request '+index+' took '+ms+' ms')
  }
  // Call 0 is still to come on both: the first has its wait and the second its entry.
  const signal=AbortSignal.timeout(20)
  const cut=await elapsed(()=>post(waiting,addresses[0],{signal}))
  assert.ok(cut.error!==undefined && cut.error===signal.reason,'the first real call did not wait')
  same((await complete(configs[0],prompt,immediate)).text,'7','the first real call')
})

test('a times list that is empty or negative is refused',()=>{
  for(const options of [{times:[]},{times:[-1]},{times:[NaN]},{times:'0'},{script:{}},{script:[1]},{script:[null]}])
    assert.throws(()=>scriptedProvider(options),TypeError,'scriptedProvider took '+JSON.stringify(options))
})

test('every option start() takes is set by name',()=>{
  const source=readFileSync(new URL('../hub/server.js',import.meta.url),'utf8')
  const given={dir:'dir',releaseDir:'releases',token:'token',cloudSend(){},providerKey(){},providerFetch(){},agentOptions:{}}
  const keys=Object.keys(startOptions(given)),names=optionNames(source)
  assert.equal(names.length,23)
  assert.deepEqual(keys,names)
  const more=source.replace(',engine=null}={}) {',',engine=null,extraOption=fetch}={}) {')
  assert.notEqual(more,source,'the option list in the source has another ending')
  const wider=optionNames(more)
  assert.equal(wider.length,24)
  assert.deepEqual(wider.filter(name=>!keys.includes(name)),['extraOption'])
  assert.deepEqual(keys.filter(key=>!wider.includes(key)),[])
  for(const name of Object.keys(given)) for(const value of [undefined,null])
    assert.throws(()=>startOptions({...given,[name]:value}),TypeError,'startOptions took no '+name)
  assert.throws(()=>startOptions(),TypeError)
  // The values too: undefined in one of these would fall back to a native helper, a real port or the machine itself.
  const options=startOptions(given)
  assert.equal(options.linkKey,null)
  assert.equal(typeof options.open,'function')
  for(const name of ['execute','assistAdapter','think','instance']) assert.equal(options[name],null,name)
  assert.deepEqual([options.port,options.lanPort,options.discoverOnLaunch],[0,0,false])
  assert.deepEqual(options.hosts(),[])
  assert.deepEqual(options.catalog,{apps:[],browsers:[]})
  const reading={cpuPercent:10,cores:8,memoryTotalBytes:16*2**30,memoryAvailableBytes:8*2**30,diskTotalBytes:512*2**30,diskAvailableBytes:256*2**30}
  assert.deepEqual(options.sample(),reading)
  assert.deepEqual(options.sample(),reading)
})

test('a booted coordinator has the contract\'s keys and starts empty',async t=>{
  const c=await booted(t)
  assert.deepEqual(Object.keys(c).sort(),['app','close','counts','invite','marks','noteText','refuseNextSave','sizes','token','url','usage'])
  assert.match(c.url,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.deepEqual(await c.marks(),[])
  const counts=await c.counts()
  assert.deepEqual(Object.keys(counts),countKeys)
  assert.deepEqual(Object.values(counts),[0,0,0,0,0,0,0])
  const bare=await fetch(c.url+'/v1/state')
  await bare.arrayBuffer()
  assert.equal(bare.status,401)
  const read=await stateRead(c)
  await read.arrayBuffer()
  assert.equal(read.status,200)
})

test('the reference route gets the scripted reply on openai and on anthropic',async t=>{
  for(const [connection,address] of [['openai',addresses[0]],['anthropic',addresses[1]]]){
    const urls=[]
    const c=await booted(t,{connection,model:{times:[0],script:[],observe:request=>{urls.push(String(request.url))}}})
    // The reference route, and then the direct route, which takes the connection that was saved last.
    for(const [route,extra] of [['reference',{}],['direct',{agent:false,luma:false}]]){
      let row
      const change=await moved(c,async()=>{row=await turn(c,greeting(extra))})
      assert.equal(row.state,'complete',connection+' '+route)
      assert.ok(row.reply===answerText,connection+' did not give the scripted reply on the '+route+' route')
      assert.equal(change.modelCalls,1,connection+' '+route)
    }
    assert.deepEqual(urls,[address,address])
  }
})

test('a refused save throws once and writes nothing',async t=>{
  const c=await booted(t),{hub}=c.app
  const written=()=>statSync(hub.file,{bigint:true}).mtimeNs
  const before=written()
  await c.refuseNextSave()
  assert.throws(()=>hub.save(),/refused this save/)
  const marks=await c.marks()
  assert.deepEqual(marks.map(mark=>mark.kind),['save-start','save-end'])
  assert.deepEqual(Object.keys(marks[1]),['at','kind'])
  assert.equal((await c.counts()).stateWrites,0)
  assert.equal(written(),before)
  hub.save()
  assert.equal((await c.counts()).stateWrites,1)
  const [,end]=await c.marks()
  assert.equal(end.stateBytes,statSync(hub.file).size)
})

test('close removes the folder and the Beam folder and may be called twice',async t=>{
  const dir=temp(t),c=await bootCoordinator({dir})
  // Beam starts on macOS only.
  const beam=c.app.hub.beams.socketDir
  if(beam) assert.ok(existsSync(beam))
  await c.close()
  assert.ok(!existsSync(dir))
  if(beam) assert.ok(!existsSync(beam))
  await c.close()
})

test('a boot that fails leaves nothing behind',async t=>{
  const blank=temp(t),error=await refusedBoot({dir:blank,notes:[{text:' '}]})
  assert.ok(error instanceof Error && !(error instanceof TypeError) && error.status===400,'a blank note was not refused by the product')
  assert.ok(!existsSync(blank))
  for(const options of [{store:'huge'},{connection:'nope'},{notes:[{text:1}]},{notes:'none'}]){
    const dir=temp(t)
    assert.ok(await refusedBoot({dir,...options}) instanceof TypeError,'boot took '+JSON.stringify(options))
    assert.ok(!existsSync(dir))
  }
})

test('a folder that holds something is refused and left alone',async t=>{
  const dir=temp(t)
  writeFileSync(join(dir,'kept.txt'),'kept')
  assert.ok(await refusedBoot({dir}) instanceof TypeError)
  assert.deepEqual(readdirSync(dir),['kept.txt'])
  assert.ok(await refusedBoot({dir:join(dir,'missing')}) instanceof TypeError)
  assert.ok(await refusedBoot({}) instanceof TypeError)
})

test('the null relay refuses every send',async t=>{
  const c=await booted(t)
  let error
  const change=await moved(c,async()=>{error=await c.invite('x'.repeat(43)).then(()=>null,error=>error)})
  assert.equal(error?.status,503)
  assert.equal(error.relayStatus,undefined)
  assert.equal(change.relayRequests,1)
  assert.equal(change.relayRefused,1)
  // It refuses whatever the caller's signal says, so this failure is not the caller's own abort.
  const aborted=await moved(c,()=>c.app.cloud.send({op:'receive'},{signal:AbortSignal.abort()}).catch(()=>null))
  assert.deepEqual([aborted.relayRequests,aborted.relayRefused],[1,1])
})

test('the session list answers as on a machine without tmux',async t=>{
  const c=await booted(t),{hub}=c.app
  const none=await tmuxSnapshot({installed:()=>false})
  assert.equal(none.failed,true)
  // A caller's own file check and command do not win, so no tmux of this machine is found or run.
  let ran=0
  const read=await hub.readTmux({filter:'all',countOnly:true,installed:()=>true,run:async()=>{
    ran++
    return {stdout:'',code:0}
  }})
  same(JSON.stringify(read),JSON.stringify(none),'the session list did not answer as a machine without tmux')
  assert.equal(ran,0)
  const response=await fetch(c.url+'/v1/inventory',{method:'POST',
    headers:{authorization:'Bearer '+c.token,'content-type':'application/json'},body:JSON.stringify({target:'mac',countOnly:true})})
  await response.arrayBuffer()
  assert.equal(response.status,503)
})

test('sizes, noteText and usage read what the coordinator holds',async t=>{
  const texts=['First line\nsecond line\r\nthird','  kept untrimmed  \n']
  const c=await booted(t,{notes:texts.map(text=>({text})),model:{times:[0],script:[{usage:{input:1000,output:50,cached:200}}]}})
  const sizes=await c.sizes()
  assert.deepEqual(Object.keys(sizes),['stateBytes','notes'])
  assert.equal(sizes.stateBytes,statSync(c.app.hub.file).size)
  assert.deepEqual(sizes.notes.map(({id,...rest})=>rest),[{characters:29,lines:3},{characters:19,lines:2}])
  assert.ok(sizes.notes.every(note=>uuid.test(note.id)) && sizes.notes[0].id!==sizes.notes[1].id,'the notes have no IDs of their own')
  for(const [i,text] of texts.entries()) assert.ok(await c.noteText(i)===text,'note '+i+' is not held as given')
  await assert.rejects(c.noteText(2),RangeError)
  const row=await turn(c),used={calls:1,input:1000,output:50,cached:200,measured:1}
  assert.deepEqual(await c.usage(),used)
  assert.deepEqual(await c.usage(row.turnId),used)
  await assert.rejects(c.usage(randomUUID()),RangeError)
})

test('a recording is taken on gemini and refused on openai',async t=>{
  for(const [connection,state,calls] of [['gemini','complete',1],['openai','failed',0]]){
    const c=await booted(t,{connection,notes:[{text:'Standup recording\nA made-up line.',recording:true}]})
    const {id}=(await c.sizes()).notes[0]
    const row=c.app.hub.data.notes.find(note=>note.id===id),projected=item('notes',row)
    assert.deepEqual(row.attachments.map(file=>[file.kind,file.mime]),[['audio','audio/wav']])
    // The way the product references a note: web/workflows.js writes it and hub/note-references.js reads it.
    const marker='@Note[Standup recording;v='+projected.version+']'
    const text=expandReferences('Summarise '+marker,new Map([[marker,{kind:'Note',name:'Standup recording',text:row.text,
      version:projected.version,attachments:projected.attachments}]]))
    let run
    const change=await moved(c,async()=>{run=await turn(c,greeting({text}))})
    assert.equal(run.state,state,connection)
    assert.equal(change.modelCalls,calls,connection)
    if(calls) assert.ok(run.reply===answerText,connection+' did not give the scripted reply')
  }
})

test('the instruments change neither the reply nor the stored state',async t=>{
  const freeze=value=>{
    if(value && typeof value==='object') Object.values(value).forEach(freeze)
    return Object.freeze(value)
  }
  const inputs=freeze({options:{notes:[{text:'A made-up note\nwith two lines'}],connection:'openai'},
    input:greeting({chatId:'3d1f0c52-8a4e-4b6f-9c1d-5e7a2b9f0c11',turnId:'a94e6b7d-2c3f-4d18-8e05-6f1b3c7d9e22'})})
  const wanted=sha(JSON.stringify(inputs))
  async function run(instruments){
    const c=await boot({dir:temp(t),...inputs.options},{instruments})
    try{
      const given={options:inputs.options,input:inputs.input}
      const row=await turn(c,given.input)
      await wait(300)
      // One more save, so that anything an instrument left on a row in memory would reach the file.
      c.app.hub.save()
      return {hash:sha(JSON.stringify(given)),reply:row.reply,state:JSON.parse(readFileSync(c.app.hub.file,'utf8'))}
    }finally{await c.close()}
  }
  const marked=await run(true),bare=await run(false),again=await run(false)
  for(const result of [marked,bare,again]){
    assert.equal(result.hash,wanted)
    assert.ok(result.reply===answerText,'a run did not give the scripted reply')
  }
  // Two boots differ in times and random IDs: numbers under ms and elapsedMs, dates under createdAt, updatedAt
  // and startedAt, and a note's id. These are replaced by their type. Everything else is compared exactly.
  const varying=['ms','elapsedMs','createdAt','updatedAt','startedAt']
  const plain=state=>JSON.parse(JSON.stringify(state),function(key,value){
    if(varying.includes(key)) return typeof value
    return key==='id' && typeof this.text==='string'?typeof value:value
  })
  // A failure names the places that differ and never shows what they hold.
  const differing=(a,b,path='')=>a===b?[]:
    a && b && typeof a==='object' && typeof b==='object' && Array.isArray(a)===Array.isArray(b)?
      [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(key=>differing(a[key],b[key],path+'/'+key)):[path||'/']
  assert.deepEqual(differing(plain(bare.state),plain(again.state)),[])
  assert.deepEqual(differing(plain(marked.state),plain(bare.state)),[])
  // The rule is not blind: what a turn and a note hold is still compared.
  const kept=plain(marked.state)
  assert.ok(kept.chatRuns.some(row=>row.turnId===inputs.input.turnId && row.reply===answerText),'the plain state lost the reply')
  assert.ok(kept.notes.some(note=>note.text===inputs.options.notes[0].text),'the plain state lost the note')
})

test('marks, counts and sizes hold numbers and listed words only',async t=>{
  const word='zorvakel'
  const c=await booted(t,{notes:[{text:'A note about '+word}],
    model:{times:[40],script:[{kind:'json',value:{tool:'finish',input:'',answer:'An answer with '+word}}]}})
  const {hub}=c.app,clock=()=>performance.timeOrigin+performance.now(),from=clock()
  hub.manage({op:'rename',accountId:'owner',name:'Zorvakel Quill'})
  const row=await turn(c,greeting({text:'hi '+word}))
  assert.ok(row.reply.includes(word),'the planted reply did not reach the turn')
  await wait(300)
  const early=await c.marks()
  const {id}=(await c.sizes()).notes[0],note=hub.data.notes.find(note=>note.id===id)
  await handleOrganizer(hub,'mac',{kind:'notes',op:'edit',id,text:note.text+'\n'+word,version:item('notes',note).version},hub.sessions.metrics)
  const read=await stateRead(c)
  assert.ok((await read.text()).toLowerCase().includes(word),'the planted word is not in the state that was read')
  const late=await c.marks(),marks=[...early,...late],to=clock(),counts=await c.counts(),sizes=await c.sizes()
  assert.ok(!JSON.stringify([marks,counts,sizes]).toLowerCase().includes(word),'a mark, a count or a size holds the planted word')
  for(const mark of marks){
    assert.deepEqual(Object.keys(mark).filter(key=>!['at','kind','stateBytes','note'].includes(key)),[])
    assert.ok(markKinds.includes(mark.kind),'a mark has a kind outside the list')
    assert.equal(typeof mark.at,'number')
    if('stateBytes' in mark) assert.equal(typeof mark.stateBytes,'number')
    if('note' in mark) assert.deepEqual([mark.kind,mark.note],['save-end',true])
  }
  // Every time is the clock of this process, and the marks come in the order of their times.
  assert.ok(marks.every(mark=>mark.at>=from && mark.at<=to),'a mark lies outside the time of this test')
  assert.ok(marks.every((mark,i)=>!i || mark.at>=marks[i-1].at),'the marks are not in the order of their times')
  const first=kind=>marks.findIndex(mark=>mark.kind===kind)
  const modelMs=marks[first('model-end')].at-marks[first('model-start')].at
  assert.ok(modelMs>=39,'the model call of 40 ms is marked as '+modelMs+' ms')
  // The turn is stored at the end of the save that first holds it finished, which is after the model has answered.
  const stored=first('turn-stored')
  assert.ok(stored>first('model-end'),'the turn is marked as stored before the model answered')
  assert.equal(marks[stored-1].kind,'save-end')
  assert.equal(marks[stored].at,marks[stored-1].at)
  // No save of the rename or of the greeting followed a note change. The edit made one that did.
  assert.ok(early.some(mark=>mark.kind==='save-end') && early.every(mark=>!('note' in mark)),'a save before the edit is marked as following a note change')
  assert.equal(late.filter(mark=>mark.note===true).length,1)
  const count=kind=>marks.filter(mark=>mark.kind===kind).length
  assert.equal(count('ask'),1)
  assert.equal(count('model-start'),1)
  assert.equal(count('model-end'),1)
  assert.ok(count('save-start')>0)
  assert.equal(count('save-start'),count('save-end'))
  assert.equal(count('turn-stored'),1)
  assert.equal(count('state-start'),1)
  assert.equal(count('state-end'),1)
  assert.deepEqual(Object.keys(counts),countKeys)
  assert.ok(Object.values(counts).every(value=>typeof value==='number'))
  assert.deepEqual(Object.keys(sizes),['stateBytes','notes'])
  assert.equal(typeof sizes.stateBytes,'number')
  assert.deepEqual(sizes.notes.map(Object.keys),[['id','characters','lines']])
  assert.ok(uuid.test(sizes.notes[0].id) && typeof sizes.notes[0].characters==='number' && typeof sizes.notes[0].lines==='number')
})

test('a model call that is stopped still gets its end mark',async t=>{
  const c=await booted(t,{model:{times:[5000],script:[]}}),{hub}=c.app,input=greeting(),kinds=[]
  const marked=kind=>until(async()=>{
    kinds.push(...(await c.marks()).map(mark=>mark.kind))
    return kinds.includes(kind)
  },2000)
  await hub.sessions.ask('mac',input)
  assert.ok(await marked('model-start'),'the model was not called')
  hub.sessions.stop(hub.data.chatRuns.find(row=>row.turnId===input.turnId))
  assert.ok(await marked('model-end'),'a model call that was stopped has no end mark')
  assert.equal((await finished(hub,input.turnId)).state,'stopped')
})

test('one key open is counted for each model call',async t=>{
  const c=await booted(t,{model:{times:[0],script:[{},{kind:'limited',retryAfter:1},{},{kind:'invalid'}]}})
  // A plain greeting, one that meets a rate limit, and one whose first decision is invalid.
  for(const [calls,state] of [[1,'complete'],[2,'complete'],[2,'failed']]){
    let row
    const change=await moved(c,async()=>{row=await turn(c)})
    assert.equal(change.modelCalls,calls)
    assert.equal(change.keyOpens,calls)
    assert.equal(row.state,state)
    const counts=await c.counts()
    assert.equal(counts.keyOpens,counts.modelCalls)
  }
})

test('observe gets each request once and ground lets go of it',async t=>{
  const refs=[],seen=[]
  let called=0
  const c=await booted(t,{connection:'anthropic',model:{times:[40],script:[{kind:'limited',retryAfter:1}],observe(request){
    called++
    const at=performance.timeOrigin+performance.now()
    refs.push(new WeakRef(request),new WeakRef(request.headers))
    // Lengths and hashes only: the body holds model instructions.
    seen.push({at,keys:Object.keys(request),url:String(request.url),method:request.method,length:request.body.length,hash:sha(request.body)})
  }}})
  const row=await turn(c)
  await wait(300)
  assert.equal(row.state,'complete')
  assert.equal(seen.length,2)
  for(const request of seen){
    assert.deepEqual(request.keys,['url','method','headers','body'])
    assert.equal(request.method,'POST')
    assert.equal(request.url,addresses[1])
    assert.ok(request.length>0)
  }
  assert.equal(seen[0].hash,seen[1].hash)
  assert.equal((await c.counts()).modelCalls,2)
  // It runs before the scripted wait: each answer came 40 ms or more after its request was handed over.
  const ends=(await c.marks()).filter(mark=>mark.kind==='model-end')
  assert.equal(ends.length,2)
  for(const [i,end] of ends.entries()) assert.ok(end.at-seen[i].at>=39,'call '+i+' was answered '+(end.at-seen[i].at)+' ms after observe')
  // A refused request is not handed over: three discovery requests, then those and three model-list requests.
  await c.app.hub.ai.discoverServers()
  await c.app.hub.agent.handle('mac',{op:'scan',includeSaved:true})
  assert.equal(called,2)
  assert.equal(refs.length,4)
  for(const ref of refs) assert.ok(await collected(ref),'a request is still held after the caller let go of it')
  // An error it throws fails that request: a model call that is counted, never marked and never answered.
  const failing=await booted(t,{model:{times:[0],script:[],observe(){throw new Error('The observer failed.')}}})
  const lost=await turn(failing)
  assert.equal(lost.state,'failed')
  assert.equal((await failing.counts()).modelCalls,1)
  assert.deepEqual((await failing.marks()).filter(mark=>mark.kind.startsWith('model-')),[])
})

test('probes count scans, discovery requests and the browser\'s own checks',async t=>{
  let checks=0
  browserDiscovery({platform:'darwin',env:{HOME:'/Users/someone'},exists:()=>{
    checks++
    return false
  },exec:async()=>{throw new Error('no command')}}).info()
  assert.ok(checks>0)
  const c=await booted(t),{hub}=c.app
  assert.equal((await moved(c,()=>turn(c))).probes,checks)
  assert.equal((await moved(c,()=>turn(c))).probes,0)
  // The chat provider list refreshes the browser (hub/agent.js:561): the default-browser command, then the file checks again.
  assert.equal((await moved(c,()=>hub.agent.chatProviders('mac','mac'))).probes,checks+1)
  assert.equal((await moved(c,()=>hub.agent.chatProviders('mac','mac'))).probes,0)
  for(const scan of ['scanInstalled','scanCLI','scanApps','scanWorkers']){
    let found
    assert.equal((await moved(c,async()=>{found=await hub.agent[scan]()})).probes,1,scan)
    assert.ok(Array.isArray(found),scan+' gave no list')
  }
  // One request for each fixed local service of hub/agent-discovery.js:8-12.
  assert.equal((await moved(c,()=>hub.ai.discoverServers())).probes,3)
  // Four scans and three discovery requests. The model-list requests to saved connections are refused and in no count.
  const scan=await moved(c,()=>hub.agent.handle('mac',{op:'scan',includeSaved:true}))
  assert.equal(scan.probes,7)
  assert.equal(scan.modelCalls,0)
  let own=0
  const other=await booted(t,{agentOptions:{scanCLI:async()=>{
    own++
    return []
  }}})
  // Set-up has called it too, before the counts began.
  const before=own
  assert.equal((await moved(other,()=>other.app.hub.agent.scanCLI())).probes,1)
  assert.equal(own-before,1)
})

// A stand-in for the portal on a loopback address. It records what arrives and can be told to answer 429.
async function portal(t,host){
  const seen=[],server=http.createServer((request,response)=>{
    let body=''
    request.on('data',chunk=>{body+=chunk}).on('end',()=>{
      const {op}=JSON.parse(body)
      seen.push({method:request.method,url:request.url,host:request.headers.host,type:request.headers['content-type'],
        length:Number(request.headers['content-length'])===Buffer.byteLength(body),op})
      if(stand.status!==200){
        response.writeHead(stand.status)
        return response.end('{}')
      }
      response.end(JSON.stringify(op==='register'?{key:randomBytes(32).toString('base64url'),expires:Date.now()+86400000}:
        op==='receive'?{tasks:[]}:{ok:true}))
    })
  })
  const stand={seen,status:200,connections:()=>new Promise(resolve=>server.getConnections((error,count)=>resolve(count)))}
  await new Promise(resolve=>server.listen(0,host,resolve))
  stand.port=server.address().port
  t.after(()=>{
    server.closeAllConnections()
    return new Promise(resolve=>server.close(resolve))
  })
  return stand
}

test('a loopback relay takes a send and reports a 429',async t=>{
  for(const host of ['::1','127.0.0.1']){
    const stand=await portal(t,host),c=await booted(t,{relay:{host,port:stand.port}})
    // The sender itself first, while nothing else uses the relay.
    stand.status=429
    let error
    const limited=await moved(c,async()=>{error=await c.app.cloud.send({op:'receive'}).then(()=>null,error=>error)})
    assert.equal(error?.status,503)
    assert.equal(error.relayStatus,429)
    assert.deepEqual([limited.relayRequests,limited.relayRefused],[1,1])
    const aborted=await moved(c,()=>c.app.cloud.send({op:'receive'},{signal:AbortSignal.abort()}).catch(()=>null))
    assert.deepEqual([aborted.relayRequests,aborted.relayRefused],[1,0])
    stand.status=200
    stand.seen.length=0
    const linked=await moved(c,async()=>{
      const link=await c.invite(randomBytes(32).toString('base64url'))
      assert.ok(link.startsWith('luma://pair?'),'invite gave no pairing link')
      assert.equal(new URL(link).searchParams.get('url'),site)
    })
    assert.deepEqual(stand.seen.map(request=>request.op),['register','create'])
    for(const request of stand.seen)
      assert.deepEqual(request,{method:'POST',url:'/api/tasks',host:new URL(site).host,type:'application/json',length:true,op:request.op})
    assert.deepEqual([linked.relayRequests,linked.relayRefused],[2,0])
    // Through the product: its own invitation fails with the relay's status.
    stand.status=429
    const refused=await c.app.cloud.invite('owner',true).then(()=>null,error=>error)
    assert.equal(refused?.status,503)
    assert.equal(refused.relayStatus,429)
    assert.ok(await stand.connections()>0,'the relay kept no connection')
    await c.close()
    for(let i=0;i<100 && await stand.connections();i++) await wait(10)
    assert.equal(await stand.connections(),0)
  }
})

test('a relay host that is not loopback numbers is refused at boot',async t=>{
  for(const relay of [{host:'localhost',port:80},{host:'192.0.2.1',port:80},{host:'0.0.0.0',port:80},{host:'::ffff:127.0.0.1',port:80},
    {host:'127.1',port:80},{host:'127.0.0.1',port:0},{host:'127.0.0.1',port:'80'},{host:'127.0.0.1',port:65536},{host:'127.0.0.1'},{port:80},'127.0.0.1:80']){
    const dir=temp(t)
    assert.ok(await refusedBoot({dir,relay}) instanceof TypeError,'boot took the relay '+JSON.stringify(relay))
    assert.ok(!existsSync(dir))
  }
})

test('with share a linked web device sees the notes the coordinator held and no chat is held back, and without it they are',async t=>{
  for(const share of [true,false]){
    const key=randomBytes(32).toString('base64url'),deliveries=new Map()
    let c
    const send=async r=>{
      if(r.op==='register') return {key,expires:Date.now()+86400000}
      if(r.op==='send'){
        const id=randomUUID()
        await c.app.cloud.process({id,pinHash:sha(r.pin),box:r.box},key)
        return deliveries.get(id)
      }
      if(r.op==='result') deliveries.set(r.id,{box:r.box})
      return r.op==='receive'?{tasks:[]}:{ok:true}
    }
    c=await booted(t,{relay:send,notes:[{text:'A held fixture note'}]})
    const input=greeting()
    await turn(c,input)
    const ticket=randomBytes(32).toString('base64url')
    const link=new URL(await (share?c.invite(ticket,{share}):c.invite(ticket))).searchParams
    await cloudExchange({pin:link.get('pin')},'pair',Buffer.from(JSON.stringify({code:link.get('code'),name:'Portal page',platform:'web',
      capabilities:['note','timer']})),send)
    const device=c.app.hub.data.devices.find(d=>d.platform==='web')
    assert.ok(device,'no web device was paired')
    assert.equal(visibleNotes(c.app.hub,device.id).length,share?1:0,'notes with share '+share)
    // Chats are no longer held. A ticket-linked device is still sent no chat of the
    // coordinator: that history needs a sign-in (hub/linked-history.js:24-36).
    assert.equal(c.app.hub.data.cloud.localWork.chatIds.includes(input.chatId),!share,'held chats with share '+share)
    assert.equal(linkedHistory(c.app.hub.sessions,device.id),undefined)
    await c.close()
  }
})

test('a saved transcript counts once and a read does not',async t=>{
  const key=randomBytes(32).toString('base64url'),deliveries=new Map(),stored=new Map()
  let c
  // The in-memory relay of tests/cloud-fixture.js:16-31.
  const send=async r=>{
    if(r.op==='register') return {key,expires:Date.now()+86400000}
    if(r.op==='send'){
      const id=randomUUID()
      await c.app.cloud.process({id,pinHash:sha(r.pin),box:r.box},key)
      if(!deliveries.has(id)) throw new Error('Undelivered')
      return deliveries.get(id)
    }
    if(r.op==='result') deliveries.set(r.id,{box:r.box})
    if(r.op==='stored') stored.set(r.id,r.result)
    if(r.op==='receive') return {tasks:[]}
    return {ok:true}
  }
  c=await booted(t,{relay:send})
  const link=new URL(await c.invite(randomBytes(32).toString('base64url'))).searchParams,pin=link.get('pin')
  await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({code:link.get('code'),name:'Portal page',platform:'web',
    capabilities:['note','timer']})),send)
  const pool=randomBytes(16).toString('hex'),box=()=>randomBytes(48).toString('base64url')
  async function task(storage){
    const id=randomBytes(16).toString('hex')
    const change=await moved(c,()=>c.app.cloud.process({id,pinHash:sha(pin),storage},key))
    return [stored.get(id)?.status,change.transcriptWrites]
  }
  // Linking a workspace writes its record, so it counts as a write.
  assert.deepEqual(await task({op:'bind',pool,access:box()}),[200,1])
  assert.deepEqual(await task({op:'saveTranscript',pool,revision:0,box:box()}),[200,1])
  assert.deepEqual(await task({op:'transcript',pool,revision:0}),[200,0])
  assert.deepEqual(await task({op:'saveTranscript',pool,revision:0,box:box()}),[409,0])
})

test('the large store is about 5 MB and sits at the retention limit',async t=>{
  const c=await booted(t,{store:'large',notes:[{text:'The caller\'s note'}]}),{hub}=c.app
  assert.deepEqual(await c.marks(),[])
  assert.deepEqual(Object.values(await c.counts()),[0,0,0,0,0,0,0])
  const sizes=await c.sizes()
  assert.ok(Math.abs(sizes.stateBytes-5000000)<=250000,'the large store holds '+sizes.stateBytes+' bytes')
  assert.equal(hub.data.chatRuns.length,80)
  assert.ok(hub.data.chatRuns.every(row=>row.state==='complete'))
  assert.equal(new Set(hub.data.chatRuns.map(row=>row.chatId)).size,80)
  assert.equal(hub.data.notes[0].id,sizes.notes[0].id)
  assert.ok(hub.data.notes.length>100 && hub.data.notes.every(note=>fitsNoteDocument(note.text)),'a note is over the document limit')
  const filler=sha(JSON.stringify(hub.data.notes.slice(1)))
  await turn(c)
  assert.equal(hub.data.chatRuns.length,80)
  const again=await booted(t,{store:'large'})
  assert.equal(sha(JSON.stringify(again.app.hub.data.notes)),filler)
})

const run=promisify(execFile)
const coordinatorURL=new URL('./baseline/coordinator.js',import.meta.url).href
const processURL=new URL('./baseline/coordinator-process.js',import.meta.url).href
function gone(pid){
  try{process.kill(pid,0)}catch(error){return error.code==='ESRCH'}
  return false
}
async function until(check,ms){
  for(const from=performance.now();performance.now()-from<ms;await wait(20)) if(await check()) return true
  return false
}
// A fork that should be refused. One that is taken by mistake is closed again, so no child is left running.
const refusedFork=options=>forkCoordinator(options).then(async c=>{
  await c.close()
  return null
},error=>error)
const ask=(c,input)=>fetch(c.url+'/v1/ask',{method:'POST',
  headers:{authorization:'Bearer '+c.token,'content-type':'application/json'},body:JSON.stringify(input)})

test('options cross to the child as data only',async t=>{
  for(const [path,options] of [['agentOptions',{agentOptions:{}}],['options.relay',{relay(){}}],
    ['options.model.observe',{model:{times:[0],script:[],observe(){}}}],
    ['options.model.observe',{model:{times:[0],script:[],observe:'text'}}]]){
    const dir=temp(t),error=await refusedFork({dir,...options})
    assert.ok(error instanceof TypeError,path+' crossed to a child')
    assert.ok(error.message.includes(path),'the message does not name '+path)
    assert.equal(childOf(error),undefined)
    assert.deepEqual(readdirSync(dir),[])
  }
  const dir=temp(t)
  writeFileSync(join(dir,'kept.txt'),'kept')
  const error=await refusedFork({dir})
  assert.ok(error instanceof TypeError)
  assert.equal(childOf(error),undefined)
  assert.deepEqual(readdirSync(dir),['kept.txt'])
})

test('close ends the child and removes its folder and the Beam folder, also after a failure',async t=>{
  // Whatever an assertion does, no child and no Beam folder of this test stays behind.
  const started=[]
  t.after(()=>{
    for(const {pid,beam} of started){
      if(!gone(pid)) process.kill(pid,'SIGKILL')
      if(beam) rmSync(beam,{recursive:true,force:true})
    }
  })
  async function forked(options){
    const dir=temp(t)
    let c,error
    try{c=await forkCoordinator({dir,...options})}catch(caught){error=caught}
    const facts=childOf(c||error)
    assert.equal(typeof facts?.pid,'number')
    started.push(facts)
    // Beam starts on macOS only, and tells its folder in the route file (hub/beam.js:62-76).
    if(c && facts.beam) assert.equal(facts.beam,dirname(readFileSync(join(dir,'beam-route'),'utf8').trim()))
    return {c,error,dir,...facts}
  }
  function removed({pid,dir,beam},name){
    assert.ok(gone(pid),name+': the child is still there')
    assert.ok(!existsSync(dir),name+': the folder is still there')
    if(beam) assert.ok(!existsSync(beam),name+': the Beam folder is still there')
  }

  const plain=await forked({notes:[{text:'one\ntwo'}]})
  assert.deepEqual(Object.keys(plain.c),['url','token','invite','marks','counts','usage','sizes','noteText','refuseNextSave','close'])
  if(process.platform==='darwin') assert.ok(existsSync(plain.beam),'the child told no Beam folder')
  const response=await ask(plain.c,greeting())
  await response.arrayBuffer()
  assert.equal(response.status,200)
  const kinds=[]
  assert.ok(await until(async()=>{
    kinds.push(...(await plain.c.marks()).map(mark=>mark.kind))
    return kinds.includes('turn-stored')
  },10000),'no turn was stored')
  assert.equal((await plain.c.counts()).modelCalls,1)
  assert.deepEqual((await plain.c.sizes()).notes.map(note=>[note.characters,note.lines]),[[7,2]])
  assert.ok(await plain.c.noteText(0)==='one\ntwo')
  // As in process: an argument that is undefined stays one, and an error keeps its kind and its status.
  assert.deepEqual(await plain.c.usage(undefined),await plain.c.usage())
  await assert.rejects(plain.c.noteText(9),RangeError)
  const unlinked=await plain.c.invite('x'.repeat(43)).then(()=>null,error=>error)
  assert.equal(unlinked?.status,503)
  await plain.c.close()
  removed(plain,'plain')
  await plain.c.close()

  const failed=await forked({notes:[{text:' '}]})
  assert.equal(failed.c,undefined)
  assert.match(failed.error.message,/note/i)
  removed(failed,'a failed boot')

  const refused=await forked()
  await refused.c.refuseNextSave()
  const unsaved=await ask(refused.c,greeting())
  await unsaved.arrayBuffer()
  assert.equal(unsaved.status,500)
  await refused.c.close()
  removed(refused,'a refused save')

  // A stopped child cannot close itself, so close() has to end it by its own process ID.
  const stopped=await forked()
  process.kill(stopped.pid,'SIGSTOP')
  await stopped.c.close()
  removed(stopped,'a stopped child')

  const ended=await forked()
  process.kill(ended.pid,'SIGKILL')
  assert.ok(await until(()=>gone(ended.pid),5000))
  await assert.rejects(ended.c.counts(),/has ended/)
  await ended.c.close()
  removed(ended,'a child ended from outside')
})

test('a forked coordinator takes the large store and a loopback relay',async t=>{
  const stand=await portal(t,'::1')
  const c=await forkCoordinator({dir:temp(t),store:'large',relay:{host:'::1',port:stand.port}})
  const {pid,beam}=childOf(c)
  t.after(async()=>{
    await c.close()
    if(!gone(pid)) process.kill(pid,'SIGKILL')
    if(beam) rmSync(beam,{recursive:true,force:true})
  })
  const {stateBytes}=await c.sizes()
  assert.ok(Math.abs(stateBytes-5000000)<=250000,'the large store holds '+stateBytes+' bytes')
  const link=await c.invite(randomBytes(32).toString('base64url'))
  assert.ok(link.startsWith('luma://pair?'),'invite gave no pairing link')
  // Once linked the product polls the relay by itself (hub/cloud.js:390-391), so more sends may follow these two.
  assert.deepEqual(stand.seen.slice(0,2).map(request=>request.op),['register','create'])
  const counts=await c.counts()
  assert.ok(counts.relayRequests>=2,'the two sends of the link were not counted')
  assert.equal(counts.relayRefused,0)
  await c.close()
  assert.ok(gone(pid),'the child is still there')
})

test('a child whose parent goes away before the Beam message closes itself',async t=>{
  // A short folder of its own for the temporary files of both, so that what Beam leaves behind is seen.
  const folder=mkdtempSync(join(tmpdir(),'lb-')),parent=join(folder,'parent.mjs'),dir=join(folder,'d')
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  mkdirSync(dir)
  // It leaves as soon as the boot has put something in the folder, which is before start() has returned.
  writeFileSync(parent,`import cp from 'node:child_process'
import {readdirSync,writeSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
const [,,module,dir]=process.argv
const fork=cp.fork
let child,told=false
cp.fork=(...args)=>{
  child=fork(...args)
  child.on('message',()=>{told=true})
  return child
}
syncBuiltinESMExports()
const {forkCoordinator}=await import(module)
forkCoordinator({dir,store:'large'}).catch(()=>{})
setInterval(()=>{
  if(!readdirSync(dir).length) return
  writeSync(1,JSON.stringify({pid:child.pid,told}))
  process.exit(0)
},1)
`)
  const {stdout}=await run(process.execPath,[parent,processURL,dir],{timeout:20000,env:{...process.env,TMPDIR:folder}})
  const {pid,told}=JSON.parse(stdout)
  t.after(()=>{if(!gone(pid)) process.kill(pid,'SIGKILL')})
  assert.equal(told,false,'the parent left after the child had told something')
  assert.ok(await until(()=>gone(pid),10000),'the child outlived its parent')
  assert.ok(!existsSync(dir),'the data folder stayed behind')
  assert.deepEqual(readdirSync(folder).filter(name=>name.startsWith('luma-beam-')),[])
})

test('a child whose parent goes away closes itself',async t=>{
  const folder=temp(t),parent=join(folder,'parent.mjs')
  // A parent of its own: it forks a coordinator, says which child it got and exits without closing. It leaves
  // when the boot has returned, or during the boot of a large store, as soon as the child has told its Beam
  // folder. Only its own fork call knows the child that early, so it wraps that call.
  writeFileSync(parent,`import cp from 'node:child_process'
import {writeSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
const [,,module,dir,leave]=process.argv
const say=facts=>{
  writeSync(1,JSON.stringify(facts))
  process.exit(0)
}
const fork=cp.fork
cp.fork=(...args)=>{
  const child=fork(...args)
  if(leave==='booting') child.on('message',message=>{if('beam' in message) say({pid:child.pid,beam:message.beam})})
  return child
}
syncBuiltinESMExports()
const {forkCoordinator,childOf}=await import(module)
say(childOf(await forkCoordinator({dir,store:leave==='booting'?'large':'small'})))
`)
  for(const leave of ['booted','booting']){
    const dir=join(folder,leave)
    mkdirSync(dir)
    const {stdout}=await run(process.execPath,[parent,processURL,dir,leave],{timeout:20000})
    const {pid,beam}=JSON.parse(stdout)
    t.after(()=>{
      if(!gone(pid)) process.kill(pid,'SIGKILL')
      if(beam) rmSync(beam,{recursive:true,force:true})
    })
    assert.equal(typeof pid,'number')
    if(process.platform==='darwin') assert.equal(typeof beam,'string',leave)
    assert.ok(await until(()=>gone(pid) && !existsSync(dir) && !(beam && existsSync(beam)),10000),
      'the child or one of its folders outlived a parent that left when '+leave)
  }
})

// The preload of the two tests below, written out with guard.toString(), so it uses no import and no outer name.
// It records, then refuses: every connection that is not numeric loopback or a Unix socket in the test's own
// folders, every name lookup, every process start, and every public fs call on a path under the real home
// folder (outside the checkout and the test's own folders) or under /Applications.
// config = {checkout, own:[folders], present, user}
//   present  true makes every path under /Applications look like an existing, trusted executable
//   user     {username, homedir} gives os.userInfo() another answer
function guard(config){
  const get=name=>process.getBuiltinModule(name)
  const net=get('node:net'),tls=get('node:tls'),http=get('node:http'),https=get('node:https'),dns=get('node:dns'),
    dgram=get('node:dgram'),cp=get('node:child_process'),fs=get('node:fs'),os=get('node:os'),path=get('node:path'),
    util=get('node:util'),url=get('node:url'),{syncBuiltinESMExports}=get('node:module')
  // The real home folder, read before anything is patched. HOME may point somewhere else.
  const realUser=os.userInfo.bind(os),home=realUser().homedir
  const own=(config.own||[]).filter(Boolean).map(folder=>path.resolve(folder))
  const checkout=config.checkout?path.resolve(config.checkout):null
  const log={events:[],loopback:0}
  globalThis[Symbol.for('luma.baseline.guard')]=log
  // Kinds and API names only. A host, a command or a path could be private.
  const seen=(kind,api,extra)=>{log.events.push({kind,api,...extra})}
  const refusal=(code,api)=>Object.assign(new Error('Refused by the baseline guard: '+api),{code,syscall:api,errno:-1})
  const object=value=>typeof value==='object' && value!==null && !Array.isArray(value) && !(value instanceof URL)
  const inside=(file,roots)=>roots.some(root=>root && (file===root || file.startsWith(root.endsWith(path.sep)?root:root+path.sep)))

  // 'loopback', or the kind of attempt it would be: 'connect' for a numeric address elsewhere, 'lookup' for a name.
  const hostKind=host=>{
    const bare=String(host).replace(/^\[|\]$/g,'')
    if(!net.isIP(bare)) return 'lookup'
    return (net.isIP(bare)===4?bare.startsWith('127.'):bare==='::1')?'loopback':'connect'
  }
  const pipeKind=file=>inside(path.resolve(String(file)),own)?'loopback':'connect'
  // The same reading of (options), (port, host) and (path) that net itself makes.
  function socketTarget(args){
    const first=Array.isArray(args[0])?args[0][0]:args[0]
    if(object(first)) return first.path?pipeKind(first.path):hostKind(first.host??'localhost')
    if(typeof first==='string' && !/^\d+$/.test(first)) return pipeKind(first)
    return hostKind(typeof args[1]==='string'?args[1]:'localhost')
  }
  const dead=(socket,api)=>{
    process.nextTick(()=>socket.destroy(refusal('ECONNREFUSED',api)))
    return socket
  }

  const connect=net.Socket.prototype.connect
  net.Socket.prototype.connect=function(...args){
    const kind=socketTarget(args)
    if(kind==='loopback'){
      log.loopback++
      return connect.apply(this,args)
    }
    seen(kind,'net.Socket.connect')
    return dead(this,'net.Socket.connect')
  }
  const netConnect=net.connect
  net.connect=net.createConnection=function(...args){
    const kind=socketTarget(args)
    if(kind==='loopback') return netConnect.apply(this,args)
    seen(kind,'net.connect')
    return dead(new net.Socket(),'net.connect')
  }
  const tlsConnect=tls.connect
  tls.connect=function(...args){
    const kind=args.find(object)?.socket?'loopback':socketTarget(args)
    if(kind==='loopback') return tlsConnect.apply(this,args)
    seen(kind,'tls.connect')
    return dead(new tls.TLSSocket(),'tls.connect')
  }
  for(const [name,module] of [['http',http],['https',https]]){
    const request=module.request
    const wrapped=function(...args){
      const address=typeof args[0]==='string' || args[0] instanceof URL?new URL(args[0]):null
      const options=args.find(object)||{}
      const kind=options.socketPath?pipeKind(options.socketPath):
        hostKind(options.hostname??options.host??address?.hostname??'localhost')
      if(kind==='loopback') return request.apply(this,args)
      seen(kind,name+'.request')
      const callback=args.find(value=>typeof value==='function')
      // No agent, so the request takes this connection, which fails as a dead network would.
      const refused={...options,agent:undefined,createConnection:()=>dead(new net.Socket(),name+'.request')}
      return address?request.call(this,address,refused,callback):request.call(this,refused,callback)
    }
    module.request=wrapped
    module.get=function(...args){
      const req=wrapped.apply(this,args)
      req.end()
      return req
    }
  }
  const realFetch=globalThis.fetch
  globalThis.fetch=function(input,init){
    let kind
    try{kind=hostKind(new URL(typeof input==='string' || input instanceof URL?input:input.url).hostname)}
    catch{return realFetch.call(this,input,init)}
    if(kind==='loopback') return realFetch.call(this,input,init)
    seen(kind,'fetch')
    return Promise.reject(Object.assign(new TypeError('fetch failed'),{cause:refusal('ECONNREFUSED','fetch')}))
  }

  // Every name lookup is refused. A numeric address needs no lookup and passes.
  const names=['lookup','lookupService','resolve','resolve4','resolve6','resolveAny','resolveCaa','resolveCname','resolveMx',
    'resolveNaptr','resolveNs','resolvePtr','resolveSoa','resolveSrv','resolveTlsa','resolveTxt','reverse']
  function refuseLookups(target,label,promised){
    for(const name of names){
      const real=target?.[name]
      if(typeof real!=='function') continue
      target[name]=function(...args){
        if(name==='lookup' && net.isIP(String(args[0]))) return real.apply(this,args)
        seen('lookup',label+'.'+name)
        const error=refusal('ENOTFOUND',label+'.'+name)
        if(promised) return Promise.reject(error)
        const callback=args.findLast(value=>typeof value==='function')
        if(callback) process.nextTick(callback,error)
        return {}
      }
    }
  }
  refuseLookups(dns,'dns',false)
  refuseLookups(dns.Resolver?.prototype,'dns.Resolver',false)
  refuseLookups(dns.promises,'dns.promises',true)
  refuseLookups(dns.promises?.Resolver?.prototype,'dns.promises.Resolver',true)

  dgram.createSocket=function(){
    seen('connect','dgram.createSocket')
    throw refusal('ECONNREFUSED','dgram.createSocket')
  }
  for(const name of ['bind','connect','send']) dgram.Socket.prototype[name]=function(){
    seen('connect','dgram.Socket.'+name)
    throw refusal('ECONNREFUSED','dgram.Socket.'+name)
  }

  // No process starts. The asynchronous calls fail the way a missing program does: an error event or a callback.
  const failed=(api,callback)=>{
    const child=new cp.ChildProcess(),error=refusal('ENOENT',api)
    process.nextTick(()=>{
      if(callback) callback(error,'','')
      else if(child.listenerCount('error')) child.emit('error',error)
    })
    return child
  }
  for(const name of ['spawn','fork']) cp[name]=function(){
    seen('spawn','child_process.'+name)
    return failed('child_process.'+name)
  }
  for(const name of ['exec','execFile']){
    cp[name]=function(...args){
      seen('spawn','child_process.'+name)
      return failed('child_process.'+name,args.findLast(value=>typeof value==='function'))
    }
    cp[name][util.promisify.custom]=function(){
      seen('spawn','child_process.'+name)
      return Promise.reject(refusal('ENOENT','child_process.'+name))
    }
  }
  cp.spawnSync=function(){
    seen('spawn','child_process.spawnSync')
    return {error:refusal('ENOENT','child_process.spawnSync'),status:null,signal:null,output:null,pid:0,stdout:null,stderr:null}
  }
  for(const name of ['execSync','execFileSync']) cp[name]=function(){
    seen('spawn','child_process.'+name)
    throw refusal('ENOENT','child_process.'+name)
  }
  cp.ChildProcess.prototype.spawn=function(){
    seen('spawn','ChildProcess.spawn')
    const error=refusal('ENOENT','ChildProcess.spawn')
    process.nextTick(()=>{if(this.listenerCount('error')) this.emit('error',error)})
    return -2
  }

  // The public fs API. A call on a watched path never reaches the disk.
  const watched=value=>{
    let file
    if(typeof value==='string') file=value
    else if(value instanceof URL) file=value.protocol==='file:'?url.fileURLToPath(value):null
    else if(Buffer.isBuffer(value)) file=value.toString()
    if(!file) return
    file=path.resolve(file)
    if(inside(file,['/Applications'])) return 'applications'
    if(inside(file,[home]) && !inside(file,[checkout,...own])) return 'home'
  }
  // What surroundings B answer for a path under /Applications: it exists and is a root-owned program.
  const present=new Set(['exists','access','stat','lstat','realpath'])
  const program=Object.assign(Object.create(fs.Stats.prototype),{dev:1,ino:1,mode:0o100755,nlink:1,uid:0,gid:0,rdev:0,
    size:4096,blksize:4096,blocks:8,atimeMs:0,mtimeMs:0,ctimeMs:0,birthtimeMs:0})
  const answer=(base,file)=>base==='realpath'?String(file):base==='exists'?true:base==='access'?undefined:program
  const unsupported=['createReadStream','createWriteStream','watch','watchFile','unwatchFile','openAsBlob']
  const one=['access','appendFile','chmod','chown','createReadStream','createWriteStream','exists','lchmod','lchown','lstat',
    'lutimes','mkdir','mkdtemp','open','openAsBlob','opendir','readdir','readFile','readlink','realpath','rm','rmdir','stat',
    'statfs','truncate','unlink','unwatchFile','utimes','watch','watchFile','writeFile']
  const two=['copyFile','cp','link','rename','symlink']
  const wrap=(real,api,base,style,paths)=>function(...args){
    const where=args.slice(0,paths).map(watched).find(Boolean)
    if(!where) return real.apply(this,args)
    seen('fs',api,{where})
    const pretend=config.present===true && where==='applications' && present.has(base)
    const error=refusal('ENOENT',api)
    if(style==='promise') return pretend?Promise.resolve(answer(base,args[0])):Promise.reject(error)
    if(style==='sync'){
      if(pretend) return answer(base,args[0])
      if(base==='exists') return false
      if((base==='stat' || base==='lstat') && args[1]?.throwIfNoEntry===false) return
      throw error
    }
    const callback=args.findLast(value=>typeof value==='function')
    if(!callback || unsupported.includes(base)) throw error
    if(base==='exists') process.nextTick(callback,pretend)
    else if(pretend) process.nextTick(callback,null,answer(base,args[0]))
    else process.nextTick(callback,error)
  }
  function watchFs(target,label,name,style,paths){
    const real=target?.[name]
    if(typeof real!=='function') return
    const base=name.replace(/Sync$/,'')
    target[name]=wrap(real,label+'.'+name,base,style,paths)
    if(typeof real.native==='function') target[name].native=wrap(real.native,label+'.'+name+'.native',base,style,paths)
  }
  for(const [list,paths] of [[one,1],[two,2]]) for(const name of list){
    watchFs(fs,'fs',name,'callback',paths)
    watchFs(fs,'fs',name+'Sync','sync',paths)
    watchFs(fs.promises,'fs.promises',name,'promise',paths)
  }

  if(config.user) os.userInfo=options=>({...realUser(options),...config.user})
  syncBuiltinESMExports()
}

// The child of the two tests below. It boots in process on each connection, sends one greeting, reads the state and
// the agent description over the loopback address, asks Beam for its list and the desktop page's session
// inventory, tries the null relay and closes. Then
// it makes one deliberate attempt of each kind, which proves the watch is live. It prints numbers and kinds only.
const childScript=`import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {userInfo} from 'node:os'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import net from 'node:net'
import dns from 'node:dns'
import {spawn} from 'node:child_process'
const log=globalThis[Symbol.for('luma.baseline.guard')]
if(!log) throw new Error('The guard is not loaded.')
const {coordinator,cloud,realHome,folder,planted}=given
const {cloudExchange}=await import(cloud)
const {bootCoordinator}=await import(coordinator)
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
// An elapsed time in milliseconds is written with one digit or more. Its digits are taken off a byte count.
const timeDigits=value=>{
  let digits=0
  JSON.stringify(value,(key,item)=>{
    if((key==='ms' || key==='elapsedMs') && typeof item==='number') digits+=String(item).length
    return item
  })
  return digits
}
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222']
const result={connections:{},user:userInfo().username===planted}
for(const connection of ['openai','anthropic','gemini']){
  const dir=join(folder,connection)
  mkdirSync(dir)
  const c=await bootCoordinator({dir,connection,notes:[{text:'A made-up note'}]})
  try{
    const {hub}=c.app
    await hub.sessions.ask('mac',{chatId:ids[0],turnId:ids[1],text:'hi',target:'mac',agent:true,luma:true,modelFirst:true,background:true})
    for(let i=0;i<4000 && ['queued','running'].includes(hub.data.chatRuns[0].state);i++) await wait(5)
    await wait(300)
    const headers={authorization:'Bearer '+c.token,'content-type':'application/json'}
    const read=await (await fetch(c.url+'/v1/state',{headers})).text()
    const agent=await (await fetch(c.url+'/v1/agent',{method:'POST',headers,body:JSON.stringify({op:'scan'})})).text()
    const beams=await hub.beams.handle('mac',{op:'list'},{local:true})
    const inventory=await fetch(c.url+'/v1/inventory',{method:'POST',headers,body:JSON.stringify({target:'mac',countOnly:true})})
    await inventory.arrayBuffer()
    const stored=readFileSync(hub.file,'utf8')
    const invite=await c.invite('x'.repeat(43)).then(()=>'linked',error=>error.status)
    result.connections[connection]={state:hub.data.chatRuns[0].state,stateBytes:(await c.sizes()).stateBytes-timeDigits(JSON.parse(stored)),
      readBytes:Buffer.byteLength(read)-timeDigits(JSON.parse(read)),agentBytes:Buffer.byteLength(agent),
      beamBytes:Buffer.byteLength(JSON.stringify(beams)),usage:Object.values(await c.usage()).join(','),invite,inventory:inventory.status,
      nameInState:Boolean(planted) && [stored,read,agent].some(text=>text.toLowerCase().includes(planted.toLowerCase()))}
  }finally{await c.close()}
}
// Product code that goes past every option of start(): a tool that runs a program, the linked pair route and the
// enrolment of a hosted Universe. The relay is a function, so each of them gets as far as it can.
{
  const dir=join(folder,'past')
  mkdirSync(dir)
  const key=randomBytes(32).toString('base64url'),deliveries=new Map()
  let c,publicKey
  const relay=async r=>{
    if(r.op==='register') return {key,expires:Date.now()+86400000}
    if(r.op==='send'){
      const id=randomUUID()
      await c.app.cloud.process({id,pinHash:createHash('sha256').update(r.pin).digest('hex'),box:r.box},key)
      return deliveries.get(id)
    }
    if(r.op==='result') deliveries.set(r.id,{box:r.box})
    if(r.op==='provisionUniverse') publicKey=r.publicKey
    return r.op==='receive'?{tasks:[]}:{ok:true}
  }
  const decision={tool:'shortcuts.list',input:'{"query":""}',answer:''}
  c=await bootCoordinator({dir,relay,model:{times:[0],script:[{kind:'json',value:decision}]}})
  try{
    const {hub}=c.app
    await hub.sessions.ask('mac',{chatId:ids[0],turnId:ids[1],text:'hi',target:'mac',agent:true,luma:true,modelFirst:true,background:true})
    for(let i=0;i<4000 && ['queued','running'].includes(hub.data.chatRuns[0].state);i++) await wait(5)
    const tool={state:hub.data.chatRuns[0].state,modelCalls:(await c.counts()).modelCalls}

    const link=await c.invite('x'.repeat(43))
    const headers={authorization:'Bearer '+c.token,'content-type':'application/json'}
    const elsewhere='luma://pair?url=https://10.0.0.1:1&code='+'c'.repeat(43)+'&pin='+'a'.repeat(64)
    const pair=[]
    for(const address of [link,elsewhere]){
      const response=await fetch(c.url+'/v1/linked/pair',{method:'POST',headers,body:JSON.stringify({link:address,name:'Made-up Mac'})})
      await response.arrayBuffer()
      pair.push(response.status)
    }

    const invited=new URL(link).searchParams
    const page=await cloudExchange({pin:invited.get('pin')},'pair',Buffer.from(JSON.stringify({code:invited.get('code'),
      name:'Portal page',platform:'web',capabilities:['note','timer']})),relay)
    // Only a paired page that holds the owner workspace of a signed-in coordinator may enrol.
    await c.app.cloud.process({id:randomBytes(16).toString('hex'),pinHash:createHash('sha256').update(invited.get('pin')).digest('hex'),
      storage:{op:'bind',pool:randomBytes(16).toString('hex'),access:randomBytes(48).toString('base64url')}},key)
    hub.data.cloud.machineId='33333333-3333-4333-8333-333333333333'
    const {challenge}=await hub.universe.enrollment(page.deviceId,{op:'start'})
    const project={url:'https://madeupbaseline.supabase.co',publishableKey:'sb_publishable_madeupbaseline'}
    const subject='44444444-4444-4444-8444-444444444444',exp=Math.floor(Date.now()/1000)+600
    const part=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
    const jwt=[part({alg:'none'}),part({sub:subject,iss:project.url+'/auth/v1',role:'authenticated',exp}),'s'.repeat(43)].join('.')
    const wrapper=await crypto.subtle.importKey('spki',Buffer.from(publicKey,'base64url'),{name:'RSA-OAEP',hash:'SHA-256'},false,['wrapKey'])
    const envelope=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt'])
    const iv=randomBytes(12)
    const sealed=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('luma.universe.enroll.v1:'+challenge)},envelope,
      Buffer.from(JSON.stringify({jwt,scope:project.url+'/auth/v1/'+subject,project,expires:exp*1000})))
    const enrolled=await hub.universe.enrollment(page.deviceId,{op:'finish',challenge,
      key:Buffer.from(await crypto.subtle.wrapKey('raw',envelope,wrapper,{name:'RSA-OAEP'})).toString('base64url'),
      box:Buffer.concat([iv,Buffer.from(sealed)]).toString('base64url'),dataKey:randomBytes(32).toString('base64url')
    }).then(()=>'enrolled',error=>error.status)
    result.past={tool,pair,enrolled}
  }finally{await c.close()}
}
result.before={attempts:log.events.length,kinds:[...new Set(log.events.map(e=>e.kind+':'+e.api+(e.where?':'+e.where:'')))],loopback:log.loopback}
const mark=log.events.length
await new Promise(resolve=>net.connect(80,'192.0.2.1').once('error',resolve))
await new Promise(resolve=>dns.lookup('baseline-check.invalid',resolve))
await new Promise(resolve=>spawn('/usr/bin/true').once('error',resolve))
existsSync(realHome)
existsSync('/Applications')
result.deliberate=log.events.slice(mark).map(e=>e.kind)
console.log(JSON.stringify(result))
`
const browsers=['Google Chrome','Brave Browser','Microsoft Edge','Chromium','Arc','Safari']
const agentFolders=['.claude','.codex','.gemini','.config/opencode','.ollama','Library/Application Support/Claude']
const commands=['claude','codex','gemini','opencode','ollama','tmux','osascript']
// One run of the child in made-up surroundings: an empty home folder and an empty PATH, or, with a planted user
// name, a home that holds made-up browsers and agent folders and a PATH that holds made-up agent commands.
// The guard refuses every start, so nothing made up ever runs. NODE_TEST_CONTEXT is not handed on, so the
// product's own test guards are off.
async function surroundings(t,{planted}={}){
  const folder=temp(t),home=join(folder,'home'),bin=join(folder,'bin'),work=join(folder,'work')
  const preload=join(folder,'preload.mjs'),child=join(folder,'child.mjs')
  for(const made of [home,bin,work]) mkdirSync(made)
  const env={HOME:home,PATH:bin,TMPDIR:tmpdir()}
  if(planted){
    Object.assign(env,{USER:planted,LOGNAME:planted})
    for(const name of browsers){
      const at=join(home,'Applications',name+'.app','Contents','MacOS')
      mkdirSync(at,{recursive:true})
      writeFileSync(join(at,name),'#!/bin/sh\nexit 0\n',{mode:0o755})
    }
    for(const name of agentFolders){
      mkdirSync(join(home,name),{recursive:true})
      writeFileSync(join(home,name,'settings.json'),'{"made":"up"}\n')
    }
    for(const name of commands) writeFileSync(join(bin,name),'#!/bin/sh\nexit 0\n',{mode:0o755})
  }
  const config={checkout:fileURLToPath(new URL('..',import.meta.url)),own:[folder],present:Boolean(planted),
    user:planted?{username:planted,homedir:home}:null}
  writeFileSync(preload,'('+guard+')('+JSON.stringify(config)+')\n')
  // What the child is given stands in its own text: with arguments after the script's name, hub/beam-host.js
  // would take the process for Beam's launcher and end it (hub/beam-host.js:33-35).
  writeFileSync(child,'const given='+JSON.stringify({coordinator:coordinatorURL,cloud:new URL('../hub/cloud.js',import.meta.url).href,realHome:userInfo().homedir,folder:work,planted:planted||''})+'\n'+childScript)
  // The child's own error text is not shown: it could quote what the product was handling.
  const {stdout}=await run(process.execPath,['--import',preload,child],{env,timeout:40000}).catch(error=>{
    throw new Error('The guarded child failed: code '+error.code+', signal '+error.signal+', '+String(error.stderr).length+' characters of error text.')
  })
  return {...JSON.parse(stdout),home,bin}
}
const fiveKinds=['connect','lookup','spawn','fs','fs']

test('nothing reaches outside loopback, a name lookup, a process or the home folder',async t=>{
  const a=await surroundings(t)
  assert.equal(a.before.attempts,0,'attempts before the deliberate ones: '+a.before.kinds.join(' '))
  assert.deepEqual(a.deliberate,fiveKinds)
  assert.ok(a.before.loopback>=1,'no loopback connection was seen')
  assert.deepEqual(Object.keys(a.connections),['openai','anthropic','gemini'])
  for(const [name,seen] of Object.entries(a.connections)){
    assert.equal(seen.state,'complete',name)
    assert.equal(seen.invite,503,name)
    assert.equal(seen.inventory,503,name)
  }
  // The tool is offered on a Mac only. There it answers and the model is asked again.
  if(process.platform==='darwin') assert.deepEqual(a.past.tool,{state:'complete',modelCalls:2})
  assert.deepEqual(a.past.pair,[503,503])
  assert.equal(a.past.enrolled,403)
  assert.deepEqual([readdirSync(a.home),readdirSync(a.bin)],[[],[]])
})

test('byte counts are the same for another user name, other browsers and other agents',async t=>{
  const planted='plantedquillon'
  const [a1,a2,b]=await Promise.all([surroundings(t),surroundings(t),surroundings(t,{planted})])
  // An elapsed time in milliseconds is written with one digit or more, so its digits are taken off the byte
  // counts. Everything else is compared exactly.
  assert.deepEqual(a2.connections,a1.connections)
  assert.deepEqual(b.connections,a1.connections)
  assert.ok(b.user,'the planted user name was not what the child saw')
  for(const seen of Object.values(b.connections)){
    assert.equal(seen.nameInState,false)
    assert.ok(seen.stateBytes>0 && seen.readBytes>0 && seen.agentBytes>0 && seen.beamBytes>0)
  }
  assert.equal(b.before.attempts,0,'attempts before the deliberate ones: '+b.before.kinds.join(' '))
  assert.deepEqual(b.deliberate,fiveKinds)
})
