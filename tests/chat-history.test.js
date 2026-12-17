import assert from 'node:assert/strict'
import test from 'node:test'
import {mergeChats,readChats,linkedChatFeed,localConversation,projectPortalChats,screenTaskTurn,recordScreenTask,followUps} from '../web/chat-history.js'
const message=(turnId,text='Hello')=>({turnId,text,phase:'running'})
const chat=(id,msg)=>({id,title:msg.text||'Background task',items:[msg],target:'mac'})
const done=(msg,reply='Completed')=>({...msg,received:true,phase:'complete',reply})

test('a follow-up waits for the right final receipt, with independent drafts and no replay',()=>{
  const queue=followUps()
  const entry={chatId:'work',turnId:'one',scope:'owner',text:'Now summarize',target:'mac',provider:'Selected'}
  const completed={...entry,phase:'complete',received:true}
  assert.ok(queue.add(entry))
  assert.ok(!queue.add({...entry,text:'Another message'}))
  assert.ok(queue.add({...entry,chatId:'elsewhere'}))
  for(const phase of ['queued','running','waiting']) assert.equal(queue.check({...completed,phase}),undefined)
  assert.equal(queue.check({...completed,received:false}),undefined)
  assert.equal(queue.check(completed).text,entry.text)
  assert.equal(queue.check(completed),undefined)
  assert.equal(queue.get('elsewhere').text,entry.text)
  queue.remove('elsewhere')
  assert.equal(queue.get('elsewhere'),undefined)
  for(const change of [{turnId:'two'},{provider:'Changed'},{target:'desk'},{phase:'stopped'},{phase:'failed'},{phase:'review'}]){
    assert.ok(queue.add(entry))
    assert.equal(queue.check({...completed,...change}),undefined)
    assert.equal(queue.get(entry.chatId).review,true)
    assert.equal(queue.check(completed),undefined)
    queue.clear()
  }
  assert.ok(queue.add(entry))
  queue.review(entry.chatId)
  assert.equal(queue.check(completed),undefined)
  assert.equal(queue.check({...completed,scope:'different account'}),undefined)
  assert.equal(queue.get(entry.chatId),undefined)
})

test('a manual wait can release one queued message only for the verified conversation and device',()=>{
  const queue=followUps()
  const entry={chatId:'work',turnId:'one',scope:'owner',text:'Check again',target:'mac',provider:'Selected'}
  const wait={...entry,phase:'running',manualHandoffId:'first'}
  assert.ok(queue.add(entry))
  for(const change of [{phase:'waiting'},{phase:'queued'},{phase:'complete',received:true},
    {manualHandoffId:null},{manualHandoffId:''},{manualHandoffId:1},{manualHandoffId:undefined}]){
    assert.equal(queue.check({...wait,...change}),undefined)
    assert.equal(queue.get(entry.chatId).review,false)
  }
  const pending=queue.get(entry.chatId)
  assert.equal(queue.check(wait),pending)
  assert.equal(queue.check(wait),undefined)
  for(const change of [{manualHandoffId:'second'},{manualHandoffId:undefined,phase:'complete',received:true},
    {turnId:'two'},{target:'other'},{provider:'Changed'}]){
    assert.ok(queue.add({...entry,manualHandoffId:'first'}))
    assert.equal(queue.check({...wait,...change}),undefined)
    assert.equal(queue.get(entry.chatId).review,true)
    assert.equal(queue.check(wait),undefined)
    queue.clear()
  }
  assert.ok(queue.add(entry))
  assert.equal(queue.check({...wait,scope:'other account'}),undefined)
  assert.equal(queue.get(entry.chatId),undefined)
})

test('an opted-in remote task creates one local turn and updates it without recording screen contents',()=>{
  const history=[],input={chatId:crypto.randomUUID(),taskId:crypto.randomUUID(),text:'Show this week',target:'desk',
    stage:'running',application:'Calendar',steps:0,detail:'Private screen text',image:'private pixels'}
  const {chat,item}=recordScreenTask(history,screenTaskTurn(input))
  assert.equal(chat.id,input.chatId)
  assert.equal(chat.target,'desk')
  assert.equal(chat.title,input.text)
  assert.equal(item.received,true)
  assert.equal(item.reply,'Calendar · In progress · 0 steps')
  assert.equal(item.phase,undefined)
  const follow=message(crypto.randomUUID(),'What happens next?')
  chat.items.push(follow)
  const update=screenTaskTurn({...input,stage:'complete',steps:1})
  assert.equal(recordScreenTask(history,update,true).item,item)
  assert.equal(item.reply,'Calendar · Complete · 1 step')
  assert.equal(screenTaskTurn({...input,stage:'complete',steps:1,result:'Tab selected'}).reply,'Calendar · Complete · 1 step · Tab selected')
  assert.equal(screenTaskTurn({...input,stage:'complete',steps:1,result:'private label'}).reply,item.reply)
  assert.equal(chat.items.at(-1),follow)
  assert.equal(chat.items.length,2)
  assert.equal(history.length,1)
  assert.doesNotMatch(JSON.stringify(history),/private|pixels|image/i)
  assert.throws(()=>recordScreenTask(history,{...update,text:'Different prompt'}))
  assert.throws(()=>recordScreenTask(history,{...update,turnId:crypto.randomUUID()}))
  assert.throws(()=>recordScreenTask(history,{...update,turnId:follow.turnId}))
  assert.throws(()=>recordScreenTask([],{...update},true))
  assert.throws(()=>screenTaskTurn({...input,stage:'private pixels'}))
  assert.equal(screenTaskTurn({...input,application:'alex@example.com'}).reply,'Screen task · In progress · 0 steps')
})

