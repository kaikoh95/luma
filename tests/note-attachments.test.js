import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {existsSync,mkdtempSync,rmSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Goals} from '../hub/goals.js'
import {handleOrganizer} from '../hub/organizer.js'
import {moveNoteAnchor} from '../web/note-lines.js'
import {fixture} from './cloud-fixture.js'

globalThis.location={origin:'https://fixture.invalid'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location
const chunkSize=384*1024,maxFile=32*1024*1024,maxFiles=10
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const save=(text,note)=>({kind:'notes',text,checkpoint:true,...(note?
  {op:'edit',id:note.id,version:note.version}:{op:'create',draftId:randomUUID()})})
const file=(note,action,fileId=randomUUID(),options={})=>({op:'attachment',id:note.id,version:note.version,action,fileId,...options})
const upload=(note,bytes,options={})=>file(note,'write',randomUUID(),{
  name:'draft.txt',mime:'text/plain',offset:0,bytes:bytes.toString('base64url'),size:bytes.length,...options})

async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const owner=await f.pair('owner','web')
  const local=async(data,status=200)=>{
    const response=await fetch(f.origin+'/v1/organizer',{method:'POST',body:JSON.stringify(data),
      headers:{Authorization:'Bearer '+f.token,'Content-Type':'application/json'}})
    assert.equal(response.status,status)
    return response.json()
  }
  const remote=async(data,user=owner)=>(await exchange(user.peer,'organizer',data,undefined,f.send)).data
  const {saved:note}=await local(save('A saved note'))
  return {...f,owner,local,remote,note,root:f.hub.noteFiles.root}
}

test('local and encrypted owner portal attach, edit, reopen and remove media across chunk boundaries',async t=>{
  const {local,remote,note,root,dir,hub,wire}=await setup(t)
  const bytes=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),randomBytes(chunkSize+37)])
  for(const from of [local,remote]){
    const draft=await from({op:'draft',id:note.id})
    assert.deepEqual(draft.attachmentsV1,{chunkSize,maxFile,maxFiles,anchors:true,recordings:true,...(hub.noteFiles.transcribe?{speech:true}:{})})
  }
  const start=upload(note,bytes.subarray(0,chunkSize),{name:'Private:圖.png',size:bytes.length})
  const {fileId,offset}=await remote(start)
  assert.ok(wire.at(-1).box.length>65536 && wire.at(-1).box.length<=760000)
  assert.equal(offset,chunkSize)
  assert.equal(fileId,start.fileId)
  assert.deepEqual((await local({op:'draft',id:note.id})).note,note)
  const finish=file(note,'write',fileId,{offset,bytes:bytes.subarray(offset).toString('base64url')})
  const {saved}=await remote(finish)
  assert.deepEqual(saved.attachments,[{id:fileId,name:'Private_圖.png',size:bytes.length,kind:'image',mime:'image/png',fingerprint:hash(bytes)}])
  assert.notEqual(note.version,saved.version)
  assert.equal(saved.text,note.text)
  assert.deepEqual((await local({op:'list'})).notes,[saved])
  assert.equal(hub.data.clips.length,0)
  assert.ok(!readFileSync(hub.file,'utf8').includes(start.bytes.slice(0,300)))
  assert.ok(!JSON.stringify(wire).includes('Private_圖.png'))
  if(process.platform!=='win32') assert.equal(statSync(join(root,fileId)).mode&0o777,0o600)
  await assert.rejects(remote(file(note,'remove',fileId)),{status:409})
  const updated=(await local(save('New title',saved))).saved
  assert.deepEqual(updated.attachments,saved.attachments)
  const reopened=new Hub(dir)
  assert.deepEqual(handleOrganizer(reopened,'mac',{op:'draft',id:note.id}).note,updated)
  const first=await remote(file(updated,'read',fileId,{offset:0}))
  const last=await local(file(updated,'read',fileId,{offset}))
  assert.deepEqual(Buffer.concat([first,last].map(part=>Buffer.from(part.bytes,'base64url'))),bytes)
  const removed=await remote(file(updated,'remove',fileId))
  assert.equal(removed.saved.attachments,undefined)
  assert.deepEqual(readdirSync(root),[])
  await local(file(updated,'read',fileId,{offset:0}),404)
})

