// The browser, dashboard and native HTTPS listeners are ephemeral loopback fixtures.
// The install directory contains only synthetic bytes, never an installed package.
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {start} from '../hub/server.js'
import {site} from '../hub/cloud.js'

const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const web={name:'Studio browser',platform:'web',capabilities:['open_url','clipboard','launch']}
const native={name:'Studio phone',platform:'windows',capabilities:['clipboard']}

async function fixture(t) {
  const temp=mkdtempSync(join(tmpdir(),'luma-browser-'))
  const dir=join(temp,'hub'),releaseDir=join(temp,'downloads')
  mkdirSync(releaseDir)
  let app
  t.after(()=>{app?.close();rmSync(temp,{recursive:true,force:true})})
  app=await start({dir,releaseDir,port:0,lanPort:0,hosts:()=>[{name:'Test',host:'127.0.0.1'}],
    browserOrigin:'loopback',execute:null,think:null,token:randomBytes(32).toString('base64url'),instance:null})
  const mac='http://127.0.0.1:'+app.port
  const browser=app.browserURL
  assert.notEqual(mac,browser)
  function request(origin,path,{data,headers={},status=200,tls}={}){
    const url=new URL(path,origin)
    assert.equal(url.hostname,'127.0.0.1')
    const protocol=tls?https:http
    return new Promise((resolve,reject)=>{
      const req=protocol.request(url,{
        ...tls,agent:false,signal:AbortSignal.timeout(7000),method:data?'POST':'GET',
        headers:{...(data?{'Content-Type':'application/json'}:{}),...headers}
      },async res=>{
        try {
          const chunks=[]
          for await(const chunk of res) chunks.push(chunk)
          assert.equal(res.statusCode,status,path+' returned '+res.statusCode)
          const bytes=Buffer.concat(chunks)
          const json=res.headers['content-type']?.startsWith('application/json')?JSON.parse(bytes.toString()):undefined
          if(status>=400) assert.equal(typeof json?.error,'string')
          resolve({bytes,json,headers:res.headers})
        } catch(error){reject(error)}
      })
      req.on('error',reject)
      req.end(data?JSON.stringify(data):undefined)
    })
  }
  async function local(path,data) {
    return (await request(mac,'/v1/'+path,{data,headers:{Authorization:'Bearer '+app.token}})).json
  }
  async function invite(accountId='owner'){
    const {link,expires,qr}=await local('browser/invite',{accountId})
    const url=new URL(link)
    assert.equal(url.origin,browser)
    assert.ok(expires>Date.now() && qr.startsWith('data:image/png;base64,'))
    const code=new URLSearchParams(url.hash.slice(1)).get('join')
    assert.ok(code)
    return code
  }
  function session(){
    let cookie=''
    const api=(path,data,status=200)=>request(browser,'/v1/'+path,{data,status,headers:{
      ...(cookie?{Cookie:cookie}:{}),...(data?{Origin:browser}:{}),'Sec-Fetch-Site':'same-origin'
    }})
    const pair=async code=>{
      const {headers,json}=await api('pair',{...web,code})
      assert.ok(!('token' in json))
      const set=headers['set-cookie']
      assert.equal(set?.length,1)
      const [value,...attributes]=set[0].split(/;\s*/)
      for(const required of ['HttpOnly','SameSite=Strict','Path=/v1/','Max-Age=2592000'])
        assert.ok(attributes.includes(required),'Expected cookie attribute '+required)
      assert.ok(Date.parse(json.expiresAt)>Date.now())
      cookie=value
      return json.deviceId
    }
    return {api,pair}
  }
  return {app,dir,releaseDir,mac,browser,request,local,invite,session}
}

test('the screen QR opens the configured portal page without creating a pairing or screen request',async t=>{
  const {local,app}=await fixture(t)
  const {url,qr}=await local('browser/screen-qr')
  assert.equal(url,site+'/workspace/remotes/desktops')
  assert.match(qr,/^data:image\/png;base64,/)
  assert.ok(!app.hub.invite && !app.hub.assistance.session)
})

