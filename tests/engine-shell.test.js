// Contract 5.2, createShell and loadingShell, over a document of a few methods: this repository has no DOM library.
import {test} from 'node:test'
import assert from 'node:assert/strict'

const shellModule=()=>import('../web/engine-shell.js')
const loadingModule=()=>import('../web/loading-shell.js')

class Node{
  constructor(tag){this.tag=tag;this.childNodes=[];this.parent=null;this.style={};this.attributes={};this.listeners={};this.own=''}
  append(...nodes){for(const node of nodes){node.remove();node.parent=this;this.childNodes.push(node)}}
  remove(){if(this.parent) this.parent.childNodes.splice(this.parent.childNodes.indexOf(this),1);this.parent=null}
  replaceChildren(...nodes){for(const node of [...this.childNodes]) node.remove();this.append(...nodes)}
  setAttribute(name,value){this.attributes[name]=value}
  getAttribute(name){return this.attributes[name]??null}
  addEventListener(type,f){this.listeners[type]=f}
  get textContent(){return this.own+this.childNodes.map(n=>n.textContent).join('')}
  set textContent(value){this.replaceChildren();this.own=value}
  all(){return [this,...this.childNodes.flatMap(n=>n.all())]}
}
const document={createElement:tag=>new Node(tag)}
const element=()=>new Node('div')
const withRole=(host,role)=>host.all().filter(n=>n.attributes.role===role)

// A clock that moves only when the test says so.
function manualClock(){
  let now=0, sleepers=[]
  return {
    now:()=>now,
    sleep:ms=>new Promise(resolve=>sleepers.push({at:now+ms,resolve})),
    async advance(ms){
      now+=ms
      const due=sleepers.filter(s=>s.at<=now)
      sleepers=sleepers.filter(s=>s.at>now)
      for(const s of due) s.resolve()
      await new Promise(setImmediate)
    }
  }
}

const v1={engine:{contract:1,classes:{notes:'v1',chat:'today'}}}
async function world({state=v1}={}){
  const {createShell}=await shellModule()
  const it={state,scope:'owner',mounts:[],sends:[]}
  it.made=createShell({surface:'app',send:async(entry)=>{it.sends.push(entry);return new Promise(()=>{})},
    today:async()=>{},state:()=>it.state,go(){},toast(){},modal(){},scope:()=>it.scope,online:()=>true,
    clock:manualClock(),document,uuid:()=>'k'})
  // A product that draws one node, takes it out at park and puts it back at update.
  it.product=name=>({mount(host,shell,seed){
    const node=element()
    node.textContent=name
    host.append(node)
    const log={name,shell,seed,host,node,updates:[],parks:0,disposes:0,stoodAtPark:[]}
    log.mount={
      update(...args){log.updates.push(args);if(!node.parent) host.append(node)},
      park(){log.parks++;log.stoodAtPark.push(Boolean(host.parent));node.remove()},
      dispose(){log.disposes++;node.remove()}
    }
    it.mounts.push(log)
    return log.mount
  }})
  it.load=name=>async()=>it.product(name)
  return it
}
const text=host=>host.textContent

test('mount, park, mount again, change of product, change of scope and a load that ends too late: no MOUNT of the old scope lives, and dispose is called once for each',async()=>{
  const it=await world()
  const {made}=it
  const host=element(), other=element()
  const first=await made.mount('a',host,it.load('a'),{n:1})
  assert.equal(text(host),'a')
  assert.deepEqual(it.mounts[0].seed,{n:1})
  assert.equal(it.mounts[0].shell,made.shell)

  assert.equal(await made.mount('a',host,it.load('a')),first)
  assert.equal(it.mounts.length,1)
  assert.equal(it.mounts[0].updates.length,1)

  const second=await made.mount('b',host,it.load('b'))
  assert.equal(it.mounts[0].parks,1)
  assert.equal(text(host),'b')
  made.update(it.state)
  assert.equal(it.mounts[0].updates.length,1)
  assert.equal(it.mounts[1].updates.length,1)

  assert.equal(await made.mount('a',host,it.load('a')),first)
  assert.equal(text(host),'a')
  assert.equal(it.mounts[1].parks,1)

  // An element that was drawn anew takes the nodes over.
  assert.equal(await made.mount('a',other,it.load('a')),first)
  assert.equal(text(other),'a')
  assert.equal(text(host),'')

  const late=Promise.withResolvers()
  const dropped=made.mount('c',host,()=>late.promise)
  await made.mount('b',host,it.load('b'))
  late.resolve(it.product('c'))
  assert.equal(await dropped,null)
  assert.equal(it.mounts.length,2)
  assert.equal(text(host),'b')

  const stale=Promise.withResolvers()
  const before=made.mount('d',element(),()=>stale.promise)
  const client=made.shell.engine
  it.scope='somebody else'
  made.update(it.state)
  stale.resolve(it.product('d'))
  assert.equal(await before,null)
  assert.equal(it.mounts.length,2)
  assert.deepEqual(it.mounts.map(m=>m.disposes),[1,1])
  assert.equal(text(host)+text(other),'')
  assert.notEqual(made.shell.engine,client)
  await assert.rejects(client.call('describe',{}),{code:'closed'})

  const again=await made.mount('a',host,it.load('a'))
  assert.notEqual(again,first)
  assert.notEqual(second,again)
  made.dispose()
  made.dispose()
  assert.deepEqual(it.mounts.map(m=>m.disposes),[1,1,1])
  assert.equal(await made.mount('a',host,it.load('a')),null)
})

