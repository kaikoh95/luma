import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {run} from '../hub/luma-mcp.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as registry from '../hub/action-registry.js'
import {serve,connect,pair} from '../hub/connector-channel.js'
import {doubles,sameShape} from './simulator/doubles.js'
import * as shipped from '../hub/connector-tools.js'

const {limits}=contract
const channelOf=fields=>({via:'local',account:{id:'acct_1',standing:'owner'},constellation:'c1',workspace:'w1',
  machine:'none',deviceClass:'hub',shares:0,label:null,handle:null,capability:null,
  peer:{pid:101,path:'/synthetic/agent'},insideRun:false,proof:null,...fields})
const world=()=>doubles({lib:{contract,identity,registry}})
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const until=async done=>{ for(let n=0;n<200 && !done();n++) await tick() }

// The hub serves one end of a pair; the other is returned to speak the raw lines or to connect().
function open(stand){
  const [near,far]=pair({peerA:{pid:101,path:'/synthetic/agent'},peerB:{pid:202,path:'/synthetic/hub'}})
  const parts={contract:stand.parts.contract,stamp:stand.parts.stamp,toolCall:stand.parts.toolCall}
  const hub=serve(parts,{channel:channelOf(),stream:far,clock:stand.ports.clock})
  let closed=false
  const heard=[]
  const listen=async()=>{ for await (const line of near.lines()) heard.push(JSON.parse(line)); closed=true }
  return {near,hub,heard,listen,closed:()=>closed}
}
const hello=(id,fields={label:'claude'})=>JSON.stringify({v:1,id,type:'hello',served:null,...fields})

test('a second hello never replaces the first session',async()=>{
  const stand=world()
  const first=open(stand), second=open(stand)
  const a=connect({stream:first.near,clock:stand.ports.clock})
  const b=connect({stream:second.near,clock:stand.ports.clock})
  const one=await a.hello({label:'claude',served:null})
  const two=await b.hello({label:'claude',served:null})
  assert.equal(one.ok,true)
  assert.equal(two.ok,true)
  assert.notEqual(one.session,two.session)
  assert.equal((await a.call('luma_status',{})).state,'done')
  assert.equal((await b.call('luma_status',{})).state,'done')
})

test('an endless line, a late hello and a seventeenth channel are closed',async()=>{
  const stand=world()

  const endless=open(stand)
  endless.listen()
  endless.near.send('x'.repeat(limits.line+1))
  await until(endless.closed)
  assert.equal(endless.closed(),true)

  const late=open(stand)
  late.listen()
  await tick()
  await stand.ports.clock.advance(limits.helloMs-1)
  await tick()
  assert.equal(late.closed(),false)
  await stand.ports.clock.advance(1)
  await until(late.closed)
  assert.equal(late.closed(),true)

  const many=world()
  const held=Array.from({length:limits.channels.all},()=>open(many))
  for(const [n,one] of held.entries()){
    one.listen()
    one.near.send(hello(1,{label:'agent-'+n}))
  }
  const last=open(many)
  last.listen()
  await until(last.closed)
  assert.equal(last.closed(),true)
  assert.equal(held.some(one=>one.closed()),false)
})

test('a fifth channel under one label is closed',async()=>{
  const stand=world()
  const held=Array.from({length:limits.channels.label+1},()=>open(stand))
  for(const one of held){
    one.listen()
    one.near.send(hello(1))
    await tick()
  }
  await until(held.at(-1).closed)
  assert.deepEqual(held.map(one=>one.closed()),[...Array(limits.channels.label).fill(false),true])
})

test('the fifth refused channel is closed, under one label and under five, and a known label still gets in',async()=>{
  for(const fields of [()=>({label:'nobody'}),n=>({label:'nobody-'+n}),n=>({capability:'gone-'+n})]){
    const stand=world()
    const requester=stand.parts.stamp({}).requester
    stand.set('stamp',channel=>channel.label==='claude'?{ok:true,requester}:{ok:false,code:'not_connected'})
    const refused=[]
    for(let n=0;n<=limits.channels.label;n++){
      const one=open(stand)
      one.listen()
      one.near.send(hello(1,fields(n)))
      await tick()
      refused.push(one)
    }
    await until(refused.at(-1).closed)
    assert.deepEqual(refused.map(one=>one.closed()),[...Array(limits.channels.label).fill(false),true])
    // one that stands is counted once, however often it says hello
    refused[0].near.send(hello(2,fields(0)))
    await tick()
    assert.equal(refused[0].closed(),false)
    const known=connect({stream:open(stand).near,clock:stand.ports.clock})
    assert.equal((await known.hello({label:'claude',served:null})).ok,true)
  }
})

