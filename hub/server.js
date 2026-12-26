import {clipCapture} from './clip-capture.js'
import {manageSession} from './session-manage.js'
import {TerminalSessions,terminalOp} from './terminal.js'
import {availableTerminal} from './tmux-client.js'
import {assertNotMoving,certificate,defaultHome,openDashboard,recordingKey} from './portable.js'
import {CloudTasks,carriedLines,coded,doorProblem,errorCode,openSend,site} from './cloud.js'
import {connectorPorts,inOrder,openEngine} from './cutover.js'
import {engineOf,stays as stayed} from './assembly.js'
import {firstStart} from './first-start.js'
import {startPage} from './start-page.js'
import {MachinePool} from './pool.js'
import {systemSampler} from './resources.js'
import {baseId,platformFor} from './coordinator.js'
import {hostStatus} from './host-status.js'
import {sessionInventory} from './session-inventory.js'
import {localSnapshot} from './state-sync.js'
import http from 'node:http'
import {requestBytes,tooMuch} from './reference-payload.js'
import {noteDocumentBytes,noteDocumentWrite} from '../web/note-lines.js'
import {ChatSessions} from './sessions.js'
import {createPairedHost} from './model-paired.js'
import {handleOrganizer} from './organizer.js'
import { Assistance } from './assist.js'
import {createPeople} from './people.js'
import { localAppTask } from './local-app-task.js'
import {windowsScreen} from './windows-screen.js'
import {macFrames} from './mac-frames.js'
import {macInput} from './mac-input.js'
import {inputOps} from './screen-interruption.js'
import {screenStream} from './screen-stream.js'
import {unlockHelper} from './screen-unlock.js'
import {parentPipe} from './parent-pipe.js'
import {dashboardCodes} from './dashboard-codes.js'
import {releasePage} from '../web/release.js'
import { parsePage } from '../web/routes.js'
import https from 'node:https'
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { homedir, networkInterfaces, release, userInfo } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, extname } from 'node:path'
import QRCode from 'qrcode'
import { BrowserAccess } from './browsers.js'
import {pageFiles} from './page-files.js'
import { LinkedMac } from './linked.js'
import {Pairing} from './pairing.js'
import { downloads } from './distribution.js'
import { outline } from './outline.js'
import { Schedules, unattended } from './schedules.js'
import { Goals } from './goals.js'
import {localModels} from './intelligence.js'
import {createUpdater} from './self-update.js'
import {createMachineUpdates} from './machine-updates.js'
import {createLoginItem} from './login-item.js'
import {universeRuntime} from './universe.js'
import {universeGraphLimit,universeOriginalLimit} from '../web/universe-crypto.js'
import { Hub, Problem, requireThat, secret } from './core.js'
import {patientFetch} from './model-wire.js'

const root = fileURLToPath(new URL('../',import.meta.url))
const nativePath = kind => join(root,'mac/bin/luma-'+kind)
function helper(kind) {
  const bin=nativePath(kind)
  if (process.platform!=='darwin' || !existsSync(bin)) return null
  return (payload,args=[],signal) => new Promise((resolve,reject)=>{
    const probe=args[0]==='--permissions'
    // A recording and an answer of the computer's own model take as long as they take, and come whole.
    const whole=kind==='transcribe' || kind==='intelligence'
    const child=execFile(bin,args,{signal,timeout:probe?2200:whole?0:40000,maxBuffer:probe?1024:64*1024*1024,env:{HOME:homedir(),PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}},(err,out)=>{
      if(probe && err) return reject(new Error('Permission check failed.'))
      try { resolve(JSON.parse(out)) }
      catch { reject(new Error(err?.killed?'Timed out. Check the device before retrying.':'Native helper unavailable.')) }
    })
    child.stdin.on('error',()=>{})
    child.stdin.end(probe?undefined:JSON.stringify(payload))
  })
}
async function screenPermissions(execute,signal) {
  try {
    const values=await execute({},['--permissions'],signal)
    if(values && Object.keys(values).length===3 &&
        ['screenRecording','accessibility','postEvent'].every(key=>Object.hasOwn(values,key) && typeof values[key]==='boolean')){
      const {screenRecording,accessibility,postEvent}=values
      return {screenRecording,accessibility,postEvent}
    }
  } catch { /* Don't surface helper or process diagnostics. */ }
  throw new Problem(503,'Could not verify Mac permissions.')
}
export function isTailscaleIPv4(ip) {
  const parts=ip.split('.')
  return parts.length===4 && parts.every(p=>/^(0|[1-9][0-9]{0,2})$/.test(p) && +p<=255) &&
    parts[0]==='100' && +parts[1]>=64 && +parts[1]<=127
}
let knownTailscale='',lastCheck=0
function isVerifiedTailscale(host) {
  if(Date.now()-lastCheck>30000) {
    lastCheck=Date.now()
    knownTailscale=''
    const cli=['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale'].find(existsSync)
    if(cli) try {
      knownTailscale=execFileSync(cli,['ip','-4'],{env:{...process.env,TAILSCALE_BE_CLI:'1'},timeout:1200,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
    } catch { /* A VPN address may belong to a different provider. */ }
  }
  return host===knownTailscale
}
export function interfaces() {
  const result=[]
  for (const [name,entries] of Object.entries(networkInterfaces())) for (const addr of entries) {
    if (addr.family==='IPv4' && !addr.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr.address))
      result.push({name,host:addr.address,kind:'lan'})
    else if(addr.family==='IPv4' && !addr.internal && isTailscaleIPv4(addr.address)) {
      if(isVerifiedTailscale(addr.address)) result.push({name:'Tailscale',host:addr.address,kind:'tailscale'})
      else if(/^(utun|tun|tailscale)/.test(name)) result.push({name:'VPN ('+name+')',host:addr.address,kind:'vpn'})
    }
  }
  return result.sort((a,b)=>Number(b.name==='en0')-Number(a.name==='en0'))
}
function listen(server,port,host) {
  return new Promise((resolve,reject)=>{
    const fail=err=>reject(err)
    server.once('error',fail)
    server.listen(port,host,()=>{server.off('error',fail);resolve(server.address().port)})
  })
}
// A note is longer than one request of the relay holds. From a page it comes whole, at most six bytes a character.
const noteRequestBytes=noteDocumentBytes*6+16384
async function body(req,{open=false,note=false,approvalOnly=false,door}={}) {
  const json=approvalOnly?/^application\/json(?:\s*;|$)/i:/^application\/json\b/i
  requireThat(json.test(req.headers['content-type']||''),415,'Please send JSON.')
  let raw='',size=0
  // Before a sign-in or a pairing a body is small. After it, it is what one request of a page or the portal holds.
  const most=open?16384:note?noteRequestBytes:requestBytes
  req.setEncoding('utf8')
  for await (const part of req) {
    size+=Buffer.byteLength(part)
    if(size>most) throw door?coded(413,'too_large'):new Problem(413,tooMuch)
    raw+=part
  }
  let value
  try { value=JSON.parse(raw||'{}') } catch { throw door?coded(400,'invalid_input'):new Problem(400,'Invalid JSON.') }
  if(door){
    if(!value || typeof value!=='object' || Array.isArray(value)) throw coded(400,'invalid_input')
    return value
  }
  requireThat(value && typeof value==='object' && !Array.isArray(value),400,'Expected an object.')
  if(approvalOnly) requireThat(size>0 && (!Object.keys(value).length || Object.keys(value).length===1 && value.scope==='chat'),400,'Review the original request without changes.')
  requireThat(size<=requestBytes || noteDocumentWrite(value),413,tooMuch)
  return value
}
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css',
  '.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'}
