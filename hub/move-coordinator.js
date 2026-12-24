// Local, stopped-profile maintenance only. There is no remote write route,
// file transport or credential export. The owner restores a private backup.
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {createServer} from 'node:net'
import {openSync,closeSync,readSync,lstatSync,mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {defaultHome} from './portable.js'
import {baseId} from './coordinator.js'
import {site} from './cloud.js'

const marker='coordinator-move.json'
const optional=['attachments','agent-workspaces','web-workspaces']
const tls=['hub.key','hub.pem']
const required=['luma.json',...tls]
const files=[...required,...optional]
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

export function assertNotMoving(dir){
  if(info(join(dir,marker))) throw new Error('Coordinator move in progress. Finish the move or cancel it on the original computer.')
}

// Never include this machine-local key in a coordinator transfer. It is
// readable only in the native owner's authenticated local Notes draft.
export function recordingKey(dir){
  const path=join(dir,'.recording-local')
  try{
    if(!info(path)) writeFileSync(path,randomBytes(32),{mode:0o600,flag:'wx',flush:true})
    const stat=info(path)
    if(!stat.isFile() || stat.nlink!==1 || stat.size!==32 || !privateToUser(stat)) return
    return readFileSync(path).toString('base64url')
  }catch{ return undefined }
}

const info=file=>lstatSync(file,{throwIfNoEntry:false})
const privateToUser=stat=>process.platform==='win32'||(stat.uid===process.getuid() && !(stat.mode & 0o077))
class MoveError extends Error{}
function ensure(test,message){if(!test) throw new MoveError(message)}

// Bind a preparation to the complete stopped snapshot. The digest verifies
// completeness, not provenance. Only accept the owner's own trusted backup.
function fingerprint(root){
  const total=createHash('sha256'),buf=Buffer.alloc(128*1024)
  function visit(parts,depth=0){
    const path=join(root,...parts),stat=info(path)
    ensure(stat && depth<=64 && (process.platform==='win32' || stat.uid===process.getuid()),
      'Restore all files under your local account.')
    if(stat.isDirectory()){
      ensure(depth>0 || optional.includes(parts[0]),'Invalid coordinator profile.')
      for(const name of readdirSync(path).sort()) visit([...parts,name],depth+1)
      return
    }
    ensure(stat.isFile() && stat.nlink===1 && (depth>0 || required.includes(parts[0])),
      'Only regular files and folders are supported. Check for links or incomplete backups.')
    total.update(JSON.stringify([parts,stat.size])+'\n')
    const handle=openSync(path,'r')
    try{
      let bytes=0,n
      while((n=readSync(handle,buf,0,buf.length,null))>0){
        total.update(buf.subarray(0,n))
        bytes+=n
      }
      ensure(bytes===stat.size,'File changed. Stop all writers first.')
    }finally{closeSync(handle)}
  }
  for(const name of files) if(name===required[0] || info(join(root,name))) visit([name])
  return total.digest('hex')
}

function resetHost(data){
  // A pairing with another computer is not consent to grant local
  // capabilities on this one. Preserve users, cloud links and work history.
  data.network=null
  delete data.webOrigin
  data.assistAccounts=[]
  data.shares=(data.shares||[]).filter(s=>s.deviceId!==baseId)
  data.destinations=[]
  for(const row of data.devices){
    delete row.screenTrusted
    delete row.trustAgent
    if(!row.cloudPin) delete row.host
  }
  for(const s of data.schedules||[]){
    if(s.status==='paused'){s.autoRun=false;s.needsConsent=true}
  }
  data.profile={name:data.profile.name,clipSync:false,autoClip:false,autoMedia:false,intelligence:false}
  if(data.pool) delete data.pool.autoRun
  for(const key of ['agentSettings','featureRoutes','agentConnectors','chatRoute','linkAttempts','noteWriter','noteWriterPreference','screenLink','screenLinkTrust','terminalLink'])
    delete data[key]
}

export function move(dir,operation){
  ensure(['prepare','check','adopt','cancel'].includes(operation),'Choose prepare, check, adopt or cancel.')
  const root=info(dir),lock=join(dir,marker),file=join(dir,'luma.json')
  ensure(root?.isDirectory() && privateToUser(root),'Use an owner-only Luma profile on this computer.')
  const source=join(dir,'.move-source')
  const pending=info(lock)
  if(operation==='prepare') ensure(!pending,'Already prepared. Run check before continuing.')
  else ensure(pending?.isFile() && pending.nlink===1 && privateToUser(pending) && pending.size<2048,
    'No valid move is pending.')
  const digest=fingerprint(dir)
  const profile=JSON.parse(readFileSync(file,'utf8'))
  ensure(profile?.profile && Array.isArray(profile.devices) && Array.isArray(profile.jobs) &&
    profile.accounts?.some(a=>a.id==='owner' && a.role==='owner'),'Missing Constellation owner or incomplete profile.')
  const certificates=tls.filter(name=>info(join(dir,name)))
  ensure(certificates.length===2 || !certificates.length && !profile.devices.some(d=>!d.cloudPin && d.platform!=='web'),
    'Restore both direct pairing certificate files.')
  if(operation!=='prepare'){
    const stamp=JSON.parse(readFileSync(lock,'utf8'))
    ensure(stamp.version===1 && stamp.portal===site && stamp.digest===digest,
      'Backup is incomplete, has changed or belongs to another portal. Restore the complete matching backup.')
  }
  if(operation==='cancel'){
    const tag=info(source)
    ensure(tag?.isFile() && tag.nlink===1 && privateToUser(tag) && tag.size===64 && readFileSync(source,'utf8')===digest,
      'Cancel only on the original computer.')
    unlinkSync(lock)
    unlinkSync(source)
    return 'Preparation cancelled. Start the original only if no other copy ran.'
  }
  const blockers=readiness(profile).checks.filter(c=>!c.ok)
  ensure(!blockers.length,blockers.map(c=>c.label).join(' '))
  if(operation==='prepare'){
    writeFileSync(source,digest,{mode:0o600,flag:'wx',flush:true})
    try{writeFileSync(lock,JSON.stringify({version:1,digest,portal:site}),{mode:0o600,flag:'wx',flush:true})}
    catch(error){unlinkSync(source);throw error}
    return 'Coordinator stopped for transfer. Keep this copy offline. Use a trusted encrypted backup of only '+[marker,required[0],...certificates,...optional].join(', ')+'. Include optional folders if present.'
  }
  if(operation==='check') return 'Stopped profile verified. Use only one active coordinator.'
  const allowed=new Set([marker,...files])
  ensure(readdirSync(dir).every(name=>allowed.has(name)),
    'Use an empty destination restored with only the files listed at preparation. Never merge profiles.')
  resetHost(profile)
  const next=join(dir,'.adopt-'+randomUUID())
  writeFileSync(next,JSON.stringify(profile),{mode:0o600,flag:'wx',flush:true})
  renameSync(next,file)
  unlinkSync(lock)
  return 'Ready to start here. Keep the source offline. Review machines, permissions, AI and paused schedules before resuming work.'
}

export async function offlineMove(dir,operation,port=9043){
  // Hold the coordinator port throughout the operation. A launch agent
  // cannot race preparation or adoption and start serving a stale profile.
  const guard=createServer(socket=>socket.destroy())
  await new Promise((resolve,reject)=>{
    guard.once('error',()=>reject(new MoveError('Quit Luma and stop its recovery service on this computer first.')))
    guard.listen({host:'127.0.0.1',port,exclusive:true},resolve)
  })
  try{return move(dir,operation)}
  finally{guard.close()}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    ensure(process.argv.length===3,'Run the bundled Node with hub/move-coordinator.js prepare, check, adopt or cancel.')
    console.log(await offlineMove(process.env.LUMA_HOME||defaultHome(),process.argv[2]))
  }catch(error){
    console.error(error instanceof MoveError?error.message:'Coordinator move could not finish. Verify the stopped profile and private backup.')
    process.exitCode=1
  }
}
