// Isolated Host fixtures only. No installed applications, browser launches, account
// directories, system trust stores or external network interfaces are involved.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash,createPrivateKey,X509Certificate} from 'node:crypto'
import {EventEmitter,once} from 'node:events'
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {certificate,defaultHome,openDashboard,launchCoordinator} from '../hub/portable.js'

function temporary(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-portable-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('Host defaults preserve the Mac identity and respect platform-specific user data directories',()=>{
  const home='/example',win='C:\\Users\\Example'
  assert.equal(defaultHome({platform:'darwin',env:{},home}),home+'/Library/Application Support/Luma')
  assert.equal(defaultHome({platform:'win32',env:{LOCALAPPDATA:'D:\\Local'},home:win}),'D:\\Local\\Luma\\Hub')
  for(const env of [{},{LOCALAPPDATA:'relative'}])
    assert.equal(defaultHome({platform:'win32',env,home:win}),win+'\\AppData\\Local\\Luma\\Hub')
  assert.equal(defaultHome({platform:'linux',env:{XDG_DATA_HOME:'/alternate'},home}),'/alternate/luma')
  for(const env of [{},{XDG_DATA_HOME:'relative'}])
    assert.equal(defaultHome({platform:'linux',env,home}),home+'/.local/share/luma')
})

test('new self-signed server leaf works over loopback TLS with the expected native pin',async t=>{
  const dir=join(temporary(t),'fresh')
  const {options,pin}=certificate(dir)
  assert.deepEqual(readdirSync(dir).sort(),['hub.key','hub.pem'])
  assert.equal(options.minVersion,'TLSv1.2')
  if(process.platform!=='win32'){
    assert.equal(statSync(dir).mode&0o077,0)
    assert.equal(statSync(join(dir,'hub.key')).mode&0o077,0)
  }
  const leaf=new X509Certificate(options.cert)
  assert.equal(leaf.subject,'CN=Luma Local Hub')
  assert.equal(leaf.ca,false)
  assert.equal(leaf.verify(leaf.publicKey),true)
  assert.equal(leaf.checkPrivateKey(createPrivateKey(options.key)),true)
  assert.equal(leaf.checkIP('127.0.0.1'),'127.0.0.1')
  assert.ok(Date.parse(leaf.validFrom)<=Date.now() && Date.parse(leaf.validTo)>Date.now()+824*86_400_000)
  assert.equal(pin,createHash('sha256').update(leaf.raw).digest('hex'))
  const server=https.createServer(options,(req,res)=>res.end('ok'))
  t.after(()=>server.close())
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const live=await new Promise((resolve,reject)=>{
    const req=https.get({host:'127.0.0.1',port:server.address().port,ca:options.cert,agent:false,
      rejectUnauthorized:true,signal:AbortSignal.timeout(4000)},res=>{
      const peer=res.socket.getPeerCertificate()
      res.resume()
      resolve({status:res.statusCode,pin:createHash('sha256').update(peer.raw).digest('hex')})
    })
    req.on('error',reject)
  })
  assert.deepEqual(live,{status:200,pin})
})

test('existing PEM bytes and pins survive restart, including legacy RSA private-key encoding',t=>{
  const dir=temporary(t)
  const first=certificate(dir)
  const legacy=createPrivateKey(first.options.key).export({type:'pkcs1',format:'pem'})
  const keyPath=join(dir,'hub.key'),certPath=join(dir,'hub.pem')
  writeFileSync(keyPath,legacy)
  const before=[keyPath,certPath].map(path=>statSync(path).mtimeMs)
  const reopened=certificate(dir)
  assert.equal(reopened.pin,first.pin)
  assert.ok(reopened.options.cert.equals(first.options.cert))
  assert.ok(reopened.options.key.equals(Buffer.from(legacy)))
  assert.deepEqual([keyPath,certPath].map(path=>statSync(path).mtimeMs),before)
})

test('missing or mismatched identity files are never silently replaced',t=>{
  const dir=temporary(t)
  const left=certificate(join(dir,'left')),right=certificate(join(dir,'right'))
  assert.notEqual(left.pin,right.pin)
  const key=join(dir,'hub.key'),cert=join(dir,'hub.pem')
  writeFileSync(key,left.options.key,{mode:0o600})
  assert.throws(()=>certificate(dir),/Incomplete/)
  assert.ok(!readdirSync(dir).includes('hub.pem'))
  writeFileSync(cert,right.options.cert)
  assert.throws(()=>certificate(dir),/matching/)
  assert.ok(readFileSync(key).equals(left.options.key))
  assert.ok(readFileSync(cert).equals(right.options.cert))
  rmSync(key)
  assert.throws(()=>certificate(dir),/Incomplete/)
  assert.ok(!readdirSync(dir).includes('hub.key'))
})

const token='example-token-'.repeat(3)
const code='example-code_'.repeat(3)
const dashboard='http://127.0.0.1:9043/#code='+code
const fakeChild=()=>Object.assign(new EventEmitter(),{unref(){}})
function visit(url,headers={},method='GET'){
  assert.equal(new URL(url).hostname,'127.0.0.1')
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{headers,method,agent:false,signal:AbortSignal.timeout(3000)},res=>{
      res.resume()
      resolve({status:res.statusCode,headers:res.headers})
    })
    req.on('error',reject)
    req.end()
  })
}

