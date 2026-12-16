import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {spawnSync} from 'node:child_process'
import {linuxScreen} from '../hub/linux-screen.js'

// Never call a real desktop service or start the helper. Even on Linux
// these tests supply a synthetic session and in-memory child pipes.
const env={XDG_SESSION_TYPE:'wayland',XDG_RUNTIME_DIR:'/run/user/1001',WAYLAND_DISPLAY:'wayland-0',
  DBUS_SESSION_BUS_ADDRESS:'unix:path=/run/user/1001/bus',PYTHONPATH:'/ignored',DISPLAY:':ignored',OTHER:'ignored'}
const props={name:'Fixture tablet',account:'Fixture member',agent:true}
const config=()=>({...props,until:Date.now()+120000})
const blocked={status:409}
const image='data:image/jpeg;base64,/9j/2Q=='

function fixture(t){
  const history=[]
  let probe
  const adapter=linuxScreen({platform:'linux',uid:1001,env,
    probe:(program,args,opts)=>{probe={program,args,opts};return {status:0}},
    start(program,args,opts){
      assert.equal(program,probe.program)
      assert.deepEqual(args,probe.args.slice(0,-1))
      assert.deepEqual(opts.env,probe.opts.env)
      const child=new EventEmitter()
      child.messages=[]
      child.stdin=new PassThrough()
      child.stdout=new PassThrough()
      child.stdin.on('data',chunk=>child.messages.push(JSON.parse(chunk)))
      child.reply=reply=>child.stdout.write(JSON.stringify(reply)+'\n')
      child.kill=()=>child.killed=true
      history.push(child)
      return child
    }})
  t.after(()=>adapter.end())
  const begin=(controller=new AbortController())=>{
    const {signal}=controller
    const opening=adapter.begin(config(),signal)
    const child=history.at(-1)
    return {controller,child,opening,request:data=>adapter(data,['--assist'],signal)}
  }
  return {adapter,probe,begin}
}

test('non-graphical, remote, root, X11 and missing dependency cases cannot start sharing',()=>{
  let calls=0
  const probe=()=>{calls++;return {status:1}}
  const options={platform:'linux',uid:1001,env,probe}
  for(const data of [
    {platform:'darwin'},{uid:0},{env:{}},...[
      {XDG_SESSION_TYPE:'x11'},{WAYLAND_DISPLAY:''},{SSH_CONNECTION:'remote'},
      {DBUS_SESSION_BUS_ADDRESS:'not-a-local-socket'},{XDG_RUNTIME_DIR:'/unknown'}
    ].map(change=>({env:{...env,...change}}))
  ]) assert.equal(linuxScreen({...options,...data}),null)
  assert.equal(calls,0)
  assert.equal(linuxScreen(options),null)
  assert.equal(calls,1)
})

test('fresh local approval, same cancellation scope and recent frame gate every bounded command',async t=>{
  const {adapter,probe,begin}=fixture(t)
  assert.equal(adapter.namedButtons,false)
  assert.equal(probe.program,'/usr/bin/python3')
  assert.deepEqual(probe.args.slice(0,3),['-I','-B','-c'])
  assert.equal(probe.args.at(-1),'probe')
  assert.doesNotMatch(JSON.stringify(probe.opts.env),/ignored/)
  const {child,controller,opening,request}=begin()
  assert.equal(child.messages[0].op,'begin')
  assert.equal(child.messages[0].name,props.name)
  assert.doesNotMatch(JSON.stringify(probe.args),/Fixture tablet|Fixture member/)
  await assert.rejects(request({op:'frame'}),blocked)
  await assert.rejects(adapter.begin(config(),controller.signal),blocked)
  child.reply({ok:true})
  assert.deepEqual(await opening,{ok:true})
  await assert.rejects(request({op:'click',x:0,y:0}),blocked)
  await assert.rejects(adapter({op:'frame'},['--assist'],new AbortController().signal),blocked)
  await assert.rejects(adapter({op:'frame'},['--check'],controller.signal),blocked)
  for(const cmd of [{op:'frame'},{op:'click',x:.5,y:1},{op:'scroll',dy:-1200,x:0,y:0},
                    {op:'type',text:'Hello ☀'},{op:'key',key:'tab'}]){
    const work=request({...cmd,extra:'untrusted'})
    assert.deepEqual(child.messages.at(-1),cmd)
    await assert.rejects(request({op:'frame'}),blocked)
    const expected=cmd.op==='frame'?{ok:true,image}:{ok:true}
    child.reply({...expected,unexpected:'not returned'})
    assert.deepEqual(await work,expected)
  }
  const count=child.messages.length
  for(const bad of [{op:'click',x:2,y:1},{op:'scroll',x:.5,y:.5,dy:-1201},{op:'key',key:'control'},
    {op:'type',text:'line\nline'},{op:'type',text:'x'.repeat(501)},{op:'locate'},{op:'inspect'}]){
    await assert.rejects(request(bad),{status:400})
  }
  assert.equal(child.messages.length,count)
})

