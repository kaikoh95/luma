import assert from 'node:assert/strict'
import {test} from 'node:test'
import tls from 'node:tls'
import {spawnSync} from 'node:child_process'
import {createDecipheriv} from 'node:crypto'
import {Readable} from 'node:stream'
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MacLink} from '../hub/mac-link.js'
import {start} from '../hub/server.js'

const catalog={apps:['Calendar','Safari'],browsers:['Safari']}
const actions=['clipboard','note','launch','browse']
const tmp=t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-mac-link-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
const create=(url,pin='a'.repeat(64))=>'luma://pair?'+new URLSearchParams({url,pin,code:'a'.repeat(43)})
const pair=(client,link)=>client.pair(link,'Studio Mac',catalog,actions)
async function fixture(t){
  const server=await start({dir:tmp(t),port:0,lanPort:0,think:null,execute:null,hosts:()=>[{host:'127.0.0.1',name:'Fixture'}]})
  t.after(()=>server.close())
  const hub=server.hub
  hub.manage({op:'rename',accountId:'owner',name:'Mira'})
  const response=await fetch('http://127.0.0.1:'+server.port+'/v1/invite',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+server.token},body:'{}'})
  assert.equal(response.status,200)
  const invite=await response.json()
  assert.ok(!Object.hasOwn(invite,'shortCode'))
  const link=new URL(invite.link)
  let {port}=new URL(link.searchParams.get('url'))
  link.searchParams.set('url','https://100.93.2.7:'+port)
  // Only substitute the test socket destination. Production rejects loopback URLs.
  const connect=tls.connect
  const sent=[]
  t.mock.method(tls,'connect',options=>{
    assert.equal(options.host,'100.93.2.7')
    assert.equal(String(options.port),port)
    const socket=connect({...options,host:'127.0.0.1'})
    socket.once('close',()=>sent.push(socket.bytesWritten))
    return socket
  })
  const dir=tmp(t)
  const reinvite=async()=>{
    const response=await fetch('http://127.0.0.1:'+server.port+'/v1/invite',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+server.token},body:'{}'})
    const next=new URL((await response.json()).link)
    // A hub with no paired device closes its listener, so the next one has a new port.
    port=new URL(next.searchParams.get('url')).port
    next.searchParams.set('url','https://100.93.2.7:'+port)
    return next.href
  }
  return {dir,hub,sent,link,reinvite,client:new MacLink(dir)}
}

test('Mac invitations require an unambiguous private IPv4 endpoint and a pin before connecting',async t=>{
  const client=new MacLink(tmp(t))
  const connect=t.mock.method(tls,'connect',()=>{throw new Error('No network')})
  const valid=create('https://192.168.1.3:9044')
  for(const link of [
    ...['http://192.168.1.2:9044','https://127.0.0.1:9044','https://192.168.1.2','https://192.168.1.2:65536',
        'https://192.168.1.2:0','https://10.01.0.1:9044','https://10.0.0.1:9044/','https://user@10.0.0.1:9044',
        'https://10.1:9044','https://100.63.1.2:9044','https://100.128.1.2:9044','https://172.32.1.1:9044',
        'https://192.168.1.300:9044','https://example.com:9044'].map(url=>create(url)),
    valid+'#more',valid+'&pin=extra',valid.replace('luma://pair','luma://other'),valid.replace('pin=a','pin=g')
  ]) await assert.rejects(pair(client,link),{status:400})
  assert.equal(connect.mock.callCount(),0)
  for(const ip of ['10.0.1.2','192.168.1.1','172.16.0.1','172.31.2.3','100.64.0.1','100.127.255.254'])
    await assert.rejects(pair(client,create('https://'+ip+':9044')),{status:502})
  assert.equal(connect.mock.callCount(),6)
  assert.equal(client.info,null)
})