test('browser open accepts only a canonical private loopback dashboard link',async()=>{
  let calls=0
  const launch=()=>{calls++;throw new Error()}
  for(const url of [null,{},dashboard.replace('127.0.0.1','localhost'),dashboard.replace('127.0.0.1','127.1'),
    dashboard.replace('127.0.0.1','127.0.0.1@other.invalid'),dashboard.replace('http:','https:'),
    dashboard.replace('9043','0'),dashboard.replace('9043','65536'),dashboard.replace('/#','/other#'),
    dashboard+'?extra',dashboard+'\n',dashboard+'&other',dashboard.replace(code,'short'),
    dashboard.replace(code,'a'.repeat(31)),dashboard.replace(code,'a'.repeat(129)),
    dashboard.replace('#code=','#token=')]){
    assert.equal(await openDashboard(url,{platform:'linux',launch}),false,String(url))
  }
  assert.equal(await openDashboard(dashboard,{platform:'unsupported',launch}),false)
  assert.equal(calls,0)
  for(const length of [32,128])
    assert.equal(await openDashboard(dashboard.replace(code,'a'.repeat(length)),{platform:'linux',launch}),false)
  assert.equal(calls,2)
})

test('all platform openers receive a unique short-lived local handoff without the dashboard code',async()=>{
  const seen=new Set()
  for(const [platform,executable] of [['win32','D:\\Windows\\System32\\cmd.exe'],['linux','xdg-open'],
    ['darwin','/usr/bin/open'],['win32','D:\\Windows\\System32\\cmd.exe']]){
    const call=Promise.withResolvers()
    const opened=openDashboard(dashboard,{platform,timeout:1000,env:{SystemRoot:'D:\\Windows',LUMA_MAC_TOKEN:token},
      launch:(file,args,options)=>{call.resolve({file,args,options});return fakeChild()}})
    const {file,args,options}=await call.promise
    assert.equal(file,executable)
    assert.equal(options.shell,false)
    assert.equal(options.stdio,'ignore')
    assert.deepEqual(args.slice(0,-1),platform==='win32'?['/d','/c','start']:[])
    assert.ok(!JSON.stringify([file,args,options]).includes(token))
    assert.ok(!JSON.stringify([file,args,options]).includes(code))
    const link=args.at(-1)
    assert.match(link,/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/)
    assert.ok(!seen.has(link))
    seen.add(link)
    for(const headers of [{Host:'other.invalid'},{Origin:'https://other.invalid'},{'Sec-Fetch-Site':'cross-site'}]){
      const denied=await visit(link,headers)
      assert.equal(denied.status,404)
      assert.ok(!denied.headers.location)
    }
    assert.equal((await visit(link+'x')).status,404)
    assert.equal((await visit(link,{},'POST')).status,404)
    const result=await visit(link,{'Sec-Fetch-Site':'none'})
    assert.equal(await opened,true)
    assert.equal(result.status,302)
    assert.equal(result.headers.location,dashboard)
    assert.equal(result.headers['cache-control'],'no-store')
    assert.equal(result.headers['referrer-policy'],'no-referrer')
    // The first use has resolved the opening, and the address still answers alike until its time ends,
    // so the browser makes the second use of a code that another reader of the arguments used first.
    for(let again=0;again<2;again++){
      const repeat=await visit(link,{'Sec-Fetch-Site':'none'})
      assert.equal(repeat.status,302)
      assert.equal(repeat.headers.location,dashboard)
    }
    assert.equal((await visit(link,{Host:'other.invalid'})).status,404)
    assert.equal((await visit(link,{},'POST')).status,404)
    await delay(1200)
    await assert.rejects(visit(link))
  }
})