test('published files survive a private draft removal until republish or deletion',async t=>{
  const {local,remote,note,hub,dir,root}=await setup(t)
  const bytes=Buffer.from('Attachment')
  const first=upload({},bytes.subarray(0,2),{size:bytes.length,draft:true,draftId:randomUUID()})
  const {fileId,offset}=await remote(first)
  const {saved:draft}=await remote({op:'attachment',action:'write',draftId:first.draftId,fileId,offset,bytes:bytes.subarray(offset).toString('base64url')})
  assert.equal(draft.draft,true)
  assert.equal(draft.hasPublished,false)
  const publish=({id,version})=>({op:'publish',kind:'notes',id,version})
  const {saved:published}=await local(publish(draft))
  const {saved:removed}=await remote(file(published,'remove',fileId,{draft:true}))
  assert.equal(removed.draft,true)
  assert.equal(removed.attachments,undefined)
  const read=file(removed,'read',fileId,{offset:0})
  await assert.rejects(remote(read),{status:404})
  assert.equal((await remote({...read,published:true})).bytes,bytes.toString('base64url'))
  const prior={op:'published',kind:'notes',id:draft.id}
  assert.deepEqual((await remote(prior)).note,published)
  const restored=new Hub(dir)
  assert.equal(handleOrganizer(restored,'mac',prior).note.version,published.version)
  assert.ok(existsSync(join(root,fileId)))
  assert(!JSON.stringify(hub.state('mac').notes).includes(fileId))
  const {saved:revised}=await remote(publish(removed))
  assert.equal(revised.attachments,undefined)
  assert.ok(!existsSync(join(root,fileId)))
  const {saved:other}=await local(upload(note,bytes))
  const {saved:changed}=await local({...save('Draft',other),draft:true})
  assert.ok(!JSON.stringify(hub.state('mac').notes).includes(note.text))
  const {saved:clean}=await local(file(changed,'remove',other.attachments[0].id,{draft:true}))
  await remote({op:'remove',kind:'notes',id:clean.id,version:clean.version})
  assert.deepEqual(readdirSync(root),[])
})

test('file anchors follow the original line across inserts, replacements and deletions',()=>{
  assert.equal(moveNoteAnchor(undefined,'hi','hi!'),undefined)
  assert.equal(moveNoteAnchor(0,'Title','Intro\nTitle'),6)
  assert.equal(moveNoteAnchor(0,'Title','Title page\nTitle'),11)
  assert.equal(moveNoteAnchor(5,'Title','Title\r\nNext'),5)
  assert.equal(moveNoteAnchor(5,'Title','Title here\nNext'),10)
  assert.equal(moveNoteAnchor(5,'Title\nEnd','Title\nLine\nEnd'),5)
  assert.equal(moveNoteAnchor(6,'Title\nEnd','Title\nLine\nEnd'),11)
  assert.equal(moveNoteAnchor(8,'Title\nEnd','End'),2)
  assert.equal(moveNoteAnchor(4,'Title\nEnd','Hi\nEnd'),2)
  assert.equal(moveNoteAnchor(5,'Title',''),0)
})

test('anchored uploads use the first chunk and follow local and portal edits through restart',async t=>{
  const {local,remote,note,dir}=await setup(t)
  const text='A 🐢\nCaption\nEnd',anchor=text.indexOf('Caption')
  const ready=(await local(save(text,note))).saved
  const start=upload(ready,Buffer.from('abc'),{size:6,anchor})
  const {fileId,offset}=await remote(start)
  const finish=file(ready,'write',fileId,{offset,bytes:Buffer.from('def').toString('base64url')})
  await assert.rejects(remote({...finish,anchor:0}),{status:409})
  const {saved}=await remote(finish)
  assert.equal(saved.text,text)
  assert.equal(saved.attachments[0].anchor,anchor)
  assert.deepEqual((await local({op:'list'})).notes,[saved])
  const legacy=(await local(upload(saved,Buffer.from('other')))).saved
  const edited=(await local(save('Intro\n'+text,legacy))).saved
  assert.equal(edited.attachments[0].anchor,edited.text.indexOf('Caption'))
  assert.ok(!Object.hasOwn(edited.attachments[1],'anchor'))
  assert.deepEqual((await remote({op:'draft',id:saved.id})).note,edited)
  const revised=(await remote(save('Caption\nEnd',edited))).saved
  assert.equal(revised.attachments[0].anchor,0)
  assert.equal(revised.attachments[0].fingerprint,hash('abcdef'))
  assert.deepEqual(handleOrganizer(new Hub(dir),'mac',{op:'draft',id:saved.id}).note,revised)
})