test('Mac pairing authenticates the leaf before sending data, persists privately and authorizes own requests',async t=>{
  const {dir,hub,link,client,sent}=await fixture(t)
  const wrong=new URL(link)
  wrong.searchParams.set('pin','0'.repeat(64))
  await assert.rejects(pair(client,wrong.href),{status:502,message:/certificate/})
  assert.equal(hub.data.devices.length,0)
  assert.equal(client.connected,false)
  const info=await pair(client,link.href)
  assert.equal(sent[0],0,'No HTTP bytes before certificate verification')
  const id=info.id
  assert.deepEqual(info,{id,name:'Studio Mac',host:'100.93.2.7',accountName:'Mira'})
  assert.equal(hub.device(id).platform,'macos')
  assert.deepEqual(hub.device(id).apps,catalog.apps)
  assert.deepEqual(hub.device(id).browsers,catalog.browsers)
  assert.equal(JSON.stringify(client),'{}')
  assert.deepEqual(readdirSync(dir),['mac-link.json'])
  assert.equal(statSync(join(dir,'mac-link.json')).mode&0o777,0o600)
  const reopened=new MacLink(dir)
  assert.deepEqual(reopened.info,info)
  hub.manage({op:'rename',accountId:'owner',name:'Ari'})
  assert.equal((await reopened.call('state')).self,id)
  assert.equal(reopened.info.accountName,'Ari')
  for(const path of ['accounts','edit','invite','pair','state','../state','jobs/invalid/resolve'])
    await assert.rejects(reopened.call(path,{}),{status:400})
  const {job}=await reopened.call('ask',{text:'Note gallery opening',target:'mac'})
  assert.equal(job.status,'done')
  assert.deepEqual(hub.data.notes.map(n=>n.text),['gallery opening'])
  await assert.rejects(hub.resolve('mac',job.id,{status:'running'}),{status:409})
  assert.equal((await reopened.call('state')).jobs[0].status,'done')
  const incoming=await hub.ask('mac',{target:id,text:'Open Calendar'})
  await reopened.call('jobs/'+incoming.job.id+'/resolve',{status:'declined'})
  assert.equal(incoming.job.status,'declined')
  await reopened.unlink()
  assert.equal(hub.data.devices.length,0)
  assert.equal(new MacLink(dir).connected,false)
})

test('Mac clipboard data round-trips as bounded bytes and revocation clears local identity',async t=>{
  const {dir,hub,client,link}=await fixture(t)
  const {id}=await pair(client,link.href)
  const bytes=readFileSync(new URL('../web/orb.png',import.meta.url))
  const upload=(data,length)=>Object.assign(Readable.from(data),{headers:{
    'x-luma-filename':'Studio%20orb.png','content-type':'image/png','content-length':String(length)}})
  await client.call('clipboard',{enabled:true})
  await assert.rejects(client.upload(upload([],0)),{status:400})
  await assert.rejects(client.upload(upload([],32*1024*1024+1)),{status:413})
  const {clip}=await client.upload(upload([bytes],bytes.length))
  assert.equal(clip.name,'Studio orb.png')
  assert.equal(clip.kind,'image')
  let result
  await client.download(clip.id,{writeHead(code,headers){
    assert.equal(code,200)
    assert.equal(headers['Content-Type'],'image/png')
    assert.equal(headers['Content-Length'],bytes.length)
    assert.match(headers['Content-Disposition'],/Studio%20orb.png/)
  },end(data){result=data}})
  assert.ok(bytes.equals(result))
  hub.unpair(id)
  await assert.rejects(client.call('state'),{status:401})
  assert.equal(client.info,null)
  assert.equal(existsSync(join(dir,'mac-link.json')),false)
})

const linkKey=Buffer.alloc(32,7),otherKey=Buffer.alloc(32,9)
const file=dir=>join(dir,'mac-link.json')
const stored=dir=>JSON.parse(readFileSync(file(dir),'utf8'))
async function loaded(dir,key){
  const link=new MacLink(dir)
  await link.load({key})
  return link
}
async function paired(t){
  const context=await fixture(t)
  await pair(context.client,context.link.href)
  return {...context,token:stored(context.dir).token}
}

