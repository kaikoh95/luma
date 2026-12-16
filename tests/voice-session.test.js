// No network, media devices, system voices, browser service or OS permissions.
import assert from 'node:assert/strict'
import test from 'node:test'
import {voiceSession} from '../web/voice-session.js'

function fake({mac,unsupported,webkit,noVoice,insecure}={}){
  const env=new EventTarget(),document=new EventTarget(),spoken=[],inputs=[],events=[],drafts=[],sent=[],bridge=[]
  const timers=new Map()
  let time=0,id=0,cancels=0
  const tick=ms=>{
    const until=time+ms
    while(true){
      const record=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0]
      if(!record || record[1].at>until) break
      timers.delete(record[0])
      time=record[1].at
      record[1].fn()
    }
    time=until
  }
  class Recognizer{
    constructor(){inputs.push(this)}
    start(){this.onstart()}
    abort(){this.stopped=true;this.onend?.()}
  }
  Object.assign(env,{document,crypto,isSecureContext:!insecure,performance:{now:()=>time},navigator:{language:'en-US'},
    setTimeout(fn,ms){timers.set(++id,{at:time+ms,fn});return id},
    clearTimeout(id){timers.delete(id)}
  })
  if(!noVoice){
    env.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
    env.speechSynthesis={speak:item=>spoken.push(item),cancel(){cancels++}}
  }
  if(!unsupported) env[webkit?'webkitSpeechRecognition':'SpeechRecognition']=Recognizer
  if(mac) env.webkit={messageHandlers:{lumaVoice:{postMessage:message=>bridge.push(message)}}}
  const call=voiceSession({onState:s=>events.push(s),onDraft:s=>drafts.push(s),onTranscript:s=>sent.push(s)},env)
  const result=(transcript,final=true)=>({results:[{0:{transcript},isFinal:final}]})
  const native=detail=>env.dispatchEvent(new CustomEvent('lumaVoice',{detail}))
  return {call,env,inputs,spoken,events,drafts,sent,tick,timers,bridge,result,native,cancels:()=>cancels}
}

test('explicit start, partial draft and one final turn, delayed microphone restart after playback',()=>{
  const {call,inputs,spoken,drafts,sent,tick,result}=fake({webkit:true})
  assert.equal(inputs.length,0)
  assert.equal(call.state().source,'browser')
  assert.ok(call.start())
  assert.equal(call.start(),false)
  const first=inputs[0]
  const late=first.onresult,lateEnd=first.onend
  first.onresult(result('a draft',false))
  assert.deepEqual(drafts,['a draft'])
  assert.deepEqual(sent,[])
  first.onresult(result('  Good morning!  '))
  assert.equal(call.state().phase,'waiting')
  assert.equal(first.stopped,true)
  late(result('late'))
  lateEnd()
  assert.deepEqual(sent,['Good morning!'])
  assert.equal(drafts.at(-1),'')
  call.speak('Hello. '.repeat(60))
  assert.equal(call.state().phase,'speaking')
  assert.equal(inputs.length,1)
  for(const part of spoken) part.onend()
  assert.ok(spoken.length>1)
  assert.equal(spoken.map(part=>part.text).join(' '),'Hello. '.repeat(60).trim())
  tick(299)
  assert.equal(inputs.length,1)
  tick(1)
  assert.equal(inputs.length,2)
  assert.equal(call.state().phase,'listening')
  call.stop()
})

