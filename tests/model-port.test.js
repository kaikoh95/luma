// Contract 5.9, THE PORT. Adapters are made up, the clock is scripted, and the values passed in are plain data.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createModels} from '../hub/model-port.js'
import {createTurns} from '../hub/engine-turns.js'
import {clock as scripted} from './simulator/clock.js'

const ROUTE={id:'route-1',provider:'openai',connection:'connection-1',type:'api',host:'machine-1',model:'model-1',
  effort:null,revision:'r1'}
const spec=(fields={})=>({call:'call_1',purpose:'reasoning-only',route:ROUTE,instructions:'reasoning-1',
  parts:[{name:'other',text:'hello',trusted:false}],tools:[],schema:null,...fields})
const usage=(output=2)=>({type:'usage',input:10,cacheRead:0,cacheWrite:0,output,reasoning:0,source:'provider'})
const delta=text=>({type:'delta',text})
const reply=(text,use=[])=>({type:'reply',text,use})
const refused=(code,retryAfter=null)=>({type:'refused',code,retryAfter})
const LOST={type:'lost'}
const hang=()=>new Promise(()=>{})
const turn=()=>new Promise(setImmediate)

// An adapter over a generator. It records what it was asked and with which signal.
const adapter=play=>{
  const asked=[]
  return {asked,ask(SPEC,{signal}){
    asked.push({spec:SPEC,signal})
    return play(SPEC,signal,asked.length)
  }}
}
const says=(...events)=>adapter(async function*(){ yield* events })

function port(adapters,{clock=scripted({at:1000000})}={}){
  const marked=[]
  const models=createModels({adapters,own:()=>'machine-1',clock,failed:(routeId,field)=>marked.push([routeId,field])})
  return {models,clock,marked}
}
const all=async iterator=>{
  const events=[]
  for await(const event of iterator) events.push(event)
  return events
}
const run=(adapter,SPEC=spec())=>all(port({openai:adapter}).models.call(SPEC))

test('adapters that end with nothing, throw before and after a delta, send two ends, send text after the end, and hang (scripted clock): one terminal event each, of the kind the contract names',async()=>{
  assert.deepEqual(await run(says()),[LOST])
  assert.deepEqual(await run(says(delta('a'))),[delta('a'),LOST])
  assert.deepEqual(await run(adapter(async function*(){ throw new Error('before') })),[LOST])
  assert.deepEqual(await run(adapter(async function*(){ yield delta('a'); throw new Error('after') })),[delta('a'),LOST])
  assert.deepEqual(await run({ask(){ throw new Error('at once') }}),[LOST])
  assert.deepEqual(await run(says(reply('one'),reply('two'))),[reply('one')])
  assert.deepEqual(await run(says(refused('limited',5),reply('two'))),[refused('limited',5)])
  assert.deepEqual(await run(says(LOST,reply('two'))),[LOST])
  assert.deepEqual(await run(says(reply('one'),delta('more'),usage())),[reply('one')])
  // A reply that is not the joined deltas is handed on as it is: it takes their place.
  assert.deepEqual(await run(says(delta('dra'),reply('final'))),[delta('dra'),reply('final')])

  const silent=adapter(async function*(){ yield delta('a'); await hang() })
  const {models,clock}=port({openai:silent})
  const events=[]
  const done=(async()=>{ for await(const event of models.call(spec())) events.push(event) })()
  await clock.advance(89999)
  assert.deepEqual(events,[delta('a')])
  assert.equal(silent.asked[0].signal.aborted,false)
  await clock.advance(1)
  await done
  assert.deepEqual(events,[delta('a'),LOST])
  assert.equal(silent.asked[0].signal.aborted,true)
})

test('the 90 s are counted from the last event, not from the start of the call',async()=>{
  const clock=scripted({at:0})
  const slow=adapter(async function*(SPEC,signal){
    for(const event of [delta('a'),delta('b'),reply('ab')]){
      await clock.sleep(80000,signal)
      yield event
    }
  })
  const {models}=port({openai:slow},{clock})
  const done=all(models.call(spec()))
  await clock.advance(240000)
  assert.deepEqual(await done,[delta('a'),delta('b'),reply('ab')])
})

