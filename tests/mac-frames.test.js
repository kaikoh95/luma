import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
import {macFrames} from '../hub/mac-frames.js'

const image='data:image/jpeg;base64,/9j/2Q=='
const frame={ok:true,image,width:1200,height:800}
const unavailable={ok:false,screenReason:'capture'}
const reply=(frameSequence,fields={})=>JSON.stringify({...frame,frameSequence,...fields})+'\n'

function fixture(t,options={}){
  const children=[]
  const open=()=>{
    const owner=new AbortController()
    t.after(()=>owner.abort())
    return owner
  }
  function launch(...args){
    const child=Object.assign(new EventEmitter(),{args,stdin:new PassThrough(),stdout:new PassThrough(),
      lines:[],kill(sig){this.killed=sig}})
    child.stdin.on('data',line=>child.lines.push(line.toString()))
    children.push(child)
    return child
  }
  const read=macFrames('/fixture/action',{launch,...options})
  return {read,open,children,owner:open()}
}

test('Mac frames use one read-only demand pipe per approved session with no frame replay',async t=>{
  const {read,open,children,owner}=fixture(t)
  const first=read(owner.signal),[child]=children
  assert.equal(child.args[0],'/fixture/action')
  assert.deepEqual(child.args[1],['--frames'])
  assert.deepEqual(child.args[2].stdio,['pipe','pipe','ignore'])
  assert.deepEqual(child.lines,['frame 1\n'])
  child.stdout.write(reply(1).slice(0,23))
  child.stdout.write(reply(1).slice(23))
  assert.deepEqual(await first,frame)
  const next=open()
  assert.deepEqual(await read(next.signal),unavailable)
  assert.deepEqual(child.lines,['frame 1\n'])
  const second=read(owner.signal)
  assert.deepEqual(child.lines,['frame 1\n','frame 2\n'])
  child.stdout.write(reply(2))
  assert.deepEqual(await second,frame)
  owner.abort()
  assert.equal(child.killed,'SIGKILL')
  assert.deepEqual(await read(owner.signal),unavailable)
  const fresh=read(next.signal)
  assert.equal(children.length,2)
  assert.deepEqual(children[1].lines,['frame 1\n'])
  child.emit('exit',1)
  children[1].stdout.write(reply(1))
  assert.deepEqual(await fresh,frame)
})

test('abort cancels an in-flight frame and late replies cannot enter another session',async t=>{
  const {read,owner,children,open}=fixture(t)
  const first=read(owner.signal)
  owner.abort()
  assert.deepEqual(await first,unavailable)
  assert.equal(children[0].killed,'SIGKILL')
  const second=read(open().signal)
  children[0].stdout.emit('data',Buffer.from(reply(1)))
  children[1].stdout.write(reply(1,{width:800}))
  assert.deepEqual(await second,{...frame,width:800})
})

test('malformed, stale, excess, blocked, overlapping or exited worker never retries',async t=>{
  for(const disrupt of [
    child=>child.stdout.write('garbage\n'),
    child=>child.stdout.write(reply(2)),
    child=>child.stdout.write(reply(1)+reply(2)),
    child=>child.stdout.write(Buffer.alloc(530002)),
    child=>child.stdout.write(reply(1,{width:1900})),
    child=>child.stdout.write(reply(1,{image:'wrong'})),
    child=>child.stdin.emit('error',new Error('pipe closed')),
    child=>child.emit('exit',1),
    (_child,overlap)=>overlap()
  ]){
    const {read,owner,children}=fixture(t)
    const first=read(owner.signal)
    disrupt(children[0],()=>read(owner.signal))
    assert.deepEqual(await first,unavailable)
    assert.deepEqual(await read(owner.signal),unavailable)
    assert.equal(children.length,1)
    assert.deepEqual(children[0].lines,['frame 1\n'])
  }
})

test('display changes, console lock or permission loss end the session with no display fallback',async t=>{
  for(const reason of ['locked','secure-input','console','asleep','display','capture','resized','arbitrary detail']){
    const {read,owner,children}=fixture(t)
    const first=read(owner.signal)
    children[0].stdout.write(reply(1))
    assert.deepEqual(await first,frame)
    const second=read(owner.signal)
    children[0].stdout.write(reply(2,reason==='resized'?{height:700}:{ok:false,screenReason:reason}))
    const expected=reason==='resized'?'display':reason==='arbitrary detail'?'capture':reason
    assert.deepEqual(await second,{ok:false,screenReason:expected})
    assert.equal(children[0].killed,'SIGKILL')
    assert.deepEqual(await read(owner.signal),unavailable)
    assert.equal(children.length,1)
  }
})

test('idle and stalled workers terminate within a bound and never restart on the same signal',async t=>{
  for(const idle of [false,true]){
    const {read,owner,children}=fixture(t,{timeoutMs:10,idleMs:10})
    const result=read(owner.signal)
    if(idle) children[0].stdout.write(reply(1))
    assert.deepEqual(await result,idle?frame:unavailable)
    await delay(25)
    assert.equal(children[0].killed,'SIGKILL')
    assert.deepEqual(await read(owner.signal),unavailable)
    assert.equal(children.length,1)
  }
})

test('a blocked demand ends the pipe immediately and an already cancelled owner never spawns',async t=>{
  const {owner,children,read,open}=fixture(t)
  const cancelled=open()
  cancelled.abort()
  assert.deepEqual(await read(cancelled.signal),unavailable)
  assert.deepEqual(await read(),unavailable)
  assert.equal(children.length,0)
  const first=read(owner.signal)
  children[0].stdout.write(reply(1))
  assert.deepEqual(await first,frame)
  children[0].stdin.write=()=>false
  assert.deepEqual(await read(owner.signal),unavailable)
  assert.equal(children[0].killed,'SIGKILL')
  assert.equal(children.length,1)
})

test('unsolicited bytes between demands interrupt only the live owner and cancellation stays silent',async t=>{
  const notices=[]
  const {owner,children,read,open}=fixture(t,{onIdleExit:signal=>notices.push(signal)})
  const first=read(owner.signal)
  children[0].stdout.write(reply(1))
  await first
  children[0].stdout.write(reply(2))
  children[0].emit('exit',0)
  assert.deepEqual(notices,[owner.signal])
  assert.deepEqual(await read(owner.signal),unavailable)
  const next=open(),second=read(next.signal)
  children[1].stdout.write(reply(1))
  assert.deepEqual(await second,frame)
  next.abort()
  children[1].emit('exit',0)
  assert.deepEqual(notices,[owner.signal])
})