test('pause, interrupt and mute prevent echo or reopening a stopped microphone',()=>{
  const {call,inputs,spoken,cancels,tick,result,timers,sent}=fake()
  call.start()
  const late=inputs[0].onresult
  call.pause()
  late(result('discard'))
  assert.equal(call.state().paused,true)
  assert.equal(inputs[0].stopped,true)
  call.listen()
  assert.equal(inputs.length,1)
  call.pause(false)
  inputs[1].onresult(result('first'))
  call.pause()
  assert.equal(call.state().phase,'waiting')
  call.speak('Reading the first answer')
  call.interrupt()
  assert.equal(cancels(),1)
  assert.equal(call.state().phase,'paused')
  call.pause(false)
  tick(301)
  spoken[0].onend()
  spoken[0].onerror()
  assert.equal(inputs.length,3)
  inputs[2].onresult(result('second'))
  call.speak('Reading a second answer')
  call.mute(true)
  assert.equal(cancels(),2)
  tick(301)
  inputs[3].onresult(result('third'))
  call.speak('Should stay silent')
  assert.equal(spoken.length,2)
  assert.equal(inputs.length,5)
  assert.deepEqual(sent,['first','second','third'])
  call.stop()
  assert.equal(timers.size,0)
  assert.ok(inputs.every(r=>r.stopped))
  call.dispose()
  assert.equal(call.start(),false)
})

test('unsupported input, secure contexts, denied access, service errors and silence are explicit',()=>{
  for(const opts of [{unsupported:true},{insecure:true}]){
    const {call,inputs}=fake(opts)
    assert.equal(call.start(),false)
    assert.match(call.state().error,/dictation/)
    assert.equal(inputs.length,0)
  }
  for(const [error,hint] of [['not-allowed',/permission/],['network',/connect/],['audio-capture',/microphone/]]){
    const {call,inputs,tick}=fake()
    call.start()
    inputs[0].onerror({error})
    tick(80000)
    assert.equal(inputs.length,1)
    assert.match(call.state().error,hint)
    assert.equal(call.state().active,false)
  }
  const {call,inputs,tick}=fake()
  call.start()
  for(let i=0;i<3;i++){
    inputs[i].onerror({error:'no-speech'})
    tick(600)
  }
  assert.equal(call.state().paused,true)
  assert.equal(inputs.length,3)
  call.pause(false)
  tick(76000)
  assert.equal(call.state().active,false)
  assert.equal(call.state().phase,'error')
})

test('background, page exit, and failed playback release all listeners and pending work',()=>{
  const {call,env,inputs,spoken,cancels,tick,timers}=fake()
  call.start()
  env.document.hidden=true
  env.document.dispatchEvent(new Event('visibilitychange'))
  assert.ok(inputs[0].stopped)
  assert.equal(call.start(),false)
  env.document.hidden=false
  call.start()
  call.speak('reply')
  env.dispatchEvent(new Event('pagehide'))
  assert.equal(cancels(),1)
  spoken[0].onend()
  tick(1000)
  assert.equal(inputs.length,2)
  assert.equal(timers.size,0)
  call.start()
  call.speak('next')
  spoken[1].onerror()
  assert.equal(call.state().phase,'error')
  assert.match(call.state().error,/play/)
  assert.ok(inputs.every(r=>r.stopped))
})

test('native Mac channel is preferred and stale callbacks cannot cross turns or calls',()=>{
  const {call,native,bridge,inputs,sent,drafts}=fake({mac:true,noVoice:true})
  assert.equal(call.state().canSpeak,false)
  call.start()
  assert.equal(inputs.length,0)
  assert.equal(call.state().source,'mac')
  const first=bridge[0]
  assert.equal(first.op,'start')
  native({...first,type:'ready'})
  native({...first,type:'draft',text:'draft'})
  native({...first,type:'final',text:'real message'})
  assert.equal(drafts.at(-1),'')
  assert.equal(bridge.at(-1).op,'pause')
  call.speak('no speech synthesis here')
  assert.equal(bridge.at(-1).op,'listen')
  native({...first,type:'final',text:'late duplicate'})
  call.stop()
  assert.equal(bridge.at(-1).op,'stop')
  call.start()
  const second=bridge.at(-1)
  assert.notEqual(second.call,first.call)
  native({...first,type:'ended'})
  assert.ok(call.state().active)
  native({...second,type:'error',code:'speech'})
  assert.match(call.state().error,/Privacy & Security/)
  assert.equal(call.state().active,false)
  assert.deepEqual(sent,['real message'])
  assert.ok(bridge.every(item=>Object.keys(item).sort().join(',')==='call,op,turn'))
})
