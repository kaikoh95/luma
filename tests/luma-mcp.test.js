import test from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as registry from '../hub/action-registry.js'
import {serve,connect,pair} from '../hub/connector-channel.js'
import {doubles,sameShape} from './simulator/doubles.js'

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
})
