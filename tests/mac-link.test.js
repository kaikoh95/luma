import assert from 'node:assert/strict'
import {test} from 'node:test'
import tls from 'node:tls'
import {Readable} from 'node:stream'
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync} from 'node:fs'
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
  const {port}=new URL(link.searchParams.get('url'))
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
  return {dir,hub,sent,link,client:new MacLink(dir)}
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
