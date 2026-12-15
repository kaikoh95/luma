// All OS and tmux calls are intercepted. Only the disposable launch directory
// and its inert text files are real. No shell command or terminal starts here.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {existsSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {availableTerminal,openTerminal} from '../hub/tmux-client.js'

function fixture(platform='macos'){
  const mac=platform==='macos',controller=new AbortController()
  const tty=mac?'/dev/ttys007':'/dev/pts/8'
  const identity='150\t926\t'+tty+'\t1711000000\t$3\t1700000000\n'
  const f={controller,allowed:true,reads:0,clock:0,launches:[],queries:[],tty,identity,row:identity,
    session:'$3\t1700000000\t150\t3.5a\n',marker:'926\t'+tty+'\n'}
  const options={platform,id:'$3',created:'1700000000',authorized:()=>f.allowed,signal:controller.signal}
  const launch=(file,args,opts)=>{
    const start=args.at(-1)
    f.dir=dirname(start)
    f.launches.push({file,args,opts,script:readFileSync(start,'utf8'),
      mode:statSync(f.dir).mode&0o777,access:statSync(start).mode&0o777})
    if(f.marker) writeFileSync(f.dir+'/ready',f.marker,{flag:'wx',mode:0o600})
    if(f.denyWindow) throw Error('private system diagnostics')
    f.onWindow?.()
    return {stdout:f.tty+'\n'}
  }
  const io=f.io={
    os:mac?'darwin':'linux',env:{DISPLAY:':1',PATH:'/fixture/private',PRIVATE:'never',TMUX:'never'},
    wait:async ms=>{f.clock+=ms},now:()=>f.clock,
    installed:file=>file==='/usr/bin/tmux' || !file.endsWith('/tmux'),
    launch,
    async run(file,args,opts){
      if(file==='/usr/bin/osascript') return launch(file,args,opts)
      f.queries.push({file,args,opts})
      if(args[1]==='display-message'){
        f.reads++
        return {stdout:f.session}
      }
      if(args[1]==='list-clients'){
        f.permit ||= existsSync(f.dir+'/allow.926')
        if(f.beforeQuery) f.beforeQuery()
        if(f.error) throw Error('private system diagnostics')
        return {stdout:f.row}
      }
      if(args[1]==='if-shell'){
        if(!f.noDetach) f.row=''
        return {stdout:''}
      }
      throw Error('Unexpected adapter command')
    }
  }
  f.open=(override={})=>openTerminal({...options,...override},io)
  f.detaches=()=>f.queries.filter(x=>x.args[1]==='if-shell')
  f.clean=()=>assert.ok(!f.dir || !existsSync(f.dir))
  return f
}

test('only installed, visible native terminals on the matching OS are advertised',()=>{
  const mac=fixture().io,linux=fixture('linux').io
  assert.equal(availableTerminal('macos',mac),true)
  assert.equal(availableTerminal('linux',linux),true)
  assert.equal(availableTerminal('windows',linux),false)
  assert.equal(availableTerminal('macos',linux),false)
  assert.equal(availableTerminal('linux',{...linux,env:{}}),false)
  assert.equal(availableTerminal('linux',{...linux,installed:path=>!path.endsWith('/tmux')}),false)
  assert.equal(availableTerminal('macos',{...mac,installed:path=>path!=='/usr/bin/osascript'}),false)
})

test('closed consent and malformed session identities never reach a terminal or tmux',async()=>{
  const f=fixture()
  for(const id of [3,'3','$3:','$03','$3\n','$3;other','X','$-1',['$3'],'$12345678901'])
    await assert.rejects(f.open({id}),{status:409})
  for(const created of [1700000000,'0','010','1.5','1\t2','1700000000\n','1;other',null])
    await assert.rejects(f.open({created}),{status:409})
  for(const authorized of [undefined,()=>false,()=>1,()=>{throw Error('no')}])
    await assert.rejects(f.open({authorized}),{status:403})
  f.controller.abort()
  await assert.rejects(f.open(),{status:403})
  assert.deepEqual(f.queries,[])
  assert.deepEqual(f.launches,[])
})

