import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as flush} from 'node:timers/promises'
import {Hub} from '../hub/core.js'
import {Metrics} from '../hub/metrics.js'
import {handleOrganizer} from '../hub/organizer.js'
import {recoverNotePreviews} from '../hub/note-previews.js'

function setup(t,text='The Alps\r\nAsk about the lake.'){
  const dir=mkdtempSync(join(tmpdir(),'luma-preview-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir),metrics=new Metrics(hub),calls=[]
  const owner=randomUUID()
  hub.data.cloud={expires:Date.now()+60000}
  hub.data.devices.push({id:owner,name:'Portal',platform:'web',cloudPin:true,accountId:'owner',
    capabilities:[],expiresAt:new Date(Date.now()+60000).toISOString()})
  hub.ai={info:()=>({name:'House writer',enabled:true,local:true,provider:'apple'})}
  let generate=()=>({reply:'Preview text',usage:{input:13,output:9}})
  metrics.install((query,args,job,self)=>{
    calls.push({query,args,job,self})
    return generate()
  })
  const send=(data,self='mac')=>handleOrganizer(hub,self,data,metrics)
  const {saved:note}=send({op:'create',kind:'notes',checkpoint:true,draft:true,draftId:randomUUID(),text})
  const {id,version}=note,requestId=randomUUID()
  const {writing}=send({op:'draft',id})
  const start={op:'previewStart',id,version,requestId,provider:writing.provider,revision:writing.revision,
    consent:true,mode:'brief',text:text.replace(/\r\n?/g,'\n')}
  const history={op:'previewHistory',id},read={op:'previewRead',id,requestId}
  const remove={...read,op:'previewDelete'}
  return {dir,hub,metrics,owner,calls,send,note,start,history,read,remove,setWriter:fn=>{generate=fn}}
}
test('one owner request survives navigation, persists only its result and keeps the original note revision',async t=>{
  const {hub,dir,metrics,owner,calls,send,note,start,history,read,remove,setWriter}=setup(t)
  const gate=Promise.withResolvers()
  setWriter(()=>gate.promise)
  const selection={kind:'text',start:9,end:12}
  const question='Explain @Note[Lake]'
  const data={...start,mode:'custom',text:'Ask',selection,
    instructions:question+'\n\nLuma references\n@Note[Lake] →\nPrivate reference payload'}
  const result=send(data,owner)
  assert.equal(result.preview.state,'running')
  assert.equal(result.preview.request,question)
  assert.equal(result.preview.name,'House writer')
  assert.equal(result.preview.machine,hub.device('mac',owner).name)
  assert.equal(calls.length,0)
  assert.deepEqual(send(data),result)
  assert.throws(()=>send({...data,requestId:randomUUID()}),{status:409})
  assert.throws(()=>send({...data,instructions:'Changed instructions'}),{status:409})
  assert.throws(()=>send(remove),{status:409})
  await flush()
  assert.equal(calls.length,1)
  assert.equal(calls[0].self,owner)
  assert.match(calls[0].query.text,/Private reference payload/)
  assert.doesNotMatch(calls[0].query.text,/The Alps/)
  assert.deepEqual(send(history),{previews:[result.preview]})
  gate.resolve({reply:'The result',usage:{input:22,output:9},execution:{model:'native-1',effort:'high'}})
  await flush()
  const {preview}=send(read)
  assert.equal(preview.state,'complete')
  assert.equal(preview.text,'The result')
  assert.equal(preview.model,'native-1')
  assert.equal(preview.effort,'high')
  assert.deepEqual(preview.selection,selection)
  const list=send(history).previews
  assert.equal(list.length,1)
  assert.equal(list[0].text,undefined)
  assert.equal(list[0].digest,undefined)
  assert.deepEqual(send(data,owner).preview,list[0])
  assert.deepEqual(send({op:'draft',id:note.id}).note,note)
  assert.doesNotMatch(JSON.stringify(send({op:'list'})),/The result|Explain @Note/)
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/Private reference payload/)
  assert.equal(metrics.view('mac').total.calls,1)
  assert.equal(metrics.view('mac').sessions[0].category,'Notes')
  const reopened=new Hub(dir)
  assert.deepEqual(handleOrganizer(reopened,'mac',read),{preview})
  assert.deepEqual(handleOrganizer(reopened,'mac',remove),{ok:true})
  assert.throws(()=>handleOrganizer(reopened,'mac',read),{status:404})
  assert.throws(()=>handleOrganizer(reopened,'mac',data),{status:409})
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/The result|Explain @Note/)
})
test('checked scopes and synchronous provider consent prevent stale or mismatched submissions',async t=>{
  const {hub,calls,send,start,history}=setup(t)
  for(const [fields,status] of [
    [{consent:false},400],[{revision:randomUUID()},409],[{version:'stale'},409],[{requestId:'invalid'},400],
    [{permission:'default'},400],[{model:'made-up'},400],[{text:'Ask'},409],
    [{selection:{kind:'text',start:9,end:13},text:'Ask'},409],
    [{selection:{kind:'diagram',start:1}},400],[{selection:{kind:'transcript',start:1,end:2}},400],
    [{selection:{kind:'media',name:'extra'}},400],[{selection:{kind:'unknown'}},400]
  ]) assert.throws(()=>send({...start,...fields}),{status})
  const save=hub.save
  hub.save=()=>{throw Error('No disk space')}
  assert.throws(()=>send(start),/disk space/)
  hub.save=save
  assert.deepEqual(send(history),{previews:[]})
  send(start)
  hub.think=()=>assert.fail('provider revision changed')
  await flush()
  assert.equal(calls.length,0)
  assert.equal(send(history).previews[0].state,'failed')
})
test('history stays scoped to its note, hides stale replacement ranges and disappears on note deletion',async t=>{
  const {hub,owner,send,note,start,read,remove,history,setWriter}=setup(t)
  const second=send({op:'create',kind:'notes',text:'Unrelated note'}).notes[0]
  const gate=Promise.withResolvers()
  setWriter(()=>gate.promise)
  send({...start,selection:{kind:'diagram',start:0,end:8},text:'The Alps'},owner)
  await flush()
  const {saved}=send({op:'edit',kind:'notes',id:note.id,version:note.version,checkpoint:true,draft:true,text:'Revised note'})
  gate.resolve({reply:'Older preview'})
  await flush()
  assert.deepEqual(send(read).preview.selection,{kind:'diagram'})
  assert.equal(send(read).preview.text,'Older preview')
  assert.equal(send(read).preview.version,note.version)
  assert.deepEqual(send({...history,id:second.id}),{previews:[]})
  for(const op of [read,remove]) assert.throws(()=>send({...op,id:second.id}),{status:404})
  hub.data.cloud.localWork={noteIds:[note.id]}
  for(const op of [history,read,remove,start]) assert.throws(()=>send(op,owner),{status:404})
  send({op:'remove',kind:'notes',id:note.id,version:saved.version})
  assert.throws(()=>send(read),{status:404})
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/Older preview/)
})
test('only linked owners can see previews and loss of access before dispatch or on completion prevents delivery',async t=>{
  const {hub,calls,owner,send,note,start,read,remove,history,setWriter}=setup(t)
  const member=hub.manage({op:'create',name:'Member'}).account.id
  const peer=randomUUID(),other=randomUUID()
  hub.data.devices.push({...hub.clipOwner(owner),id:peer,accountId:member},{...hub.clipOwner(owner),id:other,platform:'linux'})
  for(const op of [start,history,read,remove]){
    for(const viewer of [peer,other]) assert.throws(()=>send(op,viewer),{status:403})
    assert.throws(()=>send({...op,accountId:'owner'},owner),{status:403})
  }
  send(start,owner)
  hub.data.cloud.localWork={noteIds:[note.id]}
  await flush()
  assert.equal(calls.length,0)
  delete hub.data.cloud.localWork
  const gate=Promise.withResolvers()
  setWriter(()=>gate.promise)
  send({...start,requestId:randomUUID()},owner)
  await flush()
  assert.equal(calls.length,1)
  hub.unpair(owner,false)
  gate.resolve({reply:'Private revoked output'})
  await flush()
  assert.deepEqual(send(history).previews.map(p=>p.state),['failed','failed'])
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/Private revoked output/)
})
test('empty drafts can retain transcript and media previews without persisting source or model errors',async t=>{
  const {hub,send,start,read,history,setWriter}=setup(t,'')
  setWriter(()=>{throw Error('Private provider error')})
  send({...start,text:'Transcript content',selection:{kind:'transcript'}})
  await flush()
  assert.equal(send(read).preview.state,'failed')
  setWriter(()=>({reply:'Media analysis'}))
  for(let n=0;n<11;n++){
    send({...start,text:'Detached media details',selection:{kind:'media'},mode:'custom',
      instructions:'x'.repeat(230),requestId:randomUUID()})
    await flush()
  }
  const {previews}=send(history)
  assert.equal(previews.length,10)
  assert.equal(previews[0].request.length,200)
  assert.ok(previews.every(p=>p.state==='complete'))
  assert.throws(()=>send(read),{status:404})
  assert.throws(()=>send(start),{status:409})
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/Private provider error|Transcript content|Detached media details/)
})
test('restart marks interrupted work once, never queues it again, and ignores late completions',async t=>{
  const {hub,dir,calls,send,start,read}=setup(t)
  send(start)
  const restored=new Hub(dir)
  assert.equal(handleOrganizer(restored,'mac',read).preview.state,'interrupted')
  assert.equal(handleOrganizer(restored,'mac',start).preview.state,'interrupted')
  assert.equal(recoverNotePreviews(restored.data),false)
  assert.equal(recoverNotePreviews(hub.data),true)
  await flush()
  assert.equal(calls.length,0)
  assert.equal(send(read).preview.state,'interrupted')
  assert.equal(new Hub(dir).data.notePreviews[0].state,'interrupted')
})
