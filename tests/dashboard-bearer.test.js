// The dashboard bearer, the codes that stand for it and the link key, over the real server. Everything is
// synthetic and lies in new temporary folders. No opener, browser, key store or live portal is reached.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {EventEmitter,once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import {createServer as probeServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {start} from '../hub/server.js'
import {openDashboard} from '../hub/portable.js'
import {MacLink} from '../hub/mac-link.js'

const root=fileURLToPath(new URL('../',import.meta.url))
const secretValue=()=>randomBytes(32).toString('base64url')

// Nothing started here may look at the home folder of the person at this machine.
const home=mkdtempSync(join(tmpdir(),'luma-bearer-home-'))
process.env.HOME=home
process.on('exit',()=>rmSync(home,{recursive:true,force:true}))

function temporary(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-bearer-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function request(origin,path,{data,headers={}}={}){
  const url=new URL(path,origin)
  assert.equal(url.hostname,'127.0.0.1')
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{agent:false,signal:AbortSignal.timeout(10000),method:data?'POST':'GET',
      headers:{...(data?{'Content-Type':'application/json'}:{}),...headers}},async res=>{
      try{
        const chunks=[]
        for await(const chunk of res) chunks.push(chunk)
        let json
        if(res.headers['content-type']?.startsWith('application/json')) try{json=JSON.parse(Buffer.concat(chunks))}catch{}
        resolve({status:res.statusCode,headers:res.headers,json})
      }catch(error){reject(error)}
    })
    req.on('error',reject)
    req.end(data?JSON.stringify(data):undefined)
  })
}
const bearer=value=>({Authorization:'Bearer '+value})

function keyStore(){
  const keys=new Map()
  return async({id,create})=>{
    if(create && !keys.has(id)) keys.set(id,randomBytes(32).toString('base64'))
    return {key:keys.get(id)}
  }
}

// start() in this process with every live path replaced.
async function hub(t,{dir,...own}={}){
  dir??=join(temporary(t),'hub')
  const providerKey=own.providerKey??keyStore()
  const nothing=async()=>[]
  const app=await start({dir,releaseDir:join(temporary(t),'downloads'),hostPlatform:'macos',port:0,lanPort:0,
    hosts:()=>[],execute:null,assistAdapter:null,think:null,catalog:{apps:[],browsers:[]},discoverOnLaunch:false,
    cloudSend:async()=>{throw new Error('No portal')},providerFetch:async()=>{throw new TypeError('No network')},
    sample:()=>({cpuPercent:10,cores:8,memoryTotalBytes:2**34,memoryAvailableBytes:2**33,diskTotalBytes:2**39,diskAvailableBytes:2**38}),
    agentOptions:{scanInstalled:nothing,scanCLI:nothing,scanApps:nothing,scanWorkers:nothing},
    token:secretValue(),instance:randomUUID(),permissionsProof:secretValue(),linkKey:null,open:async()=>true,
    ...own,providerKey})
  let open=true
  const close=()=>{if(open){open=false;app.close()}}
  t.after(close)
  const origin='http://127.0.0.1:'+app.port
  const call=(path,options)=>request(origin,path,options)
  const state=key=>call('/v1/state',{headers:bearer(key)}).then(res=>res.status)
  const redeem=code=>call('/v1/dashboard-key',{data:{code}})
  const mint=key=>call('/v1/dashboard-code',{data:{},headers:bearer(key)})
  return {app,dir,providerKey,origin,call,state,redeem,mint,close}
}

const portFree=port=>new Promise(resolve=>{
  const probe=probeServer()
  probe.once('error',()=>resolve(false))
  probe.listen({host:'127.0.0.1',port,exclusive:true},()=>probe.close(()=>resolve(true)))
})
async function needsPort(t){
  if(await portFree(9043)) return true
  t.skip('Port 9043 is taken, so this check did not run. Nothing on that port was touched.')
  return false
}

// hub/server.js as a child, with an environment of its own and nothing of this machine's.
function server(t,dir,env={}){
  const child=spawn(process.execPath,['--disable-sigusr1','hub/server.js'],{cwd:root,
    env:{PATH:'/usr/bin:/bin',HOME:home,LUMA_HOME:join(dir,'luma'),...env},stdio:['pipe','pipe','pipe']})
  const output={text:''}
  for(const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{output.text+=chunk})
  child.stdin.on('error',()=>{})
  const exited=once(child,'exit')
  const end=async()=>{
    const late=setTimeout(()=>child.kill('SIGKILL'),15000)
    try{return await exited}finally{clearTimeout(late)}
  }
  t.after(async()=>{child.kill('SIGKILL');await exited})
  return {child,output,end}
}
const startLine=linkKey=>({type:'start',token:secretValue(),proof:secretValue(),instance:randomUUID(),linkKey})

