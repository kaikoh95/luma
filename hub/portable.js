// Cross-platform Host startup. No external certificate tools or OS trust-store changes.
import {spawn} from 'node:child_process'
import {createHash,createPrivateKey,generateKeyPairSync,randomBytes,X509Certificate} from 'node:crypto'
import {closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,watch,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {createServer as createProbe} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {homedir} from 'node:os'
import {dirname,join,posix,win32} from 'node:path'
import forge from 'node-forge'

export function defaultHome({platform=process.platform,env=process.env,home=homedir()}={}){
  if(platform==='darwin') return posix.join(home,'Library','Application Support','Luma')
  if(platform==='win32'){
    const local=env.LOCALAPPDATA
    // Keep Host identity separate from the installed Windows companion's profile.
    return win32.join(local && win32.isAbsolute(local)?local:win32.join(home,'AppData','Local'),'Luma','Hub')
  }
  const data=env.XDG_DATA_HOME
  return posix.join(data && posix.isAbsolute(data)?data:posix.join(home,'.local','share'),'luma')
}

// Issue one self-signed server leaf. Native devices pin its exact DER bytes, so
// an address change never needs a replacement certificate or a public DNS name.
function issue(){
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{
    modulusLength:2048,
    privateKeyEncoding:{format:'pem',type:'pkcs8'},
    publicKeyEncoding:{format:'pem',type:'spki'}
  })
  const leaf=forge.pki.createCertificate()
  leaf.publicKey=forge.pki.publicKeyFromPem(publicKey)
  const serial=randomBytes(16)
  serial[0]=(serial[0]&0x7f)||1
  leaf.serialNumber=serial.toString('hex')
  leaf.validity.notBefore=new Date(Date.now()-5*60_000)
  leaf.validity.notAfter=new Date(leaf.validity.notBefore.getTime()+825*86_400_000)
  const name=[{name:'commonName',value:'Luma Local Hub'}]
  leaf.setSubject(name)
  leaf.setIssuer(name)
  leaf.setExtensions([
    {name:'basicConstraints',critical:true,cA:false},
    {name:'keyUsage',critical:true,digitalSignature:true,keyEncipherment:true},
    {name:'extKeyUsage',serverAuth:true},
    {name:'subjectAltName',altNames:[{type:7,ip:'127.0.0.1'}]}
  ])
  leaf.sign(forge.pki.privateKeyFromPem(privateKey),forge.md.sha256.create())
  return {key:privateKey,cert:forge.pki.certificateToPem(leaf)}
}

export function certificate(dir){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const keyPath=join(dir,'hub.key'),certPath=join(dir,'hub.pem')
  const keyFile=lstatSync(keyPath,{throwIfNoEntry:false})
  const certFile=lstatSync(certPath,{throwIfNoEntry:false})
  if(!keyFile && !certFile){
    const pair=issue()
    // Never overwrite another process's identity, even on simultaneous first runs.
    const options={flag:'wx',mode:0o600,flush:true}
    writeFileSync(keyPath,pair.key,options)
    writeFileSync(certPath,pair.cert,options)
  } else if(!keyFile?.isFile() || !certFile?.isFile()){
    throw new Error('Incomplete Luma identity. Restore the original hub.key and hub.pem together.')
  }
  const key=readFileSync(keyPath),cert=readFileSync(certPath)
  let leaf
  try {
    leaf=new X509Certificate(cert)
    if(!leaf.checkPrivateKey(createPrivateKey(key))) throw new Error()
  }catch{
    throw new Error('Luma could not verify its certificate and key. Restore the matching hub.key and hub.pem.')
  }
  const pin=createHash('sha256').update(leaf.raw).digest('hex')
  return {options:{key,cert,minVersion:'TLSv1.2'},pin}
}

function opener(platform,env){
  if(platform==='darwin') return ['/usr/bin/open']
  // Windows "start" delegates HTTP URLs to the registered browser. Disable
  // AutoRun. Its only operand is our generated numeric loopback URL and hex path.
  if(platform==='win32'){
    const root=env.SystemRoot||env.WINDIR||'C:\\Windows'
    return [win32.join(root,'System32','cmd.exe'),'/d','/c','start']
  }
  if(platform==='linux') return ['xdg-open']
}

