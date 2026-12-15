import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,renameSync,rmSync,symlinkSync,truncateSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomBytes,randomUUID} from 'node:crypto'
import {Hub} from '../hub/core.js'
import {seal} from '../hub/cloud.js'
import {handleClips} from '../hub/remote-clips.js'

// Only temporary synthetic clipboard records. No system clipboard or network.
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-remote-clips-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{hostPlatform:'linux'})
  hub.data.cloud={expires:Date.now()+600000}
  function pair(accountId='owner',web=false,cloud=web){
    const invite=hub.createInvite(accountId)
    invite.browser=web
    if(cloud) invite.cloudPin=randomBytes(32).toString('hex')
    return hub.pair({name:'Fixture',clipSync:false,platform:web?'web':'windows',code:invite.code,
      capabilities:web?[]:['note','clipboard']},web).deviceId
  }
  const viewer=pair('owner',true)
  const add=(from,text)=>hub.clipboard(from,{text})
  const toggle=(from,enabled=true)=>hub.clipboard(from,{enabled})
  const list=(id=viewer)=>handleClips(hub,id,{op:'list'})
  const read=(id,offset=0,self=viewer)=>handleClips(hub,self,{op:'read',id,offset})
  const upload=async(from,bytes,mime,name)=>{
    const stream=Object.assign([bytes],{complete:true,headers:{'x-luma-filename':encodeURIComponent(name),'content-type':mime}})
    return (await hub.files.upload(hub,from,stream)).clip
  }
  return {dir,hub,pair,viewer,add,toggle,list,read,upload}
}
function wireSize(data){
  const box=seal({request:randomUUID(),status:200,data},'a'.repeat(64),'b'.repeat(64),'response')
  return box.length
}

test('a new machine copy replaces identical text from a hidden sender and refreshes cached readers',t=>{
  const {hub,pair,add,toggle,list}=fixture(t)
  const direct=pair('owner',true,false),phone=pair()
  for(const id of ['mac',direct,phone]) toggle(id)
  const text='Meet at the cafe'
  add(direct,text)
  assert.deepEqual(list().clips,[])
  add('mac',text)
  assert.equal(list().clips[0].from,'mac')
  toggle('mac',false)
  assert.deepEqual(list().clips,[])
  add(phone,text)
  assert.equal(list().clips[0].from,phone)
  toggle('mac')
  const version=hub.state('mac').clipRevision
  hub.unpair(phone)
  assert.ok(hub.state('mac').clipRevision>version)
  assert.deepEqual(list().clips,[])
  add('mac',text)
  assert.deepEqual(list().clips.map(c=>c.from),['mac'])
  assert.equal(hub.state('mac').clips.length,1)
})

test('only a recent account head suppresses another machine’s copy, with media in the same order',async t=>{
  const {hub,pair,add,toggle,list,upload}=fixture(t)
  const phone=pair(),member=hub.manage({op:'create',name:'Other'}).account
  const other=pair(member.id),viewer=pair(member.id,true)
  for(const id of ['mac',phone,other]) toggle(id)
  const text='Shared wording'
  add('mac',text)
  const first=list().clips[0],version=hub.state(phone).clipRevision
  add(other,text)
  add(phone,text)
  assert.deepEqual(list().clips,[first])
  assert.equal(hub.state(phone).clipRevision,version)
  assert.deepEqual(list(viewer).clips.map(c=>c.from),[other])
  hub.data.clips.find(c=>c.id===first.id).createdAt=new Date(Date.now()-60000).toISOString()
  add('mac',text)
  assert.equal(list().clips[0].id,first.id)
  add(phone,text)
  assert.deepEqual(list().clips.map(c=>c.from),[phone])
  const file=await upload(phone,Buffer.from('Notes'),'text/plain',text)
  add(phone,text)
  const clips=list().clips
  assert.deepEqual(clips.map(c=>c.kind),['text','file'])
  assert.equal(clips[1].id,file.id)
  assert.equal(clips[0].text,text)
  assert.deepEqual(list(viewer).clips.map(c=>c.from),[other])
})

