import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Hub } from '../hub/core.js'
import { start } from '../hub/server.js'

const MiB = 1024 * 1024
const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082','hex')

function client(origin, token, tls={}) {
  const request = origin.startsWith('https:') ? https : http
  function call(path, expected, {body,headers={},chunked=false,binary=false}={}) {
    return new Promise((resolve,reject) => {
      const req = request(new URL('/v1/' + path, origin), {
        ...tls, agent:false, method:body === undefined ? 'GET' : 'POST',
        headers:{...headers,...(token ? {Authorization:'Bearer ' + token} : {})}
      }, res => {
        const chunks=[]
        res.on('data', part => chunks.push(part))
        res.on('error',reject)
        res.on('end',() => {
          try {
            assert.equal(res.statusCode, expected, path + ' ' + res.statusCode)
            assert.equal(res.headers['cache-control'],'no-store')
            const data=Buffer.concat(chunks)
            if (binary && expected === 200) resolve({data,headers:res.headers})
            else {
              const value=JSON.parse(data)
              if (expected >= 400) assert.equal(typeof value.error,'string')
              resolve(value)
            }
          } catch (error) { reject(error) }
        })
      })
      req.on('error',reject)
      if (chunked) {
        for (let i=0; i<body.length; i+=65536) req.write(body.subarray(i,i+65536))
        req.end()
      } else req.end(body)
    })
  }
  return {
    json:(path,value,status=200) => call(path,status,{
      headers:{'Content-Type':'application/json'},body:JSON.stringify(value)
    }),
    upload:(name,body,mime='application/octet-stream',status=200,chunked=false) =>
      call('clips',status,{body,chunked,headers:{'Content-Type':mime,'X-Luma-Filename':encodeURIComponent(name)}}),
    download:(id,status=200) => call('clips/' + id,status,{binary:true})
  }
}

async function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'luma-files-'))
  let app
  t.after(() => { app?.close(); rmSync(dir,{recursive:true,force:true}) })
  app=await start({dir,port:0,lanPort:0,hosts:() => [{name:'test',host:'127.0.0.1'}],execute:null,think:null})
  const mac=client('http://127.0.0.1:' + app.port,app.token)
  const folder=join(dir,'attachments')
  const file=id => join(folder,id)
  async function device(accountId) {
    const {link}=await mac.json('invite',{accountId})
    const {url,pin,code}=Object.fromEntries(new URL(link).searchParams)
    const tls={
      ca:readFileSync(join(dir,'hub.pem')),
      checkServerIdentity:(_host,cert) => cert.fingerprint256.replaceAll(':','').toLowerCase() === pin
        ? undefined : new Error('Unexpected test hub certificate')
    }
    const {token,deviceId}=await client(url,null,tls).json('pair',{
      platform:'windows',clipSync:false,name:'Test device',code,capabilities:['clipboard']
    })
    return {...client(url,token,tls),id:deviceId}
  }
  return {dir,folder,file,mac,device,hub:app.hub,port:app.port,token:app.token}
}

test('raw uploads round-trip binary data, preserve names, and expose only metadata in state', async t => {
  const {mac,file}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  for (const [name,bytes,type,kind,mime] of [
    ['Thé & mint.png',png,'application/octet-stream','image','image/png'],
    ['recording.mp4',Buffer.from([1,2,3]),'video/mp4','video','video/mp4'],
    ['sample.wav',Buffer.from([4,5]),'audio/wav','audio','audio/wav'],
    ['agenda.pdf',Buffer.from('%PDF-1.5\n%%EOF'),'application/pdf','file','application/pdf'],
    ['raw.bin',Buffer.from([255]),'application/octet-stream','file','application/octet-stream'],
    ['flat.txt',Buffer.from('plain text'),'image/png','file','application/octet-stream']
  ]) {
    const {ok,clip}=await mac.upload(name,bytes,type)
    assert.equal(ok,true)
    assert.equal(clip.kind,kind)
    assert.equal(clip.mime,mime)
    assert.equal(clip.name,name)
    assert.equal(clip.size,bytes.length)
    assert.equal(statSync(file(clip.id)).mode & 0o077,0)
    const {data,headers}=await mac.download(clip.id)
    assert.deepEqual(data,bytes)
    assert.equal(headers['content-type'],mime)
    assert.equal(headers['content-length'],String(bytes.length))
    assert.equal(headers['content-disposition'],"attachment; filename*=UTF-8''" + encodeURIComponent(name))
    const {clips}=await mac.json('state')
    assert.equal(clips[0].id,clip.id)
    assert.ok(!('data' in clips[0]) && !('path' in clips[0]))
  }
})