test('a concurrent refresh recovers the real prompt instead of an in-memory placeholder',()=>{
  const local=[chat('a',message('1',''))]
  const row=local[0],item=row.items[0]
  const updated=mergeChats([],local,[chat('a',message('1','Find the next train'))])
  assert.equal(updated[0],row)
  assert.equal(updated[0].items[0],item)
  assert.equal(item.text,'Find the next train')
  assert.equal(row.title,item.text)
})

test('a desktop task can append to an exact local receipt without replacing a newer turn',()=>{
  const id=crypto.randomUUID(),previousTurnId=crypto.randomUUID()
  const input={chatId:id,previousTurnId,taskId:crypto.randomUUID(),target:'desk',text:'Open week view',stage:'running'}
  const append=(history,fields)=>recordScreenTask(history,screenTaskTurn({...input,...fields}))
  const prior=done(message(previousTurnId)),history=[chat(id,prior)]
  assert.throws(()=>append([]))
  for(const changed of [{linked:true},{phase:'waiting'},{received:false},{text:''},{turnId:crypto.randomUUID()}]){
    assert.throws(()=>append([chat(id,{...prior,...changed})]))
  }
  for(const previousTurnId of [null,input.taskId,'unknown',crypto.randomUUID()]) assert.throws(()=>append(history,{previousTurnId}))
  const {item}=append(history)
  assert.equal(history.length,1)
  assert.equal(history[0].title,'Hello')
  assert.equal(history[0].target,'mac')
  assert.deepEqual(history[0].items,[prior,item])
  const follow=message(crypto.randomUUID(),'Next')
  history[0].items.push(follow)
  assert.equal(append(history,{stage:'complete',steps:2}).item,item)
  assert.equal(item.reply,'Screen task · Complete · 2 steps')
  assert.equal(history[0].items.at(-1),follow)
  assert.throws(()=>append(history,{taskId:crypto.randomUUID()}))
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
  assert.equal(feed.current(state),false)
  gate.resolve()
  await Promise.all(jobs)
  for(let i=0;i<1000;i++) await refresh()
  assert.equal(calls.length,2)
  assert.deepEqual(updates,[rows])
  assert.equal(feed.current(state),true)
  assert.equal(feed.current(owner('b')),false)
  assert.equal(feed.current({...state,self:'another'}),false)
  const failure=await feed.sync(owner('b'),async()=>{throw Error('offline')},()=>assert.fail())
  assert.equal(failure,false)
  assert.equal(feed.current(owner('b')),false)
})
test('a linked follow-up keeps its chosen machine and excludes old status text from chat',async()=>{
  const turn={...projected(),state:'running',requestedTarget:crypto.randomUUID(),reply:'Running on the other device.'}
  let chats=[]
  await linkedChatFeed().sync(owner(),async({revision})=>({revision,rows:[turn]}),
    rows=>{chats=projectPortalChats(chats,rows,()=>{})})
  assert.equal(chats[0].items[0].reply,'')
  assert.equal(chats[0].target,turn.requestedTarget)
  const selected=crypto.randomUUID()
  chats[0].target=selected
  const [finished]=projectPortalChats(chats,[{...turn,state:'complete',reply:'Ready'}],()=>{})
  assert.equal(finished.target,selected)
  const [next]=projectPortalChats(chats,[{...turn,turnId:crypto.randomUUID()}],()=>{})
  assert.equal(next.target,turn.requestedTarget)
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

test('linked desktop activity remains in memory and only a terminal turn has a receipt',()=>{
  const requestedTarget=crypto.randomUUID(),turn={...projected(),requestedTarget}
  const local=done(message(crypto.randomUUID(),'Local'))
  const list=[{id:turn.chatId,title:'Local',items:[local]}]
  for(const state of ['running','queued','waiting','complete']){
    const agent={execution:{model:'test'},steps:[{title:'Read text',state:'done'}],usage:{calls:2}}
    const [chat]=projectPortalChats(list,[{...turn,state,before:local.turnId,agent}],()=>{})
    const item=chat.items.at(-1)
    assert.equal(item.received,state==='complete')
    assert.equal(item.requestedTarget,requestedTarget)
    assert.equal(item.linked,true)
    assert.deepEqual(item.agent,agent)
    assert.deepEqual(localConversation(chat).items,[local])
  }
})