test('only identical, visible image echoes collapse across machines, preserving named files',async t=>{
  const {hub,pair,toggle,list,upload,read}=fixture(t)
  const phone=pair(),other=pair(hub.manage({op:'create',name:'Other'}).account.id)
  for(const id of ['mac',phone,other]) toggle(id)
  const png=Buffer.from('89504e470d0a1a0a010203','hex')
  const macName='Image 1760000000.png',pcName='Image 2025-10-09 085320.png'
  const image=(from,name,bytes=png)=>upload(from,bytes,'image/png',name)
  const first=await image('mac',macName),version=hub.state('mac').clipRevision
  assert.notEqual((await image(other,macName)).id,first.id)
  assert.equal((await image(phone,pcName)).id,first.id)
  assert.equal(hub.state('mac').clipRevision,version)
  assert.equal(hub.files.saved.size,2)
  toggle('mac',false)
  const fresh=await image(phone,pcName)
  assert.notEqual(fresh.id,first.id)
  assert.deepEqual(list().clips.map(c=>c.id),[fresh.id])
  assert.throws(()=>read(first.id),{status:404})
  toggle('mac')
  const named=await image(phone,'Map.png')
  assert.notEqual(named.id,fresh.id)
  const renamed=await image('mac','Route.png')
  assert.notEqual(renamed.id,named.id)
  assert.equal((await image(phone,'Route.png')).id,renamed.id)
  const changed=await image(phone,'Route.png',Buffer.concat([png,Buffer.of(4)]))
  assert.notEqual(changed.id,renamed.id)
  assert.deepEqual(list().clips.map(c=>c.id),[changed.id,renamed.id,named.id,fresh.id,first.id])
  const jpeg=Buffer.from('ffd8ffe1000142ffd9','hex')
  const original=await upload('mac',jpeg,'image/jpeg','Image 1760000000.jpg')
  const incoming=await upload(phone,jpeg,'image/jpeg','Image 1760000001.jpg')
  assert.equal(incoming.id,original.id)
})

test('cloud web users can read clips only from currently opted-in machines on their own account',async t=>{
  const {hub,pair,viewer,add,toggle,list,read,upload}=fixture(t)
  const phone=pair()
  const {account}=hub.manage({op:'create',name:'Other'})
  const other=pair(account.id,true), tablet=pair(account.id)
  assert.deepEqual(list(),{enabled:false,clips:[]})
  assert.equal(hub.clipOwner(viewer).clipSync,undefined)
  toggle('mac')
  toggle(phone)
  toggle(tablet)
  add('mac','Owner only')
  add(tablet,'Member only')
  const file=await upload(phone,Buffer.from('Alpha'),'text/plain','Report.txt')
  const another=await upload(tablet,Buffer.from('Gamma'),'application/pdf','Brief.pdf')
  hub.share(phone,{deviceId:phone,accountId:account.id,capabilities:['clipboard']})
  assert.deepEqual(list().clips.map(c=>c.name||c.text),['Report.txt','Owner only'])
  assert.deepEqual(list(other).clips.map(c=>c.name||c.text),['Brief.pdf','Member only'])
  assert.throws(()=>read(file.id,0,other),{status:404})
  assert.throws(()=>read(another.id),{status:404})
  assert.ok(!JSON.stringify(list(other)).includes(phone))
  hub.data.clips.find(c=>c.id===file.id).accountId=account.id
  assert.throws(()=>read(file.id,0,other),{status:404})
  hub.data.clips.find(c=>c.id===file.id).accountId='owner'
  toggle('mac',false)
  assert.deepEqual(list().clips.map(c=>c.id),[file.id])
  toggle(phone,false)
  assert.deepEqual(list(),{enabled:false,clips:[]})
  assert.throws(()=>read(file.id),{status:404})
  toggle(phone)
  assert.equal(list().clips.length,1)
  hub.unpair(phone)
  assert.deepEqual(list(),{enabled:false,clips:[]})
  assert.throws(()=>read(file.id),{status:404})
  assert.equal(hub.clipOwner(viewer).clipSync,undefined)
})

