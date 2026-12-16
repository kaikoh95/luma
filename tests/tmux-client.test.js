import assert from 'node:assert/strict'
import {test} from 'node:test'
import {EventEmitter} from 'node:events'
import {PassThrough,Writable} from 'node:stream'
import {setTimeout as wait} from 'node:timers/promises'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {execFileSync,spawn} from 'node:child_process'
import {availableTerminal,openTerminal,terminalKey} from '../hub/tmux-client.js'
import {terminalInput} from '../hub/terminal.js'

function fixture(platform='macos'){
  const controller=new AbortController(),stdout=new PassThrough(),child=new EventEmitter()
  const f={controller,stdout,child,allowed:true,queries:[],commands:[],detach:0,
    session:'$3/1700000000/150/3.5a\n',joined:'$3',
    status:'150/926/$3/1700000000/%7/80/3/1/control-mode,ignore-size,no-output',
    cursor:'2/1/1',rows:['one','two','']}
  const options={platform,id:'$3',created:'1700000000',authorized:()=>f.allowed,signal:controller.signal}
  let serial=0
  function block(body=[],flag=1){
    const tag='123 '+(++serial)+' '+flag
    return ['%begin '+tag,...body,'%end '+tag,''].join('\n')
  }
  function emit(command){
    if(!command){
      f.detach++
      child.exitCode=0
      child.emit('close',0)
    }else if(f.hold) f.release=()=>{f.hold=false;emit(command)}
    else if(f.error) stdout.write('%begin 123 6 1\nprivate diagnostic\n%error 123 6 1\n')
    else if(command.startsWith('display-message')) stdout.write(block([f.status]))
    else if(f.stale) stdout.write(block()+block(['stale']))
    else if(command.includes('capture-pane')){
      const out=Buffer.from(block()+block([f.cursor])+block(f.rows))
      stdout.write(out.subarray(0,out.length-18))
      stdout.write(out.subarray(out.length-18))
    }else stdout.write(block()+block())
    f.after?.(command)
  }
  const stdin=new Writable({write(buf,enc,done){
    const command=buf.toString().slice(0,-1)
    if(command) f.commands.push(command)
    queueMicrotask(()=>emit(command))
    done()
  }})
  Object.assign(child,{pid:926,stdin,stdout})
  f.io={
    os:platform==='macos'?'darwin':'linux',installed:file=>file==='/usr/bin/tmux',
    async run(file,args,options){
      f.queries.push({file,args,options})
      f.onCheck?.()
      return {stdout:f.session}
    },
    spawn(file,args,options){
      f.queries.push({file,args,options})
      if(f.spawnError) throw Error('private spawn error')
      queueMicrotask(()=>stdout.write(block([],0)+block([],0)+'%session-changed '+f.joined+' sample\n'))
      return child
    }
  }
  f.open=(override={})=>openTerminal({...options,...override},f.io)
  return f
}

test('embedded tmux requires installed matching desktop binary, no display or external terminal',()=>{
  const mac=fixture().io,linux=fixture('linux').io
  assert.equal(availableTerminal('macos',mac),true)
  assert.equal(availableTerminal('linux',linux),true)
  assert.equal(availableTerminal('windows',linux),false)
  assert.equal(availableTerminal('macos',linux),false)
  assert.equal(availableTerminal('linux',{...linux,installed:()=>false}),false)
})

test('malformed selectors and closed consent cannot start even a metadata read',async()=>{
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
})

for(const platform of ['macos','linux']) test(platform+' attaches to the exact existing server only and ends its own pipe once',async()=>{
  const f=fixture(platform),active=await f.open({title:'private',path:'/other',prompt:'never'})
  assert.equal(f.queries.length,2)
  const [probe,attach]=f.queries
  assert.deepEqual(probe.args.slice(0,5),['-N','display-message','-p','-t','$3:'])
  assert.deepEqual(attach.args.slice(0,7),['-N','-u','-C','if-shell','-F','-t','$3:'])
  assert.equal(attach.args[7],'#{==:#{pid}/#{session_id}/#{session_created},150/$3/1700000000}')
  assert.equal(attach.args[8],"attach-session -E -f ignore-size,no-output -t '$3'")
  for(const {file,args,options} of f.queries){
    assert.equal(file,'/usr/bin/tmux')
    assert.equal(options.shell,false)
    assert.equal(options.env.TMUX,undefined)
    assert.doesNotMatch(JSON.stringify(args),/private|never|\/other|new-session|detach-client|kill-|run-shell/)
  }
  await Promise.all([active.detach(),active.detach(),active.closed])
  await active.detach()
  assert.equal(f.detach,1)
  await assert.rejects(active.frame(),{status:403})
})

