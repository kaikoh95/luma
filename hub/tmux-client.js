// One control client per attached session. Suppress background output and
// request only the current visible pane. No pty, shell, logs or scrollback.
import {execFile,spawn} from 'node:child_process'
import {accessSync,constants} from 'node:fs'
import {homedir} from 'node:os'
import {promisify} from 'node:util'

const paths=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux']
const system={
  os:process.platform,run:promisify(execFile),spawn,
  installed(file){try{accessSync(file,constants.X_OK);return true}catch{return false}}
}
function binary(platform,io){
  if(platform==='macos' && io.os==='darwin' || platform==='linux' && io.os==='linux')
    return paths.find(io.installed)
}
export const terminalBinary=platform=>binary(platform,system)
export function availableTerminal(platform,io=system){
  return !!binary(platform,io)
}

// web/session-view.js holds the same sentence: the page knows an old tmux by it.
export const oldTmux='This computer needs tmux 3.4 or later to attach.'
const failure=(message,status=503)=>Object.assign(new Error(message),{status})
const stale=()=>failure('This tmux session changed. Refresh the session list.',409)
const changed=()=>failure('The pane changed or input is unavailable. Refresh the terminal before typing.',409)
const denied=()=>failure('Terminal access ended. Request access again.',403)
const unavailable=()=>failure('Lost the tmux connection. Check the session before trying again.')
const invalid=()=>failure('Send one supported key or printable text up to 512 bytes.',400)
const pid=value=>/^[1-9]\d{0,9}$/.test(value) && +value>1 && +value<=2147483647
const paneID=/^%(?:0|[1-9]\d{0,9})$/
const sessionFormat='#{session_id}/#{session_created}/#{pid}/#{version}'
const ownerFormat='#{pid}/#{client_pid}/#{session_id}/#{session_created}'
const paneFormat=ownerFormat+'/#{pane_id}/#{pane_width}/#{pane_height}'
const cursorFormat='#{cursor_x}/#{cursor_y}/#{cursor_flag}'
// Share the exact vocabulary with both local and relayed request validation.
// Never interpolate modifier labels or raw key names supplied by a client.
const known=new Map([['BTab','BTab']])
const special=['Enter','Tab','BSpace','Escape','Home','End','Delete','Insert','PageUp','PageDown',
  'Up','Down','Left','Right',...Array.from({length:12},(_,i)=>'F'+(i+1))]
for(const prefix of ['','C-','M-','S-','C-M-','C-S-','M-S-','C-M-S-']){
  for(const name of special) known.set(prefix+name,prefix+name)
  // Some tmux versions type unrecognized names such as C-BSpace literally.
  // Use the conventional terminal bytes for those chords and reverse tab.
  const meta=prefix.includes('M-')
  if(prefix.includes('C-')){
    known.set(prefix+'BSpace',meta?'-H 1b 08':'-H 08')
    known.set(prefix+'Escape',meta?'-H 1b 1b':'-H 1b')
  }
  if(prefix.includes('S-')) known.set(prefix+'Tab',meta?'-H 1b 1b 5b 5a':'BTab')
}
for(const letter of 'abcdefghijklmnopqrstuvwxyz'){
  for(const prefix of ['C-','M-','C-M-']) known.set(prefix+letter,prefix+letter)
  known.set('M-'+letter.toUpperCase(),'M-'+letter.toUpperCase())
}
for(const digit of '0123456789') known.set('M-'+digit,'M-'+digit)
// Never pass punctuation through tmux's parser, even inside quotes. Only
// these fixed key combinations can generate control bytes from a key packet.
for(let code=33;code<127;code++){
  const char=String.fromCharCode(code)
  if(!/[a-z0-9]/i.test(char)) known.set('M-'+char,'-H 1b '+code.toString(16))
}
known.set('M-Space','-H 1b 20')
for(const [name,hex] of Object.entries({Space:'00','@':'00','[':'1b','\\':'1c',']':'1d','^':'1e',
  '_':'1f','/':'1f','?':'7f',2:'00',3:'1b',4:'1c',5:'1d',6:'1e',7:'1f',8:'7f'})){
  known.set('C-'+name,'-H '+hex)
  known.set('C-M-'+name,'-H 1b '+hex)
}
export const terminalKey=name=>known.has(name)
const nonprinting=/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u

// The only user-controlled bytes in the protocol are two-digit hex literals
// or a single fixed key name. No format expansion or tmux key bindings.
function encode(event){
  if(!event || Object.keys(event).length!==2 || !Object.hasOwn(event,'pane') ||
    typeof event.pane!=='string' || !paneID.test(event.pane)) throw invalid()
  if(Object.hasOwn(event,'key')){
    const command=known.get(event.key)
    if(!command) throw invalid()
    return command
  }
  const text=event.text
  if(!Object.hasOwn(event,'text') || typeof text!=='string' || !text || text.length>512 ||
    Buffer.byteLength(text)>512 || !text.isWellFormed() || nonprinting.test(text)) throw invalid()
  return '-H '+Buffer.from(text).toString('hex').match(/../g).join(' ')
}