test('a sealed file holds no token in clear, base64 or hex',async t=>{
  const {dir,token}=await paired(t)
  const client=await loaded(dir,linkKey)
  const before=stored(dir)
  assert.deepEqual(await client.seal(),{ok:true})
  const text=readFileSync(file(dir),'utf8')
  for(const bytes of [Buffer.from(token),Buffer.from(token,'base64url')])
    for(const form of ['utf8','base64','base64url','hex'].map(encoding=>bytes.toString(encoding)))
      if(form.length>=32 && !form.includes('\ufffd')) assert.ok(!text.includes(form.replace(/=+$/,'')))
  const {sealed,...fields}=stored(dir)
  const {token:gone,...rest}=before
  assert.deepEqual(fields,rest)
  const raw=Buffer.from(sealed,'base64')
  const open=createDecipheriv('aes-256-gcm',linkKey,raw.subarray(0,12))
  open.setAAD(Buffer.from(JSON.stringify(['luma.link.v1',before.id,before.host,before.port,before.pin])))
  open.setAuthTag(raw.subarray(-16))
  assert.equal(Buffer.concat([open.update(raw.subarray(12,-16)),open.final()]).toString(),token)
  assert.equal(statSync(file(dir)).mode&0o777,0o600)
  assert.deepEqual(readdirSync(dir).filter(name=>name.startsWith('mac-link.json')),['mac-link.json'])
  const reopened=await loaded(dir,linkKey)
  assert.equal(reopened.locked,false)
  assert.ok(!Object.hasOwn(reopened.info,'token') && !Object.hasOwn(reopened.info,'sealed'))
  assert.equal((await reopened.call('state')).self,before.id)
  reopened.setHostGoals(before.id,true)
  assert.ok(!Object.hasOwn(stored(dir),'token'))
  assert.equal((await loaded(dir,linkKey)).info.hostGoals,true)
})

test('no key and a wrong key give locked, send nothing and leave every byte',async t=>{
  const {dir}=await paired(t)
  await (await loaded(dir,linkKey)).seal()
  const bytes=readFileSync(file(dir))
  // The fixture's own mock takes the new behavior: a second mock would not unwind in order.
  const connect=tls.connect.mock,calls=connect.callCount()
  connect.mockImplementation(()=>{throw new Error('No network')})
  for(const client of [new MacLink(dir),await loaded(dir,null),await loaded(dir,otherKey)]){
    assert.equal(client.locked,true)
    assert.equal(client.connected,false)
    assert.equal(client.info,null)
    await assert.rejects(client.call('state'),{status:409})
    assert.deepEqual(await client.unlink(),{ok:true})
    assert.deepEqual(await client.seal(),{ok:false,code:'no_key'})
    assert.ok(bytes.equals(readFileSync(file(dir))))
  }
  assert.equal(connect.callCount(),calls)
})

// Each child is killed outright at one point of seal(), as a crash would stop it.
const cutter=`
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
const [module,dir,at,after]=process.argv.slice(1)
const {MacLink}=await import(module)
const link=new MacLink(dir)
await link.load({key:Buffer.alloc(32,7)})
let step=0
for(const name of ['writeFileSync','writeSync','fsyncSync','renameSync','rmSync']){
  const real=fs[name]
  fs[name]=(...args)=>{
    const cut=++step===Number(at)
    if(cut && after==='false') process.kill(process.pid,'SIGKILL')
    const result=real(...args)
    if(cut) process.kill(process.pid,'SIGKILL')
    return result
  }
}
syncBuiltinESMExports()
await link.seal()
`
test('seal() cut before and after each write leaves a file that opens',async t=>{
  const {dir,token}=await paired(t)
  const plain=readFileSync(file(dir))
  const info=new MacLink(dir).info
  let cuts=0
  for(const after of [false,true]) for(let at=1;;at++){
    writeFileSync(file(dir),plain)
    const child=spawnSync(process.execPath,['--input-type=module','-e',cutter,
      new URL('../hub/mac-link.js',import.meta.url).href,dir,String(at),String(after)],{timeout:20000})
    const reopened=await loaded(dir,linkKey)
    assert.deepEqual(reopened.info,info)
    const record=stored(dir)
    assert.ok(record.token===token ? !record.sealed : !record.token && record.sealed)
    if(child.signal!=='SIGKILL'){
      assert.equal(child.status,0,String(child.stderr))
      assert.ok(record.sealed)
      break
    }
    cuts++
  }
  assert.ok(cuts>=6,'Cut '+cuts+' times')
})