// A program answers whole and keeps its own time, which this stand-in does as Contract 5.9 says of one: 120 s.
const program=(clock,answersAfter)=>adapter(async function*(SPEC,signal){
  const answered=clock.sleep(answersAfter,signal).then(()=>[delta('a'),reply('a')])
  yield* await Promise.race([answered,clock.sleep(120000,signal).then(()=>[LOST])])
})

test('a program that answers whole after 100 s is not lost by the port\'s 90 s, and one that has not answered after 120 s is lost',async()=>{
  for(const provider of ['codex','claude','gemini-cli']) for(const [after,at,end] of
    [[100000,100000,[delta('a'),reply('a')]],[500000,120000,[LOST]]]){
    const clock=scripted({at:0})
    const {models}=port({[provider]:program(clock,after)},{clock})
    const events=[]
    const done=(async()=>{ for await(const event of models.call(spec({route:{...ROUTE,provider}}))) events.push(event) })()
    await clock.advance(at-1)
    assert.deepEqual(events,[],provider)
    await clock.advance(1)
    await done
    assert.deepEqual(events,end,provider)
  }
})

test('a program on another machine is not lost by the port\'s 90 s either',async()=>{
  const clock=scripted({at:0})
  const {models}=port({paired:program(clock,100000)},{clock})
  const done=all(models.call(spec({route:{...ROUTE,host:'machine-2',provider:'claude'}})))
  await clock.advance(100000)
  assert.deepEqual(await done,[delta('a'),reply('a')])
})

test('a paired route to a provider that streams for longer than 90 s on its host is not lost on this side, and one whose lease ends is lost',async()=>{
  const away={...ROUTE,host:'machine-2',provider:'anthropic'}
  // The paired adapter's answer arrives whole. Its own lease of 35 s ends a call whose host is gone.
  for(const [at,answer] of [[100000,[delta('a'),reply('a')]],[35000,[LOST]]]){
    const clock=scripted({at:0})
    const paired=adapter(async function*(SPEC,signal){ await clock.sleep(at,signal); yield* answer })
    const {models}=port({paired},{clock})
    const events=[]
    const done=(async()=>{ for await(const event of models.call(spec({route:away}))) events.push(event) })()
    await clock.advance(at-1)
    assert.deepEqual(events,[])
    await clock.advance(1)
    await done
    assert.deepEqual(events,answer)
  }
})

test('usage comes once, before the end, also when the adapter gave it first or twice',async()=>{
  assert.deepEqual(await run(says(usage(),delta('a'),reply('a'))),[delta('a'),usage(),reply('a')])
  assert.deepEqual(await run(says(usage(1),delta('a'),usage(3),reply('a'))),[delta('a'),usage(3),reply('a')])
  assert.deepEqual(await run(says(usage(),refused('too_long'))),[usage(),refused('too_long')])
  assert.deepEqual(await run(says(usage())),[usage(),LOST])
  assert.deepEqual(await run(adapter(async function*(){ yield usage(); throw new Error('cut') })),[usage(),LOST])
  // What a program gives beside the counts is handed on as it came.
  const priced={...usage(),cost:{currency:'USD',amount:1200}}
  assert.deepEqual(await run(says(priced,reply('a'))),[priced,reply('a')])
})

test('a stop ends the adapter within the same tick and no event follows',async()=>{
  // While the port waits for the adapter.
  const silent=adapter(async function*(){ yield usage(); yield delta('a'); await hang() })
  const {models}=port({openai:silent})
  const stop=new AbortController()
  const iterator=models.call(spec(),stop.signal)
  assert.deepEqual((await iterator.next()).value,delta('a'))
  const waiting=iterator.next()
  await turn()
  stop.abort()
  assert.equal(silent.asked[0].signal.aborted,true)
  assert.equal((await waiting).done,true)

  // While the caller holds an event, with more ready behind it.
  const ready=says(delta('a'),delta('b'),reply('ab'))
  const between=port({openai:ready}).models, second=new AbortController()
  const held=between.call(spec(),second.signal)
  await held.next()
  second.abort()
  assert.equal(ready.asked[0].signal.aborted,true)
  assert.equal((await held.next()).done,true)

  // Between the usage and the end that the port held back.
  const third=new AbortController()
  const last=port({openai:says(usage(),reply('a'))}).models.call(spec(),third.signal)
  assert.deepEqual((await last.next()).value,usage())
  third.abort()
  assert.equal((await last.next()).done,true)

  // Before the call was begun nothing is asked.
  const never=says(reply('a'))
  assert.deepEqual(await all(port({openai:never}).models.call(spec(),AbortSignal.abort())),[])
  assert.equal(never.asked.length,0)
})