// Clip around the cursor, preferring the most recent lines if hidden. The
// cap includes escaping, quotes, delimiters and the frame header itself.
function render({pane,width,height},start,cursor,source){
  if(!/^\d{1,6}\/\d{1,6}\/[01]$/.test(cursor)) throw unavailable()
  const [x,y,visible]=cursor.split('/').map(Number)
  const cols=Math.min(512,width),last=source.length-1
  let clipped=cols!==width || source.length!==height
  const controls=new RegExp(nonprinting,'gu')
  const lines=source.map(line=>{
    const clean=line.replace(controls,' ')
    const limit=width>cols?cols:cols*4
    if(clean.length<=limit) return clean
    clipped=true
    return clean.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'')
  })
  let top=visible?Math.max(0,Math.min(last,y-start)):last,bottom=top
  let budget=12*1024-160
  const cost=i=>Buffer.byteLength(JSON.stringify(lines[i]))+1
  budget-=cost(top)
  while(top>0 || bottom<last){
    if(top>0 && budget>=cost(top-1)) budget-=cost(--top)
    else if(bottom===last || budget<cost(bottom+1)) break
    if(bottom<last && budget>=cost(bottom+1)) budget-=cost(++bottom)
  }
  const show=visible && x<cols && y>=start+top && y<=start+bottom
  return {pane,lines:lines.slice(top,bottom+1),cols,rows:bottom-top+1,x:show?x:-1,y:show?y-start-top:-1,
    clipped:clipped || top>0 || bottom<last}
}