test('only integer offsets within the saved note are accepted before storing file bytes',async t=>{
  const {local,remote,note,root}=await setup(t)
  const bytes=Buffer.from('file')
  for(const anchor of [-1,null,'0',false,1.25,note.text.length+1]) await local(upload(note,bytes,{anchor}),400)
  await assert.rejects(remote(upload({},bytes,{anchor:1,draftId:randomUUID()})),{status:400})
  assert.equal(existsSync(root),false)
  const {saved}=await local(upload(note,bytes,{anchor:note.text.length}))
  const cleared=(await remote(save('',saved))).saved
  assert.equal(cleared.attachments[0].anchor,0)
})

test('private, hidden, expired and wrong-account notes never grant file access',async t=>{
  const {local,remote,note,hub,pair,owner}=await setup(t)
  const member=await pair(hub.manage({op:'create',name:'Other'}).account.id,'web')
  const phone=await pair('owner','windows')
  const {saved}=await local(upload(note,randomBytes(chunkSize),{mime:'audio/wav',name:'Take 2.wav'}))
  const id=saved.attachments[0].id
  const read=file(saved,'read',id,{offset:0})
  for(const user of [member,phone]){
    assert.equal((await remote({op:'draft'},user)).attachmentsV1,undefined)
    assert.ok(!JSON.stringify(await remote({op:'list'},user)).includes(id))
    await assert.rejects(remote(read,user),{status:403})
    await assert.rejects(remote(file(saved,'remove',id),user),{status:403})
    await assert.rejects(remote(upload(saved,Buffer.from('abc')),user),{status:403})
  }
  await assert.rejects(remote({...read,accountId:'owner'}),{status:403})
  const other=(await local(save('Second note'))).saved
  await assert.rejects(remote({...read,id:other.id}),{status:404})
  const {cloud}=hub.data
  cloud.localWork={noteIds:[saved.id]}
  assert.deepEqual((await remote({op:'list'})).notes,[other])
  await assert.rejects(remote(read),{status:404})
  await assert.rejects(remote(file(saved,'remove',id)),{status:404})
  await assert.rejects(remote(upload(saved,Buffer.from('abc'))),{status:404})
  assert.equal((await local(read)).id,id)
  cloud.localWork={noteIds:[]}
  cloud.expires=1
  assert.throws(()=>handleOrganizer(hub,owner.id,read),{status:403})
})

test('safe file names, bounded chunks, cancelled uploads and stale edits leave no published bytes',async t=>{
  const {local,remote,note,root}=await setup(t)
  const bytes=Buffer.from('Hello')
  for(const name of ['../x','path/to/file','file\u0000name','a'.repeat(241)]){
    await local(upload(note,bytes,{name}),400)
  }
  await local(upload(note,bytes,{size:maxFile+1}),413)
  await local(upload(note,bytes,{size:0}),413)
  await local(upload(note,bytes,{bytes:'YQ=='}),400)
  await local(upload(note,bytes,{bytes:'!'}),400)
  await local(upload(note,randomBytes(chunkSize+1)),400)
  await local(upload(note,bytes,{fileId:'../x'}),400)
  await local({op:'draft',pad:'a'.repeat(17500)},413)
  const start=upload(note,bytes,{size:bytes.length*2})
  const {fileId}=await local(start)
  assert.deepEqual(readdirSync(root),[fileId+'.part'])
  await assert.rejects(remote(file(note,'cancel',fileId)),{status:404})
  await local({...start,offset:2},409)
  await local(file(note,'cancel',fileId))
  assert.deepEqual(readdirSync(root),[])
  await local(start)
  const edited=(await remote(save('Latest edits',note))).saved
  await local({...start,offset:bytes.length},409)
  assert.deepEqual((await local({op:'draft',id:note.id})).note,edited)
  await remote({op:'remove',kind:'notes',id:note.id,version:edited.version})
  assert.deepEqual(readdirSync(root),[])
})

