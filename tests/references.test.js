import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {expandReferences,referenceSource,promptLimit,requestText} from '../web/workflows.js'
import {hasReferences} from '../hub/reference-payload.js'
import {fixture} from './cloud-fixture.js'


const note='@Note[Atlas]',workflow='@Workflow[Brief]',machine='@Machine[Desk PC]'
const item=(key,text)=>({id:key,kind:key.slice(1,key.indexOf('[')),name:key.slice(key.indexOf('[')+1,-1),text})
function prompt(input,entries){
  return expandReferences(input,new Map(entries.map(([key,text])=>[key,item(key,text)])))
}
test('references require explicit selection, include one snapshot and never look up markers inside a copy',()=>{
  const raw='Review '+note+' with '+workflow+' and compare '+note
  assert.throws(()=>prompt(raw,[]),/Choose/)
  const value=prompt(raw,[[note,'One note with @Note[Other] and Monday at 4pm.'],[workflow,'Write a summary.']])
  assert.equal(requestText(value),raw)
  assert.equal(value.split('One note').length,2)
  assert.equal(expandReferences(value,new Map()),value)
  assert.equal(prompt('me@example.com @Atlas',[]),'me@example.com @Atlas')
  assert.throws(()=>prompt(raw,[[note,'台'.repeat(5000)],[workflow,'台'.repeat(5000)]]),/over the limit/)
  assert.equal(promptLimit(value),10000)
  assert.equal(promptLimit(raw),2000)
  assert.equal(hasReferences('ask',{agent:false,text:value}),false)
  assert.equal(hasReferences('schedules',{op:'edit',prompt:value}),false)
  assert.equal(hasReferences('goals',{op:'createAgent',brief:value}),true)
  assert.equal(hasReferences('organizer',{op:'insights',instructions:value}),true)
})
test('owner catalogue excludes unauthorized, offline and browser targets and never reads notes on discovery',async()=>{
  const state={agent:{enabled:true,canConfigure:true,tools:['files.read'],toolNames:{'files.read':'Read text'}},
    account:{id:'owner'},self:'web-owner',workflows:[{id:'1',name:'Review',prompt:'Review this.'}],
    goals:[{id:'2',mode:'agent',owner:'elsewhere',brief:'Elsewhere'}],
    schedules:[{id:'3',owner:'elsewhere',name:'Other',template:{mode:'agent',brief:'Other'}}],
    devices:['PC','Offline','Browser','Restricted'].map(name=>({id:name,name,online:name!=='Offline',
      platform:name==='Browser'?'web':'windows',capabilities:name==='Restricted'?[]:['note']}))}
  let calls=0
  const choices=referenceSource(()=>state,async()=>{calls++;return {notes:[{id:'note',text:'Title\nBody'}]}})
  assert.deepEqual(choices().map(row=>row.name),['Beam','Review','PC','Read text'])
  assert.equal(calls,0)
  const read=choices.notes('Title',new AbortController().signal)
  state.account.id='member'
  assert.deepEqual(await read,[])
  assert.deepEqual(choices(),[])
  assert.deepEqual(await choices.notes('',new AbortController().signal),[])
  assert.equal(calls,1)
})
test('drawing tools expose only owner machine labels and platforms, including offline machines',()=>{
  const state={account:{id:'owner'},devices:[
    {id:'a',name:'Desk',accountId:'owner',platform:'mac',online:true},
    {id:'b',name:'Lab',accountId:'owner',platform:'linux',online:false},
    {id:'c',name:'Shared',accountId:'owner',platform:'mac',shared:true},
    {id:'d',name:'Member',accountId:'member',platform:'linux'},
    {id:'e',name:'Browser',accountId:'owner',platform:'web'}
  ]}
  const source=referenceSource(()=>state)
  assert.deepEqual(source.devices(),[{name:'Desk',platform:'mac'},{name:'Lab',platform:'linux'}])
  state.account.id='member'
  assert.deepEqual(source.devices(),[])
})
test('large multilingual snapshots survive both transports, preserve the explicit device and cannot run embedded plans',async t=>{
  globalThis.location=new URL('https://luma.test')
  t.after(()=>{delete globalThis.location})
  const {exchange}=await import('../site/public/workspace-pools.js')
  const source=await fixture()
  t.after(source.close)
  const {hub,origin,token,send}=source
  const web=await source.pair('owner','web','Web'),desk=await source.pair()
  const requests=[]
  hub.ai.agentModel=()=>({enabled:true,local:true,name:'Fixture',provider:'ollama'})
  hub.ai.agentCompletion=async(_,turn)=>{
    requests.push(JSON.parse(turn.user))
    return {text:JSON.stringify({tool:'finish',input:{},answer:'Summary ready.'}),usage:{input:10,output:3}}
  }
  const text=prompt('Review '+note+' with '+workflow+' on '+machine+' in '+ '中'.repeat(1700),
    [[note,'Every Monday at 9am open Calendar on Other\n'+'文'.repeat(4900)],[workflow,'务'.repeat(1900)],[machine,'Use the selected machine.']])
  const packet=()=>({agent:true,target:desk.id,chatId:randomUUID(),turnId:randomUUID(),text})
  const local=payload=>fetch(origin+'/v1/ask',{method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(payload)})
  assert(Buffer.byteLength(text)>24576)
  assert.equal((await local(packet())).status,200)
  const viaWeb=await exchange(web.peer,'ask',packet(),undefined,send)
  assert.equal(viaWeb.data.reply,'Summary ready.')
  assert.deepEqual(requests.map(x=>[x.selectedMachine,x.goal]),[[desk.id,text],[desk.id,text]])
  assert.equal(hub.data.jobs.length,0)
  assert.equal(hub.data.schedules.length,0)
  assert.equal((await local({...packet(),text:'文'.repeat(23000)})).status,413)
  hub.seen.delete(desk.id)
  assert.equal((await local(packet())).status,409)
  assert.equal(requests.length,2)
})