test("on() is false for no field, another contract number and a class at today, and load is then never called",async()=>{
  for(const [state,name] of [[{},'notes'],[{engine:{contract:2,classes:{notes:'v1'}}},'notes'],[v1,'chat'],[v1,'media']]){
    const it=await world({state})
    assert.equal(it.made.on(name),false)
  }
  const it=await world()
  assert.equal(it.made.on('notes'),true)
  it.state={}
  assert.equal(it.made.on('notes'),false)
  assert.equal(it.made.shell.engine,null)
})

test('the blocks of a shell draw by kind, take a kind once and draw nothing for an unknown one',async()=>{
  const it=await world()
  const {blocks}=it.made.shell
  const host=element(), dispose=()=>{}
  blocks.add('table',()=>dispose)
  assert.throws(()=>blocks.add('table',()=>{}),{message:'block_taken'})
  assert.equal(blocks.draw(host,{kind:'table'},it.made.shell),dispose)
  assert.equal(blocks.draw(host,{kind:'none'},it.made.shell),null)
  assert.equal(host.childNodes.length,0)
})

test('a load that fails shows one error with Try again and no second load by itself',async t=>{
  const logged=t.mock.method(console,'error',()=>{})
  const it=await world()
  const host=element()
  let loads=0
  const load=async()=>{ if(++loads===1) throw new Error('offline'); return it.product('a') }
  assert.equal(await it.made.mount('a',host,load),null)
  assert.equal(await it.made.mount('a',host,load),null)
  assert.equal(loads,1)
  assert.equal(logged.mock.callCount(),1)
  const button=host.all().find(n=>n.tag==='button')
  assert.equal(button.textContent,'Try again')
  button.listeners.click()
  await new Promise(setImmediate)
  assert.equal(text(host),'a')
})

test('a product that asks for its own loading shell keeps the one of the module, never a second',async()=>{
  const it=await world()
  const {loadingShell}=await loadingModule()
  const host=element(), module=Promise.withResolvers()
  const clock=manualClock()
  let data, skeleton
  const mounting=it.made.mount('a',host,()=>module.promise)
  skeleton=withRole(host,'status')[0]
  module.resolve({mount(inner){
    data=loadingShell(inner,{label:'Loading',rows:3,clock,document})
    return {update(){},park(){},dispose(){}}
  }})
  await mounting
  assert.deepEqual(withRole(host,'status'),[skeleton])
  data.ready(element())
  assert.deepEqual(withRole(host,'status'),[])
})

test('loadingShell ends once in one of its four ways, and nothing shows before 120 ms',async()=>{
  const {loadingShell}=await loadingModule()
  const ways={
    ready:s=>{const node=element();node.textContent='content';s.ready(node)},
    empty:s=>s.empty('Nothing yet'),
    fail:s=>s.fail('No luck',()=>{}),
    cancel:s=>s.cancel()
  }
  const after={ready:'content',empty:'Nothing yet',fail:'No luckTry again',cancel:''}
  for(const [way,end] of Object.entries(ways)){
    const host=element(), clock=manualClock()
    const shell=loadingShell(host,{label:'Loading notes',rows:4,clock,document})
    const [status]=withRole(host,'status')
    assert.equal(status.attributes['aria-label'],'Loading notes')
    assert.equal(status.style.visibility,'hidden')
    assert.equal(status.childNodes.length,4)
    await clock.advance(119)
    assert.equal(status.style.visibility,'hidden')
    await clock.advance(1)
    assert.equal(status.style.visibility,'')
    end(shell)
    assert.equal(text(host),after[way])
    for(const other of Object.values(ways)) other(shell)
    assert.equal(text(host),after[way],way+' ended it')
  }
  // Content stands: a refresh draws no skeleton, keeps the content and keeps it on a failure.
  const host=element(), content=element()
  content.textContent='old'
  host.append(content)
  const refresh=loadingShell(host,{label:'Loading',rows:2,clock:manualClock(),document})
  assert.deepEqual(withRole(host,'status'),[])
  refresh.fail('No luck',()=>{})
  assert.equal(text(host),'old')
})