// A browser opener can expose its arguments in a process listing. Pass only a
// short-lived local address. Never pass the dashboard code to a child. The address
// answers alike until its time ends, not once: a program that read the arguments
// and came first then has its code used a second time by the browser, which ends it.
export async function openDashboard(url,{platform=process.platform,env=process.env,launch=spawn,timeout=15_000}={}){
  const match=typeof url==='string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#code=[A-Za-z0-9_-]{32,128}$/.exec(url)
  if(!match || Number(match[1])>65535) return false
  const command=opener(platform,env)
  if(!command) return false
  const [executable,...args]=command
  const path='/'+randomBytes(24).toString('hex')
  return new Promise(resolve=>{
    let host,used=false,closed=false
    const server=createServer((request,response)=>{
      response.setHeader('Cache-Control','no-store')
      response.setHeader('Referrer-Policy','no-referrer')
      response.setHeader('Connection','close')
      response.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'")
      const site=request.headers['sec-fetch-site']
      if(request.method!=='GET' || request.url!==path || request.headers.host!==host ||
          request.headers.origin || (site && site!=='none')){
        response.writeHead(404).end()
        return
      }
      used=true
      response.writeHead(302,{Location:url}).end(()=>resolve(true))
    })
    function close(){
      if(closed) return
      closed=true
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      resolve(used)
    }
    // An opener that fails after the browser has come leaves the address its time.
    const failed=()=>{if(!used) close()}
    const timer=setTimeout(close,timeout)
    server.on('error',close)
    server.listen(0,'127.0.0.1',()=>{
      if(closed) return
      host='127.0.0.1:'+server.address().port
      const desktop={}
      for(const key of ['PATH','HOME','USER','LANG','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS',
        'XDG_RUNTIME_DIR','XDG_CURRENT_DESKTOP','XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_DATA_DIRS',
        'SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','PATHEXT']){
        if(env[key]!==undefined) desktop[key]=env[key]
      }
      try {
        const child=launch(executable,[...args,'http://'+host+path],{
          env:desktop,shell:false,stdio:'ignore',windowsHide:true,detached:true
        })
        child.once('error',failed)
        child.unref()
      }catch{close()}
    })
  })
}

// Check by binding, never connecting to an unknown listener. A second launch
// should not load, migrate or rewrite an already running coordinator's profile.
async function portBusy(port) {
  return new Promise((resolve,reject)=>{
    const probe=createProbe(socket=>socket.destroy())
    probe.once('error',e=>e.code==='EADDRINUSE'?resolve(true):reject(e))
    probe.listen({host:'127.0.0.1',port,exclusive:true},()=>probe.close(()=>resolve(false)))
  })
}

function privateEntry(path,directory=false){
  const stat=lstatSync(path,{throwIfNoEntry:false})
  if(!stat || (directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1)) return false
  // Windows inherits the per-user profile ACL. On Unix verify user and mode.
  return process.platform==='win32' || (stat.uid===process.getuid() && !(stat.mode&0o077))
}

function launchDirectory(dir,create=false){
  // Never accept a network share or a machine-wide Windows profile as IPC.
  if(process.platform==='win32'){
    const path=win32.resolve(dir)
    if(!/^[A-Za-z]:\\/.test(path) || ![homedir(),process.env.LOCALAPPDATA].some(root=>{
      if(!root) return false
      const rel=win32.relative(root,path)
      return rel && !rel.startsWith('..') && !win32.isAbsolute(rel)
    })) return
  }
  // Contract 6.2: a folder of v1's own. A Luma of before does not answer there, so its status is never an answer.
  const path=join(dir,'.launcher-v1')
  if(!privateEntry(dir,true)) return
  if(create) mkdirSync(path,{mode:0o700,recursive:true})
  if(privateEntry(path,true)) return path
}

// There is no URL, token or executable instruction in the activation files.
// The current owner publishes a fresh random challenge. A second --open only
// creates an empty marker for that challenge. Rotation prevents stale replays.
function readStatus(path){
  const file=join(path,'status')
  if(!privateEntry(file) || lstatSync(file).size!==98) return
  const text=readFileSync(file,'ascii')
  if(!/^[a-f0-9]{48}:[a-f0-9]{48}[+?!]$/.test(text)) return
  return {current:text.slice(0,48),previous:text.slice(49,97),result:text[97]}
}
function publish(path,current,previous,result){
  const temp=join(path,randomBytes(16).toString('hex')+'.tmp')
  try {
    writeFileSync(temp,current+':'+previous+result,{mode:0o600,flag:'wx'})
    renameSync(temp,join(path,'status'))
  } finally {rmSync(temp,{force:true})}
}