test('old tmux, reused identities, invalid flags and unconfirmed launches are rejected',async()=>{
  for(const change of [
    f=>{f.session=f.session.replace('3.5a','3.3a')},
    f=>{f.session=f.session.replace('$3','$4')},
    f=>{f.session=f.session.replace('150','150;extra')},
    f=>{f.joined='$0'},
    f=>{f.onCheck=()=>{f.allowed=false}},
    f=>{f.onCheck=()=>f.controller.abort()},
    f=>{f.spawnError=true},
    ...['150','926','1700000000','no-output','ignore-size','control-mode'].map(field=>f=>{f.status=f.status.replace(field,'wrong')})
  ]){
    const f=fixture()
    change(f)
    await assert.rejects(f.open(),e=>[403,409,503].includes(e.status) && !e.message.includes('private'))
    assert.ok(!f.commands.some(line=>line.includes('send-keys')))
  }
})

test('capture reads exactly visible rows, including blank and protocol-like text',async()=>{
  const f=fixture(),active=await f.open()
  // Startup 1,2, status 3,4, condition 5, cursor 6 and capture 7.
  f.rows=['%end 123 7 1','%exit','日本語\u001b\u0007\u202e👋']
  assert.deepEqual(await active.frame(),{pane:'%7',lines:['%end 123 7 1','%exit','日本語   👋'],x:2,y:1,rows:3,cols:80,clipped:false})
  assert.ok(f.commands.at(-1).includes('capture-pane -p -t %7 -S 0 -E 2'))
  f.rows=['one','','']
  for(const cursor of ['2/1/0','80/1/1','0/3/1']){
    f.cursor=cursor
    const frame=await active.frame()
    assert.deepEqual([frame.x,frame.y],[-1,-1])
    assert.deepEqual(frame.lines,['one','',''])
  }
  await active.detach()
})

test('large panes clip vertically around the cursor and fit the wire budget with JSON escaping',async()=>{
  const f=fixture(),active=await f.open()
  f.status=f.status.replace('80/3/1','512/400/230')
  f.rows=Array(256).fill('"\\'.repeat(1025))
  f.rows[192]='cursor'
  f.cursor='1/230/1'
  const frame=await active.frame()
  assert.ok(frame.clipped && frame.rows<=256 && frame.rows>0)
  assert.equal(frame.lines[frame.y],'cursor')
  assert.ok(frame.lines.every(l=>l.length<=2048))
  assert.ok(Buffer.byteLength(JSON.stringify(frame))<12288)
  f.status=f.status.replace('512/400/230','800/3/1')
  f.rows=['x'.repeat(511)+'🍎','','']
  f.cursor='777/1/1'
  const wide=await active.frame()
  assert.deepEqual([wide.cols,wide.x,wide.y,wide.clipped],[512,-1,-1,true])
  assert.equal(wide.lines[0],'x'.repeat(511))
  await active.detach()
})

test('only one exact framed pane receives a named key or literal printable UTF-8 bytes',async()=>{
  const f=fixture(),active=await f.open(),pane='%7'
  await assert.rejects(active.input({pane,key:'Enter'}),{status:409})
  await active.frame()
  const n=f.commands.length
  for(const event of [null,{}, {pane}, {pane:7,key:'Tab'},{pane:'%07',key:'Tab'}, {pane,key:'Enter',text:'x'},
    {pane,key:'F13'},{pane,key:'M-;;'},{pane,key:'C-a Enter'},{pane,key:'C-a\n'},{pane,key:'M-#{}'},{pane,key:'Enter\n'},{pane,key:'Enter',extra:'x'}, {pane,text:4},
    ...['','\r','\n','\t','\u001b','\u007f','\u0085','\u2028','\u202e','\ud800','界'.repeat(171)].map(text=>({pane,text}))])
    await assert.rejects(active.input(event),{status:400})
  await assert.rejects(active.input({pane:'%8',key:'Tab'}),{status:409})
  assert.equal(f.commands.length,n)
  for(const text of ['✦ 👩‍💻 ; " #{} $0 %exit \\', '🍎'.repeat(128)]){
    assert.equal(await active.input({pane,text}),undefined)
    const hex=f.commands.at(-1).match(/send-keys -t %7 -H ((?:[\da-f]{2} )+)}/)[1].replaceAll(' ','')
    assert.equal(Buffer.from(hex,'hex').toString(),text)
  }
  for(const key of ['Enter','Tab','BSpace','Escape','Up','Down','Left','Right','Home','End','Delete','C-c','C-d','C-l','C-a','C-z','M-f','M-B','M-1','C-M-w',
    'BTab','C-Left','S-Right','C-M-S-Up','Insert','PageUp','PageDown','F1','F12']){
    await active.input({pane,key})
    const sent=f.commands.at(-1)
    assert.ok(sent.includes('send-keys -t %7 '+key+' }'))
    assert.ok(sent.includes('#{pane_synchronized},150/926/$3/1700000000/%7/0/0/0/0}'))
  }
  f.stale=true
  await assert.rejects(active.input({pane,key:'Enter'}),{status:409})
  f.stale=false
  await assert.rejects(active.input({pane,key:'Enter'}),{status:409})
  await active.frame()
  await active.input({pane,key:'Enter'})
  await active.detach()
})

