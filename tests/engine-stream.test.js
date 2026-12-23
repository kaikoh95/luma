// Contract E, JOINED TEXT: what turns.run makes of the pieces of one model call. The model, the RUN handle and the
// view are this file's own. The clock is the scripted one.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clock as scripted} from './simulator/clock.js'
import {createTurns} from '../hub/engine-turns.js'

const usage={type:'usage',input:1,cacheRead:0,cacheWrite:0,output:1,reasoning:0,source:'provider'}
const piece=text=>({type:'delta',text})

// One turn over a model that is this generator. events holds each event with the time of the clock.
function turn(model){
  const clock=scripted({at:1000})
  const events=[], stop=new AbortController()
  let ids=0
  const view={
    run:()=>({calls:['call_1'],chat:'chat_1',restrictedTo:'none',steers:[],learn:true}),
    call:()=>({at:clock.now()}), steps:()=>[]
  }
  const turns=createTurns({context:{},routes:{},catalogue:{},clock,newId:prefix=>prefix+ ++ids,
    limits:{turn:async()=>()=>{},enter:async()=>()=>{}},
    models:{call:(request,signal)=>model({clock,stop:()=>stop.abort(),signal}),kept:()=>null}})
  const RUN={id:'run_1',requester:{kind:'coordinator',origin:'none',author:{kind:'owner',id:'owner',label:'none'}},
    signal:stop.signal,view:()=>view,record:async fn=>fn(view).value,
    event:(type,value)=>events.push({type,value,at:clock.now()}),
    step:async()=>{ throw new Error('no step is asked') },
    text:async()=>({id:'text_1',change:{}})}
  const spec={call:'call_1',run:'run_1',purpose:'reasoning-only',route:{connection:'c',provider:'p'},instructions:'reasoning-1',
    parts:[],tools:[],schema:null,caps:{calls:6,outputBytes:100000,wallMs:600000},manifest:[],bytes:{},learn:true}
  const end=async(step=10)=>{
    let done=null
    const running=turns.run(RUN,spec).then(value=>{ done=value })
    running.catch(()=>{})
    for(let ticks=0;!done;ticks++){
      assert.ok(ticks<5000,'the turn never ended')
      await new Promise(setImmediate)
      if(!done) await clock.advance(step)
    }
    return done
  }
  const deltas=()=>events.filter(event=>event.type==='delta')
  return {end,events,deltas,texts:()=>deltas().map(event=>event.value)}
}

test('1,000 pieces in 10 s of the scripted clock: at most 70 delta events, the first in the same tick as its piece, and the joined text is the text',async()=>{
  const pieces=Array.from({length:1000},(_,n)=>n+' ')
  const given=[]
  const h=turn(async function*({clock}){
    for(const [n,text] of pieces.entries()){
      if(n) await clock.sleep(10)
      given.push(clock.now())
      yield piece(text)
    }
    yield usage
    yield {type:'reply',text:pieces.join(''),use:[]}
  })
  await h.end()
  assert.equal(given.at(-1)-given[0],9990)
  assert.ok(h.deltas().length<=70,String(h.deltas().length))
  assert.deepEqual([h.deltas()[0].value,h.deltas()[0].at],[pieces[0],given[0]])
  assert.equal(h.texts().join(''),pieces.join(''))
})

test('a stop, a loss, a refusal and the end each write what was held first, once',async()=>{
  const cases={
    end:async function*(){ yield piece('a'); yield piece('b'); yield piece('c'); yield {type:'reply',text:'abc',use:[]} },
    lost:async function*(){ yield piece('a'); yield piece('b'); yield piece('c'); yield {type:'lost'} },
    ended:async function*(){ yield piece('a'); yield piece('b'); yield piece('c') },
    thrown:async function*(){ yield piece('a'); yield piece('b'); yield piece('c'); throw new Error('gone') },
    refused:async function*(){ yield piece('a'); yield piece('b'); yield piece('c'); yield {type:'refused',code:'x',retryAfter:null} },
    stop:async function*({stop}){ yield piece('a'); yield piece('b'); yield piece('c'); stop(); await new Promise(()=>{}) }
  }
  for(const [name,model] of Object.entries(cases)){
    const h=turn(model)
    await h.end(1000)
    assert.deepEqual(h.texts(),['a','bc'],name)
  }
  // The time of a held piece that already went out does not write it again.
  const late=turn(async function*({clock}){
    yield piece('a'); yield piece('b')
    await clock.sleep(400)
    yield {type:'reply',text:'ab',use:[]}
  })
  await late.end(100)
  assert.deepEqual(late.texts(),['a','b'])
})

test('4,096 held characters and a usage event each write what is held at once',async()=>{
  const h=turn(async function*(){
    yield piece('a')
    yield piece('x'.repeat(4000)); yield piece('y'.repeat(96)); yield piece('z')
    yield usage
    yield piece('w')
    yield {type:'reply',text:'all',use:[]}
  })
  await h.end()
  assert.deepEqual(h.texts(),['a','x'.repeat(4000)+'y'.repeat(96),'z','w'])
})