test('a caller that leaves the iterator ends the adapter',async()=>{
  const left=says(delta('a'),reply('a'))
  for await(const event of port({openai:left}).models.call(spec())) break
  assert.equal(left.asked[0].signal.aborted,true)
})

test('kept gives the reply when the iterator was cut off after it had arrived, and null for the 65th older one and after 10 minutes',async()=>{
  const use=[{name:'look_up',input:{kind:'tool',query:'note'}}]
  const {models,clock}=port({openai:adapter(async function*(SPEC){ yield usage(); yield reply(SPEC.call,use) })})
  assert.equal(models.kept('call_0'),null)
  const cut=models.call(spec({call:'call_0'}))
  // The usage is out and the reply is held: the caller takes no more.
  assert.equal((await cut.next()).value.type,'usage')
  await cut.return()
  assert.deepEqual(models.kept('call_0'),{text:'call_0',use})
  // What was given out is a copy.
  models.kept('call_0').use.length=0
  assert.deepEqual(models.kept('call_0').use,use)

  for(let n=1;n<=63;n++) await all(models.call(spec({call:'call_'+n})))
  assert.equal(models.kept('call_0').text,'call_0')
  await all(models.call(spec({call:'call_64'})))
  assert.equal(models.kept('call_0'),null)
  assert.equal(models.kept('call_1').text,'call_1')

  await clock.advance(599999)
  assert.equal(models.kept('call_64').text,'call_64')
  await clock.advance(1)
  assert.equal(models.kept('call_64'),null)

  // Only a whole reply is kept.
  const part=port({openai:says(delta('a'),refused('too_long'))}).models
  await all(part.call(spec()))
  assert.equal(part.kept('call_1'),null)
})

test('a route on another machine goes to paired whatever its provider, and an unknown provider or purpose is refused with nothing sent',async()=>{
  const near=says(reply('near')), paired=says(reply('far'))
  const {models,marked}=port({openai:near,paired})
  for(const provider of ['openai','codex','nobody']){
    const away={...ROUTE,host:'machine-2',provider}
    assert.deepEqual(await all(models.call(spec({route:away}))),[reply('far')])
  }
  assert.equal(paired.asked.length,3)
  assert.equal(near.asked.length,0)

  for(const provider of ['nobody','anthropic','paired','toString','constructor'])
    assert.deepEqual(await all(models.call(spec({route:{...ROUTE,provider}}))),[refused('unsupported')],provider)
  for(const purpose of ['machine-run','other',undefined])
    assert.deepEqual(await all(models.call(spec({purpose}))),[refused('unsupported')],String(purpose))
  assert.deepEqual(await all(models.call(spec({purpose:'machine-run',route:{...ROUTE,host:'machine-2'}}))),
    [refused('unsupported')])
  // Where there is no paired adapter the machine's route is refused, not taken here.
  assert.deepEqual(await all(port({openai:near}).models.call(spec({route:{...ROUTE,host:'machine-2'}}))),
    [refused('unsupported')])
  assert.equal(near.asked.length,0)
  assert.equal(paired.asked.length,3)
  assert.deepEqual(marked,[])
})

test('more than 512 KiB of delta text ends the call as too_large',async()=>{
  const half='é'.repeat(128*1024)
  const full=says(delta(half),delta(half),reply('all'))
  assert.deepEqual((await run(full)).map(event=>event.type),['delta','delta','reply'])
  const over=says(usage(),delta(half),delta(half),delta('x'),reply('all'))
  const events=await run(over)
  assert.deepEqual(events.map(event=>event.type),['delta','delta','usage','refused'])
  assert.deepEqual(events.at(-1),refused('too_large'))
  assert.equal(over.asked[0].signal.aborted,true)
})