for(const platform of ['macos','linux']) test(platform+' opens an exact visible client, detaches only that client once',async()=>{
  const f=fixture(platform)
  const active=await f.open({title:'private',path:'/other',prompt:'never'})
  f.clean()
  assert.ok(f.permit)
  assert.equal(f.reads,2)
  assert.equal(f.launches.length,1)
  const {file,args,script,opts,mode,access}=f.launches[0]
  assert.equal(mode,0o700)
  assert.equal(access,0o600)
  assert.equal(opts.shell,false)
  assert.match(args.at(-1),/^\/tmp\/luma-terminal-[a-f0-9]{32}\/start$/)
  assert.doesNotMatch(JSON.stringify(f.launches),/private|never|\/other/)
  if(platform==='macos'){
    assert.equal(file,'/usr/bin/osascript')
    assert.equal(args[0],'-e')
    assert.match(args[1],/tell application id "com.apple.Terminal"/)
    assert.match(args[1],/set newTab to do script launchLine/)
    assert.match(args[1],/return tty of newTab/)
  }else{
    assert.equal(file,'/usr/bin/gnome-terminal')
    assert.deepEqual(args.slice(0,-1),['--window','--','/bin/sh'])
  }
  assert(script.includes(" -N if-shell -F -t '$3:' "))
  assert(script.includes('#{pid}/#{session_id}/#{session_created},150/$3/1700000000'))
  assert(script.includes("attach-session -E -f ignore-size -t '\\$3'"))
  assert.doesNotMatch(script,/new-session|kill-| -d\b|send-keys|capture-pane|run-shell/)
  await Promise.all([active.detach(),active.detach(),active.closed])
  await active.detach()
  assert.equal(f.detaches().length,1)
  const command=f.detaches()[0].args
  assert.deepEqual(command.slice(0,3),['-N','if-shell','-F'])
  assert(command[3].includes('#{pid}/#{client_pid}/#{client_tty}/#{client_created},150/926/'+f.tty+'/1711000000'))
  assert.equal(command[4],'detach-client -t '+f.tty)
  for(const {file,args,opts} of f.queries){
    assert.equal(file,'/usr/bin/tmux')
    assert.equal(opts.shell,false)
    assert.equal(args[0],'-N')
    assert(['display-message','list-clients','if-shell'].includes(args[1]))
    assert.equal(opts.env.TMUX,undefined)
    assert.equal(opts.env.PRIVATE,undefined)
    if(args[1]==='list-clients') assert.equal(args.at(-1),'#{==:#{client_pid},926}')
  }
})

test('unsupported servers, permission denial and stale metadata clean up without releasing the gate',async()=>{
  for(const change of [
    f=>{f.session=f.session.replace('3.5a','3.3a')},
    f=>{f.session=f.session.replace('$3','$4')},
    f=>{f.onWindow=()=>{f.session=f.session.replace('150','151')}},
    f=>{f.onWindow=()=>{f.session=f.session.replace('1700000000','1700000001')}},
    f=>{f.onWindow=()=>{f.allowed=false}},
    f=>{f.onWindow=()=>f.controller.abort()},
    f=>{f.denyWindow=true},f=>{f.marker=null},
    f=>{f.tty='/dev/ttys008'},f=>{f.marker='0\t/dev/ttys007\n'},
    f=>{f.marker='926\t/dev/ttys007;other\n'}
  ]){
    const f=fixture()
    change(f)
    await assert.rejects(f.open(),e=>[403,409,503].includes(e.status) && !e.message.includes('private'))
    assert.equal(f.queries.some(x=>x.args[1]!=='display-message'),false)
    f.clean()
  }
})

test('a vanished client or reused server, PID, tty or creation second is never a detach target',async()=>{
  for(const change of ['', '151\t', '\t927\t','/dev/ttys008','1711000001']){
    const f=fixture(),active=await f.open()
    const old=['150\t','\t926\t',f.tty,'1711000000'][['151\t','\t927\t','/dev/ttys008','1711000001'].indexOf(change)]
    f.row=change?f.row.replace(old,change):''
    await active.detach()
    await active.closed
    assert.equal(f.detaches().length,0)
  }
  const before=fixture()
  before.row=before.row.replace('926','927')
  await assert.rejects(before.open(),{status:503})
  assert.equal(before.detaches().length,0)
  before.clean()
})

test('abort during launch or while attached cleans up the exact client and resolves closed',async()=>{
  const f=fixture()
  f.beforeQuery=()=>f.controller.abort()
  await assert.rejects(f.open(),{status:403})
  assert.equal(f.detaches().length,1)
  f.clean()
  const next=fixture()
  const active=await next.open()
  next.controller.abort()
  await active.closed
  assert.equal(next.detaches().length,1)
  assert.equal(next.detaches()[0].opts.signal,undefined)
  const wrong=fixture()
  wrong.row=wrong.row.replace('$3','$4')
  await assert.rejects(wrong.open(),{status:409})
  assert.equal(wrong.detaches().length,1)
})

test('a failed read or missing confirmation never claims success and can be retried',async()=>{
  const f=fixture(),active=await f.open()
  f.error=true
  await assert.rejects(active.detach(),{status:503})
  assert.equal(f.detaches().length,0)
  f.error=false
  f.noDetach=true
  await assert.rejects(active.detach(),{status:503})
  f.noDetach=false
  await active.detach()
  await active.closed
})

test('natural terminal close and consent loss settle without touching another client',async()=>{
  const a=fixture(),b=fixture()
  const [one,two]=await Promise.all([a.open(),b.open()])
  assert.notEqual(a.dir,b.dir)
  a.row=''
  b.allowed=false
  let timer
  try{
    await Promise.race([Promise.all([one.closed,two.closed]),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('monitor did not settle')),4500)
    })])
  }finally{clearTimeout(timer)}
  assert.equal(a.detaches().length,0)
  assert.equal(b.detaches().length,1)
})