function listenForOpen(dir,open){
  const path=launchDirectory(dir,true)
  if(!path) return
  let current,marker,watcher,poll,opening=false,closed=false
  function arm(previous='0'.repeat(48),result='!'){
    current=randomBytes(24).toString('hex')
    marker=join(path,current+'.open')
    publish(path,current,previous,result)
  }
  function close(){
    closed=true
    watcher?.close()
    clearInterval(poll)
    try {
      if(readStatus(path)?.current===current) rmSync(join(path,'status'),{force:true})
      rmSync(marker,{force:true})
    }catch{}
  }
  async function requested(){
    if(closed || opening) return
    try {
      if(!privateEntry(marker) || lstatSync(marker).size!==0 ||
         launchDirectory(dir)!==path || readStatus(path)?.current!==current) return
      opening=true
      publish(path,current,current,'?')
      const ok=await open()
      if(closed) return
      rmSync(marker,{force:true})
      arm(current,ok?'+':'!')
    }catch{close()}
    finally{opening=false}
  }
  // A relaunch can create the empty marker before watchFile takes its
  // first sample. Watch the existing directory and also check for a marker
  // after coalesced or missed notifications. Keep exactly one watcher.
  try {
    watcher=watch(path,{persistent:false},(_,name)=>{
      if(!name || name===current+'.open') void requested()
    })
    watcher.on('error',()=>watcher.close())
  }catch{} // Filesystems without notifications still support polling.
  poll=setInterval(requested,500).unref()
  try {arm()}catch{close();return}
  return close
}

async function requestOpen(dir,timeout){
  const deadline=Date.now()+timeout
  let marker
  try {
    let path,status
    // Also cover a simultaneous first launch while the owner finishes startup.
    do {
      path=launchDirectory(dir)
      if(path && (status=readStatus(path))) break
      await delay(60)
    }while(Date.now()<deadline)
    if(!status) return 'busy'
    const nonce=status.current
    marker=join(path,nonce+'.open')
    try {writeFileSync(marker,'',{flag:'wx',mode:0o600})}
    catch(e){if(e.code!=='EEXIST' || !privateEntry(marker)) return 'busy'}
    let acknowledged=false
    do {
      await delay(60)
      status=readStatus(path)
      if(!status) return 'busy'
      if(status.previous!==nonce) continue
      if(status.result!== '?') return status.result==='+'?'reopened':'failed'
      acknowledged=true
    }while(Date.now()<deadline+(acknowledged?16000:0))
    return acknowledged?'failed':'busy'
  }catch{return 'busy'}
  finally { if(marker) try{rmSync(marker,{force:true})}catch{} }
}

// Only used by explicit desktop CLI launches. Neither a headless coordinator
// nor a native Mac launcher participates in this request channel.
export async function launchCoordinator({dir,port=9043,start,open=openDashboard,timeout=1800}){
  if(await portBusy(port)) return {status:await requestOpen(dir,timeout)}
  let app
  try {app=await start({dir,port})}
  catch(e){
    if(e.code==='EADDRINUSE') return {status:await requestOpen(dir,timeout)}
    throw e
  }
  let opening
  const show=()=>opening??=Promise.resolve().then(()=>open('http://127.0.0.1:'+app.port+'/#code='+app.code())).catch(()=>false).finally(()=>{opening=null})
  let stop
  try {stop=listenForOpen(dir,show)}catch{}
  const close=()=>{stop?.();app.close()}
  if(!await show()) {close();return {status:'failed'}}
  // The page is open while the hub still prepares: ready ends when it stands, or with the fault of the start.
  return {status:'started',close,canReopen:Boolean(stop),ready:app.ready}
}