test('failed marks the route that signed out or stopped answering, and a refusal carries no other word',async()=>{
  for(const [code,marks] of [['signed_out',[['route-1','ready']]],['unavailable',[['route-1','available']]],
    ['limited',[]],['tool_refused',[]],['invalid_answer',[]]]){
    const {models,marked}=port({openai:says({...refused(code),body:'synthetic words of an error body'})})
    assert.deepEqual(await all(models.call(spec())),[refused(code)])
    assert.deepEqual(marked,marks,code)
  }
  // A mark that cannot be written does not change how the call ends.
  const models=createModels({adapters:{openai:says(refused('signed_out'))},own:()=>'machine-1',clock:scripted({at:0}),
    failed:()=>{ throw new Error('no') }})
  assert.deepEqual(await all(models.call(spec())),[refused('signed_out')])
})

test('close ends the calls in hand as lost, forgets what was kept and sends nothing more',async()=>{
  const open=adapter(async function*(SPEC){
    if(SPEC.call==='call_1'){ yield reply('a'); return }
    yield usage(); yield delta('a'); await hang()
  })
  const {models,marked}=port({openai:open})
  await all(models.call(spec()))
  const iterator=models.call(spec({call:'call_2'}))
  await iterator.next()
  const rest=all(iterator)
  await turn()
  models.close()
  assert.equal(open.asked[1].signal.aborted,true)
  assert.deepEqual(await rest,[usage(),LOST])
  assert.equal(models.kept('call_1'),null)
  assert.deepEqual(await all(models.call(spec({call:'call_3'}))),[refused('unavailable')])
  assert.equal(open.asked.length,2)
  assert.deepEqual(marked,[])
})

// The turns part over this port. Its RUN handle is the least that run() reads and writes.
async function turnOver(...script){
  const clock=scripted({at:1000000})
  const made=adapter(async function*(SPEC,signal,nth){ yield* script[nth-1]??[] })
  const {models}=port({openai:made},{clock})
  let count=0
  const turns=createTurns({context:{},routes:{},catalogue:{},models,clock,newId:prefix=>prefix+(++count+1),
    limits:{turn:async()=>()=>{},enter:async()=>()=>{}}})
  const intended=[], settled=[]
  const view={run:()=>({chat:'chat_1',calls:intended.map(entry=>entry.call),restrictedTo:'none',learn:true,steers:[]}),
    call:()=>({at:clock.now()})}
  const RUN={id:'run_1',requester:{kind:'app'},signal:new AbortController().signal,view:()=>view,event(){},
    async record(fn){
      const {entries,value}=fn(view)
      for(const entry of entries) if(entry?.type==='call.intended') intended.push(entry)
      for(const entry of entries) if(entry?.type==='call.settled') settled.push(entry)
      return value
    },
    async text(){ return {id:'text_1',change:{}} }}
  intended.push({call:'call_1'})
  const call={...spec(),run:'run_1',caps:{calls:6,outputBytes:65536,wallMs:600000},manifest:[],bytes:{},learn:true}
  let done=false
  const ended=turns.run(RUN,call).finally(()=>{ done=true })
  for(let ticks=0;!done && ticks<100;ticks++){
    await turn()
    if(!done) await clock.advance(1000)
  }
  assert.ok(done,'the turn never ended')
  const end=await ended
  settled.push(...end.entries.filter(entry=>entry.type==='call.settled'))
  return {end,asked:made.asked.length,settled}
}

