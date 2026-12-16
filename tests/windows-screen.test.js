import assert from 'node:assert/strict'
import {EventEmitter,getEventListeners} from 'node:events'
import {PassThrough} from 'node:stream'
import test from 'node:test'
import {windowsScreen} from '../hub/windows-screen.js'

// All paths, windows, inputs, pixels, process handles and replies are fixtures.
// No discovery of the local installation and no child process is created.
const folder='C:/Fixture/Luma'.replaceAll('/','\\')
const runtime=folder+'\\coordinator\\node.exe',module=folder+'\\coordinator\\hub\\windows-screen.js'
const exe=folder+'\\Luma.exe',args=['--assist']
const platform={platform:'win32',runtime,module,stat:file=>({
  isFile:()=>[runtime,exe].includes(file),isDirectory:()=>!file.endsWith('.exe'),isSymbolicLink:()=>false
})}
const unavailable={status:409}
const scope='b'.repeat(64),signature='d'.repeat(64)
const invitation=(agent=false)=>({name:'Test laptop',account:'Fixture',agent,automation:agent,until:Date.now()+300000})
const preview={ok:true,image:'data:image/jpeg;base64,/9j/4AAQ',width:960,height:720}

function fixture(t){
  const children=[]
  let stops=0
  const adapter=windowsScreen({...platform,env:{SystemRoot:'Windows',TEMP:'Fixture',NODE_OPTIONS:'omit',LUMA_MAC_TOKEN:'omit'},
    spawn(file,argv,settings){
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
        calls:[],file,argv,settings,killed:0,kill(){this.killed++},reply(value){this.stdout.write(JSON.stringify(value)+'\n')}})
      child.stdin.on('data',chunk=>child.calls.push(JSON.parse(chunk.toString())))
      children.push(child)
      return child
    }})
  adapter.onStop=()=>stops++
  const cancel=new AbortController(),{signal}=cancel
  async function start(agent=false){
    const wait=adapter.begin(invitation(agent),signal)
    const child=children.at(-1)
    child.reply({ok:true})
    await wait
    return child
  }
  t.after(()=>adapter.end())
  return {adapter,children,start,cancel,signal,get stops(){return stops},call:data=>adapter(data,args,signal)}
}

test('only a sibling bundled Windows executable with the matching runtime is considered',()=>{
  for(const change of [{platform:'linux'},{platform:'darwin'},{runtime:'node.exe'},
    {runtime:'C:\\Other\\node.exe'},{module:'\\\\server\\folder\\windows-screen.js'},
    {module:module.replace('coordinator','somewhere')},{stat(){throw new Error('absent')}},
    {stat:()=>({isSymbolicLink:()=>true})},{stat:()=>({isSymbolicLink:()=>false,isDirectory:()=>true,isFile:()=>false})}])
    assert.equal(windowsScreen({...platform,...change}),null)
})

test('one prompt, no frame before consent, no ambient launch options and no unsolicited Agent controls',async t=>{
  const f=fixture(t),invite=invitation()
  assert.equal(f.adapter.namedButtons,false)
  assert.equal(f.adapter.automation,true)
  await assert.rejects(f.call({op:'frame'}),unavailable)
  assert.equal(f.children.length,0)
  const wait=f.adapter.begin({...invite,ignored:'not forwarded'},f.signal)
  const [child]=f.children
  assert.equal(child.file,exe)
  assert.deepEqual(child.argv,args)
  assert.deepEqual(child.settings,{cwd:folder,shell:false,windowsHide:false,stdio:['pipe','pipe','ignore'],
    env:{SystemRoot:'Windows',TEMP:'Fixture'}})
  await assert.rejects(f.call({op:'frame'}),unavailable)
  await assert.rejects(f.adapter.begin(invite,f.signal),unavailable)
  assert.deepEqual(child.calls,[{op:'begin',...invite}])
  child.stdout.write('{"ok":tr')
  child.stdout.write('ue}\r\n')
  assert.deepEqual(await wait,{ok:true})
  await assert.rejects(f.adapter({op:'frame'},args,new AbortController().signal),unavailable)
  await assert.rejects(f.adapter({op:'frame'},['--other'],f.signal),unavailable)
  for(const data of [{op:'inspect'},{op:'activate',scope,signature},{op:'key',key:'command'},
    {op:'locate',label:'x'},{op:'click',x:1.1,y:0},{op:'scroll',dy:0,x:0,y:0},
    {op:'scroll',dy:1201,x:0,y:0},{op:'type',text:'a\nb'},{op:'type',text:'a'.repeat(501)}])
    await assert.rejects(f.call(data),unavailable)
  assert.equal(child.calls.length,1)
  const frame=f.call({op:'frame'})
  await assert.rejects(f.call({op:'key',key:'tab'}),unavailable)
  child.reply({...preview,ignored:true})
  assert.deepEqual(await frame,preview)
  for(const data of [{op:'key',key:'tab'},{op:'type',text:'Hello 🌱'},{op:'click',x:0,y:1},
    {op:'scroll',x:.5,y:.5,dy:-1200}]){
    const response=f.call({...data,unused:'ignored'})
    assert.deepEqual(child.calls.at(-1),data)
    child.reply({ok:true})
    assert.deepEqual(await response,{ok:true})
  }
  f.adapter.end()
  f.adapter.end()
  assert.equal(child.killed,1)
  assert.equal(getEventListeners(f.signal,'abort').length,0)
  await assert.rejects(f.call({op:'frame'}),unavailable)
  assert.equal(f.stops,0)
})