// What a move has to find at rest, and the marks that a move leaves in a folder (Contract 6.6).
const describe=(checks)=>({ready:checks.every(c=>c.ok),checks})
export function readiness(data,{sharing=false,terminal=false,invite=false,hub=null}={}){
  const checks=[]
  function add(ok,label){checks.push({ok,label})}
  const count=(list,fn)=>(list||[]).filter(fn).length
  const jobs=count(data.jobs,r=>['running','pending'].includes(r.status))
  const chats=count(data.chatRuns,r=>['queued','running','waiting'].includes(r.state))
  // Contract 5.18, 8: with the new rows the lists of luma.json stand still, and the rows are counted.
  const way=hub?.adapters?.workflows
  const rows=kind=>way===undefined?data[kind]:way && !way.offline?way.rows(hub,kind,null):[]
  const goals=count(rows('goals'),r=>r.state==='active')
  const schedules=count(rows('schedules'),r=>r.status==='active')
  const timers=count(data.timers,r=>r.endsAt>Date.now())
  add(!jobs && !chats && !goals,jobs+chats+goals?'Finish active chats, requests and goals.':'No unfinished work')
  add(!schedules,schedules?'Pause active schedules ('+schedules+').':'Schedules paused or complete')
  add(!timers,timers?'Finish or cancel active timers ('+timers+').':'No active timers')
  add(!sharing && !terminal,sharing || terminal?'End screen sharing and detach terminals.':'Screen and terminal idle')
  add(!invite,invite?'Cancel the open pairing invitation or let it expire.':'No open pairing invitations')
  return describe(checks)
}

const moveMark='{"v1":true}'
const entry=file=>lstatSync(file,{throwIfNoEntry:false})
// A mark that cannot be read is not v1's own.
const ownMark=file=>{try{return readFileSync(file,'utf8')===moveMark}catch{return false}}
const ownEntry=stat=>process.platform==='win32'||(stat.uid===process.getuid() && !(stat.mode & 0o077))

// v1 passes over its own mark. Every other content, and .move-source, is a move of the earlier version, and the
// start stops before it reads anything else (Contract 6.1, THE OLD APP).
export function assertNotMoving(dir){
  const mark=join(dir,'coordinator-move.json'),stat=entry(mark)
  if(entry(join(dir,'.move-source')) || stat && !ownMark(mark)) throw new Error('moved')
  // The same step of the start, before anything else opens the folder: a move or a backup that was taken in.
  takeOver(dir)
}

// 'This computer stays' (Contract 6.6, THE OLD MARK): the mark of an old move goes, and nothing else. v1's own stays.
export function keepHere(dir){
  const mark=join(dir,'coordinator-move.json'),stat=entry(mark)
  if(stat && !ownMark(mark)) rmSync(mark)
  rmSync(join(dir,'.move-source'),{force:true})
}

// Never include this machine-local key in a coordinator transfer. It is
// readable only in the native owner's authenticated local Notes draft.
export function recordingKey(dir){
  const path=join(dir,'.recording-local')
  try{
    if(!entry(path)) writeFileSync(path,randomBytes(32),{mode:0o600,flag:'wx',flush:true})
    const stat=entry(path)
    if(!stat.isFile() || stat.nlink!==1 || stat.size!==32 || !ownEntry(stat)) return
    return readFileSync(path).toString('base64url')
  }catch{ return undefined }
}

// ---------------------------------------------------------------- Contract 6.6: HOUSEHOLD, and a move that came

const pick=(row,names)=>Object.fromEntries(names.filter(name=>row?.[name]!==undefined).map(name=>[name,row[name]]))
const rowsOf=(list,names)=>(Array.isArray(list)?list:[]).map(row=>pick(row,names))

// HOUSEHOLD, the part of luma.json that a move and a backup bring. Each field is named here, so that a device
// token, a hash of one, a registration, a link or relay credential and a TLS key never go along, whatever a row
// holds beside them.
export function householdOf(data){
  return {v:1,
    accounts:rowsOf(data.accounts,['id','role','name']),
    devices:rowsOf(data.devices,['id','accountId','name','platform','capabilities']),
    shares:rowsOf(data.shares,['deviceId','accountId','capabilities']),
    destinations:rowsOf(data.destinations,['sender','action','target']),
    timers:rowsOf(data.timers,['id','endsAt','seconds']),
    jobs:rowsOf(data.jobs,['id','from','fromAccountName','fromDeviceName','target','text','action','value','status','result','createdAt']),
    settings:{profile:pick(data.profile,['name','clipSync','autoClip','autoMedia','intelligence']),
      ...(data.clipRetention?{clipRetention:data.clipRetention}:{})}}
}