test('missing opener or abandoned handoff returns false without exposing a reusable endpoint',async()=>{
  for(const failure of ['throw','error','timeout']){
    let link
    const opened=await openDashboard(dashboard,{platform:'linux',timeout:100,launch:(file,[url])=>{
      link=url
      if(failure==='throw') throw new Error('opener unavailable')
      const child=fakeChild()
      if(failure==='error') queueMicrotask(()=>child.emit('error',new Error('failed to start')))
      return child
    }})
    assert.equal(opened,false)
    await assert.rejects(visit(link))
  }
})

async function launchFixture(t,{dir=temporary(t),open=()=>true}={}){
  const server=http.createServer((req,res)=>res.end('unrelated content'))
  const calls=[],codes=[]
  const mint=()=>{codes.push('example-code-'+String(codes.length).padStart(24,'0'));return codes.at(-1)}
  let connections=0
  server.on('connection',()=>connections++)
  const result=await launchCoordinator({dir,port:0,start:async()=>{
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    return {port:server.address().port,token,code:mint,close:()=>server.close()}
  },open:url=>{calls.push(url);return open()}})
  t.after(()=>{result.close?.();if(server.listening)server.close()})
  const reopen=()=>launchCoordinator({dir,port:server.address().port,
    start:()=>assert.fail('the existing profile should not be loaded'),
    open:()=>assert.fail('only the original coordinator can open a browser')})
  return {result,reopen,calls,codes,server,dir,get connections(){return connections}}
}

test('desktop relaunch wakes the original owner without sending credentials to disk or the occupied port',async t=>{
  const fixture=await launchFixture(t)
  assert.equal(fixture.result.status,'started')
  assert.equal(fixture.result.canReopen,true)
  const ipc=join(fixture.dir,'.launcher')
  const state=join(ipc,'status')
  const previous=readFileSync(state,'utf8')
  assert.equal(previous.includes(token),false)
  assert.equal(previous.includes(fixture.codes[0]),false)
  if(process.platform!=='win32'){
    assert.equal(statSync(ipc).mode&0o777,0o700)
    assert.equal(statSync(state).mode&0o777,0o600)
  }
  assert.deepEqual(await fixture.reopen(),{status:'reopened'})
  assert.equal(fixture.connections,0)
  // Each opening mints its own code. The app's token is in no address.
  assert.equal(new Set(fixture.codes).size,2)
  assert.deepEqual(fixture.calls,fixture.codes.map(minted=>'http://127.0.0.1:'+fixture.server.address().port+'/#code='+minted))
  assert.notEqual(previous,readFileSync(state,'utf8'))
  assert.deepEqual(readdirSync(ipc),['status'])
  // Replaying a stale trigger after rotation must not launch another window.
  writeFileSync(join(ipc,previous.slice(0,48)+'.open'),'',{mode:0o600})
  await new Promise(resolve=>setTimeout(resolve,260))
  assert.equal(fixture.calls.length,2)
  fixture.result.close()
  assert.ok(!readdirSync(ipc).includes('status'))
})