test('Agent inspection returns only a short typed description, activation carries exact opaque identifiers',async t=>{
  const f=fixture(t),child=await f.start(true)
  const control={role:'checkbox',label:'Word wrap',signature,checked:false}
  const task=new AbortController(),signal=AbortSignal.any([f.signal,task.signal])
  const inspect=f.adapter({op:'inspect'},args,signal)
  child.reply({ok:true,scope,application:'Notepad',controls:[{...control,value:'omit'}],extra:'omit'})
  assert.deepEqual(await inspect,{ok:true,scope,application:'Notepad',controls:[control]})
  await assert.rejects(f.call({op:'activate',scope,signature:'malformed'}),unavailable)
  const request={op:'activate',scope,signature}
  const action=f.call({...request,selector:'ignored'})
  assert.deepEqual(child.calls.at(-1),request)
  child.reply({ok:true})
  assert.deepEqual(await action,{ok:true})
  const invalid=f.call({op:'inspect'})
  child.reply({ok:true,scope,application:'Notepad',controls:[control,control]})
  await assert.rejects(invalid,unavailable)
  assert.equal(f.stops,1)
})

test('reviewed steps alone cannot inspect controls, and cancelling a task interrupts an active inspection',async t=>{
  const f=fixture(t)
  const begin=f.adapter.begin({...invitation(true),automation:false},f.signal)
  f.children[0].reply({ok:true})
  await begin
  await assert.rejects(f.call({op:'inspect'}),unavailable)
  f.adapter.end()
  const child=await f.start(true)
  const task=new AbortController()
  const read=f.adapter({op:'inspect'},args,AbortSignal.any([f.signal,task.signal]))
  task.abort()
  await assert.rejects(read,unavailable)
  assert.equal(f.stops,1)
  assert.equal(child.killed,1)
})

test('denial, helper loss, invalid frames and stale callbacks end only the correct session',async t=>{
  const f=fixture(t)
  await assert.rejects(f.adapter.begin({...invitation(),until:Date.now()-1},f.signal),unavailable)
  assert.equal(f.children.length,0)
  const wait=f.adapter.begin(invitation(),f.signal)
  const denied=f.children[0]
  denied.emit('exit',0)
  await assert.rejects(wait,unavailable)
  for(const bad of [{...preview,width:1281},{...preview,image:preview.image.padEnd(530001,'a')},
    {ok:false,error:'untrusted details'},'malformed','oversized','extra']){
    const child=await f.start()
    denied.stdout.end()
    const frame=f.call({op:'frame'})
    if(bad==='malformed') child.stdout.write('[\n')
    else if(bad==='oversized') child.stdout.write('x'.repeat(652000))
    else if(bad==='extra') child.stdout.write('{"ok":true}\n{"ok":true}\n')
    else child.reply(bad)
    await assert.rejects(frame,error=>error.status===409 && !error.message.includes('untrusted'))
    assert.equal(child.killed,1)
    child.emit('exit',0)
  }
  const child=await f.start()
  const key=f.call({op:'key',key:'left'})
  child.emit('exit',0)
  await assert.rejects(key,unavailable)
  assert.equal(child.calls.length,2)
  assert.equal(f.stops,f.children.length)
  assert.equal(getEventListeners(f.signal,'abort').length,0)
})

test('user cancellation, local consent timeout, idle, stalled command and invitation expiry all close the helper',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const f=fixture(t)
  const wait=f.adapter.begin(invitation(),f.signal)
  t.mock.timers.tick(45000)
  await assert.rejects(wait,unavailable)
  const idle=await f.start()
  t.mock.timers.tick(12000)
  assert.equal(idle.killed,1)
  await f.start()
  const pending=f.call({op:'frame'})
  t.mock.timers.tick(5000)
  await assert.rejects(pending,unavailable)
  const last=f.adapter.begin({...invitation(),until:Date.now()+500},f.signal)
  t.mock.timers.tick(500)
  await assert.rejects(last,unavailable)
  assert.equal(f.stops,4)
  const child=await f.start()
  const input=f.call({op:'click',x:.5,y:.5})
  f.cancel.abort()
  await assert.rejects(input,unavailable)
  assert.equal(child.killed,1)
  assert.equal(f.stops,4)
  assert.equal(getEventListeners(f.signal,'abort').length,0)
})

test('Windows renews while the selected desktop responds, then stops on contact loss',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const f=fixture(t),child=await f.start()
  for(let i=0;i<70;i++){
    t.mock.timers.tick(5000)
    const frame=f.call({op:'frame'})
    child.reply(preview)
    await frame
  }
  assert.equal(child.killed,0)
  t.mock.timers.tick(12000)
  assert.equal(child.killed,1)
})

test('native Windows interruptions are typed, including EOF before exit, without retrying or moving the pointer',async t=>{
  const f=fixture(t),stops=[]
  f.adapter.onStop=reason=>stops.push(reason)
  for(const [code,reason] of [[81,'locked'],[82,'display'],[83,'capture'],[0,undefined],[91,undefined]]){
    const child=await f.start()
    const pending=f.call({op:'frame'})
    child.stdout.end()
    await new Promise(resolve=>setImmediate(resolve))
    child.emit('exit',code)
    await assert.rejects(pending,error=>error.status===409 && error.screenReason===reason)
    assert.equal(stops.at(-1),reason)
    assert.deepEqual(child.calls.map(c=>c.op),['begin','frame'])
    await assert.rejects(f.call({op:'frame'}),unavailable)
  }
  assert.equal(stops.length,5)
})
