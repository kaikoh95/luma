import assert from 'node:assert/strict'
import test from 'node:test'
import {mergeChats,readChats,linkedChatFeed,localConversation,projectPortalChats} from '../web/chat-history.js'
const message=(turnId,text='Hello')=>({turnId,text,phase:'running'})
const chat=(id,msg)=>({id,title:msg.text||'Background task',items:[msg],target:'mac'})
const done=(msg,reply='Completed')=>({...msg,received:true,phase:'complete',reply})

test('a concurrent refresh recovers the real prompt instead of an in-memory placeholder',()=>{
  const local=[chat('a',message('1',''))]
  const row=local[0],item=row.items[0]
  const updated=mergeChats([],local,[chat('a',message('1','Find the next train'))])
  assert.equal(updated[0],row)
  assert.equal(updated[0].items[0],item)
  assert.equal(item.text,'Find the next train')
  assert.equal(row.title,item.text)
})

test('pending callbacks keep their live object and a stale tab cannot erase another window’s result',()=>{
  const base=[chat('a',message('1'))]
  const local=structuredClone(base),remote=structuredClone(base)
  const item=message('2')
  local[0].items.push(item)
  remote[0].items[0]=done(remote[0].items[0])
  const updated=mergeChats(base,local,[chat('b',message('3')),...remote])
  assert.deepEqual(updated.map(c=>c.id),['b','a'])
  assert.equal(updated[1].items[0].reply,'Completed')
  assert.equal(updated[1].items[1],item)
  assert.equal(updated[1].items.length,2)
})

test('a concurrent clear removes finished chats and severs stale pending callbacks',()=>{
  const base=[chat('a',message('1')),chat('b',message('2'))]
  const local=structuredClone(base)
  const item=local[0].items[0]
  const updated=mergeChats(base,local,[chat('a',message('1',''))])
  Object.assign(item,done(item))
  assert.deepEqual(updated,[chat('a',message('1',''))])
  assert.deepEqual(mergeChats(base,local,[]),[])
})

test('keeps legacy messages and merges independent turns and metadata without duplication',()=>{
  const base=readChats(JSON.stringify([chat('a',{text:'Previous',reply:'First'}),null]))
  const tab=structuredClone(base),remote=structuredClone(base)
  tab[0].agentMode=true
  tab[0].items.push(message('2'))
  remote[0].target='phone'
  remote[0].items.push(message('3'))
  const [c]=mergeChats(base,tab,remote)
  assert.equal(c.agentMode,true)
  assert.equal(c.target,'phone')
  assert.deepEqual(c.items.map(i=>i.turnId),[undefined,'3','2'])
})

const owner=(version='a')=>({self:'mac',pool:{coordinatorId:'mac',id:'test'},account:{id:'owner',role:'owner'},linkedChatRevision:version.repeat(43)})
const projected=()=>({chatId:crypto.randomUUID(),turnId:crypto.randomUUID(),text:'Question',reply:'Answer',
  state:'complete',luma:true,target:'mac',updatedAt:'2026-12-16T10:12:00Z'})
test('the shared view fetches a revision once and publishes only complete pages',async()=>{
  const feed=linkedChatFeed(),state=owner(),rows=[projected(),projected()],updates=[]
  const gate=Promise.withResolvers(),calls=[]
  const load=async({op,offset,revision})=>{
    calls.push([op,offset])
    if(offset) await gate.promise
    return {revision,rows:[rows[offset]],next:offset===0?1:undefined}
  }
  const refresh=()=>feed.sync(state,load,page=>updates.push(page))
  const jobs=[refresh(),refresh()]
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls,[['history',0],['history',1]])
  assert.deepEqual(updates,[])
  gate.resolve()
  await Promise.all(jobs)
  for(let i=0;i<1000;i++) await refresh()
  assert.equal(calls.length,2)
  assert.deepEqual(updates,[rows])
})
test('a removed pairing invalidates an in-flight read, including after a reconnect',async()=>{
  const feed=linkedChatFeed(),updates=[],gate=Promise.withResolvers(),row=projected()
  const read=(state,load)=>feed.sync(state,load,rows=>updates.push(rows))
  const initial=async({revision})=>({revision,rows:[row]})
  await read(owner(),initial)
  const old=read(owner('b'),()=>gate.promise)
  await read({...owner(),account:{id:'member',role:'member'}},()=>assert.fail('wrong account'))
  assert.deepEqual(updates,[[row],[]])
  await read(owner('c'),initial)
  gate.resolve({revision:owner('b').linkedChatRevision,rows:[projected()]})
  assert.equal(await old,false)
  assert.deepEqual(updates,[[row],[],[row]])
})
test('local writes keep local titles and object identity even with portal turns interleaved',()=>{
  const portal=projected(),id=portal.chatId
  const first=done(message(crypto.randomUUID(),'Desktop follow-up')),last=message(crypto.randomUUID(),'Working')
  const middle={...projected(),chatId:id,before:first.turnId,after:last.turnId}
  const view=projectPortalChats([{id,title:'Local',items:[first,last]}],[middle,{...portal,after:first.turnId}],()=>{})
  assert.deepEqual(view[0].items.map(m=>m.turnId),[portal.turnId,first.turnId,middle.turnId,last.turnId])
  const saved=localConversation(view[0])
  assert.equal(saved.title,first.text)
  assert.deepEqual(saved.items,[first,last])
  assert.equal(projectPortalChats(view,[],()=>{})[0].items[1],last)
})