test('browser and native invitations are distinct and pair only on the intended listener',async t=>{
  const {dir,request,local,invite,session}=await fixture(t)
  const peer=session()
  const {link}=await local('invite',{accountId:'owner'})
  const params=new URL(link).searchParams
  const code=params.get('code')
  const tls={ca:readFileSync(join(dir,'hub.pem')),rejectUnauthorized:true,
    checkServerIdentity(_host,cert){
      if(digest(cert.raw)!==params.get('pin')) return new Error('Unexpected test certificate')
    }}
  const phone=(code,status)=>request(params.get('url'),'/v1/pair',{tls,status,data:{...native,code}})
  await peer.api('pair',{...web,code},400)
  assert.ok((await phone(code,200)).json.deviceId)
  const browserCode=await invite()
  await phone(browserCode,403)
  const id=await peer.pair(browserCode)
  assert.equal((await peer.api('state')).json.self,id)
  const devices=(await local('state')).managedDevices
  assert.deepEqual(devices.map(d=>d.platform).sort(),['web','windows'])
})

test('the browser origin requires its own Host and same-origin POST requests',async t=>{
  const {mac,browser,request,local,invite,session}=await fixture(t)
  const code=await invite()
  const data={...web,code}
  await request(browser,'/install',{status:403,headers:{Host:new URL(mac).host}})
  for(const headers of [
    {},{Origin:mac},{Origin:'null'},{Origin:browser,Host:new URL(mac).host},
    {Origin:browser,'Sec-Fetch-Site':'cross-site'}
  ]) await request(browser,'/v1/pair',{data,headers,status:403})
  assert.equal((await local('state')).managedDevices.length,0)
  await session().pair(code)
})

test('native iOS pairing and refreshed actions work on the pinned private listener',async t=>{
  const {dir,request,local}=await fixture(t)
  const {link}=await local('invite',{accountId:'owner'})
  const params=new URL(link).searchParams
  const tls={ca:readFileSync(join(dir,'hub.pem')),rejectUnauthorized:true,
    checkServerIdentity(_host,cert){
      if(digest(cert.raw)!==params.get('pin')) return new Error('Unexpected test certificate')
    }}
  const {json:{deviceId,token}}=await request(params.get('url'),'/v1/pair',{tls,data:{
    name:'Phone',platform:'ios',code:params.get('code'),mobileAI:{apple:false},capabilities:['note','ask_ai','launch']}})
  const call=async(path,data)=>(await request(params.get('url'),'/v1/'+path,{tls,data,headers:{Authorization:'Bearer '+token}})).json
  const current=async()=>(await local('state')).devices.find(d=>d.id===deviceId)
  assert.deepEqual((await current()).capabilities,['note'])
  await call('resources',{mobileAI:{apple:true},capabilities:['note','reminder','ask_ai'],cores:4})
  assert.deepEqual((await current()).capabilities,['note','reminder','ask_ai'])
  const {job}=await local('ask',{text:'On my iPhone, remind me to buy oranges'})
  assert.equal(job.target,deviceId)
  assert.equal(job.action,'reminder')
  assert.equal(job.accountRun,true)
  const path='jobs/'+job.id+'/resolve'
  await call(path,{status:'running',approval:job.approvedUntil})
  await call(path,{status:'done',result:'Added reminder'})
  assert.equal((await local('state')).jobs[0].result,'Added reminder')
  await call('resources',{mobileAI:{apple:false}})
  assert.deepEqual((await current()).capabilities,['note','reminder'])
})

test('browser clients see their account and granted actions without local dashboard controls',async t=>{
  const {local,invite,session,browser,request}=await fixture(t)
  const {account}=await local('accounts',{op:'create',name:'Ari'})
  const client=session()
  const id=await client.pair(await invite(account.id))
  const {json:state}=await client.api('state')
  assert.equal(state.self,id)
  assert.equal(state.account.id,account.id)
  assert.deepEqual(state.devices.map(d=>d.id),[id])
  assert.deepEqual(state.devices[0].capabilities.sort(),[])
  assert.ok(Date.parse(state.browserSession.expiresAt)>Date.now())
  assert.equal(state.canAutoRun,true)
  assert.ok(state.unattended.includes('note'))
  assert.ok(!state.unattended.includes('shortcut'))
  for(const key of ['profile','managedDevices','notes','timers','addresses','linkedMac','appCatalog'])
    assert.ok(!(key in state),key+' is restricted to the dashboard')
  for(const path of ['browser/status','browser/screen-qr','linked/state']) await client.api(path,undefined,404)
  for(const path of ['accounts','edit','invite','browser/invite','browser/access','outline'])
    await client.api(path,{},404)
  await request(browser,'/index.html',{status:404})
  await local('shares',{deviceId:'mac',accountId:account.id,capabilities:['note']})
  const mac=(await client.api('state')).json.devices.find(d=>d.id==='mac')
  assert.equal(mac.shared,true)
  assert.deepEqual(mac.capabilities,['note'])
  const {job}=(await client.api('ask',{text:'Note Bring the easel',target:'mac'})).json
  assert.equal(job.status,'pending')
  assert.equal(job.from,id)
  assert.deepEqual((await local('state')).notes,[])
})