test('decline, local stop, abort, timeout and replacement cannot leave an active or reusable child',async t=>{
  const {adapter,begin}=fixture(t)
  let stops=0
  adapter.onStop=()=>stops++
  for(const until of [Date.now()-1,Date.now()+320000]){
    await assert.rejects(adapter.begin({...props,until},new AbortController().signal),blocked)
  }
  const first=begin()
  first.child.emit('exit',1)
  await assert.rejects(first.opening,blocked)
  const second=begin()
  second.child.reply({ok:true})
  await second.opening
  const waiting=second.request({op:'frame'})
  second.child.emit('exit',0)
  await assert.rejects(waiting,blocked)
  assert.equal(stops,1)
  const third=begin()
  third.child.reply({ok:true})
  await third.opening
  third.controller.abort()
  assert.equal(third.child.killed,true)
  await assert.rejects(third.request({op:'frame'}),blocked)
  const last=begin()
  third.child.emit('exit',1)
  third.child.reply({ok:true,image})
  assert.equal(stops,1)
  last.child.reply({ok:true})
  await last.opening
  adapter.end()
  assert.equal(last.child.killed,true)
  assert.equal(stops,1)
})

test('bad or excessive frames end the session without surfacing helper output',async t=>{
  const {begin}=fixture(t)
  for(const bad of [{ok:true,image:'data:image/jpeg;base64,/9j/'+'A'.repeat(528000)},{ok:false,error:'private fixture'},
                    {ok:true,image:'data:image/png;base64,TEST'}]){
    const s=begin()
    s.child.reply({ok:true})
    await s.opening
    const pending=s.request({op:'frame'})
    s.child.reply(bad)
    await assert.rejects(pending,error=>error.status===409 && !error.message.includes('fixture'))
    assert.equal(s.child.killed,true)
  }
})

test('embedded helper validates grants, focus, secure transitions and edge coordinates without loading GI',t=>{
  const {probe}=fixture(t)
  const source=probe.args[3]
  // __name__ is never __main__. No GI, portals, login service, capture or input.
  const tests=String.raw`
from types import SimpleNamespace as Obj
def check(ok):
    if not ok: raise PermissionError()
def refused(fn):
    try: fn()
    except PermissionError: return
    assert False
def stop(): raise PermissionError()
user=dict(User=[1001,'path'],Class='user',Type='wayland',State='active',Active=True,
          Remote=False,LockedHint=False,Seat=['seat0','path'])
assert local_user(user,1001)
for changes in [dict(LockedHint=True),dict(Remote=True),dict(Class='greeter'),dict(Active=False),dict(State='closing')]:
    assert not local_user({**user,**changes},1001)
assert not local_user(user,0)
stream=(12,dict(size=(800,600),source_type=1))
approved=dict(devices=3,streams=[stream])
assert grant(approved)==(12,(800,600))
for changes in [dict(devices=1),dict(streams=[]),dict(streams=[stream,stream]),dict(streams=[(12,dict(size=(800,600),source_type=2))])]:
    assert not grant({**approved,**changes})
events=[]
def event(method,sig,*args,**kw): events.append((method,sig,args,kw))
node,size=grant(approved)
pointer(dict(op='click',x=1,y=1))
assert events[0][2]==(12,799,599)
assert [e[2] for e in events[1:]]==[(272,1),(272,0)]
pointer(dict(op='scroll',x=0,y=0,dy=30))
assert events[-2][2]==(0.,30.) and events[-1][-1]['finish']
R=Obj(FRAME=1,PASSWORD_TEXT=2,TERMINAL=3,UNKNOWN=4,INVALID=5,DIALOG=6,ALERT=7,APPLICATION=8)
S=Obj(ACTIVE='active',FOCUSED='focused',DEFUNCT='defunct')
def item(role,states=(),children=()):
    return Obj(get_role=lambda:role,get_state_set=lambda:Obj(contains=lambda key:key in states),
        get_child_count=lambda:len(children),get_child_at_index=lambda i:children[i])
field=item(9,[S.FOCUSED])
def desktop(widget):
    window=item(R.FRAME,[S.ACTIVE],[widget])
    app=item(R.APPLICATION,(),[window])
    return item(0,(),[app])
Atspi=Obj(StateType=S,Role=R,get_desktop=lambda i:desktop(field))
assert focused()==field
for role in [R.PASSWORD_TEXT,R.TERMINAL,R.DIALOG,R.UNKNOWN]:
    field=item(role,[S.FOCUSED])
    refused(focused)
field=item(9)
refused(focused)
field=item(9,[S.FOCUSED])
def guard(): pass
def emit(): pass
def idle(fn):
    while fn(): pass
GLib=Obj(idle_add=idle)
events.clear()
keyboard(field,iter([keys['tab']]))
assert [e[2] for e in events]==[(0xff09,1),(0xff09,0)]
field=item(R.PASSWORD_TEXT,[S.FOCUSED])
refused(lambda:keyboard(field,iter([97])))
assert len(events)==2
`
  const out=spawnSync('python3',['-I','-B','-c','__name__="mock"\n'+source+'\n'+tests],{encoding:'utf8',timeout:4000})
  if(out.error?.code==='ENOENT') return t.skip('Python unavailable')
  assert.equal(out.status,0,out.stderr)
})

