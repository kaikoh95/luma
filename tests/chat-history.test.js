import assert from 'node:assert/strict'
import test from 'node:test'
import {mergeChats,readChats} from '../web/chat-history.js'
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