test('a hub line that is no JSON closes the stream',async()=>{
  const stand=world()
  const [near,far]=pair({peerA:{},peerB:{}})
  const client=connect({stream:near,clock:stand.ports.clock})
  let ended=false
  ;(async()=>{ for await (const line of far.lines()); ended=true })()
  far.send('not json')
  await until(()=>ended)
  assert.equal(ended,true)
  assert.equal(client.lost(),true)
})

test('the digest of a run goes when its channel closes, and that of a label stays',async()=>{
  const stand=world()
  for(const [fields,left] of [[{capability:'synthetic-capability'},null],[{label:'claude'},'sha256:cc']]){
    const one=open(stand)
    const client=connect({stream:one.near,clock:stand.ports.clock})
    await client.hello({...fields,served:'sha256:cc'})
    assert.equal(one.hub.served(),'sha256:cc')
    client.close()
    await tick()
    assert.equal(one.hub.served(),left)
  }
})

test('a type, a field or an id out of order closes the channel',async()=>{
  for(const line of [
    '{"v":1,"id":2,"type":"reconcile"}',
    '{"v":1,"id":2,"type":"call","tool":"luma_status","input":{},"requester":{}}',
    '{"v":1,"id":1,"type":"list","served":null}',
    'not json'
  ]){
    const one=open(world())
    one.listen()
    one.near.send(hello(1))
    one.near.send(line)
    await until(one.closed)
    assert.equal(one.closed(),true,line)
  }
})

test('a cut stream ends waits and nothing else',async()=>{
  const stand=world()
  let signal=null
  stand.set('toolCall',call=>new Promise(resolve=>{
    signal=call.signal
    signal.addEventListener('abort',()=>resolve(contract.refusal('busy')),{once:true})
  }))
  const one=open(stand)
  const client=connect({stream:one.near,clock:stand.ports.clock})
  await client.hello({label:'claude',served:null})
  const waiting=client.call('luma_check',{operation:'op_1'})
  await until(()=>signal)
  assert.equal(signal.aborted,false)
  one.near.close()
  assert.deepEqual(await waiting,{code:'luma_not_running'})
  await until(()=>signal.aborted)
  assert.equal(signal.aborted,true)
  for(const name of ['stop','withdraw','pause','steer']) assert.equal(stand.calls('contract.'+name).length,0)
})

test('a label or a capability that is not known is not_connected, and nothing is kept for it',async()=>{
  const stand=world()
  stand.set('stamp',channel=>({ok:false,code:'not_connected'}))
  const one=open(stand)
  const client=connect({stream:one.near,clock:stand.ports.clock})
  assert.deepEqual(await client.hello({label:'nobody',served:'sha256:aa'}),{code:'not_connected'})
  assert.equal(one.hub.served(),null)
  assert.equal((await client.call('luma_status',{})).problem,'not_connected')
  assert.equal(stand.calls('toolCall').length,0)
})

test('a call before a hello, or after a refused one, is stamped and answered not_connected',async()=>{
  const stand=world()
  const stamped=[]
  stand.set('stamp',channel=>{ stamped.push(channel.label); return {ok:false,code:'not_connected'} })
  const one=open(stand)
  one.listen()
  const call=id=>JSON.stringify({v:1,id,type:'call',tool:'luma_status',input:{}})
  one.near.send(call(1))
  one.near.send(hello(2,{label:'nobody'}))
  one.near.send(call(3))
  await until(()=>one.heard.length===3)
  assert.deepEqual(stamped,[null,'nobody','nobody'])
  assert.deepEqual([one.heard[0].result.problem,one.heard[2].result.problem],['not_connected','not_connected'])
  assert.equal(stand.calls('toolCall').length,0)
})