test('the real createTurns over this port with a made-up adapter: a refusal with a wait is tried twice more, one with usage is not',async()=>{
  const limited=[refused('limited',1000)]
  const waited=await turnOver(limited,limited,limited,[reply('never')])
  assert.equal(waited.asked,3)
  assert.deepEqual([waited.end.state,waited.end.code],['blocked','limit_reached'])
  assert.deepEqual(waited.settled.map(entry=>entry.outcome),['refused','refused','refused'])

  const spent=await turnOver([usage(),refused('limited',1000)],[reply('never')])
  assert.equal(spent.asked,1)
  assert.deepEqual([spent.end.state,spent.end.code],['failed','busy'])
  assert.equal(spent.settled[0].usage.output,2)

  const second=await turnOver(limited,[usage(),reply('Hi.')])
  assert.equal(second.asked,2)
  assert.equal(second.end.state,'done')
})

test('spent gives the usage that the adapter had reported before a stop, the last one where it gave two, and null for a call that reported none, for the 65th older one, after 10 minutes and after close',async()=>{
  const {models,clock}=port({openai:adapter(async function*(SPEC){
    if(SPEC.call==='call_none'){ yield reply('a'); return }
    yield usage(1); yield delta('a'); yield usage(3); yield delta('b'); await hang()
  })})
  // Reported, then stopped: the iterator gives no usage, and spent has it.
  const stop=new AbortController()
  const iterator=models.call(spec({call:'call_0'}),stop.signal)
  assert.equal(models.spent('call_0'),null)
  await iterator.next()
  assert.deepEqual(models.spent('call_0'),usage(1))
  await iterator.next()
  stop.abort()
  assert.equal((await iterator.next()).done,true)
  assert.deepEqual(models.spent('call_0'),usage(3))
  // What was given out is a copy.
  models.spent('call_0').output=99
  assert.equal(models.spent('call_0').output,3)

  await all(models.call(spec({call:'call_none'})))
  assert.equal(models.spent('call_none'),null)

  const reported=async n=>{
    const left=models.call(spec({call:'call_'+n}))
    await left.next()
    await left.return()
  }
  for(let n=1;n<=63;n++) await reported(n)
  assert.equal(models.spent('call_0').output,3)
  await reported(64)
  assert.equal(models.spent('call_0'),null)
  assert.equal(models.spent('call_1').output,1)

  await clock.advance(599999)
  assert.equal(models.spent('call_64').output,1)
  await clock.advance(1)
  assert.equal(models.spent('call_64'),null)

  await reported(65)
  models.close()
  assert.equal(models.spent('call_65'),null)
})

test('a stop that comes in the same moment as a delta of the adapter: no delta follows it',async()=>{
  const stop=new AbortController()
  // The stop falls after the port has taken the event and before it gives it.
  const moment={type:'delta',get text(){ stop.abort(); return 'a' }}
  const {models}=port({openai:says(moment,reply('a'))})
  assert.deepEqual(await all(models.call(spec(),stop.signal)),[])
})

test('a failed that returns a rejected promise ends the call as before and leaves no unhandled rejection',async()=>{
  const unhandled=[], note=reason=>unhandled.push(reason)
  process.on('unhandledRejection',note)
  try{
    const models=createModels({adapters:{openai:says(refused('signed_out'))},own:()=>'machine-1',
      clock:scripted({at:0}),failed:async()=>{ throw new Error('no') }})
    assert.deepEqual(await all(models.call(spec())),[refused('signed_out')])
    await turn()
    assert.deepEqual(unhandled,[])
  }finally{ process.off('unhandledRejection',note) }
})

test('the text of a kept reply older than 10 minutes is let go at the next call, and kept answers as before',async()=>{
  // A clock that can be set back shows whether a reply is still held or only hidden.
  let now=0
  const clock={now:()=>now,sleep:(ms,signal)=>new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))}
  const {models}=port({openai:adapter(async function*(SPEC){ yield reply(SPEC.call) })},{clock})
  await all(models.call(spec({call:'call_old'})))
  now=1000
  await all(models.call(spec({call:'call_young'})))
  now=600000
  await all(models.call(spec({call:'call_next',purpose:'other'})))
  now=1000
  assert.equal(models.kept('call_old'),null)
  assert.equal(models.kept('call_young').text,'call_young')
  // The next kept lets go as well.
  now=601000
  assert.equal(models.kept('call_young'),null)
  now=1000
  assert.equal(models.kept('call_young'),null)
})