export async function openTerminal({platform,id,created,authorized,signal},io=system){
  if(typeof id!=='string' || !/^\$(?:0|[1-9]\d{0,9})$/.test(id) ||
    typeof created!=='string' || !/^[1-9]\d{0,11}$/.test(created)) throw stale()
  let revoked=false
  function allowed(){
    try{if(!revoked && !signal?.aborted && authorized()===true) return true}catch{}
    revoked=true
    return false
  }
  if(!allowed()) throw denied()
  const tmux=binary(platform,io)
  if(!tmux) throw unavailable()
  const options={cwd:'/',shell:false,env:{HOME:homedir(),LANG:'en_US.UTF-8',PATH:'/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin'}}
  let check
  try{
    check=await io.run(tmux,['-N','display-message','-p','-t',id+':',sessionFormat],
      {...options,signal,timeout:1800,maxBuffer:256,encoding:'utf8'})
  }catch{if(!allowed()) throw denied();throw stale()}
  if(!allowed()) throw denied()
  const [sid,born,server,version,...extra]=typeof check?.stdout==='string'?check.stdout.replace(/\n$/,'').split('/'):[]
  if(sid!==id || born!==created || !pid(server) || extra.length || check.code || check.truncated) throw stale()
  const v=/^(\d+)\.(\d+)[a-z]?$/.exec(version)
  if(!v || +v[1]<3 || (+v[1]===3 && +v[2]<4)) throw failure(oldTmux)

  // -F evaluates a format, never a shell command. Guard the attachment in
  // the server itself. -E and ignore-size preserve existing clients.
  const same='#{==:#{pid}/#{session_id}/#{session_created},'+server+'/'+id+'/'+created+'}'
  const attach="attach-session -E -f ignore-size,no-output -t '"+id+"'"
  let child
  try{
    child=io.spawn(tmux,['-N','-u','-C','if-shell','-F','-t',id+':',same,attach],{...options,stdio:['pipe','pipe','ignore']})
  }catch{throw unavailable()}
  const ready=Promise.withResolvers(),done=Promise.withResolvers()
  const owner=[server,child.pid,id,created].join('/')
  let joined=false,ending,pending,block,tail='',lastPane,busy=false,killTimer
  const monitor=setInterval(()=>{if(!allowed()) abort()},1000)
  monitor.unref()
  const timer=setTimeout(()=>stop(unavailable()),2000)
  function stop(error){
    if(ending) return
    ending=error
    clearTimeout(timer)
    clearInterval(monitor)
    signal?.removeEventListener('abort',abort)
    ready.reject(error)
    if(pending){
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    pending=block=lastPane=null
    tail=''
    // EOF or a blank control record detaches *only* this child. Never use
    // detach-client with a target that could be reused by a different user.
    if(child.exitCode==null && child.signalCode==null){
      try{child.stdin.end('\n')}catch{}
      killTimer=setTimeout(()=>{try{child.kill('SIGKILL')}catch{}},400)
      killTimer.unref()
    }
  }
  function abort(){stop(denied())}
  function guard(){
    if(!ending && !allowed()) abort()
    if(ending) throw ending
  }
  const lost=()=>stop(unavailable())
  child.once('error',lost)
  child.stdin.on('error',lost)
  child.stdout.on('error',lost)
  child.once('close',()=>{
    lost()
    clearTimeout(killTimer)
    done.resolve()
  })
  signal?.addEventListener('abort',abort,{once:true})
  if(!allowed()) abort()
  else if(!pid(child.pid)) lost()

  // Only one request is in flight. Frames have a fixed row count so even a
  // pane line that exactly matches a control protocol delimiter stays text.
  function line(value){
    if(block){
      if(block.remaining>0){
        block.lines.push(value)
        block.remaining--
        return
      }
      if(value==='%error '+block.tag) return lost()
      if(value!=='%end '+block.tag){
        if(block.remaining===0 || value.length>512 || block.lines.length) return lost()
        block.lines.push(value)
        return
      }
      const {lines}=block
      block=null
      const request=pending
      if(!request) return
      request.blocks.push(lines)
      const stalePane=request.blocks.length===2 && lines[0]==='stale'
      if(stalePane || request.blocks.length===request.count){
        clearTimeout(request.timer)
        pending=null
        if(stalePane){lastPane=null;request.reject(changed())}
        else request.resolve(request.blocks)
      }
    }else if(value.startsWith('%session-changed ')){
      if(value.split(' ',3)[1]!==id) return stop(stale())
      joined=true
      clearTimeout(timer)
      ready.resolve()
    }else if(value.startsWith('%exit')) lost()
    else if(value.startsWith('%begin ')){
      const tag=value.slice(7)
      if(!/^\d+ \d+ [01]$/.test(tag)) return lost()
      if(joined && (!pending || !tag.endsWith(' 1'))) return lost()
      block={tag,lines:[],remaining:pending?.blocks.length===2?pending.rows:undefined}
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data',chunk=>{
    if(ending) return
    if(pending && (pending.bytes+=Buffer.byteLength(chunk))>1024*1024) return lost()
    const lines=(tail+chunk).split('\n')
    tail=lines.pop()
    if(tail.length>262144) return lost()
    for(const value of lines){
      line(value)
      if(ending) return
    }
  })
  async function ask(command,count=1,rows){
    guard()
    const request=pending={...Promise.withResolvers(),timer:setTimeout(lost,1800),bytes:0,blocks:[],count,rows}
    try{child.stdin.write(command+'\n')}catch{lost()}
    const reply=await request.promise
    guard()
    return reply
  }
  async function status(){
    const [[answer]]=await ask("display-message -p '"+paneFormat+"/#{cursor_y}/#{client_flags}'")
    const [host,client,sid,born,pane,w,h,y,flags,...extra]=(answer||'').split('/')
    if([host,client,sid,born].join('/')!==owner){stop(stale());throw ending}
    if(!paneID.test(pane) || ![w,h].every(n=>/^[1-9]\d{0,4}$/.test(n)) || !/^\d{1,5}$/.test(y) ||
       +y>=+h || extra.length || !['control-mode','ignore-size','no-output'].every(f=>flags?.split(',').includes(f))){
      lost()
      throw ending
    }
    return {pane,width:+w,height:+h,y:+y}
  }
  try{
    await ready.promise
    await status()
    guard()
  }catch(error){stop(error);throw error}

  // if-shell -F evaluates the active pane of this very control client and
  // queues its guarded command in the same tmux command queue. The caller
  // cannot supply any target, option or raw command.
  const when=(fields,expected,command)=>"if-shell -F '#{==:"+fields+","+expected+"}' { "+command+" } { display-message -p stale }"
  async function exclusive(fn){
    guard()
    if(busy) throw failure('Wait for the current terminal update.',409)
    busy=true
    try{return await fn()}finally{busy=false}
  }
  return {
    closed:done.promise,
    detach(){stop(denied());return done.promise},
    frame:()=>exclusive(async()=>{
      lastPane=null
      const meta=await status()
      const {pane,width,height,y}=meta
      const rows=Math.min(height,256,Math.max(1,Math.floor(131072/width)))
      const start=Math.min(height-rows,Math.max(0,y-Math.floor(rows*0.75)))
      const command="display-message -p '"+cursorFormat+"' ; capture-pane -p -t "+pane+' -S '+start+' -E '+(start+rows-1)
      const [,cursor,lines]=await ask(when(paneFormat+'/#{pane_in_mode}',[owner,pane,width,height,0].join('/'),command),3,rows)
      const frame=render(meta,start,cursor[0],lines)
      guard()
      lastPane=pane
      return frame
    }),
    input:event=>exclusive(async()=>{
      const keys=encode(event)
      if(lastPane!==event.pane) throw changed()
      const match=ownerFormat+'/#{pane_id}/#{pane_dead}/#{pane_in_mode}/#{pane_input_off}/#{pane_synchronized}'
      const command='send-keys -t '+lastPane+' '+keys
      const [before,after]=await ask(when(match,owner+'/'+lastPane+'/0/0/0/0',command),2)
      if(before.length || after.length){lost();throw ending}
    })
  }
}