test('the hub keeps the newest digest of a known connection',async()=>{
  const stand=world()
  const one=open(stand)
  const client=connect({stream:one.near,clock:stand.ports.clock})
  await client.hello({label:'claude',served:null})
  assert.equal(one.hub.served(),null)
  await client.list('sha256:bb')
  assert.equal(one.hub.served(),'sha256:bb')
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  assert.deepEqual(sameShape({serve,connect,pair},'channel'),[])
  assert.deepEqual(sameShape({run},'launcher'),[])
})

// The launcher over made-up ports, with a hub behind connect(). Lines are sent to it as an agent's app sends them.
// The hub knows nobody until world says so.
function start({argv=['--run'],env={},files={},descriptors={},luma='open',known=false,saved=null,open=false}={}){
  const stand=world()
  const seen={read:[],removed:[],greeted:[],connected:0,digests:[]}
  const state={known}
  const requester=stand.parts.stamp({}).requester
  stand.set('stamp',channel=>{
    seen.greeted.push(channel.capability??channel.label)
    return state.known?{ok:true,requester}:{ok:false,code:'not_connected'}
  })
  stand.set('contract.describe',async()=>contract.result({...contract.refusal('busy'),state:'done',problem:null,next:null,error:false,
    data:[{kind:'tools',author:{kind:'luma',id:'none',label:'none'},at:0,value:[{name:'luma_status'},{name:'notes_read'}],source:null,
      restrictedTo:'none',partial:false,omitted:0,sources:[]}]}))
  let hub=null
  const held={...files}
  const queue=[], waiting=new Map(), wake=[]
  let ended=false
  const stir=()=>{ for(const resolve of wake.splice(0)) resolve() }
  async function* stdin(){
    for(;;){
      if(queue.length) yield queue.shift()
      else if(ended) return
      else await new Promise(resolve=>wake.push(resolve))
    }
  }
  const ports={argv,env,stdin:stdin(),clock:stand.ports.clock,tools:{...shipped,saved},
    stdout:{write(line){ const message=JSON.parse(line); waiting.get(message.id)?.(message) }},
    readFile(path){ seen.read.push(path); if(!(path in held)) throw new Error('no file'); return held[path] },
    readDescriptor(fd){ seen.read.push(fd); if(!(fd in descriptors)) throw new Error('no descriptor'); return descriptors[fd] },
    unlink(path){ seen.removed.push(path); delete held[path] },
    connect(){
      seen.connected++
      if(luma==='closed') return Promise.reject(new Error('closed'))
      if(luma==='silent') return new Promise(()=>{})
      const [near,far]=pair({peerA:{pid:101,path:'/synthetic/agent'},peerB:{pid:202,path:'/synthetic/hub'}})
      hub=serve({contract:stand.parts.contract,stamp:stand.parts.stamp,toolCall:stand.parts.toolCall},
        {channel:channelOf({via:argv[0]==='--run'?'bridge':'local'}),stream:far,clock:stand.ports.clock})
      return Promise.resolve(near)
    }}
  const code=run(ports)
  let sent=0
  const send=line=>{ queue.push(line+'\n'); stir() }
  const ask=(method,params={})=>{
    const id=++sent
    const reply=new Promise(resolve=>waiting.set(id,resolve))
    send(JSON.stringify({jsonrpc:'2.0',id,method,params:{...params,_meta:{
      'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}}}))
    return reply
  }
  const names=async()=>(await ask('tools/list')).result.tools.map(tool=>tool.name)
  const call=async(name,input={})=>(await ask('tools/call',{name,arguments:input})).result.structuredContent
  const end=()=>{ ended=true; stir(); return code }
  if(!open) end()
  return {stand,seen,state,held,code,ask,send,names,call,end,served:()=>hub?.served()??null}
}

const every=shipped.tools.map(tool=>tool.name)

test('with a label it lists the tools before Luma answers',async()=>{
  const agent=start({argv:['--as','claude'],luma:'silent',open:true})
  const found=await agent.ask('server/discover')
  assert.equal(found.result.instructions,shipped.instructions)
  assert.deepEqual(await agent.names(),every)
  const code=agent.end()
  await tick()
  await agent.stand.ports.clock.advance(limits.helloMs)
  assert.equal(await code,0)
})

test('a saved list cuts the tools, and an unknown name in it is dropped',async()=>{
  const agent=start({argv:['--as','claude'],luma:'closed',saved:['notes_read','gone_tool','luma_status'],open:true})
  assert.deepEqual(await agent.names(),['luma_status','notes_read'])
  await agent.end()
})

test('an unknown label shows luma_status alone, without state',async()=>{
  const agent=start({argv:['--as','claude'],open:true})
  await until(()=>agent.seen.greeted.length)
  await tick()
  assert.deepEqual(await agent.names(),['luma_status'])
  const status=await agent.call('luma_status')
  assert.deepEqual([status.state,status.problem,status.error,status.data,status.steps],['done',null,false,[],[]])
  assert.equal(Object.values(status.ids).some(Boolean),false)
  assert.equal((await agent.call('notes_read',{note:'n1'})).problem,'not_connected')
  assert.equal(agent.stand.calls('toolCall').length,0)
  await agent.end()
})

test('a closed Luma answers luma_not_running',async()=>{
  for(const luma of ['closed','silent']){
    const agent=start({argv:['--as','claude'],luma,open:true})
    const status=agent.call('luma_status')
    await tick()
    await agent.stand.ports.clock.advance(limits.helloMs)
    assert.equal((await status).problem,'luma_not_running',luma)
    assert.deepEqual(await agent.names(),every)
    const code=agent.end()
    await tick()
    await agent.stand.ports.clock.advance(limits.helloMs)
    assert.equal(await code,0)
  }
})

test('a known label gets the live list when it asks again, and its calls reach the hub as sent',async()=>{
  const agent=start({argv:['--as','claude'],known:true,open:true})
  assert.deepEqual(await agent.names(),every)
  await until(()=>agent.stand.calls('contract.describe').length)
  await tick()
  assert.deepEqual(await agent.names(),['luma_status','notes_read'])
  assert.equal((await agent.call('notes_read',{note:'n1'})).state,'done')
  const [[sent]]=agent.stand.calls('toolCall')
  assert.deepEqual([sent.tool,sent.input],['notes_read',{note:'n1'}])
  await agent.end()
})

test('run mode without a variable, and a bridge call after its run ended, give one answer',async()=>{
  const bare=start({open:true})
  assert.deepEqual(await bare.names(),[])
  const without=await bare.call('notes_read',{note:'n1'})
  assert.equal(without.problem,'not_connected')
  assert.equal((await bare.call('luma_status')).problem,'not_connected')
  assert.equal(bare.seen.connected,0)
  await bare.end()

  const bridged=start({env:{LUMA_RUN_FD:'3'},descriptors:{3:'from-fd'},known:true,open:true})
  assert.deepEqual(await bridged.names(),['luma_status','notes_read'])
  assert.equal((await bridged.call('notes_read',{note:'n1'})).state,'done')
  bridged.state.known=false
  assert.deepEqual(await bridged.call('notes_read',{note:'n1'}),without)
  await bridged.end()
})

test('the launcher sends the digest of the list it served, again after an unknown label became known',async()=>{
  const digest=names=>identity.sha({revision:shipped.revision,tools:names})
  const agent=start({argv:['--as','claude'],open:true})
  await until(()=>agent.seen.greeted.length)
  await tick()
  assert.deepEqual(await agent.names(),['luma_status'])
  assert.equal(agent.served(),null)
  agent.state.known=true
  // the hello carries the digest of the last list, and the list that follows carries the new one
  await agent.call('luma_status')
  assert.equal(agent.served(),digest(['luma_status']))
  assert.deepEqual(await agent.names(),every)
  await until(()=>agent.served()===digest(every))
  assert.equal(agent.served(),digest(every))
  await agent.end()
})

test("a run's capability comes from the descriptor first, then the file, and the file is removed",async()=>{
  const both=start({env:{LUMA_RUN_FD:'3',LUMA_RUN_FILE:'/run/capability'},descriptors:{3:'from-fd\n'},files:{'/run/capability':'from-file'}})
  assert.equal(await both.code,0)
  assert.deepEqual(both.seen.greeted,['from-fd'])
  assert.deepEqual(both.seen.read,[3])

  const file=start({env:{LUMA_RUN_FILE:'/run/capability'},files:{'/run/capability':'from-file'}})
  assert.equal(await file.code,0)
  assert.deepEqual(file.seen.greeted,['from-file'])
  assert.deepEqual(file.seen.removed,['/run/capability'])

  const neither=start()
  assert.equal(await neither.code,0)
  assert.equal(neither.seen.connected,0)
})

test('with a descriptor no file is written, and a file goes when it was read or the run ends',async()=>{
  const fd=start({env:{LUMA_RUN_FD:'3'},descriptors:{3:'from-fd'}})
  await fd.code
  assert.deepEqual(fd.seen.removed,[])
  const file=start({env:{LUMA_RUN_FILE:'/run/capability'},files:{'/run/capability':'from-file'},luma:'closed'})
  assert.equal(await file.code,0)
  assert.equal('/run/capability' in file.held,false)
})

test('arguments other than --as <label> and --run end it with code 2',async()=>{
  for(const argv of [[],['--as'],['--run','x'],['--as','claude','--run'],['--as','Not A Label']]){
    const one=start({argv})
    assert.equal(await one.code,2,argv.join(' '))
    assert.equal(one.seen.connected,0)
  }
})

const hubFolder=fileURLToPath(new URL('../hub/',import.meta.url))
// Every module that the launcher loads, by name: its own files and the Node modules.
function graph(entry,found=new Map()){
  if(found.has(entry)) return found
  const names=[...readFileSync(join(hubFolder,entry),'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*'([^']+)'/g)].map(match=>match[1])
  found.set(entry,names)
  for(const name of names) if(name.startsWith('./')) graph(name.slice(2),found)
  return found
}

test('its imports never reach Beam',()=>{
  const found=graph('luma-mcp.js')
  for(const file of found.keys()) assert.doesNotMatch(file,/^(beam|server\.js|core\.js)/)
  assert.ok(found.has('connector-channel.js'))
})

test('it holds no key, writes nothing and starts nothing',()=>{
  const found=graph('luma-mcp.js')
  const node=[...new Set([...found.values()].flat().filter(name=>!name.startsWith('./')))].sort()
  assert.deepEqual(node,['node:crypto','node:fs','node:url'])
  const source=readFileSync(join(hubFolder,'luma-mcp.js'),'utf8')
  assert.deepEqual(source.match(/import \{([^}]*)\} from 'node:fs'/)[1].split(',').sort(),['readFileSync','realpathSync','unlinkSync'])
})

// The real file as an agent's app starts it. The child is stopped by its own handle.
function real(args,{env={},capability=null,send=[]}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[join(hubFolder,'luma-mcp.js'),...args],
      {env,stdio:['pipe','pipe','pipe',...(capability===null?[]:['pipe'])]})
    const timer=setTimeout(()=>{ child.kill('SIGKILL'); reject(new Error('the launcher did not end')) },10000)
    let out='', errors=''
    const replies=()=>out.split('\n').slice(0,-1).map(line=>JSON.parse(line))
    child.stderr.on('data',chunk=>errors+=chunk)
    child.stdout.on('data',chunk=>{ out+=chunk; if(replies().length===send.length) child.stdin.end() })
    child.on('close',code=>{ clearTimeout(timer); resolve({code,errors,replies:replies()}) })
    if(capability!==null) child.stdio[3].end(capability)
    for(const [n,[method,params]] of send.entries()) child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params:{...params,_meta:{
      'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}}})+'\n')
    if(!send.length) child.stdin.end()
  })
}

test('the real file starts with a real descriptor, with a timeout',async()=>{
  const ended={code:0,errors:'',replies:[]}
  assert.deepEqual(await real(['--run'],{env:{LUMA_RUN_FD:'3'},capability:'synthetic-capability'}),ended)
  const folder=mkdtempSync(join(tmpdir(),'luma-mcp-'))
  const file=join(folder,'capability')
  try{
    writeFileSync(file,'synthetic-capability',{mode:0o600})
    assert.deepEqual(await real(['--run'],{env:{LUMA_RUN_FILE:file}}),ended)
    assert.equal(existsSync(file),false)
    const spoke=await real(['--as','claude'],{send:[['tools/list',{}],['tools/call',{name:'luma_status',arguments:{}}]]})
    assert.equal(spoke.code,0)
    const byId=new Map(spoke.replies.map(reply=>[reply.id,reply.result]))
    assert.equal(byId.get(0).tools.length,every.length)
    assert.equal(byId.get(1).structuredContent.problem,'luma_not_running')
    assert.equal((await real(['--other'])).code,2)
  }finally{
    if(existsSync(file)) unlinkSync(file)
    rmdirSync(folder)
  }
})