test('empty files and unusable names are rejected without creating attachments', async t => {
  const {mac,folder}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  await mac.upload('empty',Buffer.alloc(0),undefined,400)
  for (const name of ['','..','/folder/file','folder\\file','a'.repeat(241)]) {
    await mac.upload(name,png,undefined,400)
  }
  assert.deepEqual((await mac.json('state')).clips,[])
  assert.deepEqual(readdirSync(folder),[])
})

test('the 32 MiB limit includes the boundary and applies when streaming without a declared length', async t => {
  const {mac,folder,file}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  const content=Buffer.alloc(32*MiB+1,0x55)
  const {clip}=await mac.upload('large.bin',content.subarray(0,-1))
  assert.equal(clip.size,32*MiB)
  assert.equal(statSync(file(clip.id)).size,32*MiB)
  await mac.upload('too-large.bin',content,undefined,413,true)
  assert.deepEqual(readdirSync(folder),[clip.id])
  assert.equal((await mac.json('state')).clips.length,1)
})

test('each installation must opt in, and sharing a device never shares its files', async t => {
  const {mac,device,file}=await setup(t)
  const {account}=await mac.json('accounts',{op:'create',name:'Member'})
  const phone=await device('owner')
  const guest=await device(account.id)
  await phone.upload('test.png',png,undefined,403)
  await phone.json('clipboard',{enabled:true})
  const {clip}=await phone.upload('test.png',png)
  await mac.download(clip.id,403)
  await mac.json('clipboard',{enabled:true})
  assert.deepEqual((await mac.download(clip.id)).data,png)
  await guest.json('clipboard',{enabled:true})
  await phone.json('shares',{accountId:account.id,deviceId:phone.id,capabilities:['clipboard']})
  await guest.download(clip.id,404)
  await guest.json('clipboard',{delete:clip.id})
  const guestFile=(await guest.upload('test.png',png)).clip
  await phone.download(guestFile.id,404)
  await phone.json('clipboard',{enabled:false})
  await phone.download(clip.id,403)
  assert.deepEqual((await mac.download(clip.id)).data,png)
  await mac.json('clipboard',{clear:true})
  assert.equal(existsSync(file(clip.id)),false)
  assert.deepEqual((await guest.download(guestFile.id)).data,png)
  await mac.json('accounts',{op:'remove',accountId:account.id})
  assert.equal(existsSync(file(guestFile.id)),false)
})

test('file retention combines text and attachments, with physical cleanup on expiry, removal and restart', async t => {
  const {dir,mac,file,hub}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  const {clip}=await mac.upload('sample.png',png)
  await mac.json('clipboard',{text:'sample.png'})
  assert.deepEqual((await mac.download(clip.id)).data,png)
  for(let i=0;i<49;i++) hub.clipboard('mac',{text:'clip ' + i})
  assert.equal((await mac.json('state')).clips.length,50)
  const older=await mac.json('clipboard',{before:(await mac.json('state')).clipCursor})
  assert.equal(older.clips[0].id,clip.id)
  assert.deepEqual((await mac.download(clip.id)).data,png)
  const expired=(await mac.upload('old.png',png)).clip
  hub.data.clips.find(c=>c.id===expired.id).createdAt=new Date(Date.now()-91*86400000).toISOString()
  await mac.download(expired.id,404)
  assert.equal(existsSync(file(expired.id)),false)
  const removed=(await mac.upload('delete.png',png)).clip
  await mac.json('clipboard',{delete:removed.id})
  assert.equal(existsSync(file(removed.id)),false)
  await mac.download(removed.id,404)
  const keep=(await mac.upload('keep.png',png)).clip
  const orphan=file(randomUUID()),partial=file(randomUUID()+'.part')
  writeFileSync(orphan,png)
  writeFileSync(partial,png)
  const restarted=new Hub(dir)
  assert.equal(restarted.state('mac').clips[0].id,keep.id)
  assert.equal(existsSync(orphan),false)
  assert.equal(existsSync(partial),false)
  assert.deepEqual(readFileSync(file(keep.id)),png)
})