test('local and relayed key packets share one exact, parser-safe vocabulary',async()=>{
  const f=fixture(),active=await f.open()
  try{
    const {pane}=await active.frame()
    const send=async(key,operand)=>{
      const packet={pane,key}
      assert.equal(terminalKey(key),true,key)
      assert.equal(terminalInput(packet),true,key)
      await active.input(packet)
      const value=f.commands.at(-1).split('send-keys -t %7 ')[1].split(' } {')[0]
      assert.match(value,/^(?:[A-Za-z][A-Za-z0-9-]*|-H(?: [0-9a-f]{2})+)$/,key)
      if(operand) assert.equal(value,operand,key)
    }
    for(const name of ['Enter','Tab','BSpace','Escape','Home','End','Delete','Insert','PageUp','PageDown','F1','F12']){
      for(const prefix of ['C-','M-','S-','C-M-','C-S-','M-S-','C-M-S-']) await send(prefix+name)
    }
    for(let code=33;code<127;code++){
      const char=String.fromCharCode(code)
      if(!/[a-z0-9]/i.test(char)) await send('M-'+char,'-H 1b '+code.toString(16))
    }
    for(const [key,hex] of [['Space','00'],['@','00'],['[','1b'],['\\','1c'],[']','1d'],['^','1e'],['_','1f'],
      ['/','1f'],['?','7f'],['2','00'],['3','1b'],['4','1c'],['5','1d'],['6','1e'],['7','1f'],['8','7f']]){
      await send('C-'+key,'-H '+hex)
      await send('C-M-'+key,'-H 1b '+hex)
    }
    await send('M-Space','-H 1b 20')
    await send('S-Tab','BTab')
    await send('C-BSpace','-H 08')
    await send('C-M-S-Escape','-H 1b 1b')
    await send('M-S-Tab','-H 1b 1b 5b 5a')
    const count=f.commands.length
    for(const key of ['Space','a',';','@','M- ','M-;\n','C-\\;','M-#{pane_id}','C-Home ;', 'C-\x1b','C-Enter Enter',
      'M-S-C-Up','M-F0','S-F13','Cmd-c','D-a','-H 1b','__proto__','constructor',{},['C-a'],null]){
      assert.equal(terminalKey(key),false)
      assert.equal(terminalInput({pane,key}),false)
      await assert.rejects(active.input({pane,key}),{status:400})
    }
    assert.equal(f.commands.length,count)
    await active.input({pane,text:'M-;'})
    assert.match(f.commands.at(-1),/send-keys -t %7 -H 4d 2d 3b }/)
  }finally{await active.detach()}
})

test('no concurrent I/O, no late frame after revocation and no resumption on renewed authorization',async()=>{
  const f=fixture(),active=await f.open()
  const {pane}=await active.frame()
  f.hold=true
  const waiting=active.frame()
  await assert.rejects(active.input({pane,key:'Enter'}),{status:409})
  await assert.rejects(active.frame(),{status:409})
  f.allowed=false
  f.release()
  await assert.rejects(waiting,{status:403})
  f.allowed=true
  await assert.rejects(active.input({pane,key:'Enter'}),{status:403})
  await active.closed
  assert.equal(f.detach,1)
  assert.equal(f.commands.filter(c=>c.includes('send-keys')).length,0)
})

test('abort in flight, removal, exit, error or changed server settles once with no terminal diagnostics',async()=>{
  for(const action of [f=>f.controller.abort(),f=>f.stdout.write('%session-changed $4 other\n'),
    f=>f.stdout.write('%exit private\n'),f=>{f.error=true;f.release()},
    f=>{f.status=f.status.replace('150','151');f.release()}]){
    const f=fixture(),active=await f.open()
    f.hold=true
    const request=active.frame()
    await Promise.resolve()
    action(f)
    await assert.rejects(request,e=>[403,409,503].includes(e.status) && !e.message.includes('private'))
    await active.closed
    assert.equal(f.detach,1)
  }
})

test('even idle grants expire, and a stalled command cannot hang the viewer',{timeout:4500},async()=>{
  const idle=fixture(),stuck=fixture()
  const [a,b]=await Promise.all([idle.open(),stuck.open()])
  idle.allowed=false
  stuck.hold=true
  await assert.rejects(b.frame(),{status:503})
  await Promise.all([a.closed,b.closed])
  assert.deepEqual([idle.detach,stuck.detach],[1,1])
})

