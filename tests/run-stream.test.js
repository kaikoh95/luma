import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {runStream} from '../web/run-stream.js'

const row=(chatId='one',serial=1,state='running')=>({chatId,turnId:chatId+'-turn',state,agent:{live:true,serial}})
const reply=(session,seqs,ended=false)=>({session,cursor:session.agent.serial,ended,
  events:seqs.map(seq=>({seq,kind:'progress',state:session.state,text:'Step '+seq}))})
async function until(check){
  for(let i=0;i<120;i++){
    if(check()) return
    await sleep(5)
  }
  assert.fail('Expected the stream to make progress')
}
function harness(t){
  globalThis.window=new EventTarget()
  globalThis.document=new EventTarget()
  const reads=[],updates=[],final=[]
  const live=runStream({interval:5,read(data,signal){
    const pending=Promise.withResolvers()
    reads.push({...pending,signal,data})
    return pending.promise
  },update:data=>updates.push(data),finish:data=>final.push(data)})
  t.after(()=>{live.stop();delete globalThis.window;delete globalThis.document})
  return {reads,updates,final,...live}
}

test('one foreground watch, ordered replay, eight visible labels, one terminal update and no action on heartbeat',async t=>{
  const {follow,reads,updates,final}=harness(t)
  for(let i=0;i<20;i++) follow(row())
  await until(()=>reads.length===1)
  assert.deepEqual(reads[0].data,{op:'watch',chatId:'one',turnId:'one-turn',after:0})
  reads[0].resolve(reply(row(),[1]))
  await until(()=>reads.length===2)
  assert.equal(reads[1].data.after,1)
  reads[1].resolve(reply(row(),[]))
  await until(()=>reads.length===3)
  assert.equal(updates.length,1)
  reads[2].resolve(reply(row('one',10),[1,2,3,4,5,6,7,8,9,10]))
  await until(()=>reads.length===4)
  assert.deepEqual(updates[1].events.map(e=>e.seq),[3,4,5,6,7,8,9,10])
  reads[3].resolve(reply(row('one',11,'complete'),[11],true))
  await until(()=>final.length===1)
  follow(row('one',10))
  await sleep(15)
  assert.equal(reads.length,4)
  assert.equal(final.length,1)
  assert.equal(updates.length,3)
  assert.ok(reads.every(({data})=>data.op==='watch'))
})

test('changing chat, stale snapshots, late data after hiding and stop cannot publish into another turn',async t=>{
  const {follow,reads,updates,stop}=harness(t)
  follow(row())
  await until(()=>reads.length===1)
  follow(row('two'))
  assert(reads[0].signal.aborted)
  reads[0].resolve(reply(row(),[1]))
  await until(()=>reads.length===2)
  follow(row('two',4))
  reads[1].resolve(reply(row('two',3),[1,2,3]))
  await until(()=>reads.length===3)
  assert.equal(updates.length,0)
  reads[2].resolve(reply(row('two',5),[2,3,4,5]))
  await until(()=>reads.length===4)
  document.hidden=true
  document.dispatchEvent(new Event('visibilitychange'))
  assert(reads[3].signal.aborted)
  reads[3].resolve(reply(row('two',6),[6]))
  document.hidden=false
  document.dispatchEvent(new Event('visibilitychange'))
  await until(()=>reads.length===5)
  assert.equal(reads[4].data.after,5)
  stop()
  reads[4].resolve(reply(row('two',8),[6,7,8]))
  await sleep(10)
  assert.equal(updates.length,1)
  assert.equal(updates[0].session.chatId,'two')
})

test('older coordinators, missing grants and malformed updates do not produce speculative chat text',async t=>{
  const {follow,reads,updates,final}=harness(t)
  follow({...row(),agent:{}})
  follow(null)
  follow(row('one',1,'failed'))
  await sleep(10)
  assert.equal(reads.length,0)
  follow(row())
  await until(()=>reads.length===1)
  reads[0].reject(Object.assign(new Error('Grant removed'),{status:403}))
  await sleep(20)
  assert.equal(reads.length,1)
  for(const [i,response] of [reply(row('wrong'),[1]),reply(row('chat2'),[8]),
    reply(row('chat3'),[1,1]),reply(row('chat4'),[1],true)].entries()){
    follow(row('chat'+(i+1)))
    await until(()=>reads.length===i+2)
    reads.at(-1).resolve(response)
    await sleep(5)
  }
  assert.deepEqual(updates,[])
  assert.deepEqual(final,[])
})