test('the 256 MiB quota is per account and a failed upload leaves the prior history intact', async t => {
  const {mac,hub,folder,device}=await setup(t)
  const {account}=await mac.json('accounts',{op:'create',name:'Member'})
  const other=await device(account.id)
  await mac.json('clipboard',{enabled:true})
  await other.json('clipboard',{enabled:true})
  // Only sizes are needed for the quota calculation. Avoid allocating 256 MiB on disk.
  hub.data.clips=Array.from({length:8},(_,i)=>({
    id:randomUUID(),from:'mac',text:'Synthetic ' + i,accountId:'owner',kind:'file',
    size:32*MiB-(i===0 ? 1 : 0),createdAt:new Date().toISOString()
  }))
  const {clip}=await mac.upload('last-byte',Buffer.of(1))
  await mac.upload('overflow',Buffer.of(2),undefined,413)
  assert.deepEqual(readdirSync(folder),[clip.id])
  assert.equal((await mac.json('state')).clips.length,9)
  const {clip:otherFile}=await other.upload('allowed',png)
  assert.deepEqual((await other.download(otherFile.id)).data,png)
})

test('turning off history mid-upload discards the partial file', async t => {
  const {mac,folder,hub,port,token}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  const req=http({
    hostname:'127.0.0.1',port,method:'POST',path:'/v1/clips',agent:false,
    headers:{Authorization:'Bearer '+token,'X-Luma-Filename':'two.bin','Content-Length':2}
  })
  t.after(() => req.destroy())
  const status=new Promise((resolve,reject)=>{
    req.on('error',reject)
    req.on('response',res=>{
      res.resume()
      res.on('end',()=>resolve(res.statusCode))
    })
  })
  req.write(Buffer.of(1))
  for (let n=0;n<200 && !readdirSync(folder).length;n++) await delay(5)
  assert.ok(readdirSync(folder).some(path=>path.endsWith('.part')))
  await mac.json('clipboard',{enabled:false})
  req.end(Buffer.of(2))
  assert.equal(await status,403)
  assert.deepEqual(readdirSync(folder),[])
  assert.deepEqual(hub.data.clips,[])
  assert.equal(hub.files.active,0)
})

test('a failed metadata write rolls back the attachment and retains the previous one', async t => {
  const {mac,folder,hub}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  const {clip}=await mac.upload('first.png',png)
  const save=hub.save
  hub.save=()=>{ throw new Error('Simulated storage failure') }
  try { await mac.upload('second.png',png,undefined,500) }
  finally { hub.save=save }
  assert.deepEqual(readdirSync(folder),[clip.id])
  assert.deepEqual(hub.data.clips.map(item=>item.id),[clip.id])
  assert.deepEqual((await mac.download(clip.id)).data,png)
})

test('a repeated paste shares one stored file, while a changed file keeps its own bytes',async t=>{
  const {mac,folder}=await setup(t)
  await mac.json('clipboard',{enabled:true})
  const one=(await mac.upload('duplicate.png',png)).clip
  const two=(await mac.upload('duplicate.png',png)).clip
  assert.equal(two.id,one.id)
  const changed=(await mac.upload('duplicate.png',Buffer.concat([png,Buffer.from('extra')]))).clip
  assert.notEqual(changed.id,one.id)
  assert.equal(readdirSync(folder).length,2)
  assert.equal((await mac.json('state')).clips.length,2)
})