// All invocations use a unique private socket, empty HOME and /dev/null as
// config. The panes run /bin/cat or a fixed fixture that echoes bytes as hex.
test('real isolated tmux keeps size and other clients, sends literals, refuses broadcast and changed panes',async t=>{
  const platform=process.platform==='darwin'?'macos':'linux'
  const bin=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux'].find(existsSync)
  if(!bin || !['linux','darwin'].includes(process.platform)) return t.skip('tmux is not installed')
  const dir=mkdtempSync('/tmp/luma-test-tmux-')
  const scope=['-S',dir+'/test','-f','/dev/null']
  const opts={env:{HOME:dir,PATH:'/usr/bin:/bin',SHELL:'/bin/sh',LANG:'en_US.UTF-8',TERM:'xterm-256color'},
    cwd:dir,timeout:2000,encoding:'utf8',stdio:['pipe','pipe','ignore']}
  const x=(...args)=>execFileSync(bin,[...scope,...args],opts).trimEnd()
  const io={os:process.platform,installed:file=>file===bin,async run(file,args){return {stdout:x(...args)}},
    spawn(file,args){return spawn(file,[...scope,...args],{...opts,timeout:10000})}}
  let current,observer
  try{
    const version=x('-V').match(/^tmux (\d+)\.(\d+)/)
    if(!version || +version[1]<3 || +version[1]===3 && +version[2]<4) return t.skip('tmux 3.4+ required')
    const [id,created,pane]=x('new-session','-d','-x','91','-y','17','-s','synthetic','-P','-F',
      '#{session_id}/#{session_created}/#{pane_id}','/bin/cat','-').split('/')
    const options={platform,id,created,authorized:()=>true}
    observer=await openTerminal(options,io)
    current=await openTerminal(options,io)
    const first=await current.frame()
    assert.deepEqual([first.pane,first.rows,first.cols,first.clipped],[pane,17,91,false])
    const text='literal • 東京 #{} ; 🎉'
    await current.input({pane,text})
    await current.input({pane,key:'Enter'})
    let echo
    for(let i=0;i<25;i++){
      echo=(await observer.frame()).lines[0]
      if(echo===text) break
      await wait(10)
    }
    assert.equal(echo,text)
    x('set-option','-w','-t',id+':','synchronize-panes','on')
    await assert.rejects(current.input({pane,text:'unexpected'}),{status:409})
    x('set-option','-w','-t',id+':','synchronize-panes','off')
    await current.frame()
    x('split-window','-h','-t',id+':','/bin/cat','-')
    await assert.rejects(current.input({pane,text:'unexpected'}),{status:409})
    const split=await current.frame()
    assert.notEqual(split.pane,pane)
    assert.ok(split.lines.every(s=>s===''))
    await current.detach()
    assert.equal(x('list-clients','-F','#{client_pid}').split('\n').length,1)
    assert.equal((await observer.frame()).pane,split.pane)
    assert.equal(x('display-message','-p','-t',id+':','#{window_width}x#{window_height}'),'91x17')

    // Never interpret the synthetic keystrokes as shell input. Wait for raw
    // mode before checking what an attached terminal program actually gets.
    const receiver="process.stdin.setRawMode(true);process.stdin.on('data',b=>process.stdout.write(b.toString('hex')));process.stdout.write('ready')"
    x('split-window','-v','-t',id+':',process.execPath,'-e',receiver)
    const visible=async expected=>{
      let value
      for(let i=0;i<100;i++){
        value=(await observer.frame()).lines.join('').trim()
        if(value===expected) return
        await wait(10)
      }
      assert.equal(value,expected)
    }
    await visible('ready')
    const raw=await observer.frame()
    assert.notEqual(raw.pane,split.pane)
    let expected='ready'
    for(const [key,hex] of [['C-Space','00'],['C-\\','1c'],['C-]','1d'],['C-^','1e'],['C-_','1f'],['C-?','7f'],
      ['M-;','1b3b'],['M-#','1b23'],['M-\\','1b5c'],['M-}','1b7d'],['C-BSpace','08'],['C-Escape','1b'],
      ['S-Tab','1b5b5a'],['M-Enter','1b0d'],['C-Home','1b5b313b3548'],['M-End','1b5b313b3346'],
      ['S-PageUp','1b5b353b327e'],['C-Delete','1b5b333b357e'],['C-M-F5','1b5b31353b377e']]){
      await observer.input({pane:raw.pane,key})
      expected+=hex
    }
    await visible(expected)
  }finally{
    await Promise.all([current?.detach(),observer?.detach()])
    try{x('kill-server')}catch{}
    rmSync(dir,{force:true,recursive:true})
  }
})