// Writes the line and waits until the health check names its instance. Only then does a bearer go there.
async function macHub(t,dir,line){
  const started=server(t,dir,{LUMA_MAC:'1'})
  started.child.stdin.write(JSON.stringify(line)+'\n')
  const until=Date.now()+20000
  for(;;){
    assert.equal(started.child.exitCode,null,'the hub ended: '+started.output.text.length+' bytes of output')
    const health=await request('http://127.0.0.1:9043','/health').catch(()=>null)
    if(health?.headers['x-luma-instance']===line.instance) return started
    assert.ok(Date.now()<until,'the hub did not come up with the instance of its start line')
    await delay(100)
  }
}

test('the real server.js as a child in Mac mode with a new LUMA_HOME: ps -Eww of its own process ID shows none of the four values, no start line ends it with 1, closing the pipe ends it with 0. Where port 9043 is taken the test says so and stops',
  {skip:process.platform!=='darwin' && 'ps -Eww is macOS only',timeout:90000},async t=>{
  if(!await needsPort(t)) return
  const dir=temporary(t)

  const silent=server(t,dir,{LUMA_MAC:'1'})
  silent.child.stdin.end()
  assert.equal((await silent.end())[0],1)

  const bad=server(t,dir,{LUMA_MAC:'1'})
  const {linkKey,...short}=startLine(null)
  bad.child.stdin.end(JSON.stringify(short)+'\n')
  assert.equal((await bad.end())[0],1)

  const line=startLine(randomBytes(32).toString('base64'))
  const {child,end}=await macHub(t,dir,line)
  const seen=execFileSync('/bin/ps',['-Eww','-p',String(child.pid),'-o','command='],{encoding:'utf8',timeout:10000})
  assert.ok(seen.includes('LUMA_HOME='),'ps shows the environment')
  for(const name of ['token','proof','instance','linkKey']) assert.ok(!seen.includes(line[name]),name+' is in the process list')
  assert.equal((await request('http://127.0.0.1:9043','/v1/state',{headers:bearer(line.token)})).status,200)
  child.stdin.end()
  assert.equal((await end())[0],0)
})

test('a key from a code opens the dashboard routes and no native route. A second use ends it. A new start refuses the old bearer and the old code. A paired client keeps its access over the restart',
  {timeout:60000},async t=>{
  const token=secretValue(),permissionsProof=secretValue()
  const first=await hub(t,{token,permissionsProof,browserOrigin:'loopback'})
  const {app,call,state,redeem,mint}=first

  const invite=await call('/v1/browser/invite',{data:{accountId:'owner'},headers:bearer(token)})
  const join_=new URLSearchParams(new URL(invite.json.link).hash.slice(1)).get('join')
  const browser=app.browserURL
  const paired=await request(browser,'/v1/pair',{data:{name:'Studio browser',platform:'web',
    capabilities:['clipboard'],code:join_},headers:{Origin:browser,'Sec-Fetch-Site':'same-origin'}})
  assert.equal(paired.status,200)
  const cookie=paired.headers['set-cookie'][0].split(';')[0]
  const asClient=origin=>request(origin,'/v1/state',{headers:{Cookie:cookie,'Sec-Fetch-Site':'same-origin'}})
  assert.equal((await asClient(browser)).status,200)

  const code=app.code()
  const given=await redeem(code)
  assert.equal(given.status,200)
  assert.equal(given.headers['cache-control'],'no-store')
  const {key}=given.json
  assert.notEqual(key,token)
  assert.equal(await state(key),200)
  for(const [path,data] of [['/v1/universe-spaces',{}],['/v1/local-universe-unlock',{}],['/v1/local-universe']])
    assert.notEqual((await call(path,{data,headers:bearer(key)})).status,401,path)

  for(const path of ['permissions','trust','indicator','display-ready','app-task','dashboard-code'])
    for(const value of [key,key+'.'+permissionsProof]){
      const res=await call('/v1/host/'+path,{data:{},headers:bearer(value)})
      assert.equal(res.status,403,'/v1/host/'+path)
    }
  const native=await call('/v1/host/dashboard-code',{data:{},headers:bearer(token+'.'+permissionsProof)})
  assert.equal(native.status,200)
  assert.equal((await redeem(native.json.code)).status,200)

  const another=(await redeem((await mint(key)).json.code)).json.key
  assert.equal(await state(another),200)
  const open=(await mint(key)).json.code
  // Used, unknown and missing codes answer alike.
  const refused=[]
  for(const bad of [code,'x'.repeat(43),undefined]) refused.push(await redeem(bad))
  for(const res of refused) assert.deepEqual([res.status,res.json],[401,refused[0].json])
  assert.equal(await state(key),401)
  assert.equal(await state(another),401)
  assert.equal((await redeem(open)).status,401)
  assert.equal((await mint(key)).status,401)

  const kept=(await redeem(app.code())).json.key
  const unused=app.code()
  first.close()
  const second=await hub(t,{dir:first.dir,providerKey:first.providerKey,browserOrigin:'loopback'})
  assert.equal(await second.state(token),401)
  assert.equal(await second.state(kept),401)
  assert.equal((await second.redeem(unused)).status,401)
  assert.equal((await asClient(second.app.browserURL)).status,200)
})