test('park(name) parks a shown MOUNT, does nothing for a name that is parked or unknown, and drops a load that is still out',async()=>{
  const it=await world()
  const host=element()
  const a=await it.made.mount('a',host,it.load('a'))
  it.made.park('nothing')
  it.made.park('a')
  it.made.park('a')
  assert.equal(it.mounts[0].parks,1)
  assert.deepEqual(it.mounts[0].stoodAtPark,[true])
  assert.equal(host.childNodes.length,0)
  it.made.update(it.state)
  assert.equal(it.mounts[0].updates.length,0)

  // Parking a name that is parked leaves the other name of its host alone.
  await it.made.mount('b',host,it.load('b'))
  it.made.park('a')
  await it.made.mount('c',host,it.load('c'))
  assert.equal(it.mounts[1].parks,1)

  const late=Promise.withResolvers()
  const dropped=it.made.mount('d',host,()=>late.promise)
  it.made.park('d')
  assert.equal(host.childNodes.length,0)
  late.resolve(it.product('d'))
  assert.equal(await dropped,null)
  assert.equal(it.mounts.length,3)
  assert.equal(await it.made.mount('a',host,it.load('a')),a)
  assert.equal(text(host),'a')
})

test('mount of a name that is there already hands its seed to update, and update of the shell hands none',async()=>{
  const it=await world()
  const host=element()
  await it.made.mount('a',host,it.load('a'),{chat:1})
  await it.made.mount('a',host,it.load('a'),{chat:2})
  it.made.park('a')
  await it.made.mount('a',element(),it.load('a'),{chat:3})
  it.made.update(it.state)
  assert.deepEqual(it.mounts[0].updates,[[it.state,{chat:2}],[it.state,{chat:3}],[it.state]])
})

test('a seed that comes while the load is still out is the one the product mounts with',async()=>{
  const it=await world()
  const host=element(), module=Promise.withResolvers()
  const first=it.made.mount('a',host,()=>module.promise,{chat:1})
  const second=it.made.mount('a',host,()=>module.promise,{chat:2})
  module.resolve(it.product('a'))
  assert.equal(await first,await second)
  assert.deepEqual(it.mounts.map(m=>m.seed),[{chat:2}])
})

test('a product that called loadingShell and then throws in its mount shows the error with Try again, and Try again loads it anew',async t=>{
  t.mock.method(console,'error',()=>{})
  const {loadingShell}=await loadingModule()
  // Its own loading state over the module's skeleton, and over content that it drew first.
  for(const drawsFirst of [false,true]){
    const it=await world()
    const host=element()
    let loads=0, data
    const load=async()=>{
      if(++loads>1) return it.product('a')
      return {mount(inner){
        if(drawsFirst){ inner.replaceChildren(element()) }
        data=loadingShell(inner,{label:'Loading',rows:3,clock:manualClock(),document})
        throw new Error('broken')
      }}
    }
    assert.equal(await it.made.mount('a',host,load),null)
    assert.equal(text(host),'This page did not load.Try again')
    assert.deepEqual(withRole(host,'status'),[])
    // What the product still had to say comes too late.
    data.ready(element())
    data.cancel()
    assert.equal(text(host),'This page did not load.Try again')
    host.all().find(n=>n.tag==='button').listeners.click()
    await new Promise(setImmediate)
    assert.equal(loads,2)
    assert.equal(text(host),'a')
  }
})

test('loadingShell on a host that shows only its own error or empty line draws the skeleton again',async()=>{
  const {loadingShell}=await loadingModule()
  for(const end of [s=>s.fail('No luck',()=>{}),s=>s.empty('Nothing yet')]){
    const host=element(), options={label:'Loading',rows:2,clock:manualClock(),document}
    end(loadingShell(host,options))
    const again=loadingShell(host,options)
    assert.equal(text(host),'')
    assert.equal(withRole(host,'status').length,1)
    again.cancel()
    assert.equal(host.childNodes.length,0)
  }
})
