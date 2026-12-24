// Contract 5.14, part 1: the outbox over a store of this process, with synthetic text only.
import assert from 'node:assert/strict'
import test from 'node:test'
import {createOutbox} from '../web/chat-outbox.js'

// The adapter that the outbox writes through, kept in memory. full makes every write fail, as a full disk does.
function memory(){
  const scopes=new Map()
  const records=scope=>scopes.get(scope)??scopes.set(scope,new Map()).get(scope)
  const store={
    full:false,
    scopes,
    async read(scope){return [...records(scope)]},
    async update(scope,name,change){
      const held=records(scope).get(name),next=change(held)
      if(next===undefined) records(scope).delete(name)
      else if(next!==held){
        if(store.full) throw new DOMException('no room','QuotaExceededError')
        records(scope).set(name,next)
      }
      return next
    },
    async clear(scope){records(scope).clear()},
    async keepOnly(scope){
      for(const [name,held] of scopes) if(name!==scope) held.clear()
    }
  }
  return store
}

let made=0
const uuid=()=>'00000000-0000-4000-8000-'+String(++made).padStart(12,'0')
const clock={now:()=>1000}
const outbox=(store,scope='scope-a')=>createOutbox({scope,store,clock,uuid})
const item=(key,more={})=>({key,chat:'chat-1',text:'synthetic text '+key,references:[{kind:'note',id:'n1'}],
  machine:null,answer_only:false,local_only:false,
  draft:{files:[{name:'a.txt',mime:'text/plain',bytes:new Uint8Array([1,2,3])}]},...more})

test('accepted, refused, withdrawn and drop each once. A withdrawn item is not given out for sending after a reload',async()=>{
  const store=memory(),first=outbox(store),heard=[]
  const off=first.on(event=>heard.push(event))
  for(const key of ['a','b','c','d']) await first.put(item(key))
  await first.accepted('a',{operation:'op-1',turn:'turn-1'})
  await first.refused('b','busy')
  await first.withdrawn('c')
  await first.drop('d')
  off()
  assert.deepEqual(heard.filter(event=>event.type!=='put').map(({type,key})=>type+' '+key),
    ['accepted a','refused b','withdrawn c','dropped d'])
  assert.deepEqual(heard.find(event=>event.type==='accepted'),
    {type:'accepted',key:'a',chat:'chat-1',operation:'op-1',turn:'turn-1'})

  const reloaded=outbox(store)
  assert.deepEqual((await reloaded.all(null)).map(({key,state,code})=>[key,state,code]),
    [['b','refused','busy'],['c','withdrawn',null]])
  const sent=[]
  for(const {key} of await reloaded.all(null)) await reloaded.claim(key,async found=>sent.push(found.key))
  assert.deepEqual(sent,[])

  // A late answer does not bring a withdrawn item back, and neither does a second put of its key.
  await reloaded.refused('c','busy')
  await reloaded.put(item('c'))
  assert.equal((await reloaded.all(null)).find(found=>found.key==='c').state,'withdrawn')
})

test('no IndexedDB, a full disk and a private window: the item lives in the tab and its state says so',async()=>{
  const refusing={}
  for(const name of ['read','update','clear','keepOnly'])
    refusing[name]=async()=>{throw new DOMException('not here','InvalidStateError')}
  const full=memory()
  full.full=true
  // No store given and no indexedDB in this process: the case without IndexedDB.
  for(const store of [undefined,refusing,full]){
    const tab=outbox(store)
    const put=await tab.put(item('k'))
    assert.equal(put.kept,'tab')
    const [found]=await tab.all('chat-1')
    assert.deepEqual([found.kept,found.state,found.text],['tab','sending','synthetic text k'])
    assert.equal(await tab.claim('k',async held=>held.key),'k')
    await tab.withdrawn('k')
    assert.equal((await tab.all(null))[0].state,'withdrawn')
    await tab.draft('chat-1',{text:'unsent'})
    assert.equal((await tab.draft('chat-1')).text,'unsent')
    await tab.drop('k')
    assert.deepEqual(await tab.all(null),[])
  }
})

test('a disk that fills after the put never leaves a copy that a reload would send again',async()=>{
  const store=memory(),tab=outbox(store)
  await tab.put(item('k'))
  store.full=true
  await tab.withdrawn('k')
  const [found]=await tab.all(null)
  assert.deepEqual([found.state,found.kept],['withdrawn','tab'])
  assert.deepEqual(await outbox(store).all(null),[])
})

test('a draft stays on the device, by chat, until it is removed',async()=>{
  const store=memory(),first=outbox(store)
  const draft={text:'unsent words',references:[],files:[{id:'f',name:'b.bin',mime:'x/y',bytes:new Uint8Array([9])}],
    machine:'m1',answer_only:true,local_only:false}
  await first.draft('chat-1',draft)
  const reloaded=outbox(store)
  assert.deepEqual(await reloaded.draft('chat-1'),draft)
  assert.equal(await reloaded.draft('chat-2'),null)
  assert.deepEqual(await reloaded.all(null),[])
  await reloaded.draft('chat-1',undefined)
  assert.equal(await outbox(store).draft('chat-1'),null)
})

test('the items come in the order they were put, one chat or all, and each file keeps the id made at put',async()=>{
  const store=memory(),first=outbox(store)
  const one=await first.put(item('z',{chat:'chat-2'}))
  await first.put(item('y'))
  assert.match(one.draft.files[0].id,/^file_[\w-]{32}$/)
  const given=await first.put(item('x',{chat:'chat-3',draft:{files:[{id:'file_given',name:'a',mime:'x/y',bytes:new Uint8Array()}]}}))
  assert.equal(given.draft.files[0].id,'file_given')
  assert.deepEqual((await first.all(null)).map(found=>found.key),['z','y','x'])
  assert.deepEqual((await first.all('chat-2')).map(found=>found.draft.files[0].id),[one.draft.files[0].id])
})

test('another scope finds nothing of the one before, and clear leaves no record',async()=>{
  const store=memory(),first=outbox(store)
  await first.put(item('a'))
  await first.draft('chat-1',{text:'unsent'})
  const other=outbox(store,'scope-b')
  assert.deepEqual(await other.all(null),[])
  assert.equal(store.scopes.get('scope-a').size,0)
  await other.put(item('b'))
  await other.clear()
  assert.equal(store.scopes.get('scope-b').size,0)
})

test('clear rejects where a store that took records fails to clear and cannot be read, and resolves without a database',async()=>{
  const store=memory(),tab=outbox(store)
  await tab.put(item('k'))
  const fault=new DOMException('gone for now','UnknownError')
  store.clear=store.read=async()=>{throw fault}
  await assert.rejects(tab.clear(),error=>error===fault)
  await outbox(undefined).clear()
})