// What the new computer takes of it. Members, timers and settings are in force at once. A device is no device of
// this computer until it pairs again: it waits under household with its name and its People grants, and so do the
// destinations and the jobs that name it.
function takeHousehold(data,household,at){
  const list=name=>Array.isArray(household[name])?household[name]:[]
  const known=new Set((data.accounts||[]).map(row=>row.id))
  data.accounts=[...(data.accounts||[]),...list('accounts').filter(row=>row.role==='member' && !known.has(row.id))]
  const ticking=new Set((data.timers||[]).map(row=>row.id))
  data.timers=[...(data.timers||[]),...list('timers').filter(row=>!ticking.has(row.id))]
  data.profile={...data.profile,...household.settings?.profile}
  if(household.settings?.clipRetention) data.clipRetention=household.settings.clipRetention
  const grants=id=>list('shares').filter(row=>row.deviceId===id).map(({accountId,capabilities})=>({accountId,capabilities}))
  // The old coordinator is a device like the others here: 'mac' names this computer from now on.
  const old={id:'mac',accountId:'owner',name:household.settings?.profile?.name||'The earlier computer',shares:grants('mac')}
  data.household={at,
    devices:[...list('devices'),...(old.shares.length?[old]:[])].map(row=>({...row,shares:row.shares||grants(row.id)})),
    destinations:list('destinations'),jobs:list('jobs')}
}

// A device that has paired again gets the People grants it had (Contract 6.6): device is its ID here, was the one
// it had on the earlier computer. It has to belong to the same account, and no grant goes to a member who is gone.
export function matchDevice(data,{device,was}){
  const waiting=data.household?.devices||[],old=waiting.find(row=>row.id===was)
  const now=(data.devices||[]).find(row=>row.id===device)
  if(!old || !now || now.accountId!==old.accountId) return false
  const members=new Set((data.accounts||[]).map(row=>row.id))
  const able=list=>Array.isArray(now.capabilities)?list.filter(name=>now.capabilities.includes(name)):list
  const back=old.shares.filter(row=>members.has(row.accountId))
    .map(row=>({deviceId:device,accountId:row.accountId,capabilities:able(row.capabilities||[])})).filter(row=>row.capabilities.length)
  data.shares=[...(data.shares||[]).filter(row=>row.deviceId!==device || !back.some(b=>b.accountId===row.accountId)),...back]
  data.household={...data.household,devices:waiting.filter(row=>row.id!==was)}
  return true
}

const read=path=>{try{return JSON.parse(readFileSync(path,'utf8'))}catch{return null}}
function flushDir(path){
  try{const handle=openSync(path,'r');try{fsyncSync(handle)}finally{closeSync(handle)}}catch{}
}

// The folder in which a move or a backup is taken in, beside the engine that runs (hub/assembly.js).
export const incomingFolder='engine.move'

// A move or a backup that was taken in whole stands in engine.move/ with its record at active. It takes the place of
// engine/, which is kept as engine-aside-<date>/ and never deleted. Then luma.json gets the workspace of the record
// and the HOUSEHOLD, in one save, and only after it household.json goes. Each step can be cut and is taken up by the
// next start.
export function takeOver(dir,{now=Date.now()}={}){
  const engine=join(dir,'engine'),came=join(dir,incomingFolder)
  if(read(join(came,'host.json'))?.phase==='active'){
    if(entry(engine)){
      const day='engine-aside-'+new Date(now).toISOString().slice(0,10)
      let aside=join(dir,day)
      for(let count=2;entry(aside);count++) aside=join(dir,day+'-'+count)
      renameSync(engine,aside)
    }
    renameSync(came,engine)
    flushDir(dir)
  }
  const waiting=join(engine,'household.json'),file=join(dir,'luma.json')
  if(!entry(waiting)) return
  const record=read(join(engine,'host.json')),data=entry(file)?read(file):{}
  // A file that cannot be read is left to the first start, which names the fault.
  if(!data || typeof record?.workspace!=='string' || typeof record.account!=='string') return
  data.v1={workspace:record.workspace,account:record.account,state:'cleaned',folder:data.v1?.folder??null}
  const household=read(waiting)
  if(household) takeHousehold(data,household,now)
  writeFileSync(file+'.next',JSON.stringify(data),{mode:0o600,flush:true})
  renameSync(file+'.next',file)
  flushDir(dirname(file))
  rmSync(waiting)
}
