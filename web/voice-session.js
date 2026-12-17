// One user-started call, one recognizer per turn. Only a recognizer's final
// text goes to the caller. No audio, draft or transcript goes into storage.
const errors={
  unsupported:'Voice input is unavailable here. Use keyboard dictation in the chat box, or type your message.',
  'not-allowed':'Microphone permission was denied. Allow it in browser settings or use the chat box.',
  'service-not-allowed':'The browser blocked speech recognition. Check speech settings or use the chat box.',
  'audio-capture':'No microphone is available. Check the input device and try again.',
  'language-not-supported':'Speech recognition is unavailable for this language. Try keyboard dictation.',
  network:'The speech service could not connect. Check your connection or use the chat box.',
  microphone:'Allow Luma to use the microphone in System Settings → Privacy & Security → Microphone.',
  speech:'Allow Luma in System Settings → Privacy & Security → Speech Recognition.',
  apple:'Apple speech recognition is unavailable. Check your language and Dictation settings, or type your message.',
  activation:'Bring Luma forward and start the call again.',
  playback:'Could not play the voice reply. You can still read it in chat.',
  timeout:'Speech recognition did not respond. Check your microphone and start again.',
  interrupted:'The voice call was interrupted. Start again when you’re ready.'
}

// Short, sentence-aware utterances avoid stalls in some browser speech engines.
function sentences(raw){
  const chunks=[]
  let text=String(raw||'').replace(/\s+/g,' ').trim()
  while(text.length>220){
    const line=text.slice(0,220)
    const point=Math.max(...['. ','! ','? ','。','！','？'].map(s=>line.lastIndexOf(s)))
    let split=point>=55?point+1:line.lastIndexOf(' ')
    if(split<1) split=/[\uD800-\uDBFF]/.test(line.at(-1))?219:220
    chunks.push(text.slice(0,split))
    text=text.slice(split).trimStart()
  }
  if(text) chunks.push(text)
  return chunks
}