test('file chunks and maximum escaped text history fit the encrypted wire budget',async t=>{
  const {add,toggle,list,upload,read}=fixture(t)
  toggle('mac')
  for(let i=0;i<50;i++) add('mac',String.fromCharCode(65+i)+'\0'.repeat(1799))
  assert.equal(list().clips.length,50)
  assert(wireSize(list())<760000)
  const bytes=randomBytes(910341)
  const file=await upload('mac',bytes,'audio/mpeg','A tune.mp3')
  const chunks=[]
  for(let offset=0;offset<bytes.length;){
    const part=read(file.id,offset)
    assert.equal(part.id,file.id)
    assert.equal(part.offset,offset)
    assert(wireSize(part)<760000)
    const data=Buffer.from(part.bytes,'base64url')
    chunks.push(data)
    offset+=data.length
  }
  assert.equal(chunks.length,3)
  assert.deepEqual(Buffer.concat(chunks),bytes)
  assert.equal(list().clips[0].kind,'audio')
  assert.deepEqual(Object.keys(list().clips[0]).sort(),['createdAt','fingerprint','from','id','kind','mime','name','size'])
})

test('reject non-web callers, direct web profiles, expired grants, stale senders and write operations',async t=>{
  const {hub,pair,viewer,list,toggle,upload,read}=fixture(t)
  const other=pair('owner',true,false), phone=pair('owner',false,true)
  toggle('mac')
  const {id}=await upload('mac',randomBytes(144),'application/pdf','Notes.pdf')
  for(const self of ['mac',other,phone]) assert.throws(()=>list(self),{status:403})
  for(const data of [{op:'delete',id},{op:'share',text:'no'},{op:'enable',enabled:true},null,{op:'clear'}])
    assert.throws(()=>handleClips(hub,viewer,data),{status:403})
  for(const data of [{op:'list',from:'mac'},{op:'read',id,offset:1,accountId:'owner'},
    {op:'read',id:'../../other',offset:0},{op:'read',id,offset:'0'},{op:'read',id,offset:3.1}]){
    assert.throws(()=>handleClips(hub,viewer,data),{status:400})
  }
  for(const offset of [-1,144,9999]) assert.throws(()=>read(id,offset),{status:400})
  assert.throws(()=>read(randomUUID()),{status:404})
  assert.equal(list().clips.length,1)
  hub.data.clips[0].createdAt=new Date(Date.now()-91*86400000).toISOString()
  assert.throws(()=>read(id),{status:404})
  assert.deepEqual(list(),{enabled:true,clips:[],clipRetentionDays:90})
  hub.data.cloud.expires=1
  assert.throws(()=>list(),{status:403})
  hub.data.cloud.expires=Date.now()+10000
  hub.clipOwner(viewer).expiresAt=new Date(1).toISOString()
  assert.throws(()=>list(),{status:401})
})

test('each chunk rechecks access, deletion and on-disk file validity',async t=>{
  const {hub,dir,viewer,list,toggle,upload,read}=fixture(t)
  toggle('mac')
  const {id}=await upload('mac',randomBytes(512000),'video/mp4','Demo.mp4')
  assert.equal(read(id).offset,0)
  toggle('mac',false)
  assert.throws(()=>read(id,384*1024),{status:404})
  toggle('mac')
  truncateSync(join(hub.files.root,id),100)
  assert.throws(()=>read(id),{status:404})
  if(process.platform!=='win32'){
    const linked=await upload('mac',Buffer.from('test'),'text/plain','Test.txt')
    const path=join(hub.files.root,linked.id)
    renameSync(path,join(dir,'moved'))
    writeFileSync(join(dir,'unrelated'),'fake')
    symlinkSync(join(dir,'unrelated'),path)
    assert.throws(()=>read(linked.id),{status:404})
  }
  hub.clipboard('mac',{delete:id})
  assert.throws(()=>read(id),{status:404})
  hub.unpair(viewer)
  assert.throws(()=>list(),{status:401})
})