test('metadata failure, note deletion, legacy removal and restart clean file storage',async t=>{
  const {local,note,root,hub,dir}=await setup(t)
  const bytes=Buffer.from('a tiny file'),cmd=upload(note,bytes)
  const saveOriginal=hub.save
  hub.save=()=>{throw Error('storage unavailable')}
  assert.throws(()=>handleOrganizer(hub,'mac',cmd),/storage unavailable/)
  hub.save=saveOriginal
  assert.deepEqual(readdirSync(root),[])
  let current=note
  for(let i=0;i<maxFiles;i++) current=(await local(upload(current,bytes,{mime:'text/html'}))).saved
  assert.ok(current.attachments.every(file=>file.mime==='application/octet-stream'))
  await local(upload(current,bytes),413)
  await local({op:'remove',kind:'notes',id:current.id,version:current.version})
  assert.deepEqual(readdirSync(root),[])
  const replacement=(await local(save('Another note'))).saved
  await local(upload(replacement,bytes))
  hub.edit({kind:'notes',id:replacement.id})
  assert.deepEqual(readdirSync(root),[])
  const partial=join(root,randomUUID()+'.part'),orphan=join(root,randomUUID())
  writeFileSync(partial,'partial')
  writeFileSync(orphan,'orphan')
  new Hub(dir)
  assert.ok(!existsSync(partial) && !existsSync(orphan))
})

test('revising a goal preserves attached files without disclosing them to the writer',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-revised-note-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const prompts=[]
  const hub=new Hub(dir,{think:async input=>{
    prompts.push(input)
    return {reply:(prompts.length>3?'New version ':'Version ')+prompts.length}
  }})
  const goals=new Goals(hub)
  const {goal}=goals.handle({op:'create',mode:'write',brief:'Write a plan'})
  goals.handle({op:'start',id:goal.id})
  for(let n=0;n<4;n++) await goals.tick()
  assert.equal(goal.state,'review')
  const list=()=>handleOrganizer(hub,'mac',{op:'list'}).notes
  const content=Buffer.from('Private data')
  const note=list()[0]
  const {saved}=handleOrganizer(hub,'mac',upload(note,content,{name:'Confidential.txt',anchor:note.text.length}))
  goals.handle({op:'revise',id:goal.id,brief:'Make it more concise'})
  for(let n=0;n<3;n++) await goals.tick()
  assert.equal(goal.state,'review')
  assert.notEqual(list()[0].text,saved.text)
  assert.deepEqual(list()[0].attachments,[{...saved.attachments[0],anchor:list()[0].text.length}])
  const [entry]=saved.attachments
  assert.deepEqual(readFileSync(join(hub.noteFiles.root,entry.id)),content)
  for(const privateValue of [entry.id,entry.name,entry.fingerprint,content.toString(),content.toString('base64url')]){
    assert.ok(!JSON.stringify(prompts).includes(privateValue))
  }
})

test('clearing saved notes preserves identity and attachments, while new empty drafts stay unsaved',async t=>{
  const {local,remote,note,hub,pair}=await setup(t)
  for(const text of ['','  \n']){
    await local(save(text),400)
    await assert.rejects(remote({kind:'notes',op:'create',text}),{status:400})
  }
  const first=(await local(save('',note))).saved
  assert.equal(first.id,note.id)
  assert.equal(first.text,'')
  assert.equal(hub.data.notes.length,1)
  const updated=(await remote(save('Back',first))).saved
  const withFile=(await local(upload(updated,Buffer.from('hello')))).saved
  const cleared=(await remote(save('',withFile))).saved
  assert.equal(cleared.text,'')
  assert.deepEqual(cleared.attachments,withFile.attachments)
  assert.deepEqual((await local({op:'draft',id:cleared.id})).note,cleared)
  await assert.rejects(remote(save('stale',withFile)),{status:409})
  const user=await pair(hub.manage({op:'create',name:'Independent'}).account.id,'web')
  const mine=(await remote(save('Another note'),user)).saved
  const next=await remote({kind:'notes',op:'edit',id:mine.id,version:mine.version,text:''},user)
  assert.equal(next.notes[0].text,'')
  assert.equal(next.notes[0].id,mine.id)
  assert.equal(hub.data.notes.length,1)
})