export function voiceSession({onState=()=>{},onTranscript=()=>{},onDraft=()=>{}}={},env=window){
  const bridge=env.webkit?.messageHandlers?.lumaVoice
  const native=typeof bridge?.postMessage==='function'
  const Recognition=env.SpeechRecognition||env.webkitSpeechRecognition
  const source=native?'mac':typeof Recognition==='function' && env.isSecureContext!==false?'browser':'unsupported'
  const synth=env.speechSynthesis,Utterance=env.SpeechSynthesisUtterance
  const canSpeak=typeof Utterance==='function' && typeof synth?.speak==='function' && typeof synth.cancel==='function'
  const lang=env.navigator?.language||'en-US'
  const supported=source!=='unsupported'
  let call='',turn=0,phase='idle',error='',disposed=false,paused=false,muted=!canSpeak
  let reader,utterance,draft='',listening=false,idleCount=0,quietUntil=0
  let retry,timeout,playback
  // Application holds are independent of the user's microphone pause.
  // Never reopen input while waiting for a task or a private decision.
  const holds=new Set()
  let waiting=false,queued,playbackTail,started=false
  const state=()=>({active:!!call,phase,paused,muted,source,supported,canSpeak,error})
  const notify=next=>{phase=next;onState(state())}
  function interim(text){
    if(text===draft) return
    draft=text
    onDraft(text)
  }
  function send(op){
    const id=call,t=turn
    try{
      Promise.resolve(bridge.postMessage({op,call:id,turn:t})).catch(()=>{
        if(call===id && turn===t && listening) fail('interrupted')
      })
    }catch{
      if(listening && (op==='start'||op==='listen')) fail('interrupted')
    }
  }
  function quiet(){
    env.clearTimeout(retry)
    env.clearTimeout(timeout)
    const previous=reader
    reader=undefined
    const captured=listening
    listening=false
    if(previous){
      previous.onresult=previous.onerror=previous.onend=previous.onstart=null
      try{previous.abort()}catch{ /* Already stopped. */ }
    }
    if(captured && native) send('pause')
    interim('')
  }
  function silence(){
    env.clearTimeout(playback)
    playbackTail=undefined
    if(!utterance) return
    utterance=undefined
    try{synth.cancel()}catch{ /* The browser already stopped. */ }
    quietUntil=env.performance.now()+300
  }
  function end(code){
    if(!call && !code && phase==='idle') return
    quiet()
    silence()
    if(call && native) send('stop')
    call=''
    holds.delete('native')
    waiting=started=false
    queued=undefined
    paused=false
    error=code?errors[code]||errors.interrupted:''
    notify(code?'error':'idle')
  }
  function fail(code){end(code)}
  function stop(){end()}
  function start({wait=false}={}){
    if(disposed || call) return false
    if(!supported){fail('unsupported');return false}
    if(env.document.hidden || holds.size) return false
    call=env.crypto.randomUUID()
    error=''
    paused=false
    idleCount=0
    if(wait){waiting=true;notify('waiting')}
    else listen()
    return !!call
  }
  function accepted(id,t){return !!id && call===id && turn===t && listening}
  function recognized(raw){
    const text=String(raw||'').trim()
    if(!text) return noSpeech()
    quiet()
    idleCount=0
    waiting=true
    notify('waiting')
    if(call) onTranscript(text)
  }
  function noSpeech(){
    quiet()
    if(++idleCount>=3){
      paused=true
      notify('paused')
      return
    }
    notify('requesting')
    retry=env.setTimeout(()=>listen(),500)
  }
  function ready(){
    env.clearTimeout(timeout)
    timeout=env.setTimeout(()=>fail('timeout'),75000)
    notify('listening')
  }
  function received({detail}){
    if(!native || !detail || !call || detail.call!==call) return
    if(detail.type==='ended') return stop()
    if(detail.type==='suspend' || detail.type==='resume'){
      if(detail.turn!==turn) return
      hold('native',detail.type==='suspend')
      return
    }
    if(!accepted(detail.call,detail.turn)) return
    if(detail.type==='ready') ready()
    else if(detail.type==='draft') interim(detail.text)
    else if(detail.type==='final') recognized(detail.text)
    else if(detail.type==='silence') noSpeech()
    else if(detail.type==='error') fail(detail.code||'apple')
  }
  function browser(id,t){
    const valid=()=>accepted(id,t)
    try{
      const input=reader=new Recognition()
      input.lang=lang
      input.continuous=false
      input.interimResults=true
      input.onstart=()=>{if(valid()) ready()}
      input.onresult=event=>{
        if(!valid()) return
        let final='',partial=''
        for(const item of Array.from(event.results)){
          if(item.isFinal) final+=item[0]?.transcript||''
          else partial+=item[0]?.transcript||''
        }
        if(final.trim()) recognized(final)
        else interim(partial.trim())
      }
      input.onerror=event=>{
        if(valid()) event.error==='no-speech'?noSpeech():fail(event.error)
      }
      input.onend=()=>{if(valid()) noSpeech()}
      input.start()
    }catch(e){if(valid()) fail(e?.name==='NotAllowedError'?'not-allowed':'interrupted')}
  }
  function listen(){
    if(!call || listening || utterance) return
    waiting=false
    if(holds.size || env.document.hidden) return notify('held')
    if(paused) return notify('paused')
    env.clearTimeout(retry)
    const remaining=quietUntil-env.performance.now()
    if(remaining>0){
      notify('requesting')
      retry=env.setTimeout(()=>listen(),remaining)
      return
    }
    listening=true
    const id=call,t=++turn
    timeout=env.setTimeout(()=>fail('timeout'),60000)
    notify('requesting')
    if(!accepted(id,t)) return
    if(native){
      send(started?'listen':'start')
      started=true
    }else browser(id,t)
  }
  function pause(value=true){
    if(!call || !!value===paused) return
    paused=!!value
    if(paused) quiet()
    if(utterance || waiting || holds.size) notify(phase)
    else if(paused) notify('paused')
    else {idleCount=0;listen()}
  }
  function interrupt(){
    if(!call) return
    silence()
    queued=undefined
    if(waiting) notify(holds.size?'held':'waiting')
    else listen()
  }
  function mute(value=true){
    muted=!!value || !canSpeak
    if(muted && utterance) interrupt()
    else notify(phase)
  }
  function wait(){
    if(!call) return
    quiet()
    silence()
    queued=undefined
    waiting=true
    notify(holds.size?'held':'waiting')
  }
  function speak(text,{wait=false}={}){
    if(!call) return
    quiet()
    silence()
    waiting=wait
    queued=undefined
    if(holds.size || env.document.hidden){
      if(!muted) queued={text,wait}
      return notify('held')
    }
    error=''
    const chunks=canSpeak && !muted?sentences(text):[]
    let index=0
    function playbackFailed(){
      silence()
      error=errors.playback
      if(waiting) notify('waiting')
      else listen()
    }
    function next(){
      env.clearTimeout(playback)
      if(!call) return
      if(index>=chunks.length){
        if(utterance) quietUntil=env.performance.now()+300
        utterance=playbackTail=undefined
        if(waiting) return notify('waiting')
        return listen()
      }
      try{
        playbackTail={text:chunks.slice(index).join(' '),wait}
        const part=utterance=new Utterance(chunks[index++])
        part.lang=lang
        part.onend=()=>{if(part===utterance) next()}
        part.onerror=()=>{if(part===utterance) playbackFailed()}
        playback=env.setTimeout(part.onerror,45000)
        if(phase!=='speaking') notify('speaking')
        if(part===utterance) synth.speak(part)
      }catch{playbackFailed()}
    }
    next()
  }
  function hold(reason,value){
    if(holds.has(reason)===!!value) return
    if(value) holds.add(reason)
    else holds.delete(reason)
    if(!call) return
    if(holds.size){
      if(phase==='held') return
      quiet()
      queued??=playbackTail
      silence()
      return notify('held')
    }
    const reply=queued
    queued=undefined
    if(reply && !muted) speak(reply.text,{wait:reply.wait})
    else if(waiting) notify('waiting')
    else listen()
  }
  const hidden=()=>hold('visibility',env.document.hidden)
  env.addEventListener('pagehide',stop)
  env.document.addEventListener('visibilitychange',hidden)
  if(native) env.addEventListener('lumaVoice',received)
  function dispose(){
    disposed=true
    stop()
    env.removeEventListener('pagehide',stop)
    env.document.removeEventListener('visibilitychange',hidden)
    if(native) env.removeEventListener('lumaVoice',received)
  }
  return {state,start,stop,pause,mute,listen,wait,hold,speak,interrupt,dispose}
}
