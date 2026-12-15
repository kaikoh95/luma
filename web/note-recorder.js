// One take per editor. The only data passed to the host is text the user
// explicitly inserts. A stale permission result never starts a new take.
const maxBytes=64*1024*1024,maxTime=120*60*1000,maxText=12000
const stamp=seconds=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,'0')).join(':')
const extension=type=>({'audio/webm':'webm','audio/mp4':'m4a','audio/x-m4a':'m4a','audio/ogg':'ogg',
  'audio/mpeg':'mp3','audio/aac':'aac','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac',
  'video/mp4':'mp4','video/webm':'webm'})[type.split(';')[0].toLowerCase()]||'audio'
const release=stream=>{
  for(const track of stream?.getTracks()||[]) track.stop()
}
const mounted=new WeakMap()
const filename=(video,mime)=>'Luma-'+(video?'screen-':'audio-')+new Date().toISOString().slice(0,19).replaceAll(':','-')+'.'+extension(mime)
function outputType(video){
  const choices=video?['video/webm','video/mp4']:['audio/webm','audio/mp4','audio/ogg']
  return choices.find(type=>MediaRecorder.isTypeSupported?.(type))
}
const abortFile=writer=>{try{writer?.abort().catch(()=>{})}catch{}}

export function noteRecorder(host,{insert,announce}){
  mounted.get(host)?.dispose()
  const root=document.createElement('section')
  root.className='note-recorder'
  root.setAttribute('aria-label','Note recorder')
  // Static controls stay mounted across timer ticks, live text and pause.
  root.innerHTML=`
    <div class="nr-head">
      <span class="nr-symbol" aria-hidden="true">
        <svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="13" rx="3"/>
          <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>
      </span>
      <div class="nr-title"><strong tabindex="-1"></strong><span class="nr-hint"></span></div>
      <time aria-label="Recording duration" hidden>00:00</time>
      <div class="nr-sources">
        <button type="button" data-nr="record">Record audio</button>
        <button type="button" data-nr="screen">Record screen</button>
      </div>
    </div>
    <div class="nr-setup" hidden>
      <p>Recording stays on this device and can continue when you switch tabs or apps. Stop and save it before leaving Notes.</p>
      <fieldset class="nr-capture" hidden>
        <legend>Tab, window or screen</legend>
        <p>Choose what to share in your browser when you start. Hide private content and notifications first.</p>
        <div class="nr-tracks">
          <label><input type="checkbox" data-nr="video" autocomplete="off">Screen video</label>
          <label><input type="checkbox" data-nr="shared" autocomplete="off">Shared audio</label>
          <label><input type="checkbox" data-nr="mic" autocomplete="off">Microphone</label>
        </div>
        <p class="nr-source-help"></p>
      </fieldset>
      <p class="nr-unsupported" hidden></p>
      <label class="nr-option"><input type="checkbox" data-nr="live" autocomplete="off">Live microphone transcript on this device</label>
      <p class="nr-support"></p>
      <div class="nr-storage">
        <p class="nr-storage-help"></p>
        <button type="button" data-nr="file" hidden>Choose save file</button>
      </div>
      <label class="nr-permission"><input type="checkbox" data-nr="consent" autocomplete="off">I have permission from everyone being recorded.</label>
    </div>
    <progress max="7200" value="0" aria-label="Recording time used" hidden></progress>
    <p class="nr-warning" aria-live="polite" hidden></p>
    <div class="nr-player" hidden>
      <audio controls preload="metadata" aria-label="Play recording"></audio>
      <video controls playsinline preload="metadata" aria-label="Play screen recording" hidden></video>
      <div class="nr-review" role="group" aria-label="Playback review">
        <div>
          <button type="button" data-nr="back" aria-label="Back 10 seconds">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 4v6h6M4 10a8 8 0 1 1 1.5 7"/></svg>Back 10 s
          </button>
          <label>Speed<select data-nr="speed" aria-label="Playback speed" autocomplete="off">
            <option value="0.5">0.5×</option><option value="0.75">0.75×</option>
            <option value="1" selected>1×</option><option value="1.25">1.25×</option>
            <option value="1.5">1.5×</option><option value="1.75">1.75×</option><option value="2">2×</option>
          </select></label>
        </div>
        <div class="nr-times" hidden>
          <label>Timestamps<select data-nr="timestamps" autocomplete="off"></select></label>
          <button type="button" data-nr="jump" aria-label="Jump to selected timestamp">Jump</button>
        </div>
      </div>
      <p class="nr-seek-hint" hidden></p>
    </div>
    <div class="nr-transcript" hidden>
      <label>Draft transcript<textarea dir="auto" rows="3" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off"></textarea></label>
      <p>Review or select part before adding. Inserted text follows your note’s sync settings.</p>
      <button type="button" data-nr="insert">Insert transcript</button>
    </div>
    <p class="nr-status" role="status" aria-atomic="true"></p>
    <div class="nr-controls">
      <button type="button" data-nr="cancel">Cancel</button>
      <button type="button" data-nr="start" class="nr-primary">Start recording</button>
      <button type="button" data-nr="pause">Pause</button>
      <button type="button" data-nr="stop" class="nr-stop">Stop recording</button>
      <button type="button" data-nr="mark">Insert timestamp</button>
      <button type="button" data-nr="download" class="nr-primary">Download audio</button>
      <button type="button" data-nr="discard">Discard</button>
    </div>
    <div class="nr-confirm" hidden>
      <p>Discard this recording and its draft transcript? Text you inserted stays in the note.</p>
      <div class="nr-controls">
        <button type="button" data-nr="keep">Keep audio</button>
        <button type="button" data-nr="confirm" class="nr-stop">Discard recording</button>
      </div>
    </div>`
  const find=selector=>root.querySelector(selector)
  const el=Object.fromEntries([...root.querySelectorAll('[data-nr]')].map(node=>[node.dataset.nr,node]))
  const clock=find('time'),meter=find('progress'),sound=find('audio'),video=find('video'),draft=find('textarea')
  let player=sound
  const reviewBar=find('.nr-review'),times=find('.nr-times'),seekHint=find('.nr-seek-hint')
  const support=find('.nr-support'),status=find('.nr-status'),confirmation=find('.nr-confirm')
  const warning=find('.nr-warning'),capture=find('.nr-capture')
  const media=window.isSecureContext && window.MediaRecorder && navigator.mediaDevices
  const microphone=!!media?.getUserMedia,display=!!(media?.getDisplayMedia && window.MediaStream)
  const Mixer=window.AudioContext||window.webkitAudioContext
  const speech=[window.SpeechRecognition,window.webkitSpeechRecognition].find(C=>
    typeof C==='function' && C.prototype && typeof C.available==='function' && 'processLocally' in C.prototype)
  const language=navigator.language||'en-US'
  const fallback='On-device transcription is unavailable here. Type or paste text into your note.'
  const speechHint=speech?'Checks for an installed language pack ('+language+'). No downloads.':fallback
  const labels={idle:display?'Record a note':'Audio note',setup:'Before recording',asking:'Waiting for microphone',
    recording:'Recording',paused:'Paused',finishing:'Finishing recording',ready:'Recording ready',unavailable:'Recording unavailable'}
  const initial=microphone || display?'idle':'unavailable'
  let phase,disposed=false,take,probe,localReady=false,screen=false,selectedFile,picker
  draft.maxLength=maxText
  const useMic=()=>!screen || el.mic.checked
  const useVideo=()=>screen && el.video.checked
  const useShared=()=>screen && el.shared.checked
  const usable=()=>!screen || ((useVideo() || useShared()) && (!useMic() || microphone) && (!useMic() || !useShared() || Mixer))
  function say(message){
    status.textContent=message
    if(message) announce?.(message)
  }
  function paint(next,focus){
    const move=focus && root.contains(document.activeElement)
    root.dataset.state=phase=next
    const active=phase==='recording'||phase==='paused',ready=phase==='ready'
    const review=ready && !confirmation.hidden
    find('.nr-title strong').textContent=phase==='asking' && screen?'Waiting for access':labels[phase]
    find('.nr-hint').textContent=phase==='unavailable'?'Use a supported browser or type or paste text into your note.':
      phase==='asking'?(screen?'Check your browser’s permission prompts.':'Allow audio access in your browser.'):
      ready?(take.saved?'Saved to your file.':'Download before closing this note.'):
      phase==='finishing' && take.file?'Keep this page open while saving.':
      phase==='paused'?(screen?'Recording paused. Sharing is still on.':'Microphone muted'):
      active?take.sources:display?'Local only · Up to 2 hours':'Up to 2 hours · 64 MiB'
    find('.nr-setup').hidden=phase!=='setup'
    clock.hidden=!active && !ready && phase!=='finishing'
    meter.hidden=!active
    find('.nr-player').hidden=!ready || !take.url
    el.record.hidden=phase!=='idle' || !microphone
    el.screen.hidden=phase!=='idle' || !display
    find('.nr-sources').hidden=phase!=='idle'
    el.cancel.hidden=phase!=='asking' && phase!=='setup'
    el.start.hidden=phase!=='setup'
    el.start.disabled=!el.consent.checked || !!probe || !!picker || !usable()
    el.start.textContent=screen?'Choose what to share':'Start recording'
    el.pause.hidden=!active || !take.rec.pause || !take.rec.resume
    el.pause.textContent=phase==='paused'?'Resume':'Pause'
    el.stop.hidden=!active
    el.mark.hidden=!active && !(ready && take.url && !review)
    if(active) el.mark.disabled=false
    el.mark.title=ready?'Insert the current playback position':'Insert the current recording time'
    el.discard.hidden=!ready || review
    el.download.hidden=!ready || !take.url || review || take.saved
    if(ready){
      el.download.textContent=take.video?'Download video':'Download audio'
      el.keep.textContent=take.saved?'Keep reviewing':take.video?'Keep video':'Keep audio'
      el.discard.textContent=take.saved?'Close review':'Discard'
      el.confirm.textContent=take.saved?'Close review':'Discard recording'
      confirmation.querySelector('p').textContent=take.saved?
        'Close this review and clear the draft transcript? The saved file and inserted text will stay.':
        'Discard this recording and its draft transcript? Text you inserted stays in the note.'
    }
    find('.nr-transcript').hidden=!(active && take.dictate || ready && (take.dictate || draft.value))
    el.insert.hidden=!ready || review
    draft.readOnly=!ready || review
    if(ready){
      updateInsert()
      updateReview()
    }
    if(move) focus.focus({preventScroll:true})
  }
  function configure(){
    if(selectedFile?.video!==useVideo()) selectedFile=null
    find('.nr-option').hidden=!speech || !useMic()
    support.hidden=!useMic()
    capture.hidden=!screen
    el.mic.disabled=!microphone
    const supportNote=find('.nr-unsupported')
    supportNote.hidden=display && (!screen || microphone)
    supportNote.textContent=!display?'Screen recording needs a supported desktop browser.':'Microphone access is unavailable in this browser.'
    const hints=[]
    if(!useVideo()) hints.push(useShared()?'Audio only. The picker still requests a picture, which is left out of the file.':'Choose screen video or shared audio. For microphone only, use Record audio.')
    if(useShared()) hints.push('Enable audio in the picker if offered. Some sources share no sound.')
    if(useMic() && useShared()) hints.push(Mixer?'Use headphones to avoid echo.':'Mixing is unavailable here. Choose one audio source.')
    if(useVideo() && !useMic() && !useShared()) hints.push('Video only. No sound will be recorded.')
    find('.nr-source-help').textContent=hints.join(' ')
    const save=typeof window.showSaveFilePicker==='function' && !!outputType(useVideo())
    el.file.hidden=!save
    el.file.disabled=!!picker
    el.file.textContent=selectedFile?'Use memory':'Choose save file'
    find('.nr-storage-help').textContent=selectedFile?
      'Saving to a new file · Up to 2 hours. Stop and wait for confirmation before closing.':
      'In memory · Stops near 64 MiB or 2 hours.'+(useVideo()?' Video can fill this in minutes.':'')+
      (save?' For longer recordings, choose a new local file.':'')
    if(!useMic()){
      cancelProbe()
      localReady=el.live.checked=false
      support.textContent=speechHint
    }
  }
  function setup(displayMode){
    screen=displayMode
    el.video.checked=screen
    localReady=el.mic.checked=el.shared.checked=el.consent.checked=el.live.checked=false
    support.textContent=speechHint
    configure()
    say('')
    paint('setup',screen?el.video:el.consent)
  }
  el.record.onclick=()=>{if(!disposed && phase==='idle' && microphone) setup(false)}
  el.screen.onclick=()=>{if(!disposed && phase==='idle' && display) setup(true)}
  el.video.onchange=el.mic.onchange=el.shared.onchange=()=>{
    if(phase!=='setup') return
    el.consent.checked=false
    say('')
    configure()
    paint('setup')
  }
  el.file.onclick=async event=>{
    if(!event.isTrusted || phase!=='setup' || disposed || picker) return
    if(selectedFile){selectedFile=null;configure();say('');return}
    const video=useVideo(),mime=outputType(video),job=picker={}
    paint('setup')
    el.file.disabled=true
    try{
      const handle=await window.showSaveFilePicker({suggestedName:filename(video,mime),
        types:[{description:video?'Screen recording':'Audio recording',accept:{[mime]:['.'+extension(mime)]}}],excludeAcceptAllOption:true})
      if(picker!==job || disposed || video!==useVideo()) return
      const file=await handle.getFile()
      if(picker!==job || disposed || video!==useVideo()) return
      if(file.size!==0 || !file.name.toLowerCase().endsWith('.'+extension(mime)))
        return say('Choose a new, empty .'+extension(mime)+' file to avoid replacing a recording.')
      selectedFile={handle,mime,video}
      say('File selected. Recording starts only when you choose to begin.')
    }catch(error){
      if(picker===job && error.name!=='AbortError') say('Couldn’t select a local file. You can still record in memory.')
    }finally{
      if(picker===job){picker=null;configure();paint('setup')}
    }
  }
  el.consent.onchange=()=>{if(phase==='setup') paint('setup')}
  function cancelProbe(){
    clearTimeout(probe?.timer)
    probe=null
  }
  el.live.onchange=async()=>{
    if(phase!=='setup' || !speech || disposed || !useMic()) return
    cancelProbe()
    if(!el.live.checked) return setupSpeech(false)
    const request=probe={}
    support.textContent='Checking this device…'
    paint('setup')
    const finish=available=>{
      if(probe!==request || disposed || phase!=='setup') return
      cancelProbe()
      setupSpeech(available,available?'Ready for on-device transcription ('+language+').':fallback)
    }
    request.timer=setTimeout(()=>finish(false),5000)
    try{finish(await speech.available({langs:[language],processLocally:true})==='available')}
    catch{finish(false)}
  }
  function setupSpeech(enabled,message=''){
    localReady=el.live.checked=enabled
    support.textContent=message||'Transcription is off. You can type or paste notes.'
    paint('setup')
    if(message) say(message===fallback?'Recording will continue without a transcript.':'')
  }
  function endSpeech(r){
    const listener=r.listener
    if(!listener) return
    r.listener=null
    listener.onresult=listener.onerror=listener.onend=null
    try{listener.abort()}catch{try{listener.stop()}catch{}}
  }
  function dictate(r){
    if(!r.dictate) return
    const stop=()=>{
      endSpeech(r)
      r.dictate=false
      paint(phase)
      say('Live transcription stopped. Recording continues. You can type or paste notes.')
    }
    try{
      const listener=r.listener=new speech()
      listener.processLocally=true
      if(listener.processLocally!==true) return stop()
      listener.lang=language
      listener.continuous=true
      listener.interimResults=true
      const before=draft.value.trim()
      const current=()=>take===r && r.listener===listener && phase==='recording'
      listener.onresult=event=>{
        if(!current()) return
        let value=before
        for(let i=0;i<event.results.length && value.length<maxText;i++){
          const part=event.results[i][0]?.transcript?.trim()
          if(part) value+=(value?' ':'')+part
        }
        draft.value=value.slice(0,maxText)
        draft.scrollTop=draft.scrollHeight
        if(value.length>=maxText) stop()
      }
      listener.onerror=listener.onend=()=>{if(current()) stop()}
      listener.start(r.track)
    }catch{stop()}
  }
  function elapsed(r){
    const active=phase==='recording'?Math.max(performance.now()-r.start,Date.now()-r.wall,0):0
    return Math.min(maxTime,r.ms+active)
  }
  function tick(r){
    if(take!==r || phase!=='recording') return
    const ms=elapsed(r),seconds=Math.floor(ms/1000)
    if(r.shared && !r.warning){
      const muted=r.shared.muted || !r.shared.enabled
      if(r.analyser && !muted){
        r.analyser.getByteTimeDomainData(r.samples)
        if(r.samples.some(v=>Math.abs(v-128)>1)) r.signalAt=ms
      }
      const silent=r.analyser && ms-r.signalAt>8000
      warn(muted?'Shared audio is muted. Check the source.':
        silent?'No shared sound detected recently. Check playback and the audio option in your browser’s picker.':'')
    }
    if(meter.value!==seconds){
      meter.value=seconds
      clock.textContent=stamp(seconds)
      clock.dateTime='PT'+seconds+'S'
    }
    if(ms>=maxTime) finish(r,'The two-hour limit was reached.')
  }
  function unhook(r){
    if(r.rec) r.rec.ondataavailable=r.rec.onstop=r.rec.onerror=null
    clearTimeout(r.wait)
  }
  function releaseInput(r){
    clearInterval(r.interval)
    endSpeech(r)
    for(const track of r.tracks){
      track.onended=null
      try{track.stop()}catch{}
    }
    r.tracks.clear()
    for(const node of r.nodes) try{node.disconnect()}catch{}
    r.nodes=[]
    if(r.mixer) try{r.mixer.close().catch(()=>{})}catch{}
    r.shared=r.track=r.mixer=r.analyser=r.samples=null
  }
  function warn(message){
    if(message!==warning.textContent) warning.textContent=message
    warning.hidden=!message
  }
  function watch(r,stream,reason){
    if(take!==r || !root.isConnected || disposed){
      release(stream)
      if(take===r) clear()
      return false
    }
    for(const track of stream.getTracks()){
      r.tracks.add(track)
      track.onended=()=>{
        if(take!==r) return
        if(phase==='asking') clear(reason)
        else finish(r,reason)
      }
    }
    return true
  }
  function connect(r){
    const mix=!!(r.shared && r.track)
    if(!r.shared || !r.mixer || r.mixer.state!=='running'){
      if(mix) throw Error()
      return r.track||r.shared
    }
    // There is no route to the speakers. An optional level check sees
    // only the shared track. Dictation receives only the original mic.
    const keep=node=>{r.nodes.push(node);return node}
    const source=track=>keep(r.mixer.createMediaStreamSource(new MediaStream([track])))
    let shared
    try{shared=source(r.shared)}catch{
      if(mix) throw Error()
      return r.shared
    }
    if(r.mixer.createAnalyser) try{
      const analyser=keep(r.mixer.createAnalyser())
      analyser.fftSize=1024
      r.samples=new Uint8Array(analyser.fftSize)
      r.signalAt=0
      shared.connect(analyser)
      r.analyser=analyser
    }catch{} // A level indicator is optional when recording a live track.
    if(!mix) return r.shared
    const destination=keep(r.mixer.createMediaStreamDestination())
    if(!watch(r,destination.stream,'Audio mixing ended.')) throw Error()
    for(const input of [shared,source(r.track)]){
      const gain=keep(r.mixer.createGain())
      gain.gain.value=0.5
      input.connect(gain)
      gain.connect(destination)
    }
    return destination.stream.getAudioTracks()[0]
  }
  // Only successfully inserted timestamps from this take are jump targets.
  // A note may also contain unrelated times from older or pasted transcripts.
  function showTimes(r,selected){
    times.hidden=!r.marks.size
    el.timestamps.replaceChildren(...[...r.marks].sort((a,b)=>a-b).map(t=>new Option(stamp(t),String(t))))
    if(selected!==undefined) el.timestamps.value=String(selected)
  }
  const reviewing=()=>phase==='ready' && !disposed && take?.url && take.url===player.src && confirmation.hidden
  function reachable(seconds,ranges=player.seekable){
    if(!reviewing() || player.error || !player.readyState || !Number.isFinite(seconds) || seconds<0) return false
    for(let i=0;i<ranges?.length;i++){
      if(ranges.end(i)>ranges.start(i) && ranges.start(i)<=seconds && seconds<=ranges.end(i)) return true
    }
    return false
  }
  const earlier=()=>Math.max(0,player.currentTime-10)
  function updateReview(){
    if(!take?.url || phase!=='ready') return
    const loaded=!!player.readyState && !player.error,ranges=player.seekable
    const canJump=!!take.marks.size && reachable(Number(el.timestamps.value),ranges)
    const canRewind=player.currentTime>0 && reachable(earlier(),ranges)
    const hint=player.error?'Playback is unavailable here. '+(take.saved?'Open your saved file.':'Download a copy to play on your device.'):
      !loaded?(take.video?'Waiting for video details.':'Waiting for audio details.'):
      !ranges?.length?'Seeking is unavailable. Try playing the recording or opening a saved copy.':
      take.marks.size && !canJump?'The selected timestamp is outside the available recording.':''
    // Native timeupdate may be the only signal that a range is now seekable.
    // Skip DOM writes until a control or its explanation actually changes.
    const speed=String(player.playbackRate)
    const key=[loaded,canJump,canRewind,hint,confirmation.hidden].join('|')
    if(take.review===key && el.speed.value===speed) return
    take.review=key
    if(seekHint.textContent!==hint) seekHint.textContent=hint
    seekHint.hidden=!hint || !confirmation.hidden
    reviewBar.hidden=!!player.error || !confirmation.hidden
    el.mark.disabled=!loaded
    el.back.disabled=!canRewind
    el.jump.disabled=!canJump
    el.speed.disabled=!loaded
    if(el.speed.value!==speed && Number.isFinite(player.playbackRate)){
      el.speed.querySelector('[data-other]')?.remove()
      if(![...el.speed.options].some(o=>o.value===speed)){
        const rate=new Option(speed+'×',speed)
        rate.dataset.other=''
        el.speed.append(rate)
      }
    }
    if(el.speed.value!==speed) el.speed.value=speed
  }
  function seek(seconds){
    if(!reviewing()) return
    if(reachable(seconds)){
      try{
        player.currentTime=seconds
        if(player.seeking || Math.abs(player.currentTime-seconds)<1){
          updateReview()
          return say((player.seeking?'Seeking to ':'At ')+stamp(seconds)+'.')
        }
      }catch{}
    }
    updateReview()
    say('Couldn’t jump to that position. Try playing or downloading the recording.')
  }
  el.back.onclick=()=>seek(earlier())
  el.timestamps.onchange=updateReview
  el.jump.onclick=()=>{if(take?.marks.has(Number(el.timestamps.value))) seek(Number(el.timestamps.value))}
  el.speed.onchange=()=>{
    if(!reviewing() || player.error || !player.readyState) return
    const speed=Number(el.speed.value)
    try{player.playbackRate=speed}catch{}
    if(player.playbackRate!==speed) say('Playback speed couldn’t be changed in this browser.')
    updateReview()
  }
  for(const media of [sound,video]){
    media.onloadedmetadata=media.ondurationchange=media.oncanplay=media.onprogress=media.onratechange=updateReview
    media.onseeked=media.ontimeupdate=updateReview
    media.onerror=()=>{
      if(media===player && reviewing() && player.error){
        updateReview()
        say(take.saved?'Playback failed. Check your saved copy.':'Playback failed. You can still download a copy.')
      }
    }
  }
  function clear(message='',focus=screen?el.screen:el.record){
    cancelProbe()
    selectedFile=picker=null
    warn('')
    removal.disconnect()
    const r=take
    take=null
    if(r){
      unhook(r)
      if(r.rec && r.rec.state!=='inactive') try{r.rec.stop()}catch{}
      releaseInput(r)
      if(r.writer) abortFile(r.writer)
      r.parts=[]
      r.marks.clear()
      el.timestamps.replaceChildren()
      if(r.url){
        player.pause()
        player.removeAttribute('src')
        player.load()
        try{player.playbackRate=1}catch{}
        el.speed.querySelector('[data-other]')?.remove()
        el.speed.value='1'
        URL.revokeObjectURL(r.url)
      }
    }
    confirmation.hidden=true
    draft.value=''
    el.live.checked=el.consent.checked=false
    if(!disposed){
      say(message)
      paint(initial,focus)
    }
  }
  // File mode feeds one ordered stream of native chunks into a fresh file.
  // Stop before the in-memory queue fills. A slow or full disk is visible.
  function chunk(r,data){
    if(take!==r || !data?.size || r.full || r.failed) return
    const buffered=r.file?r.pending:r.bytes
    if(buffered+data.size>maxBytes){
      r.full=true
      r.reason='Recording stopped at the memory limit. The last part was too large to keep. Check the file.'
      return finish(r,r.reason)
    }
    r.bytes+=data.size
    if(r.file){
      r.pending+=data.size
      r.writes=r.writes.then(async()=>{
        if(take!==r || r.failed) return
        try{await r.writer.write(data)}
        catch{r.failed=true;finish(r,'Saving failed.')}
        finally{r.pending-=data.size}
      })
    }else r.parts.push(data)
    // Leave headroom for the final dataavailable event when stopping.
    if(buffered+data.size>=maxBytes-2*1024*1024)
      finish(r,r.file?'Saving fell behind. Recording stopped early.':'Recording stopped near the 64 MiB memory limit.')
  }
  async function ready(r){
    if(take!==r || phase==='ready' || r.closing) return
    r.closing=true
    if(phase!=='finishing'){
      r.ms=elapsed(r)
      r.reason='Recording ended early. Check it before use.'
      paint('finishing')
    }
    unhook(r)
    releaseInput(r)
    const type=r.parts[0]?.type || r.rec.mimeType || r.file?.mime || 'application/octet-stream'
    let blob
    if(r.file){
      try{
        await r.writes
        if(take!==r) return
        if(!r.bytes || r.failed || !r.writer) throw Error()
        await r.writer.close()
        r.writer=null
        if(take!==r) return
        r.saved=true
        blob=await r.file.handle.getFile()
        if(take!==r) return
        if(blob.size!==r.bytes){
          blob=null
          r.reason='The saved file size differs from the recording. Check it before closing.'
        }
      }catch{
        if(take!==r) return
        if(r.writer) abortFile(r.writer)
        r.writer=null
        r.reason=r.saved?'File saved. Preview unavailable here.':'Couldn’t save this recording. Check available space and choose a new file.'
      }
    }else if(r.bytes) blob=new Blob(r.parts,{type})
    r.parts=[]
    r.rec=null
    if(blob){
      try{
        r.url=URL.createObjectURL(blob)
        r.name=filename(r.video,type)
        player=r.video?video:sound
        sound.hidden=r.video
        video.hidden=!r.video
        player.src=r.url
        showTimes(r)
      }catch{r.reason=r.saved?'File saved. Preview unavailable here.':'Couldn’t prepare the recording. No copy was saved.'}
    }
    if(!r.url && !draft.value) return clear(r.reason || (r.video?'No video was captured. Check screen sharing and try again.':
      'No audio was captured. Check microphone access and try again.'))
    clock.textContent=stamp(r.ms/1000)
    clock.dateTime='PT'+Math.floor(r.ms/1000)+'S'
    paint('ready',r.url?player:draft)
    say(r.reason || (!r.url?'No recording was captured. You can still review the draft transcript.':
      r.saved?'Recording saved to your file.':r.screen?'Sharing stopped. Review and download a copy.':'Microphone off. Play the recording or download a copy.'))
  }
  function finish(r,reason=''){
    if(take!==r || !['recording','paused'].includes(phase)) return
    r.ms=elapsed(r)
    r.reason=reason
    paint('finishing',find('.nr-title strong'))
    r.wait=setTimeout(()=>{r.reason='Recording did not finish normally. Check the saved result.';void ready(r)},4000)
    try{if(r.rec.state!=='inactive') r.rec.stop()}catch{r.reason='Recording ended early. The file may be incomplete.'}
    releaseInput(r)
  }
  async function startFile(r){
    // A selected file may have changed while the user chose a screen.
    const file=await r.file.handle.getFile()
    if(take!==r) return
    if(file.size) throw Error()
    const writer=await r.file.handle.createWritable({mode:'exclusive'})
    if(take!==r){abortFile(writer);return}
    r.writer=writer
    r.pending=0
    r.writes=Promise.resolve()
  }
  el.start.onclick=async event=>{
    if(!event.isTrusted || disposed || phase!=='setup' || !root.isConnected || !el.consent.checked || probe || picker || !usable()) return
    const mic=useMic(),shared=useShared()
    const r=take={parts:[],bytes:0,ms:0,marks:new Set(),tracks:new Set(),nodes:[],screen,
      video:useVideo(),file:selectedFile,dictate:mic && localReady && el.live.checked}
    removal.observe(document,{childList:true,subtree:true})
    let stage=screen?'share':'mic'
    try{
      // Both the optional mixer and the browser picker start in the same
      // trusted gesture. No permission or capture starts during setup.
      if(shared && Mixer) try{
        r.mixer=new Mixer()
        if(r.mixer.state==='suspended') r.mixer.resume().catch(()=>{})
      }catch{}
      const getMic=()=>media.getUserMedia({audio:true,video:false})
      const requested=screen?media.getDisplayMedia({
        video:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:15,max:24}},
        audio:shared,...(shared?{systemAudio:'include'}:{})
      }):getMic()
      say('')
      paint('asking',el.cancel)
      const source=await requested
      if(!watch(r,source,screen?'Screen sharing ended.':'The microphone disconnected. Check the recording.')) return
      let picture
      if(screen){
        picture=source.getVideoTracks()[0]
        if(!picture || picture.readyState==='ended') throw Error()
        if(shared){
          r.shared=source.getAudioTracks().find(track=>track.readyState!=='ended')
          if(!r.shared){
            if(!r.video && !mic) return clear('No shared audio was provided. Choose a tab with audio enabled or record your microphone.')
            r.warning=mic?'No shared audio was provided. Only the microphone is included.':
              'No shared audio was provided. This video is silent.'
            warn(r.warning)
          }
        }
      }
      if(mic){
        stage='mic'
        const voice=screen?await getMic():source
        if(screen && !watch(r,voice,'The microphone disconnected. Check the recording.')) return
        r.track=voice.getAudioTracks()[0]
        if(!r.track || r.track.readyState==='ended') throw Error()
      }
      stage='mix'
      const track=connect(r)
      if(!r.video && !track) throw Error()
      const stream=screen?new MediaStream([...(r.video?[picture]:[]),...(track?[track]:[])]):source
      r.sources=[r.video?'Screen':'',r.shared?'Shared audio':'',r.track?'Microphone':'',!track?'No sound':''].filter(Boolean).join(' · ')
      if(r.file){
        stage='save'
        await startFile(r)
        if(take!==r) return
      }
      stage='record'
      if([...r.tracks].some(track=>track.readyState==='ended')) throw Error()
      const mimeType=r.file?.mime || outputType(r.video)
      const rec=r.rec=new MediaRecorder(stream,{audioBitsPerSecond:64000,
        ...(r.video?{videoBitsPerSecond:1500000}:{}),...(mimeType?{mimeType}:{})})
      rec.ondataavailable=({data})=>chunk(r,data)
      rec.onstop=()=>void ready(r)
      rec.onerror=()=>finish(r,'Recording was interrupted. Check it before use.')
      rec.start(1000)
      clock.textContent='00:00'
      clock.dateTime='PT0S'
      meter.value=0
      r.start=performance.now()
      r.wall=Date.now()
      paint('recording',el.stop)
      r.interval=setInterval(()=>tick(r),500)
      say('Recording started.'+(r.warning?' '+r.warning:''))
      dictate(r)
    }catch(error){
      if(take===r) clear(stage==='save'?'Couldn’t open the local file. Choose a new, empty file and try again.':
        stage==='mix'?'Couldn’t combine these audio sources. Choose one source and try again.':
        stage==='share'?'Screen sharing was cancelled or unavailable. Try a supported desktop browser or record audio only.':
        stage==='mic' && error?.name==='NotAllowedError'?'Microphone access was denied. Allow access to try again, or type or paste notes.':
        'Couldn’t start recording. Check the selected sources or try a different browser.')
    }
  }
  el.cancel.onclick=()=>{if(phase==='asking' || phase==='setup') clear()}
  el.pause.onclick=()=>{
    const r=take
    if(!r || !['recording','paused'].includes(phase)) return
    try{
      if(phase==='recording'){
        tick(r)
        if(phase!=='recording') return
        r.ms=elapsed(r)
        r.rec.pause()
        for(const track of r.tracks) track.enabled=false
        endSpeech(r)
        clearInterval(r.interval)
        paint('paused')
        say('Recording paused.')
      }else{
        for(const track of r.tracks) track.enabled=true
        r.rec.resume()
        r.start=performance.now()
        r.wall=Date.now()
        paint('recording')
        r.interval=setInterval(()=>tick(r),500)
        say('Recording resumed.')
        dictate(r)
      }
    }catch{finish(r,'Couldn’t change the recording state. Check the recording.')}
  }
  function stop(){
    if(disposed) return
    if(phase==='asking'||phase==='setup') clear('',null)
    else if(take) finish(take)
  }
  el.stop.onclick=stop
  const selected=()=>draft.selectionStart!==draft.selectionEnd
  const excerpt=()=>selected()?draft.value.slice(draft.selectionStart,draft.selectionEnd).trim():draft.value.trim()
  function updateInsert(){
    const value=excerpt()
    el.insert.textContent=selected()?'Insert selection':'Insert transcript'
    el.insert.disabled=!value || take?.added===value
  }
  draft.oninput=draft.onselect=draft.onselectionchange=updateInsert
  function add(value,success){
    let accepted=false
    try{accepted=!!insert(value)}catch{}
    if(disposed) return
    say(accepted?success:'Couldn’t add text. Check the note and available space.')
    return accepted
  }
  el.insert.onclick=()=>{
    if(phase!=='ready' || !confirmation.hidden) return
    const value=excerpt()
    if(!value || take.added===value) return
    if(add(value,'Transcript inserted.') && take){
      take.added=value
      el.insert.disabled=true
    }
  }
  el.mark.onclick=()=>{
    const r=take
    if(!r || !['recording','paused'].includes(phase) && !(reviewing() && player.readyState && !player.error)) return
    const seconds=Math.floor(phase==='ready'?player.currentTime:elapsed(r)/1000)
    if(!Number.isFinite(seconds) || seconds<0 || seconds>maxTime/1000) return
    if(!add('['+stamp(seconds)+']','Timestamp inserted.') || take!==r) return
    r.marks.add(seconds)
    if(phase==='ready'){
      showTimes(r,seconds)
      updateReview()
    }
  }
  el.download.onclick=()=>{
    if(phase!=='ready' || !take?.url || take.saved || !confirmation.hidden) return
    const link=document.createElement('a')
    link.href=take.url
    link.download=take.name
    root.append(link)
    link.click()
    link.remove()
    say('Check your downloads before discarding the recording.')
  }
  el.discard.onclick=()=>{
    if(phase!=='ready' || !take) return
    player.pause()
    confirmation.hidden=false
    paint('ready',el.keep)
  }
  el.keep.onclick=()=>{
    if(phase!=='ready') return
    confirmation.hidden=true
    paint('ready',el.discard)
  }
  el.confirm.onclick=()=>{if(phase==='ready' && !confirmation.hidden) clear(take.saved?'Review closed. Your file is saved.':'Recording discarded.')}
  const leave=()=>clear('',null)
  const check=()=>{if(take) tick(take)}
  const removal=new MutationObserver(()=>{if(!root.isConnected) dispose()})
  function dispose(){
    if(disposed) return
    disposed=true
    removal.disconnect()
    window.removeEventListener('pagehide',leave)
    document.removeEventListener('visibilitychange',check)
    clear()
    root.remove()
    mounted.delete(host)
  }
  const controls={dispose,stop,get busy(){return !!take}}
  mounted.set(host,controls)
  host.append(root)
  paint(initial)
  window.addEventListener('pagehide',leave)
  document.addEventListener('visibilitychange',check)
  return controls
}