test('expired, revoked and disconnected browsers lose access and leave the device list',async t=>{
  const {app,invite,session,local}=await fixture(t)
  for(const reason of ['expiry','revocation','disconnect']){
    const peer=session()
    const id=await peer.pair(await invite())
    assert.equal((await peer.api('state')).json.self,id)
    if(reason==='expiry') app.hub.clipOwner(id).expiresAt=new Date(Date.now()-1000).toISOString()
    if(reason==='revocation') await local('unpair',{id})
    if(reason==='disconnect'){
      const {headers}=await peer.api('unpair',{})
      assert.ok(headers['set-cookie']?.[0].includes('Max-Age=0'))
    }
    await peer.api('state',undefined,401)
    assert.equal((await local('state')).managedDevices.length,0)
  }
})

test('install page publishes only desktop packages before pairing, with accurate SHA-256 metadata',async t=>{
  const {releaseDir,browser,mac,request,local}=await fixture(t)
  const builds={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip'}
  const old=['Luma-obsolete.zip']
  for(const name of old) writeFileSync(join(releaseDir,name),'unpublished')
  const bytes=Object.fromEntries(Object.keys(builds).map((key,i)=>[key,Buffer.alloc(65537+i,0xf0+i)]))
  for(const [platform,name] of Object.entries(builds)) writeFileSync(join(releaseDir,name),bytes[platform])
  writeFileSync(join(releaseDir,'draft.zip'),'not a published build')
  for(const origin of [browser,mac]){
    const page=await request(origin,'/install')
    assert.match(page.headers['content-type'],/^text\/html/)
    assert.match(page.bytes.toString(),/Install Luma/)
    for(const platform of ['ios','android']){
      const guide=await request(origin,'/install/'+platform,{status:origin===mac?200:401})
      if(origin===mac) assert.deepEqual(guide.bytes,page.bytes)
    }
    const manifest=(await request(origin,'/releases/manifest.json')).json
    assert.equal(manifest.files.length,2)
    for(const name of old) await request(origin,'/releases/'+name,{status:404})
    for(const [platform,name] of Object.entries(builds)){
      const file=manifest.files.find(f=>f.platform===platform)
      assert.deepEqual(file,{name,platform,url:'/releases/'+name,size:bytes[platform].length,sha256:digest(bytes[platform])})
      const pkg=await request(origin,file.url)
      assert.equal(pkg.headers['content-disposition'],'attachment; filename="'+name+'"')
      assert.equal(pkg.headers['content-type'],'application/zip')
      assert.equal(Number(pkg.headers['content-length']),file.size)
      assert.ok(pkg.bytes.equals(bytes[platform]))
      assert.equal(digest(pkg.bytes),file.sha256)
    }
    await request(origin,'/releases/draft.zip',{status:404})
  }
  // A release update changes the manifest without restarting the hub.
  const replacement=Buffer.from('updated desktop package')
  writeFileSync(join(releaseDir,builds.windows),replacement)
  rmSync(join(releaseDir,builds.macos))
  const updated=(await request(browser,'/releases/manifest.json')).json.files
  assert.equal(updated.length,1)
  assert.equal(updated.find(f=>f.platform==='windows').sha256,digest(replacement))
  await request(browser,'/releases/'+builds.macos,{status:404})
  await request(browser,'/v1/state',{status:401})
  assert.equal((await local('state')).managedDevices.length,0)
})