test('Linux keeps the approved session only while fresh commands continue',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const {begin}=fixture(t)
  const {child,opening,request}=begin()
  child.reply({ok:true})
  await opening
  for(let i=0;i<70;i++){
    t.mock.timers.tick(5000)
    const pending=request({op:'frame'})
    child.reply({ok:true,image})
    await pending
  }
  assert.ok(!child.killed)
  t.mock.timers.tick(15000)
  assert.equal(child.killed,true)
})

test('Wayland distinguishes a missing output, a locked seat and a stalled PipeWire stream from an idle live stream',async t=>{
  const {probe,begin,adapter}=fixture(t)
  const source=probe.args[3]
  const setup=String.raw`
from types import SimpleNamespace as Obj
os.getuid=lambda:1001
seat=system=None
info=dict(User=[1001,'path'],Class='user',Type='wayland',State='active',
          Active=True,Remote=False,LockedHint=False,Seat=['seat0','path'])
def call(*args): return [info]
Gst=Obj(FlowReturn=Obj(OK=0))
size=(1920,1080)
screen=Obj(get_geometry=lambda:Obj(width=1920,height=1080))
display=Obj(get_n_monitors=lambda:1,get_monitor=lambda index:screen)
panel=Obj(get_mapped=lambda:True)
now=100
time.monotonic=lambda:now
deadline=300
assert arrived(None)==0
guard()
`
  const cases=[
    ['info["LockedHint"]=True; guard()',81,'locked'],
    ['display.get_n_monitors=lambda:0; guard()',82,'display'],
    ['now+=6; guard()',83,'capture'],
    ['for _ in range(20): now+=3; arrived(None); guard()',0]
  ]
  for(const [code,exit,reason] of cases){
    const out=spawnSync('python3',['-I','-B','-c','__name__="mock"\n'+source+'\n'+setup+'\n'+code],
      {encoding:'utf8',timeout:4000})
    if(out.error?.code==='ENOENT') return t.skip('Python unavailable')
    assert.equal(out.status,exit,out.stderr)
    assert.equal(out.stdout,'')
    if(!exit) continue
    let reported
    adapter.onStop=value=>reported=value
    const {child,request,opening}=begin()
    child.reply({ok:true})
    await opening
    const task=request({op:'frame'})
    child.emit('exit',out.status)
    await assert.rejects(task,{status:409,screenReason:reason})
    assert.equal(reported,reason)
    assert.deepEqual(child.messages.map(c=>c.op),['begin','frame'])
    await assert.rejects(request({op:'frame'}),blocked)
  }
})
