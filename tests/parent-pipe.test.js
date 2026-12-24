import test from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {setImmediate as turn} from 'node:timers/promises'
import {parentPipe} from '../hub/parent-pipe.js'
import {createPressDoor,createPresence} from '../hub/engine-press.js'

const START={type:'start',token:'t'.repeat(32),proof:'p'.repeat(128),
  instance:'01234567-89ab-cdef-0123-456789abcdef',linkKey:Buffer.alloc(32,7).toString('base64')}
// START as the pipe gives it: a field that was left out reads as null.
const READ={...START,wrapKey:null}
const PRESS={type:'press',handoff:'hand_abcdefgh',digest:'digest-one',decision:'approve',shown:[]}
const line=value=>JSON.stringify(value)+'\n'
const none={message:'no_start_line'}

function open(){
  const input=new PassThrough()
  return {input,pipe:parentPipe(input)}
}
async function send(input,...chunks){
  for(const chunk of chunks){ input.write(chunk); await turn() }
}
// A press line of exactly this many bytes before its line feed.
const sized=bytes=>{
  const short=JSON.stringify({type:'press',pad:''})
  return JSON.stringify({type:'press',pad:'x'.repeat(bytes-short.length)})+'\n'
}

test('half a line, two lines in one chunk, a line above 64 KB, a second start, an unknown type, an early end and the time: each as the contract says',async()=>{
  const {input,pipe}=open()
  const seen=[]
  pipe.on('press',value=>seen.push(value))
  const starting=pipe.start()
  const first=line(START)
  await send(input,first.slice(0,20),first.slice(20)+line({...START,token:'u'.repeat(32)}))
  const got=await starting
  assert.deepEqual(got,READ)
  assert.ok(Object.isFrozen(got))
  assert.deepEqual(await pipe.start(),READ)

  await send(input,line({type:'other'}),'not json\n','[1]\n','null\n',line(PRESS)+line({...PRESS,digest:'two'}))
  assert.deepEqual(seen.map(value=>value.digest),['digest-one','two'])

  seen.length=0
  await send(input,sized(65536),sized(65537),line(PRESS))
  assert.deepEqual(seen.map(value=>value.pad?.length??value.digest),
    [65536-JSON.stringify({type:'press',pad:''}).length,'digest-one'])

  const early=open()
  const waiting=assert.rejects(early.pipe.start(),none)
  early.input.end(JSON.stringify(START))
  await waiting
  await assert.rejects(early.pipe.start(),none)

  const late=open()
  await assert.rejects(late.pipe.start({timeout:20}),none)
})

test('press lines that come before the door is there reach it once',async()=>{
  const {input,pipe}=open()
  const answered=[]
  await send(input,line(PRESS),line(START),line({...PRESS,digest:'two'}))
  const door=createPressDoor({
    contract:{answer:async({input})=>{ answered.push(input.digest) }},
    stamp:()=>({ok:true,requester:{}}),
    channel:{via:'app'},
    presence:createPresence(),
    input:pipe.lines('press')
  })
  await turn()
  await send(input,line({...PRESS,digest:'three'}))
  await door.idle()
  assert.deepEqual(answered,['digest-one','two','three'])
  door.close()
})

test('a bad start line rejects a waiting and a later start',async()=>{
  const bad=[{...START,token:'short'},{...START,proof:'!'.repeat(32)},{...START,instance:'no'},
    {...START,linkKey:Buffer.alloc(31).toString('base64')},{...START,linkKey:START.linkKey.slice(0,-1)},
    {...START,extra:1},{...START,linkKey:undefined}]
  for(const value of bad){
    const {input,pipe}=open()
    const waiting=assert.rejects(pipe.start(),none)
    await send(input,line(value),line(START))
    await waiting
    await assert.rejects(pipe.start(),none)
  }
  const {input,pipe}=open()
  await send(input,line({...START,linkKey:null}))
  assert.equal((await pipe.start()).linkKey,null)
})

test('START with a key, with null and without the field. A wrong form is a bad line',async()=>{
  const wrapKey=Buffer.alloc(32,9).toString('base64')
  for(const [value,read] of [[{...START,wrapKey},wrapKey],[{...START,wrapKey:null},null],[START,null]]){
    const {input,pipe}=open()
    const chunks=[]
    pipe.lines('start').on('data',chunk=>chunks.push(chunk))
    await send(input,line(value))
    const got=await pipe.start()
    assert.deepEqual(got,{...START,wrapKey:read})
    assert.ok(Object.isFrozen(got))
    assert.equal(Buffer.concat(chunks).toString(),line(value))
  }
  const bad=[Buffer.alloc(31).toString('base64'),Buffer.alloc(33).toString('base64'),wrapKey.slice(0,-1),'',7,false,[wrapKey]]
  for(const value of bad){
    const {input,pipe}=open()
    const waiting=assert.rejects(pipe.start(),none)
    await send(input,line({...START,wrapKey:value}))
    await waiting
  }
})

test('at most 16 lines are kept, and a start line takes no place among them',async()=>{
  const {input,pipe}=open()
  await send(input,line(START))
  for(let n=0;n<20;n++) await send(input,line({type:'press',n}))
  const seen=[]
  pipe.on('press',value=>seen.push(value.n))
  assert.deepEqual(seen,[...Array(16).keys()])
  assert.deepEqual(await pipe.start(),READ)
})

test('a line stream has the original bytes and ends with the input, and ended fires once',async()=>{
  const {input,pipe}=open()
  let ends=0
  pipe.ended(()=>ends++)
  const spaced='{ "type": "press" }\r'
  await send(input,spaced+'\n')
  const chunks=[]
  const lines=pipe.lines('press')
  lines.on('data',chunk=>chunks.push(chunk))
  const done=new Promise(resolve=>lines.on('end',resolve))
  input.end()
  await done
  assert.equal(Buffer.concat(chunks).toString(),spaced+'\n')
  await turn()
  assert.equal(ends,1)
  let after=0
  pipe.ended(()=>after++)
  await turn()
  assert.equal(after,1)
})

test('a stream error counts as the end, a throwing fn does not stop the reading, and close does',async()=>{
  const {input,pipe}=open()
  let calls=0
  pipe.on('press',()=>{ calls++; throw new Error('boom') })
  await send(input,line(PRESS),line(PRESS))
  assert.equal(calls,2)
  pipe.close()
  assert.equal(input.listenerCount('data'),0)
  assert.ok(input.isPaused())

  const broken=open()
  const ended=new Promise(resolve=>broken.pipe.ended(resolve))
  const waiting=assert.rejects(broken.pipe.start(),none)
  broken.input.destroy(new Error('broken'))
  await Promise.all([ended,waiting])
})