test('simultaneous desktop activations wait for one in-flight browser opening',async t=>{
  const {promise,resolve}=Promise.withResolvers()
  let count=0
  const fixture=await launchFixture(t,{open:()=>++count===1 || promise})
  const first=fixture.reopen()
  const second=fixture.reopen()
  try{
    // The marker stays present beyond the fallback tick. Neither watcher
    // activity nor another relaunch should dispatch a second browser.
    await new Promise(done=>setTimeout(done,650))
    assert.equal(fixture.calls.length,2)
  }finally{resolve(true)}
  assert.deepEqual(await Promise.all([first,second]),[{status:'reopened'},{status:'reopened'}])
  assert.equal(fixture.calls.length,2)
  assert.equal(fixture.connections,0)
})

test('stale launch records and unrelated listeners fail closed without probing the service',async t=>{
  const server=http.createServer()
  let connections=0
  server.on('connection',socket=>{connections++;socket.destroy()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const dir=temporary(t)
  const launch=()=>launchCoordinator({dir,port:server.address().port,timeout:150,
    start:()=>assert.fail('load profile'),open:()=>assert.fail('unverified dashboard')})
  assert.deepEqual(await launch(),{status:'busy'})
  assert.deepEqual(readdirSync(dir),[])
  const ipc=join(dir,'.launcher')
  mkdirSync(ipc,{mode:0o700})
  for(const record of ['a'.repeat(48)+':'+'b'.repeat(48)+'!',dashboard,'../another/path']){
    writeFileSync(join(ipc,'status'),record,{mode:0o600})
    assert.deepEqual(await launch(),{status:'busy'})
    assert.deepEqual(readdirSync(ipc),['status'])
  }
  assert.equal(connections,0)
})

test('failed desktop handoffs close on initial launch and remain retryable on relaunch',async t=>{
  const failed=await launchFixture(t,{open:()=>{throw Error('desktop unavailable')}})
  assert.deepEqual(failed.result,{status:'failed'})
  assert.equal(failed.server.listening,false)
  const steps=[true,false,true]
  const running=await launchFixture(t,{open:()=>steps.shift()})
  assert.deepEqual(await running.reopen(),{status:'failed'})
  assert.deepEqual(await running.reopen(),{status:'reopened'})
  assert.equal(running.calls.length,3)
  assert.equal(running.connections,0)
})

test('a public profile on Unix cannot be a desktop activation channel',{skip:process.platform==='win32'},async t=>{
  const dir=temporary(t)
  chmodSync(dir,0o755)
  const fixture=await launchFixture(t,{dir})
  assert.equal(fixture.result.canReopen,false)
  assert.deepEqual(readdirSync(dir),[])
})

test('a separate CLI process can request a reopen but receives only its outcome',async t=>{
  const fixture=await launchFixture(t)
  const code=[
    "const {launchCoordinator}=await import(process.argv[1])",
    "const fail=()=>{throw Error('Unexpected second launch')}",
    "const result=await launchCoordinator({dir:process.argv[2],port:Number(process.argv[3]),start:fail,open:fail})",
    'process.stdout.write(JSON.stringify(result))'
  ].join('\n')
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[
    '--input-type=module','--eval',code,new URL('../hub/portable.js',import.meta.url).href,
    fixture.dir,String(fixture.server.address().port)
  ],{timeout:4000,env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot,
      USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA}:{}})
  assert.equal(stderr,'')
  assert.deepEqual(JSON.parse(stdout),{status:'reopened'})
  assert.equal(fixture.calls.length,2)
  assert.equal(fixture.connections,0)
})