test('a new file-only note appears atomically after upload with no title in the saved text',async t=>{
  const {local,remote,note,hub,dir,root}=await setup(t)
  const draftId=randomUUID()
  const first=upload({},Buffer.from('abc'),{draftId,size:6,anchor:0})
  const cancel={op:'attachment',action:'cancel',draftId,fileId:first.fileId}
  await remote(first)
  assert.deepEqual((await local({op:'list'})).notes,[note])
  await remote(cancel)
  assert.deepEqual(readdirSync(root),[])
  assert.equal(hub.data.notes.length,1)
  await local({...first,draftId:note.id},409)
  await local({...first,id:note.id},400)
  await local({...first,draftId:'not-an-id'},400)
  await local(first)
  hub.save()
  const last={...first,offset:3,bytes:Buffer.from('def').toString('base64url')}
  await local({...last,draftId:randomUUID()},404)
  await assert.rejects(remote(last),{status:404})
  const {saved}=await local(last)
  assert.equal(saved.id,draftId)
  assert.equal(saved.text,'')
  assert.equal(saved.attachments.length,1)
  assert.equal(saved.attachments[0].anchor,0)
  assert.equal(saved.attachments[0].fingerprint,hash('abcdef'))
  assert.deepEqual((await remote({op:'draft',id:draftId})).note,saved)
  const reopened=handleOrganizer(new Hub(dir),'mac',{op:'draft',id:draftId}).note
  assert.equal(reopened.version,saved.version)
  assert.equal(reopened.text,'')
  assert.deepEqual(reopened.attachments,saved.attachments)
  await local(last,409)
  const after=(await remote(file(saved,'remove',first.fileId))).saved
  assert.equal(after.text,'')
  assert.equal(after.attachments,undefined)
  assert.equal(after.id,draftId)
  assert.equal(hub.data.notes.length,2)
})

test('recording blocks resume after lost acknowledgements and keep separate private transcripts',async t=>{
  const {local,remote,note,hub}=await setup(t)
  const packet=upload(note,Buffer.from('one'),{mime:'audio/mp4',name:'one.m4a',anchor:1,draft:true,
    size:6,recording:{sound:true,duration:9,text:'first transcript'}})
  const id=packet.fileId
  await remote(packet)
  assert.equal((await remote(file(note,'uploadStatus',id))).offset,3)
  await remote(file(note,'write',id,{offset:3,bytes:Buffer.from('two').toString('base64url')}))
  const {saved:a}=await remote(file(note,'uploadStatus',id))
  assert.equal(a.attachments.length,1)
  const revision=a.attachments[0].transcript
  assert.ok(revision)
  assert.equal((await local(file(a,'transcript',id,{revision}))).text,'first transcript')
  const {saved:b}=await local(upload(a,Buffer.from('two'),{name:'two.mp4',mime:'video/mp4',draft:true,
    anchor:8,recording:{sound:true,duration:11}}))
  const second=b.attachments[1].id
  hub.noteFiles.transcribe=async()=>({text:'second transcript'})
  const {jobId}=await remote(file(b,'transcribe',second,{language:'en-US'}))
  const result=await remote(file(b,'speechStatus',second,{jobId}))
  assert.equal(result.text,'second transcript')
  await local(file(b,'speechStatus',id,{jobId}),404)
  const {saved:c}=await remote(file(b,'saveTranscript',second,{draft:true,text:result.text}))
  assert.deepEqual(c.attachments.map(f=>f.anchor),[1,8])
  assert.equal(JSON.stringify(c).includes('second transcript'),false)
  assert.equal((await remote(file(c,'transcript',second,{revision:c.attachments[1].transcript}))).text,result.text)
  await local(file(b,'saveTranscript',second,{draft:true,text:'stale'}),409)
  const {saved:d}=await local(file(c,'remove',second,{draft:true}))
  assert.equal((await remote(file(d,'transcript',id,{revision}))).text,'first transcript')
})