test('dashboard-open with hostPlatform linux and an open that only records: one call opens, another origin, none and a second call within 10 s are refused, and with macos it is 404. No test starts a real opener',
  async t=>{
  const opened=[]
  const open=async url=>{opened.push(url);return true}
  const linux=await hub(t,{hostPlatform:'linux',open})
  const press=(origin,at=linux)=>at.call('/v1/dashboard-open',{data:{},headers:origin?{Origin:origin}:{}})
  assert.equal((await press('http://other.invalid')).status,403)
  assert.equal((await press()).status,403)
  assert.equal(opened.length,0)
  const done=await press(linux.origin)
  assert.equal(done.status,200)
  assert.deepEqual(done.json,{ok:true})
  assert.equal(opened.length,1)
  const prefix=linux.origin+'/#code='
  assert.ok(opened[0].startsWith(prefix))
  assert.equal((await linux.redeem(opened[0].slice(prefix.length))).status,200)
  assert.equal((await press(linux.origin)).status,429)
  assert.equal(opened.length,1)

  const mac=await hub(t,{hostPlatform:'macos',open})
  assert.equal((await press(mac.origin,mac)).status,404)
  assert.equal(opened.length,1)
})

test('output that is no terminal holds no code',{timeout:60000},async t=>{
  if(!await needsPort(t)) return
  const {child,output,end}=server(t,temporary(t))
  const until=Date.now()+20000
  while(!output.text.includes('--open')){
    assert.equal(child.exitCode,null,'the hub ended')
    assert.ok(Date.now()<until,'no line says to start with --open')
    await delay(100)
  }
  assert.doesNotMatch(output.text,/#code=|#token=|[A-Za-z0-9_-]{43}/)
  child.kill('SIGTERM')
  await end()
})

test('with a sealed link file and its key in the start line the hub is linked, without it locked',{timeout:90000},async t=>{
  if(!await needsPort(t)) return
  const dir=temporary(t),profile=join(dir,'luma'),key=randomBytes(32)
  mkdirSync(profile,{mode:0o700})
  const file=join(profile,'mac-link.json')
  // A made-up peer at an address that nothing answers.
  writeFileSync(file,JSON.stringify({id:randomUUID(),name:'Studio Mac',accountName:'Mira',host:'10.255.255.254',
    port:9,pin:'a'.repeat(64),token:secretValue()}),{mode:0o600})
  const link=new MacLink(profile)
  await link.load({key})
  assert.deepEqual(await link.seal(),{ok:true})
  const sealed=readFileSync(file)
  for(const [linkKey,linked] of [[key.toString('base64'),true],[null,false]]){
    const line=startLine(linkKey)
    const {child,end}=await macHub(t,dir,line)
    const state=await request('http://127.0.0.1:9043','/v1/state',{headers:bearer(line.token)})
    assert.equal(state.status,200)
    assert.equal(state.json.linkedMac?.name??null,linked?'Studio Mac':null)
    child.stdin.end()
    assert.equal((await end())[0],0)
    assert.ok(sealed.equals(readFileSync(file)))
  }
})

test("a program takes the opener's address first, redeems the code and mints another key. Then the browser takes the same address: both keys are dead",
  async t=>{
  const address=Promise.withResolvers()
  const launch=(_,args)=>{address.resolve(args.at(-1));return Object.assign(new EventEmitter(),{unref(){}})}
  const linux=await hub(t,{hostPlatform:'linux',
    open:url=>openDashboard(url,{platform:'linux',env:{},launch,timeout:3000})})
  const pressed=linux.call('/v1/dashboard-open',{data:{},headers:{Origin:linux.origin}})
  const link=await address.promise
  const take=async()=>{
    const res=await request(link,link)
    assert.equal(res.status,302)
    return new URLSearchParams(new URL(res.headers.location).hash.slice(1)).get('code')
  }
  const code=await take()
  const first=(await linux.redeem(code)).json.key
  const second=(await linux.redeem((await linux.mint(first)).json.code)).json.key
  assert.equal(await linux.state(first),200)
  assert.equal(await linux.state(second),200)
  const again=await take()
  assert.equal(again,code)
  assert.equal((await linux.redeem(again)).status,401)
  assert.equal(await linux.state(first),401)
  assert.equal(await linux.state(second),401)
  assert.equal((await pressed).status,200)
})

test('the listener for paired browsers answers /local-key.js with 200, and every file that peer.js imports is on its list',
  async t=>{
  const {app}=await hub(t,{browserOrigin:'loopback'})
  const source=readFileSync(join(root,'web/peer.js'),'utf8')
  const imports=[...source.matchAll(/(?:from\s*|import\s*\(?\s*)['"]\.\/([\w.-]+\.js)['"]/g)].map(match=>match[1])
  assert.ok(imports.length)
  for(const name of new Set(['local-key.js',...imports]))
    assert.equal((await request(app.browserURL,'/'+name)).status,200,name)
})