test('a plain file works as today with and without a key',async t=>{
  const {dir}=await paired(t)
  const bytes=readFileSync(file(dir))
  for(const key of [linkKey,null]){
    const client=await loaded(dir,key)
    assert.equal(client.locked,false)
    assert.equal(client.connected,true)
    assert.equal((await client.call('state')).self,client.info.id)
    assert.ok(bytes.equals(readFileSync(file(dir))))
  }
  assert.deepEqual(await (await loaded(dir,null)).seal(),{ok:false,code:'no_key'})
  assert.ok(bytes.equals(readFileSync(file(dir))))
})

test('a new pairing with a key before seal() leaves the plain file of today, with token and with nothing sealed. After seal() a new pairing is sealed',async t=>{
  const {dir,client,link,reinvite}=await fixture(t)
  await client.load({key:linkKey})
  await pair(client,link.href)
  assert.ok(stored(dir).token)
  assert.ok(!Object.hasOwn(stored(dir),'sealed'))
  await client.seal()
  // Pairing again over a sealed file that this key cannot open.
  const again=await loaded(dir,otherKey)
  await pair(again,await reinvite())
  assert.equal(again.locked,false)
  assert.ok(stored(dir).sealed)
  assert.ok(!Object.hasOwn(stored(dir),'token'))
  assert.equal((await loaded(dir,otherKey)).connected,true)
})

test('after seal() and an unpair the next pairing is sealed',async t=>{
  const {dir,client,link,reinvite}=await fixture(t)
  await client.load({key:linkKey})
  await pair(client,link.href)
  await client.seal()
  await client.unlink()
  assert.deepEqual(readdirSync(dir),['mac-link.sealed'])
  assert.equal(statSync(join(dir,'mac-link.sealed')).size,0)
  await pair(client,await reinvite())
  assert.ok(stored(dir).sealed && !stored(dir).token)
})

test('the marker seals a pairing made after a restart',async t=>{
  const {dir,hub,client,link,reinvite}=await fixture(t)
  await client.load({key:linkKey})
  const {id}=await pair(client,link.href)
  await client.seal()
  hub.unpair(id)
  await assert.rejects(client.call('state'),{status:401})
  const restarted=await loaded(dir,linkKey)
  await pair(restarted,await reinvite())
  assert.ok(stored(dir).sealed && !stored(dir).token)
})

test('seal() with nothing paired makes the first pairing sealed',async t=>{
  const {dir,client,link}=await fixture(t)
  await client.load({key:linkKey})
  assert.deepEqual(await client.seal(),{ok:true})
  assert.deepEqual(readdirSync(dir),['mac-link.sealed'])
  await pair(client,link.href)
  assert.ok(stored(dir).sealed && !stored(dir).token)
})

for(const [field,value] of [['id','00000000-0000-4000-8000-000000000000'],['host','100.93.2.8'],['port',9],['pin','b'.repeat(64)]])
  test('a sealed file whose '+field+' was changed does not open',async t=>{
    const {dir}=await paired(t)
    await (await loaded(dir,linkKey)).seal()
    assert.notEqual(stored(dir)[field],value)
    writeFileSync(file(dir),JSON.stringify({...stored(dir),[field]:value}))
    const client=await loaded(dir,linkKey)
    assert.equal(client.locked,true)
    assert.equal(client.connected,false)
    assert.equal(client.info,null)
  })

test('after seal() a pairing without a key is refused with no_key and writes nothing',async t=>{
  const {dir,client,link,reinvite}=await fixture(t)
  await client.load({key:linkKey})
  await pair(client,link.href)
  await client.seal()
  const disk=()=>readdirSync(dir).map(name=>[name,readFileSync(join(dir,name),'base64')])
  const next=await reinvite()
  const connect=tls.connect.mock,calls=connect.callCount()
  // Over the sealed file, and again where an unpair has left only the marker.
  for(const prepare of [()=>{},()=>client.forget()]){
    prepare()
    const before=disk()
    const restarted=await loaded(dir,null)
    await assert.rejects(pair(restarted,next),{status:409,code:'no_key'})
    assert.equal(restarted.connected,false)
    assert.deepEqual(disk(),before)
  }
  assert.equal(connect.callCount(),calls,'Nothing is sent, so the coordinator gains no device')
})
