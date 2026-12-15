// Only the visible native terminal owns the pty and keyboard. The hub sees
// numeric identities and a private one-shot handshake, never session contents.
import {execFile,spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {accessSync,constants,lstatSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {promisify} from 'node:util'

const tmuxPaths=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux']
const apple='/usr/bin/osascript'
const linux=[
  ['/usr/bin/gnome-terminal','--window','--'],
  ['/usr/bin/konsole','--separate','-e'],
  ['/usr/bin/xterm','-e']
]
const system={
  os:process.platform,env:process.env,run:promisify(execFile),wait,now:()=>performance.now(),
  installed(file){try{accessSync(file,constants.X_OK);return true}catch{return false}},
  launch(file,args,options){
    return new Promise((resolve,reject)=>{
      const child=spawn(file,args,{...options,stdio:'ignore'})
      child.on('error',reject)
      child.once('spawn',()=>{child.unref();resolve()})
    })
  }
}
function binaries(platform,io){
  if(platform!=='macos' && platform!=='linux') return
  const tmux=tmuxPaths.find(io.installed)
  if(!tmux || !['/bin/sh','/bin/sleep','/usr/bin/tty','/usr/bin/env'].every(io.installed)) return
  if(platform==='macos' && io.os==='darwin' && io.installed(apple) &&
     io.installed('/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal')) return {tmux,terminal:apple}
  if(platform!=='linux' || io.os!=='linux' || !(io.env.DISPLAY || io.env.WAYLAND_DISPLAY)) return
  const selected=linux.find(([file])=>io.installed(file) && (file!=='/usr/bin/xterm' || io.env.DISPLAY))
  if(selected) return {tmux,terminal:selected[0],flags:selected.slice(1)}
}
export function availableTerminal(platform,io=system){
  return !!binaries(platform,io)
}

const failure=(message,status=503)=>Object.assign(new Error(message),{status})
const stale=()=>failure('This tmux session changed. Refresh the session list.',409)
const denied=()=>failure('Terminal access ended. Request access again.',403)
const unavailable=()=>failure('Could not open a terminal. Check the desktop and Terminal permissions.')
const uncertain=()=>failure('Could not confirm detachment. Check the new terminal window.')
const numeric=/^[1-9]\d{0,11}$/
const pid=value=>/^[1-9]\d{0,9}$/.test(value) && +value>1 && +value<=2147483647
const sessionID=/^\$(?:0|[1-9]\d{0,9})$/
const sessionFormat='#{session_id}\t#{session_created}\t#{pid}\t#{version}'
const clientFormat='#{pid}\t#{client_pid}\t#{client_tty}\t#{client_created}\t#{session_id}\t#{session_created}'
const path='/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin'
const script=`on run argv
  set launchLine to "exec /bin/sh " & quoted form of (item 1 of argv)
  tell application id "com.apple.Terminal"
    set newTab to do script launchLine
    activate
    return tty of newTab
  end tell
end run`

// exec preserves the new shell's PID. No user paths, labels or commands
// enter either script. The one-use permit is issued after a new session
// check. -F evaluates a tmux format only. -N forbids server creation.
// -E and ignore-size keep the existing environment and client sizes.
function launcher(dir,tmux,id,created,server){
  return `set -eC
umask 077
cd ${dir}
[ -z "$TMUX" ] || exit 1
terminal=$(/usr/bin/tty)
printf '%s\\t%s\\n' "$$" "$terminal" > ready
n=0
while [ ! -f "allow.$$" ]; do
  [ -f ready ] && [ "$n" -lt 250 ] || exit 1
  n=$((n+1))
  /bin/sleep 0.1
done
cd /
exec /usr/bin/env -i PATH=${path} LANG=en_US.UTF-8 HOME="$HOME" TERM="$TERM" ${tmux} -N if-shell -F -t '${id}:' '#{==:#{pid}/#{session_id}/#{session_created},${server}/${id}/${created}}' "attach-session -E -f ignore-size -t '\\${id}'"
`
}

function marker(dir,platform,expected){
  const file=dir+'/ready'
  const info=lstatSync(file,{throwIfNoEntry:false})
  if(!info || !info.size) return
  if(!info.isFile() || info.nlink!==1 || info.size>80 || info.uid!==process.getuid()) throw unavailable()
  const row=readFileSync(file,'utf8').split('\t')
  const tty=row[1]?.replace(/\n$/,'')
  const valid=platform==='macos'?/^\/dev\/ttys\d{3,8}$/:/^\/dev\/pts\/(?:0|[1-9]\d{0,8})$/
  if(row.length!==2 || !pid(row[0]) || !valid.test(tty) || (platform==='macos' && tty!==expected)) throw unavailable()
  return {pid:row[0],tty}
}

async function windowFor(launch,dir,env,signal,io){
  const file=dir+'/start'
  if(launch.terminal===apple){
    const result=await io.run(apple,['-e',script,file],{env,signal,shell:false,encoding:'utf8',timeout:20000,maxBuffer:2048})
    return result.stdout.replace(/\n$/,'')
  }
  const gui={...env}
  for(const name of ['DISPLAY','XAUTHORITY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'])
    if(io.env[name]) gui[name]=io.env[name]
  await io.launch(launch.terminal,[...launch.flags,'/bin/sh',file],{shell:false,env:gui,cwd:'/'})
}

export async function openTerminal({platform,id,created,authorized,signal},io=system){
  if(typeof id!=='string' || !sessionID.test(id) || typeof created!=='string' || !numeric.test(created)) throw stale()
  const allowed=()=>{try{return !signal?.aborted && authorized()===true}catch{return false}}
  if(!allowed()) throw denied()
  const launch=binaries(platform,io)
  if(!launch) throw unavailable()
  const env={HOME:homedir(),PATH:path,LANG:'en_US.UTF-8'}
  const query=async(args,stop)=>{
    const {stdout,code,truncated}=await io.run(launch.tmux,['-N',...args],
      {shell:false,cwd:'/',env,signal:stop,timeout:1800,maxBuffer:2048,encoding:'utf8'})
    if(code || truncated || typeof stdout!=='string' || stdout.length>2048) throw unavailable()
    return stdout.replace(/\n$/,'')
  }
  const session=async()=>{
    const raw=await query(['display-message','-p','-t',id+':',sessionFormat],signal).catch(()=>{throw allowed()?stale():denied()})
    if(!allowed()) throw denied()
    const fields=raw.split('\t')
    if(fields.length!==4 || fields[0]!==id || fields[1]!==created || !pid(fields[2])) throw stale()
    // The L: client loop permits an atomic, server-side PID + tty check.
    const version=/^(\d+)\.(\d+)[a-z]?$/.exec(fields[3])
    if(!version || +version[1]<3 || (+version[1]===3 && +version[2]<4))
      throw failure('Attach needs tmux 3.4 or later. You can still list sessions.')
    return fields[2]
  }
  const server=await session()
  let started,identity
  async function lookup(){
    let row
    try{
      row=await query(['list-clients','-F',clientFormat,'-f','#{==:#{client_pid},'+started.pid+'}'])
    }catch(error){
      if(!error.killed && /^no server running/.test(error.stderr||'')) return
      throw uncertain()
    }
    if(!row) return
    const [host,processId,tty,time,target,born,...rest]=row.split('\t')
    if(rest.length || !pid(host) || !pid(processId) || !numeric.test(time) || !sessionID.test(target) || !numeric.test(born))
      throw uncertain()
    if(host!==server || processId!==started.pid || tty!==started.tty || (identity && identity!==time)) return
    return {time,matched:target===id && born===created}
  }
  async function release(){
    // A reused tty is never sufficient. The tmux server tests the entire
    // client identity before targeting this one tty in the same command queue.
    const fields='#{pid}/#{client_pid}/#{client_tty}/#{client_created}'
    const match=[server,started.pid,started.tty,identity].join('/')
    const condition='#{==:#{L:#{?#{==:'+fields+','+match+'},1,}},1}'
    try{
      if(!await lookup()) return
      await query(['if-shell','-F',condition,'detach-client -t '+started.tty])
      for(let n=0;n<5;n++){
        if(!await lookup()) return
        await io.wait(100)
      }
    }catch{}
    throw uncertain()
  }

  const dir='/tmp/luma-terminal-'+randomBytes(16).toString('hex')
  let made=false
  try{
    if(!allowed()) throw denied()
    mkdirSync(dir,{mode:0o700})
    made=true
    writeFileSync(dir+'/start',launcher(dir,launch.tmux,id,created,server),{flag:'wx',mode:0o600})
    const expected=await windowFor(launch,dir,env,signal,io)
    const deadline=io.now()+8000
    while(allowed() && io.now()<deadline && !(started=marker(dir,platform,expected))) await io.wait(75)
    if(!allowed()) throw denied()
    if(!started) throw unavailable()
    if(await session()!==server) throw stale()
    if(!allowed()) throw denied()
    const gate=dir+'/allow.'+started.pid
    writeFileSync(gate,'',{flag:'wx',mode:0o600})
    // Cancellation can race exec. Close the gate and still account for the
    // just-started client using independent reads that survive the abort.
    const end=io.now()+3500
    let cancelled=false
    while(io.now()<end){
      if(!cancelled && !allowed()){
        cancelled=true
        rmSync(gate,{force:true})
      }
      const client=await lookup().catch(()=>null)
      if(client){
        identity=client.time
        if(cancelled || !allowed() || !client.matched){
          await release()
          throw client.matched?denied():stale()
        }
        return monitor(allowed,signal,lookup,release)
      }
      await io.wait(90)
    }
    throw allowed()?unavailable():denied()
  }catch(error){
    if([403,409,503].includes(error?.status)) throw error
    throw allowed()?unavailable():denied()
  }finally{
    if(made) rmSync(dir,{force:true,recursive:true})
  }
}

function monitor(allowed,signal,lookup,release){
  const {promise:closed,resolve}=Promise.withResolvers()
  let done=false,timer,closing
  const finish=()=>{
    done=true
    clearTimeout(timer)
    signal?.removeEventListener('abort',stop)
    resolve()
  }
  function detach(){
    if(done) return closed
    if(!closing){
      clearTimeout(timer)
      closing=release().then(finish,error=>{
        closing=null
        schedule()
        throw error
      })
    }
    return closing
  }
  function stop(){detach().catch(()=>{})}
  function schedule(){
    if(done || closing) return
    timer=setTimeout(async()=>{
      if(!allowed()) return stop()
      try{
        const current=await lookup()
        if(done || closing) return
        if(!current) return finish()
        if(!current.matched || !allowed()) return stop()
      }catch{ /* Never detach a guessed client after a failed lookup. */ }
      schedule()
    },1500)
    timer.unref()
  }
  signal?.addEventListener('abort',stop,{once:true})
  if(allowed()) schedule()
  else stop()
  return {closed,detach}
}