const pdfModules=new Map([['/pdf-core.js','pdf.min.mjs'],['/pdf-worker.js','pdf.worker.min.mjs']])
const security={
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy':'same-origin'
}

// Wrong secrets alone are counted: from the 61st of a minute an address is told to wait. A right request is
// never counted and never held up.
export function refusals(now=Date.now){
  let minute=0
  const counts=new Map()
  return (address,problem,pairing)=>{
    if(!(problem instanceof Problem) || !(problem.status===401 || pairing && problem.status===403)) return problem
    const current=Math.floor(now()/60000)
    if(current!==minute){minute=current;counts.clear()}
    const count=(counts.get(address)??0)+1
    counts.set(address,count)
    return count>60?new Problem(429,'Please wait a moment.'):problem
  }
}

export async function start({dir=process.env.LUMA_HOME||defaultHome(),hostPlatform=platformFor(),sample=systemSampler(dir),cloudSend,discoverOnLaunch=false,
  providerKey=helper('credentials'),providerFetch=patientFetch,
  port=9043,lanPort=9044,browserOrigin,releaseDir,token=secret(),instance=null,permissionsProof,linkKey=null,open=openDashboard,
  hosts=interfaces,execute,assistAdapter,think=helper('intelligence'),catalog,wrapKey=null,press=null}={}) {
  const useInstalledAction=execute===undefined
  if(useInstalledAction) execute=helper('action')
  const name=userInfo().username
  async function installed() {
    if(!execute || catalog) return catalog
    try {
      const result=await helper('action')({},['--catalog'])
      if(Array.isArray(result.apps) && Array.isArray(result.browsers)) return result
    } catch { /* unavailable without a native helper */ }
  }
  // No request reaches a route before the last part of the start has ended.
  let hub,pool,ai,nativeMac,assistance,packages,linked,goals,sessions,schedules,cloud,ENGINEHOST,lines,browsers
  const loginItem=createLoginItem()
  let capture,updater
  const timers=[]
  // (5) new Hub, and what stands on it. Nothing here is opened to a device.
  async function makeHub() {
    if (think) {
      try { if (!(await think({},['--check'])).available) think=null } catch { think=null }
    }
    const installedCatalog=await installed()
    hub=new Hub(dir,{hostPlatform,execute,catalog:installedCatalog,name:/^[a-z]{1,20}$/i.test(name)?name[0].toUpperCase()+name.slice(1):''})
    pool=hub.pool=new MachinePool(hub,{sample})
    if(process.platform==='darwin' && Number.parseInt(release())>=25) hub.transcribe=helper('transcribe')
    ai=hub.ai=localModels(hub,{keychain:providerKey,fetcher:providerFetch})
    nativeMac=hostPlatform==='macos' && !!instance && typeof permissionsProof==='string' && permissionsProof.length>=32
    if(assistAdapter===undefined){
      if(execute){
        const frames=nativeMac && useInstalledAction && macFrames(nativePath('action'),{
          onIdleExit:signal=>{
            if(hub.assistance?.session?.cancel.signal===signal) assistAdapter.onStop?.('capture')
          }
        })
        const inputs=nativeMac && useInstalledAction && macInput(nativePath('action'))
        assistAdapter=Object.assign((command,args,signal)=>
          frames && command.op==='frame' ? frames(signal,command.view) :
            inputs && (inputOps.has(command.op) || command.op==='release') ? inputs(command,signal) : execute(command,args,signal),
          {automation:hostPlatform==='macos'})
        if(nativeMac){
          if(useInstalledAction && existsSync(nativePath('action'))) assistAdapter.unlock=unlockHelper(nativePath('action'))
          assistAdapter.checkAccess=async signal=>{
            try{
              const {screenRecording,accessibility,postEvent}=await screenPermissions(execute,signal)
              return !signal.aborted && screenRecording && accessibility && postEvent
            }catch{return false}
          }
          assistAdapter.begin=async(_,signal)=>{
            const ok=await assistAdapter.checkAccess(signal)
            return {ok,permissionRequired:!ok}
          }
        }
      }
      else if(process.platform==='win32' && hostPlatform==='windows') assistAdapter=windowsScreen()
      else if(process.platform==='linux' && hostPlatform==='linux' && discoverOnLaunch){
        const {linuxScreen}=await import('./linux-screen.js')
        assistAdapter=await linuxScreen()
      }
    }
    if((nativeMac || hostPlatform==='linux' && discoverOnLaunch) && availableTerminal(hostPlatform))
      hub.terminal=new TerminalSessions(hostPlatform)
    assistance=hub.assistance=new Assistance(hub,assistAdapter)
    if(nativeMac && useInstalledAction) assistance.direct.stream=view=>screenStream(nativePath('action'),{view})
    packages=downloads(releaseDir|| (existsSync(join(root,'releases'))?join(root,'releases'):join(dir,'Installers')))
    linked=new LinkedMac(dir,hub)
    await linked.link.load({key:linkKey})
    // The link credential is sealed after the first start; without a key the file stays as it is.
    await linked.link.seal().catch(()=>console.error('Link: seal_failed'))
    assistance.attach(linked.link)
    assistance.link.isOwnerLink=id=>linked.ownerLink===id
    linked.ownerFound=()=>assistance.link.poll()
    goals=new Goals(hub,false)
    hub.goalRunner=goals
    // Whether this start looks into the home folder for installed programs (hub/installed.js).
    hub.discoverOnLaunch=discoverOnLaunch
    hub.pairedMachines=createPairedHost(hub)
    sessions=hub.sessions=new ChatSessions(hub)
    schedules=new Schedules(hub)
    cloud=new CloudTasks(hub,{goals,schedules,assistance},cloudSend)
    cloud.own=new Pairing(hub,cloud,{linked})
    cloud.people=createPeople({hub,cloud,assistance,site})
    // What the owner of a main computer paired from here loses full control where that computer refuses the link.
    linked.lost=id=>{
      cloud.dropIssuer(id)
      assistance.stopPaired(id)
      hub.save()
    }
    hub.publicNotes=cloud
    hub.universe=universeRuntime(hub,cloud,{keychain:providerKey})
    hub.workspaceOwner=id=>cloud.pairingOwner(id)
    hub.ownWeb=id=>cloud.engineOwner(id)
    // A paired device that counts as the owner's own, as for full control. One that is ticked for a person stays so.
    hub.ownDevice=id=>{
      const device=hub.data.devices.find(d=>d.id===id)
      return device?.accountId==='owner' && cloud.ownPairing(device)
    }
    hub.directViewer=id=>cloud.directViewer(id)
    capture=clipCapture(hub,linked.link)
    hub.workspacePool=id=>cloud.workspace.pool(hub.clipOwner(id))
    if(nativeMac && assistAdapter?.begin) assistance.trustEligible=d=>cloud.ownPairing(d)
    lastHost=hub.data.network
  }
  let scanned=Date.now()
  const networks=new Map()
  const opening=new Map()
  let lastHost=null,closed=false
  const selectedHosts=()=>new Set(hub.data.devices.filter(d=>d.platform!=='web'&&!d.cloudPin).map(d=>d.host).filter(Boolean))
  function closeLan(host) {
    const server=networks.get(host)?.server
    networks.delete(host)
    if(server) { server.close();server.closeIdleConnections() }
  }
  async function openLan(host) {
    requireThat(host && hosts().some(item=>item.host===host),409,'Choose a connected Wi-Fi or Tailscale address.')
    if(networks.has(host)) return networks.get(host)
    if(opening.has(host)) return opening.get(host)
    const task=(async()=>{
      const tls=certificate(dir)
      const server=https.createServer(tls.options,listener(false,host))
      const number=await listen(server,lanPort,host)
      if(closed) {server.close();throw new Error('Closed')}
      const info={host,server,url:'https://'+host+':'+number,pin:tls.pin}
      networks.set(host,info)
      return info
    })()
    opening.set(host,task)
    try {return await task}
    catch {throw new Problem(503,'Couldn’t start the selected listener. Check connectivity or port 9044.')}
    finally {opening.delete(host)}
  }
  function idle() {
    if(hub.invite?.expires<=Date.now()) hub.invite=null
    const keep=selectedHosts()
    if(hub.invite?.host) keep.add(hub.invite.host)
    for(const host of networks.keys()) if(!keep.has(host)) closeLan(host)
  }
  async function reconcile() {
    if(closed) return
    if(!browsers.loopback && browsers.origin && new URL(browsers.origin).hostname!==browsers.address()) browsers.close()
    if(hub.data.webOrigin && !browsers.loopback && !browsers.origin && !browsers.starting && browsers.address()){
      try {await browsers.open(hub.data.webOrigin)} catch{browsers.reason='Restart private access to use this Tailscale address.'}
    }
    idle()
    const required=selectedHosts()
    if(!required.size) return
    const connected=new Set(hosts().map(i=>i.host))
    for(const host of required) {
      if(!connected.has(host)) closeLan(host)
      else if(!networks.has(host)) {
        try {await openLan(host)} catch { /* Retry when the address returns. */ }
      }
    }
  }
  let releaseQR
  // The app's bearer, or a key that a dashboard code gave. Neither one opens a native route.
  const codes=dashboardCodes()
  const isOwner=header=>header==='Bearer '+token || !!header?.startsWith('Bearer ') && codes.owns(header.slice(7))
  const dashboard=code=>'http://127.0.0.1:'+port+'/#code='+code
  let pressed=0,pressing=false
  async function route(req,res,local,hostAddress) {
    const path=req.url
    const get=req.method==='GET'
    const browser=hostAddress==='browser'
    if (local) {
      const host='127.0.0.1:'+port
      requireThat(req.headers.host===host && (!req.headers.origin || req.headers.origin==='http://'+host),403,'Use the local dashboard address.')
      if (get && path==='/health') {
        if (instance) res.setHeader('X-Luma-Instance',instance)
        return {ok:true}
      }
      if(get && pdfModules.has(path)){
        const bytes=readFileSync(join(root,'node_modules','pdfjs-dist','build',pdfModules.get(path)))
        res.writeHead(200,{'Content-Type':types['.js'],'Content-Length':bytes.length,
          'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"})
        res.end(bytes)
        return
      }
    } else if(browser) {
      browsers.guard(req)
    }
    if(local || browser) {
      if(get && path.startsWith('/releases/')) return packages(path,res)
      const page=get && parsePage(path,browser)
      if(local && get && path==='/release-qr.png'){
        const png=await (releaseQR??=QRCode.toBuffer(releasePage,{margin:2,width:500,errorCorrectionLevel:'M'}))
        res.writeHead(200,{'Content-Type':'image/png','Content-Length':png.length})
        return res.end(png)
      }
      const filePath=local && page?.page==='install' && !page.guide?'/install-public.html':page?'/'+page.page+'.html':path
      if (get && (path==='/' || /^\/[\w.-]+\.(?:html|css|js|svg|woff2|png|webp)$/.test(filePath))) {
        const name=filePath==='/'?'index.html':filePath.slice(1)
        requireThat(!browser || pageFiles.includes(name),404,'File not found.')
        const file=join(root,'web',name)
        requireThat(existsSync(file),404,'File not found.')
        res.writeHead(200,{'Content-Type':types[extname(file)]})
        res.end(readFileSync(file))
        return
      }
    }
    if(!local){
      if(!browser) requireThat(req.socket.server===networks.get(hostAddress)?.server && !req.headers.origin,403,'Only paired apps can use this endpoint.')
    }
    if(local && path==='/v1/dashboard-key' && req.method==='POST'){
      const key=codes.redeem((await body(req,{open:true})).code)
      requireThat(key,401,'Open the dashboard again.')
      return {key}
    }
    if(local && path==='/v1/dashboard-code' && req.method==='POST'){
      const header=req.headers.authorization
      requireThat(isOwner(header),401,'Open the dashboard again.')
      await body(req)
      // A key passes its family on, so ending that family ends this code too.
      return {code:codes.mint({key:header.slice(7)})}
    }
    if(local && path==='/v1/dashboard-open' && req.method==='POST'){
      requireThat(hostPlatform!=='macos',404,'Unknown endpoint.')
      requireThat(req.headers.origin==='http://127.0.0.1:'+port,403,'Open the dashboard from its own page.')
      await body(req,{open:true})
      requireThat(!pressing && Date.now()-pressed>=10000,429,'Please wait a moment.')
      pressing=true
      pressed=Date.now()
      try{return {ok:Boolean(await open(dashboard(codes.mint())))}}
      finally{pressing=false}
    }
    const universe=/^\/v1\/(local-universe|universe)(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/.exec(path)
    if(local && path==='/v1/universe-spaces' && req.method==='POST'){
      requireThat(isOwner(req.headers.authorization),401,'Reopen the dashboard from Luma on this computer.')
      const {id,store,dataKey}=await hub.universe.local.connection()
      const linked=cloud.status.paired && hub.data.cloud?.universeAccount
      const linkedId=linked?linked.slice(0,8):undefined
      const ready=linked?await hub.universe.connection(baseId).then(()=>true,()=>false):false
      const {entry,recording}=await body(req,{})
      let entryLocal=false
      if(entry && linkedId){
        const {importUniverseKey,openUniverseGraph}=await import('../web/universe-crypto.js')
        const {row}=store.read()
        const graph=await openUniverseGraph(await importUniverseKey(dataKey),row)
        entryLocal=[graph,...(graph.universes||[])].some(space=>space.entries.some(value=>value.id===entry))
      }
      return {id,linkedId,ready,entryLocal,...(recording?{recordingKey:recordingKey(dir)}:{})}
    }
    if(local && ['/v1/universe-unlock','/v1/local-universe-unlock'].includes(path) && req.method==='POST'){
      requireThat(isOwner(req.headers.authorization),401,'Reopen the dashboard from Luma on this computer.')
      const {dataKey}=await (path.includes('local-universe')?hub.universe.local.connection():hub.universe.connection(baseId))
      res.setHeader('Cache-Control','no-store')
      return {dataKey}
    }
    if(local && universe){
      requireThat(isOwner(req.headers.authorization),401,'Reopen the dashboard from Luma on this computer.')
      const {method}=req,id=universe[2]
      requireThat(method==='GET' || method==='PUT' || id && method==='DELETE',405,'Unknown method.')
      const {store,verify}=await (universe[1]==='local-universe'?hub.universe.local.connection():hub.universe.connection(baseId))
      if(!id && get) return store.read()
      let data
      if(method==='PUT'){
        const type=id?'application/octet-stream':'application/json'
        requireThat(req.headers['content-type']===type,415,'Check the Universe content type.')
        // What a person keeps on this computer alone has no bound but its disk and memory.
        const max=universe[1]==='local-universe'?Infinity:id?universeOriginalLimit+28:universeGraphLimit+256
        let length=0
        const chunks=[]
        for await(const chunk of req){
          length+=chunk.length
          requireThat(length<=max,413,'This Universe upload is too large.')
          chunks.push(chunk)
        }
        data=Buffer.concat(chunks,length)
      }
      try{
        verify()
        if(id){
          if(method==='PUT') requireThat(data.length>=28,400,'Invalid Universe original.')
          const file=await store.original(method,id,data)
          verify()
          if(file){
            res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':file.length})
            res.end(file)
            return
          }
        }else{
          let value
          try{value=JSON.parse(data.toString())}catch{throw new Problem(400,'Invalid Universe update.')}
          await store.write(value)
          verify()
        }
        return {ok:true}
      }catch(error){
        if(error instanceof Problem) throw error
        throw new Problem(error?.status||503,'Universe storage is unavailable. Try again.')
      }
    }
    requireThat(get || req.method==='POST',405,'Unknown method.')
    const pair=!get && !local && path==='/v1/pair'
    const auth=req.headers.authorization
    // The local dashboard bearer and the public health instance alone are not enough here. Never put raw native permission results in shared state.
    const card=local && /^\/v1\/host\/card\/([\w-]+)$/.exec(path)
    if(card){
      const native=nativeMac && req.headers.origin===undefined && auth==='Bearer '+token+'.'+permissionsProof
      requireThat(native,403,'Open the Luma app.')
      const found=get && await ENGINEHOST.card(card[1])
      requireThat(found,404,'Unknown endpoint.')
      return found
    }
    if(local && ['/v1/host/permissions','/v1/host/trust','/v1/host/indicator','/v1/host/display-ready','/v1/host/app-task','/v1/host/dashboard-code','/v1/host/clip','/v1/host/clip-route'].includes(path)){
      requireThat(nativeMac && req.headers.origin===undefined && auth==='Bearer '+token+'.'+permissionsProof,
        403,'Check permissions from the Mac app.')
      if(path==='/v1/host/dashboard-code' && !get) return {code:codes.mint()}
      if(path==='/v1/host/permissions' && get) return screenPermissions(execute)
      if(path==='/v1/host/display-ready' && !get){
        const data=await body(req,{})
        requireThat(Object.keys(data).length===1 && typeof data.id==='string' &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.id),400,'Choose the current sharing session.')
        return assistance.displayReady(data.id)
      }
      if(path==='/v1/host/clip' && !get) return capture.text((await body(req,{note:true})).text)
      if(path==='/v1/host/clip-route' && !get) return capture.route()
      if(path==='/v1/host/app-task' && !get) return localAppTask(assistance,await body(req,{}))
      if(path==='/v1/host/trust'){
        if(get) return assistance.trustList()
        const change=await body(req,{})
        if(change.enabled){
          const grants=await screenPermissions(execute)
          requireThat(grants.screenRecording && grants.accessibility && grants.postEvent,409,'Check Mac permissions first.')
        }
        return assistance.setTrust(change)
      }
      if(path==='/v1/host/indicator' && !get) return assistance.confirmIndicator((await body(req,{})).id)
      throw new Problem(405,'Unknown method.')
    }
    if (local) requireThat(isOwner(auth),401,'Reopen the dashboard from Luma on this computer.')
    const self=local?baseId:pair?null:browser?browsers.authenticate(req):hub.authenticate(/^Bearer (.+)$/.exec(auth)?.[1]||'')
    // The carried call is on the paired listener alone.
    if(!get && path==='/v1/connector' && lines){
      const gone=new AbortController()
      const end=()=>gone.abort()
      res.once('close',end)
      if(res.destroyed) end()
      try{return await lines.direct({self,local,browser,req,signal:gone.signal})}
      finally{res.off('close',end)}
    }
    if(!get && path==='/v1/engine'){
      if(!local) throw coded(403,'not_owner')
      const sent=await body(req,{door:ENGINEHOST.door})
      // A request that closes ends a wait and nothing else.
      const gone=new AbortController()
      const end=()=>gone.abort()
      res.once('close',end)
      if(res.destroyed) end()
      try{return await ENGINEHOST.door.handle({surface:'app',peer:null,body:sent,signal:gone.signal})}
      catch(error){throw doorProblem(error)}
      finally{res.off('close',end)}
    }
    if(local && get && path==='/v1/host/status'){
      const native=nativeMac && req.headers['x-luma-host']===permissionsProof && !req.headers.origin
      if(native) assistance.observeDesktop(req.headers['x-luma-desktop-block'])
      if(native) await assistance.refreshPendingPermissions().catch(()=>{})
      const status=hostStatus(hub,assistance,linked)
      // Which of its own copies the Mac app watches for.
      if(native) status.clipboard=capture.wanted()
      if(native){ updater?.recording(req.headers['x-luma-recording']==='1'); status.quit=updater?.quit()===true }
      // Only the look that carries the word takes the wish: the app's other looks would drop it.
      const login=native?req.headers['x-luma-login']:undefined
      if(login!==undefined){
        loginItem.heard(login)
        const wish=loginItem.take()
        if(wish!==undefined) status.login=wish
      }
      // The programs that ask to use Luma, so that the app steps forward for them.
      if(native) status.asking=ENGINEHOST.door?.info()?.agents?.asking??[]
      if(native){
        const current=assistance.session
        const display=req.headers['x-luma-virtual-display']
        if(display!==undefined) pool.observeDisplay(display)
        const review=req.headers['x-luma-mac-permission-review']
        if(review!==undefined) pool.observeMacPermissions(review)
        // Pairing can change while the number of authorized accounts stays the same.
        status.screenPaired=assistance.accounts().includes('owner') && assistance.candidates().length>0 ||
          !!(assistance.link.enabled && assistance.linkedPairing())
        if(current && !current.remote && !current.nativeTask && !current.checking){
          if(current.active || current.trusted && !current.permissionRequired) status.trustedSession=current.id
          else if(!current.trusted) status.screenRequest=current.id
        }
      }
      return status
    }
    if(local && path.startsWith('/v1/linked/')){
      const op=path.slice('/v1/linked/'.length)
      if(!get && op==='clips') return linked.link.upload(req)
      if(get && /^clips\/[a-f0-9-]{36}$/.test(op)) return linked.link.download(op.split('/')[1],res)
      // Leaving a coordinator is an unpairing too: what its owner paired from here loses full control.
      if(!get && (op==='unpair' || op==='forget') && linked.link.info?.id){
        cloud.dropIssuer('linked:'+linked.link.info.id)
        assistance.stopPaired('linked:'+linked.link.info.id)
        hub.save()
      }
      return linked.handle(op,get?undefined:await body(req))
    }
    if(!get && path==='/v1/clips') return hub.files.upload(hub,self,req)
    if(get && /^\/v1\/clips\/[a-f0-9-]{36}$/.test(path)) return hub.files.download(hub,self,path.split('/')[3],res)
    const approval=local && !get && /^\/v1\/jobs\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/approve$/.exec(path)
    const data=get?{}:await body(req,{open:!!pair,note:path==='/v1/organizer',approvalOnly:!!approval})
    if(approval) return hub.approveOwn(self,approval[1],{outboundOnly:true,scope:data.scope})
    if (pair) {
      requireThat(!hub.invite?.cloudPin,403,'Create a direct invite first.')
      if(browser) return browsers.pair(data,req,res)
      requireThat(hub.invite?.host===hostAddress,403,'Open a new invite for this address.')
      return hub.pair(data)
    }
    if (!local) {
      hub.identity(self)
      if(!browser && get && path==='/v1/state' && hub.clipOwner(self).host!==hostAddress) {
        hub.clipOwner(self).host=hostAddress
        hub.save()
      }
    }
    if(local && get && path==='/v1/state' && Date.now()-scanned>120000) {
      scanned=Date.now()
      installed().then(items=>{if(items) hub.catalog=items})
    }
    if(local && path==='/v1/browser/status' && get) return browsers.status()
    if(local && get && path==='/v1/browser/release-qr') return {qr:await QRCode.toDataURL(releasePage,{margin:2,width:500,errorCorrectionLevel:'M'})}
    if(local && get && path==='/v1/browser/screen-qr'){
      // A public page destination only. No invitation, credentials or device identifiers.
      const url=site+'/workspace/remotes/desktops'
      return {url,qr:await QRCode.toDataURL(url,{margin:4,width:500,errorCorrectionLevel:'M'})}
    }
    if(local && get && path==='/v1/browser/qr'){
      requireThat(browsers.origin,409,'Enable Tailscale access first.')
      return {qr:await QRCode.toDataURL(browsers.origin+'/install',{margin:2,width:500,errorCorrectionLevel:'M'})}
    }
    if(local && !get && path==='/v1/browser/invite') return browsers.invite(data.accountId)
    if(local && !get && path==='/v1/browser/access'){
      if(data.enabled===true) {
        const result=await browsers.open(data.origin)
        hub.data.webOrigin=browsers.origin
        hub.save()
        return result
      }
      requireThat(data.enabled===false,400,'Choose a valid option.')
      browsers.close()
      delete hub.data.webOrigin
      hub.save()
      return {enabled:false}
    }
    if (!get && local && path==='/v1/accounts') {
      const result=hub.manage(data)
      if(data.op==='remove'){
        cloud.maintain()
        hub.data.assistAccounts=hub.data.assistAccounts.filter(id=>id!==data.accountId)
        hub.save()
      }
      idle()
      return result
    }
    if(!get && local && path==='/v1/people') return cloud.people.handle(data)
    if (!get && path==='/v1/assist') return assistance.handle(self,data)
    if (!get && path==='/v1/destinations') return hub.destination(self,data)
    if(!get && local && path==='/v1/cloud') return cloud.setup(data)
    if(!get && local && path==='/v1/pairing') return cloud.own.handle(data)
    if(!get && local && path==='/v1/session-manage') return manageSession(hub,self,data)
    if(!get && local && path==='/v1/terminal'){
      requireThat(terminalOp(data.op),400,'Choose a valid terminal action.')
      if(data.target!==baseId) return assistance.relay.direct(self,data.target,{op:data.op,ref:data.ref,...(data.input?{input:data.input}:{})})
      requireThat(hub.terminal,403,'Terminal unavailable.')
      return hub.terminal.local(hub,self,data)
    }
    if(!get && local && path==='/v1/inventory') return sessionInventory(hub,self,data)
    if (!get && path==='/v1/resources') {
      requireThat(!browser && !local,403,'Only paired machines can report capacity.')
      return pool.report(self,data)
    }
    if(!get && path==='/v1/placement') return pool.decide(self,data)
    if(!get && local && path==='/v1/pool') return pool.configure(self,data)
    if (!get && path==='/v1/shares') return hub.share(self,data)
    if(local && !get && path==='/v1/intelligence') return ai.settings(data)
    if(local && !get && path==='/v1/universe-classify')
      return hub.universe.classify(baseId,data.id,data.scope==='local',data.draft)
    if(local && !get && path==='/v1/universe-enrollment')
      return hub.universe.enrollment(baseId,data)
    if (get && path==='/v1/state'){
      const snapshot={...hub.state(self),intelligence:hub.intelligence(self),pool:pool.state(self),metrics:hub.providerLink?.usage(self),assistance:assistance.status(self),...(local?{cloud:cloud.status,linkedMac:linked.info,webOrigin:browsers.origin,unattended:[...unattended],addresses:hosts(),network:networks.has(lastHost)?lastHost:null,activeNetworks:[...networks.keys()],
      lanProblem:[...selectedHosts()].some(h=>!networks.has(h))?'A paired address is offline. Reconnect to Wi-Fi or Tailscale, or pair again.':''}:{})}
      const field=local?ENGINEHOST.door.info():null
      if(field) snapshot.engine=field
      // A linked computer reads here that this coordinator has v1.
      if(!local) snapshot.v1=true
      return local?localSnapshot(snapshot,req.headers['x-luma-snapshot']):snapshot
    }
    if (!get && path==='/v1/clipboard') return hub.clipboard(self,data)
    if(!get && local && path==='/v1/organizer'){
      const result=await handleOrganizer(hub,self,data)
      if(data.op==='draft' && data.checkLine===undefined) return {...result,recordingKey:recordingKey(dir)}
      return result
    }
    if (!get && local && path==='/v1/outline') return outline(hub,data)
    if (!get && path==='/v1/schedules') return schedules.handle(data,self)
    if (!get && path==='/v1/goals') return goals.handle(data,self)
    if (!get && path==='/v1/ask') return sessions.ask(self,data)
    if (!get && (path==='/v1/sessions' || path==='/v1/agent')){
      const agent=path==='/v1/agent'
      // engineWork of a second machine is a held read, as machineWatch is.
      const far=agent && data.op==='engineWork' && lines
      const answer=signal=>far?lines.work(self,data,signal):
        agent?hub.agentRequest(self,data,{signal}):sessions.handle(self,data,{signal})
      if(!far && data.op!==(agent?'machineWatch':'watch')) return answer()
      const controller=new AbortController()
      const cancel=()=>controller.abort()
      res.once('close',cancel)
      if(res.destroyed) cancel()
      try{return await answer(controller.signal)}
      finally{res.off('close',cancel)}
    }
    if (!get && /^\/v1\/jobs\/[\w-]+\/resolve$/.test(path)) return hub.resolve(self,path.split('/')[3],data)
    if (!get && path==='/v1/unpair') {
      const result=hub.unpair(local?data.id:self)
      if(local) cloud.maintain()
      if(browser) browsers.setCookie(res)
      setImmediate(idle)
      return result
    }
    if (!get && local && path==='/v1/edit') return hub.edit(data)
    if (!get && local && path==='/v1/invite') {
      const accountId=data.accountId??'owner'
      hub.account(accountId)
      if(data.cloud===true){
        const invite=await cloud.invite(accountId,data.browser)
        return {...invite,qr:await QRCode.toDataURL(invite.link,{margin:2,width:500,errorCorrectionLevel:'M'})}
      }
      const network=await openLan(data.host || hosts()[0]?.host)
      const {code,expires}=hub.createInvite(accountId,network.host)
      lastHost=network.host
      idle()
      const link='luma://pair?'+new URLSearchParams({url:network.url,pin:network.pin,code})
      const qr=await QRCode.toDataURL(link,{margin:2,width:500,errorCorrectionLevel:'M'})
      return {link,qr,expires}
    }
    if (!get && local && path==='/v1/invite/cancel') { hub.invite=null;cloud.cancelPairing();cloud.maintain();idle();return {ok:true} }
    // A paired device with a valid token never hears 401, 403 or 404 here, because an older Luma gives its link up at those.
    if(!local) throw Object.assign(new Problem(409,'Update Luma on that computer'),{code:'update_needed'})
    throw new Problem(404,'Unknown endpoint.')
  }
  const refused=refusals()
  function listener(local,hostAddress) {
    return async (req,res)=>{
      for (const [key,value] of Object.entries(security)) res.setHeader(key,value)
      res.setHeader('Content-Type','application/json')
      try {
        const response=await route(req,res,local,hostAddress)
        if (!res.headersSent && !res.writableEnded) res.end(JSON.stringify(response))
      } catch(thrown) {
        const e=refused(req.socket.remoteAddress,thrown,req.url==='/v1/pair')
        if (!res.headersSent) {
          res.statusCode=e instanceof Problem?e.status:500
          res.end(JSON.stringify({...errorCode(e),error:e instanceof Problem?e.message:'The hub couldn’t complete that request.'}))
        } else res.end()
      }
    }
  }
  // (6) The one engine over the folder. With open true the send puts no key in and needs none.
  async function openHost(first) {
    const ports=connectorPorts({cloud,data:()=>hub.data.cloud,site})
    updater=createUpdater({hub,dir,port,busy:()=>linked.machine.busy()})
    linked.updater=updater
    linked.login=loginItem
    pool.updates=createMachineUpdates({hub,updater,login:loginItem})
    const made={dir,hub,think,keychain:providerKey,fetcher:providerFetch,link:linked.madeLink,updater,updates:pool.updates}
    const engine=engineOf({hub,dir,start:first,made,wrapKey})
    ENGINEHOST=await openEngine({dir,engine:{...engine,...(press && {press}),connector:{...ports,send:openSend(cloud,ports.send)}},made,
      log:code=>console.error('Engine: '+code)})
    // An engine that did not open: the start page names the fault, each call of its door is refused, and nothing
    // of the hub is opened to a device or written.
    if(ENGINEHOST.fault!==null) throw new Error(ENGINEHOST.fault)
  }
  // (7) The adapters, the carried call and the work of a second machine.
  function adapt(first) {
    hub.adapters=ENGINEHOST.today
    // What was made before there was a sign-in record is held back, now that its rows can be read.
    cloud.holdEarlier()
    cloud.engine={door:ENGINEHOST.door,state:()=>ENGINEHOST.door.info()}
    lines=ENGINEHOST.outward?carriedLines({hub,outward:ENGINEHOST.outward,account:first.account}):null
    cloud.carried=lines
    linked.outward=ENGINEHOST.outward??null
  }
  // (8) the home network, the portal and linked computers. Nothing of it runs earlier, so no device sees an empty Luma.
  async function goOutside() {
    browsers=new BrowserAccess({hub,listener,listen,loopback:browserOrigin==='loopback',hosts,isTailscaleIPv4})
    await reconcile()
    if(browserOrigin==='loopback') await browsers.open()
    linked.poll()
    cloud.start()
    void cloud.own.report()
  }
  // (8) the clocks, last.
  function runClocks() {
    const sampling=setInterval(()=>pool.refresh(),5000)
    sampling.unref()
    const watchPeer=setInterval(()=>linked.poll(),4500)
    watchPeer.unref()
    const worker=setInterval(()=>{
      assistance.expire()
      cloud.maintain()
      goals.tick().catch(()=>console.error('Unable to persist goal progress.'))
    },1000)
    worker.unref()
    // What else of the account is near, as long as this Mac is signed in.
    const nearby=setInterval(()=>void cloud.own.report(),60000)
    nearby.unref()
    const cleanup=setInterval(reconcile,10000)
    cleanup.unref()
    timers.push(sampling,watchPeer,worker,nearby,cleanup)
    void updater.start()
  }
  // Everything that was made, whichever part the start reached.
  function shut() {
    updater?.close();hub?.terminal?.close();assistance?.close();sessions?.close();cloud?.close();browsers?.close()
    for(const timer of timers) clearInterval(timer)
    for(const host of networks.keys()) closeLan(host)
    return ENGINEHOST?.close()
  }
  const code=({ttl}={})=>codes.mint({ttl})
  // The start page is asked first for every request of the loopback listener.
  const answer=listener(true)
  let page=()=>false,startState=()=>({fault:null})
  // The owner's answer to 'Choose which computer stays' takes effect at the next start.
  function stays(req,res) {
    const host='127.0.0.1:'+port
    if(req.method!=='POST' || req.url!=='/v1/start/stays' || !['moved','host_moving','host_retired'].includes(startState().fault?.code) ||
       req.headers.host!==host || req.headers.origin && req.headers.origin!=='http://'+host || !isOwner(req.headers.authorization)) return false
    let text=''
    req.on('data',part=>{if(text.length<1024) text+=part})
    req.on('end',async()=>{
      let said=null
      try{
        const {answer,accept}=JSON.parse(text)
        const send=cloud?openSend(cloud,connectorPorts({cloud,data:()=>hub.data.cloud,site}).send):null
        said=await stayed({dir,wrapKey,send,answer,accept:accept===true})
      }catch{}
      res.writeHead(said?200:500,{...security,'Content-Type':'application/json'})
      res.end(JSON.stringify(said??{error:'Luma could not answer.'}))
    })
    return true
  }
  const local=http.createServer((req,res)=>{if(!stays(req,res) && !page(req,res)) answer(req,res)})
  let started
  try{
    started=await inOrder({
      // (1) Taken: EADDRINUSE, and the folder is not touched.
      port:async()=>port=await listen(local,port,'127.0.0.1'),
      // (2) /health and the start page.
      page:status=>{startState=status;page=startPage({port,instance,codes,status})},
      // (3) the mark of a move.
      moving(){mkdirSync(dir,{recursive:true,mode:0o700});assertNotMoving(dir)},
      // (4) the first start. The wrapping key goes to the first call of hostSecrets for engine.part/ and for engine/.
      first:onStep=>firstStart({dir,wrapKey,onStep}),
      hub:makeHub,engine:openHost,adapters:adapt,outside:goOutside,clocks:runClocks,
      ended:()=>closed
    })
  }catch(error){
    local.close()
    codes.close()
    throw error
  }
  // A part that runs is not cut: no later one begins, and what was made is closed when it has ended.
  let closing
  const close=()=>closing??=(closed=true,codes.close(),local.close(),local.closeIdleConnections(),started.ready.catch(()=>{}).then(shut))
  const ready=started.ready.then(()=>({hub,port,token,cloud,code,get browserURL(){return browsers.origin},close}))
  ready.catch(()=>{})
  return {port,token,code,ready,close}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  process.umask(0o077)
  const mac=process.env.LUMA_MAC==='1'
  const desktop=!mac && process.argv.includes('--open')
  const busy='Another Luma is still running, perhaps from before the update. End it or restart the computer, then open Luma again'
  const failed='Luma could not open the dashboard. Check the default browser and try again.'
  const running='Luma is running. Keep this terminal open to coordinate your machines.'
  // A fault of the start is on the start page. The log gets its code alone, and the hub stays up.
  const told=ready=>ready.catch(e=>console.error('Luma could not open: '+(/^[a-z][a-z0-9_]{0,39}$/.test(e?.message)?e.message:'unknown')))
  try {
    let stop
    if(desktop && ['win32','linux'].includes(process.platform)){
      const {launchCoordinator}=await import('./portable.js')
      const result=await launchCoordinator({dir:process.env.LUMA_HOME||defaultHome(),start:options=>start({...options,discoverOnLaunch:true}),open:openDashboard})
      if(result.status==='started'){
        stop=result.close
        told(result.ready)
        console.log(running)
        if(!result.canReopen) console.warn('Automatic reopening is unavailable. Keep your dashboard tab open.')
      }else if(result.status==='reopened') console.log('Reopened your running Luma dashboard.')
      else {
        console.error(result.status==='busy'?busy:failed)
        process.exitCode=1
      }
    }else if(mac){
      // The bearer and the proof come over the pipe that the app holds: no other program can read them there.
      const pipe=parentPipe(process.stdin)
      const {token,proof,instance,linkKey,wrapKey}=await pipe.start()
      const app=await start({discoverOnLaunch:true,token,instance,permissionsProof:proof,
        linkKey:linkKey && Buffer.from(linkKey,'base64'),wrapKey,press:pipe.lines('press')})
      stop=()=>app.close()
      told(app.ready)
      pipe.ended(()=>{app.close();process.exit(0)})
    }else{
      const app=await start({discoverOnLaunch:true})
      stop=()=>app.close()
      told(app.ready)
      const address=options=>'http://127.0.0.1:'+app.port+'/#code='+app.code(options)
      // A log or a redirected output keeps what it is given, so only a terminal is shown a code.
      if(!desktop) console.log(process.stdout.isTTY?'Open Luma once within 10 minutes: '+address({ttl:600000})
        :'Luma is running. Start it with --open to open the dashboard.')
      else if(await openDashboard(address())) console.log(running)
      else {app.close();console.error(failed);process.exitCode=1}
    }
    if(stop) for (const event of ['SIGTERM','SIGINT']) process.once(event,()=>{stop();process.exit(0)})
  } catch(e) {
    console.error(e.code==='EADDRINUSE'?busy:desktop?failed:e.message)
    process.exitCode=1
    // A pipe that is being read would keep a hub that never started alive.
    if(mac) process.exit(1)
  }
}
