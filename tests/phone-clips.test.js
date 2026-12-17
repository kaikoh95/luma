import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import {readdirSync} from 'node:fs'
import {fixture,sha} from './cloud-fixture.js'
import {chunkSize,maxFile} from '../hub/files.js'

async function phones(t){
  const f=await fixture()
  t.after(f.close)
  const phone=async(platform,account)=>{
    const {call,id}=await f.pair(account,platform,'Phone')
    const send=data=>call('clipboard',data)
    return {id,send,state:()=>call('state'),set:enabled=>send({enabled}),
      begin:(size,name='A file.bin',mime='application/octet-stream')=>send({op:'begin',name,size,mime}),
      write:(id,offset,bytes)=>send({op:'write',id,offset,bytes:bytes.toString('base64url')}),
      read:(id,offset=0)=>send({op:'read',id,offset})}
  }
  const ios=await phone('ios'),android=await phone('android')
  return {...f,ios,android,phone}
}

test('phone text and images reach desktop, phone and portal through the encrypted relay',async t=>{
  const {hub,ios,android,wire,cloud,pair}=await phones(t)
  const web=await pair('owner','web','Workspace')
  const list=()=>cloud.handle(web.id,{op:'clips',data:{op:'list'}})
  assert.equal((await ios.state()).clipFilesV1,true)
  await assert.rejects(ios.begin(1),{status:403})
  await assert.rejects(web.call('clipboard',{enabled:true}),{status:403})
  await assert.rejects(ios.send({enabled:true,auto:true}),{status:400})
  await ios.set(true)
  hub.clipboard('mac',{enabled:true})
  const text='Synthetic clipboard fixture'
  await ios.send({text})
  assert.equal(hub.state('mac').clips[0].text,text)
  assert.deepEqual((await android.state()).clips,[])
  await android.set(true)
  assert.equal((await android.state()).clips[0].text,text)
  const image=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),randomBytes(chunkSize+37)])
  const name='案内 50%.png'
  const {id}=await ios.begin(image.length,name)
  assert.deepEqual(await ios.write(id,0,image.subarray(0,chunkSize)),{ok:true,offset:chunkSize})
  assert.equal(wire.at(-1).op,'clipFile')
  assert.ok(wire.at(-1).box.length>32768 && wire.at(-1).box.length<=760000)
  assert.equal(list().clips.length,1)
  await assert.rejects(android.read(id),{status:404})
  await assert.rejects(android.write(id,chunkSize,image.subarray(chunkSize)),{status:404})
  await assert.rejects(ios.write(id,0,image.subarray(0,8)),{status:409})
  const result=await ios.write(id,chunkSize,image.subarray(chunkSize))
  assert.equal(result.clip.fingerprint,sha(image))
  assert.equal(hub.state('mac').clips[0].name,name)
  const {clips}=await android.state()
  assert.deepEqual(clips[0],{...list().clips[0],text:name})
  assert.equal(clips[0].kind,'image')
  const a=await android.read(id),b=await android.read(id,chunkSize)
  assert.deepEqual(Buffer.concat([a,b].map(c=>Buffer.from(c.bytes,'base64url'))),image)
  assert.ok(wire.every(p=>!p.box.includes(text) && !p.box.includes(name)))
  const duplicate=await ios.begin(image.length,name)
  await ios.write(duplicate.id,0,image.subarray(0,chunkSize))
  assert.equal((await ios.write(duplicate.id,chunkSize,image.subarray(chunkSize))).clip.id,id)
  assert.deepEqual(readdirSync(hub.files.root),[id])
  await ios.set(false)
  assert.deepEqual((await android.state()).clips,[])
  await assert.rejects(android.read(id),{status:404})
  await assert.rejects(android.send({delete:id}),{status:404})
  await ios.set(true)
  await android.send({delete:id})
  assert.deepEqual(readdirSync(hub.files.root),[])
})

test('a direct desktop file and a phone document sync within one account only',async t=>{
  const {hub,ios,android,phone}=await phones(t)
  const other=await phone('android',hub.manage({op:'create',name:'Other'}).account.id)
  for(const p of [ios,android,other]) await p.set(true)
  hub.clipboard('mac',{enabled:true})
  const bytes=randomBytes(70)
  const stream=Object.assign([bytes],{complete:true,headers:{'x-luma-filename':'doc.pdf','content-type':'application/pdf'}})
  const {clip}=await hub.files.upload(hub,'mac',stream)
  assert.equal((await ios.state()).clips[0].fingerprint,sha(bytes))
  assert.equal((await ios.read(clip.id)).bytes,bytes.toString('base64url'))
  const {id}=await android.begin(bytes.length,'report.bin')
  await android.write(id,0,bytes)
  assert.equal((await ios.state()).clips[0].kind,'file')
  assert.equal((await ios.read(id)).bytes,bytes.toString('base64url'))
  assert.deepEqual((await other.state()).clips,[])
  for(const entry of [id,clip.id]){
    await assert.rejects(other.read(entry),{status:404})
    await assert.rejects(other.send({delete:entry}),{status:404})
  }
  await assert.rejects(ios.read(id,bytes.length),{status:400})
  await ios.set(false)
  await assert.rejects(ios.read(id),{status:403})
})

test('invalid transfers, cancellation, disabling and unpairing leave no partial clipboard item',async t=>{
  const {ios,hub}=await phones(t)
  await ios.set(true)
  for(const size of [0,maxFile+1,1.5]) await assert.rejects(ios.begin(size),{status:413})
  await assert.rejects(ios.begin(2,'../a'),{status:400})
  for(const end of ['cancel','disable','unpair']){
    const {id}=await ios.begin(maxFile)
    await assert.rejects(ios.begin(1),{status:429})
    await assert.rejects(ios.send({op:'write',id,offset:0,bytes:'AA=='}),{status:400})
    await ios.write(id,0,Buffer.from('test'))
    assert.equal(readdirSync(hub.files.root).length,1)
    if(end==='cancel') await ios.send({op:'cancel',id})
    if(end==='disable'){await ios.set(false);await ios.set(true)}
    if(end==='unpair') hub.unpair(ios.id)
    assert.deepEqual(readdirSync(hub.files.root),[])
    assert.deepEqual(hub.data.clips,[])
  }
})
