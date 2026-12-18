// No browser permissions, audio hardware, local speech services or external
// requests. All media, clocks, transcript events and interruptions are fixtures.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://recorder.test',errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({locale:'en-US',offline:true,reducedMotion:'reduce',viewport:{width:720,height:800},serviceWorkers:'block'})
page.setDefaultTimeout(4500)
page.on('pageerror',error=>errors.push(error.message))
await page.route('**/*',async route=>{
  const url=new URL(route.request().url())
  if(url.origin===origin && route.request().method()==='GET'){
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:`
      <!doctype html><html lang="en"><meta charset="utf-8"><title>Test notes</title>
      <link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/panels.css">
      <link rel="stylesheet" href="/appearance.css"><link rel="stylesheet" href="/note-recorder.css">
      <link rel="stylesheet" href="/note-editor.css">
      <style>body{display:block;height:auto;overflow:auto;margin:0}main{max-width:650px;padding:16px}form{display:block}</style>
      <body><main data-page="notes"><form><div id="host"></div></form></main></body></html>`})
    if(['/app.css','/panels.css','/appearance.css','/note-recorder.css','/note-editor.css','/note-recorder.js','/inter.woff2'].includes(url.pathname))
      return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
  }
  errors.push('Unexpected request')
  await route.abort()
})
await page.addInitScript(()=>{
  const f=window.fixture={access:'yes',tracks:[],attempts:[],recorders:[],inserts:[],announcements:[],checks:[],
    recognition:[],installs:0,pack:'available',accept:true,downloads:[],urls:new Map(),submits:0,offset:0,
    plays:0,metadata:true,ranges:[[0,70]],rate:1}
  const now=performance.now.bind(performance)
  Object.defineProperty(performance,'now',{value:()=>now()+f.offset})
  f.advance=ms=>{f.offset+=ms;document.dispatchEvent(new Event('visibilitychange'))}
  window.showSaveFilePicker=undefined
  f.track=kind=>{
    const track={kind,enabled:true,stopped:false,readyState:'live',stop(){this.stopped=true;this.readyState='ended'}}
    f.tracks.push(track)
    return track
  }
  Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(options){
    f.attempts.push(options)
    if(f.access==='denied') throw new DOMException('Private microphone','NotAllowedError')
    if(f.access==='wait') await new Promise(resolve=>f.allow=resolve)
    const track=f.track('audio')
    f.voice=track
    return {getTracks:()=>[track],getAudioTracks:()=>[track]}
  }}})
  window.MediaRecorder=f.Recorder=class {
    constructor(stream,options){
      this.stream=stream
      this.mimeType=options?.mimeType||'audio/mp4;codecs=mp4a.40.2'
      this.state='inactive'
      f.recorders.push(this)
    }
    start(interval){this.interval=interval;this.state='recording'}
    pause(){this.state='paused'}
    resume(){this.state='recording'}
    chunk(n=120){this.ondataavailable?.({data:new Blob([new Uint8Array(n)],{type:this.mimeType})})}
    stop(){
      this.state='inactive'
      const final=()=>{if(!f.silent) this.chunk();this.onstop?.()}
      if(f.holdFinal) f.final=final
      else queueMicrotask(final)
    }
  }
  window.webkitSpeechRecognition=undefined
  window.SpeechRecognition=f.Speech=class {
    static async available(opts){
      f.checks.push(opts)
      if(f.pack==='checking') return new Promise(resolve=>f.packReady=resolve)
      return f.pack
    }
    static install(){f.installs++;throw Error('Unexpected model installation')}
    get processLocally(){return !f.blockLocal && this.local}
    set processLocally(v){this.local=v}
    start(track){
      if(!this.processLocally || track!==f.voice || !track.enabled || !f.checks.length) throw Error('Unexpected speech source')
      f.recognition.push(this)
    }
    result(...texts){this.onresult({results:texts.map(transcript=>[{transcript}])})}
    abort(){this.aborted=true}
  }
  URL.createObjectURL=blob=>{
    const url='blob:'+location.origin+'/'+crypto.randomUUID()
    f.urls.set(url,blob)
    return url
  }
  URL.revokeObjectURL=url=>f.urls.delete(url)
  // Never ask the browser's decoder to interpret the synthetic encoded bytes.
  Object.defineProperties(HTMLMediaElement.prototype,{
    src:{get(){return this.fakeUrl},set(url){this.fakeUrl=url;this.position=0}},
    currentTime:{get(){return this.position||0},set(v){if(f.cannotSeek) throw Error('Private decoder detail');this.position=v}},
    seekable:{get(){return {length:f.ranges.length,start:i=>f.ranges[i][0],end:i=>f.ranges[i][1]}}},
    readyState:{get(){return f.metadata?1:0}},
    error:{get(){return f.decodeError?{message:'Private audio failure'}:null}},
    playbackRate:{get(){return f.rate},set(value){if(f.fixedRate) throw Error('Private rate detail');f.rate=value}},
    play:{value:async()=>{f.plays++}}
  })
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[download]')
    if(!link) return
    event.preventDefault()
    const blob=f.urls.get(link.href)
    f.downloads.push([link.download,blob.type,blob.size])
  })
  document.addEventListener('submit',event=>{f.submits++;event.preventDefault()})
})
const root=page.locator('.note-recorder')
const control=name=>root.locator('[data-nr="'+name+'"]')
const state=value=>page.locator('.note-recorder[data-state="'+value+'"]').waitFor()
const click=name=>control(name).click()
const busy=()=>page.evaluate(()=>window.recorder.busy)
const advance=ms=>page.evaluate(ms=>fixture.advance(ms),ms)
const count=()=>page.evaluate(()=>fixture.attempts.length)
const layout=async(width,theme='light')=>{
  await page.setViewportSize({width,height:760})
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme)
  assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  assert.deepEqual(await root.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[],theme+' '+width)
}
const prepare=async()=>{
  await click('record')
  await state('setup')
  assert(await control('start').isDisabled())
  await click('consent')
}
const discard=async()=>{
  await click('discard')
  await click('confirm')
  await state('idle')
  assert.equal(await busy(),false)
  assert.equal(await page.evaluate(()=>fixture.urls.size),0)
}
function installDisplay(){
  const f=fixture
  Object.assign(f,{holdFinal:false,blockLocal:false,pack:'available',displays:[],mixes:[],echo:0,files:[]})
  window.MediaStream=class{
    constructor(tracks){this.tracks=tracks}
    getTracks(){return this.tracks}
    getAudioTracks(){return this.tracks.filter(track=>track.kind==='audio')}
    getVideoTracks(){return this.tracks.filter(track=>track.kind==='video')}
  }
  navigator.mediaDevices.getDisplayMedia=async options=>{
    f.displays.push(options)
    if(f.displayAccess==='deny') throw new DOMException('Private screen','NotAllowedError')
    if(f.displayAccess==='wait') await new Promise(resolve=>f.releasePicker=resolve)
    const tracks=[f.track('video')]
    if(options.audio && !f.noSound) tracks.push(f.track('audio'))
    return f.display=new MediaStream(tracks)
  }
  window.AudioContext=class {
    constructor(){
      this.state='running'
      this.destination={}
      this.connections=[]
      f.mixes.push(this)
    }
    node(){
      return {connect:to=>{if(to===this.destination) f.echo++;this.connections.push(to)},disconnect(){}}
    }
    createAnalyser(){return {...this.node(),getByteTimeDomainData:values=>values.fill(f.quiet?128:145)}}
    createGain(){return {...this.node(),gain:{}}}
    createMediaStreamSource(stream){return {...this.node(),stream}}
    createMediaStreamDestination(){return this.output={...this.node(),stream:new MediaStream([f.track('audio')])}}
    async close(){this.state='closed'}
  }
  MediaRecorder.isTypeSupported=mime=>mime.endsWith('/webm')
  window.showSaveFilePicker=async options=>{
    if(f.cancelFile) throw new DOMException('Cancelled','AbortError')
    const file={name:options.suggestedName,size:f.existing||0,writes:[],closed:false,aborted:false}
    f.files.push(file)
    return {
      async getFile(){return {name:file.name,size:file.size}},
      async createWritable(){
        if(f.holdWriter) await new Promise(resolve=>f.releaseWriter=resolve)
        return {
          async write(data){if(f.fullDisk) throw Error('Private path');file.writes.push(data.size)},
          async close(){file.size=file.writes.reduce((n,v)=>n+v,0);file.closed=true},
          async abort(){file.aborted=true}
        }
      }
    }
  }
  mount()
}
const screenSetup=async(...options)=>{
  await click('screen')
  for(const option of options) await click(option)
  await click('consent')
}
const clean=async()=>{
  assert(await page.evaluate(()=>fixture.tracks.every(t=>t.stopped) && fixture.mixes.every(m=>m.state==='closed')))
}
try{
  await page.goto(origin)
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.evaluate(async()=>{
    const {noteRecorder}=await import('/note-recorder.js')
    window.mount=(recordingKey='A'.repeat(43),options={})=>{window.recorder=noteRecorder(document.querySelector('#host'),{recordingKey,...options,
      ask:selection=>fixture.selection=selection,
      insert:value=>{if(fixture.accept) fixture.inserts.push(value);return fixture.accept},
      announce:text=>fixture.announcements.push(text)
    })}
    mount()
  })
  assert.equal(await busy(),false)
  assert.equal(await count(),0)
  assert.equal(await root.locator('button:not([type=button])').count(),0)
  await layout(320)
  await control('record').press('Enter')
  assert(await control('consent').evaluate(el=>document.activeElement===el))
  assert(!await control('screen').isVisible())
  assert.match(await root.innerText(),/Screen recording needs a supported desktop browser/)
  assert.match(await root.innerText(),/continue when you switch tabs/)
  assert(await control('start').isDisabled())
  await layout(320,'dark')
  await control('consent').press('Space')
  await control('start').evaluate(button=>button.click())
  assert.equal(await count(),0,'Starting requires a real gesture')
  await click('live')
  assert.deepEqual(await page.evaluate(()=>fixture.checks),[{langs:['en-US'],processLocally:true}])
  await control('start').press('Enter')
  await state('recording')
  assert(await busy())
  assert.deepEqual(await page.evaluate(()=>fixture.attempts),[{audio:true,video:false}])
  assert.equal(await page.evaluate(()=>fixture.recognition.length),1)
  await page.evaluate(()=>{
    fixture.recognition[0].result('Start <b>literal</b>')
    fixture.recognition[0].result('Start <b>literal</b>', 'next')
  })
  assert.equal(await root.locator('textarea').inputValue(),'Start <b>literal</b> next')
  assert.equal(await root.locator('b').count(),0)
  assert.equal(await page.evaluate(()=>fixture.inserts.length),0)
  await advance(65000)
  await click('pause')
  await state('paused')
  await advance(90000)
  assert.equal(await page.evaluate(()=>fixture.tracks[0].enabled),false)
  assert(await page.evaluate(()=>fixture.recognition[0].aborted))
  const clock=await root.locator('time').textContent()
  assert.match(clock,/^01:0[5-9]$/)
  await layout(320)
  await click('mark')
  assert.deepEqual(await page.evaluate(()=>fixture.inserts),['['+clock+']'])
  await click('pause')
  await page.evaluate(()=>fixture.recognition[1].result('after pause'))
  assert.equal(await count(),1,'Resume uses the same track')
  await page.evaluate(()=>fixture.recorders[0].chunk(5))
  await click('stop')
  await state('ready')
  assert(await busy())
  assert(await page.evaluate(()=>fixture.tracks[0].stopped && fixture.recognition[1].aborted))
  assert(await root.locator('audio[controls]').evaluate(el=>el.src.startsWith('blob:')))
  const audio=root.locator('audio')
  const position=()=>audio.evaluate(el=>el.currentTime)
  const stamps=()=>control('timestamps').locator('option').allTextContents()
  assert.deepEqual(await stamps(),[clock])
  assert(await control('back').isDisabled())
  assert(await root.getByRole('combobox',{name:'Timestamps'}).isVisible())
  await root.getByRole('combobox',{name:'Playback speed'}).selectOption('1.5')
  assert.equal(await page.evaluate(()=>fixture.rate),1.5)
  await control('jump').press('Enter')
  const recorded=60+Number(clock.slice(-2))
  assert.equal(await position(),recorded)
  await root.getByRole('button',{name:'Back 10 seconds'}).click()
  assert.equal(await position(),recorded-10)
  await page.evaluate(()=>fixture.accept=false)
  await click('mark')
  assert.deepEqual(await stamps(),[clock])
  await page.evaluate(()=>fixture.accept=true)
  await layout(320,'dark')
  await layout(720)
  const [[name,type,size]]=await page.evaluate(()=>fixture.downloads)
  assert.equal(await page.evaluate(()=>fixture.downloads.length),1,'One automatic request at Stop')
  assert.match(name,/^Luma-audio-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-[a-f0-9]{12}\.m4a$/)
  await click('download')
  assert.deepEqual(await page.evaluate(()=>fixture.downloads[1]),[name,type,size],'Retry uses the original name')
  assert(type.startsWith('audio/mp4'))
  assert.equal(size,125)
  await root.locator('audio').evaluate(el=>el.currentTime=8.4)
  await click('mark')
  assert.equal(await page.evaluate(()=>fixture.inserts.at(-1)),'[00:08]')
  await click('mark')
  assert.deepEqual(await stamps(),['00:08',clock])
  assert.equal(await control('timestamps').inputValue(),'8')
  await click('back')
  assert.equal(await position(),0)
  await click('jump')
  assert.equal(await position(),8)
  await control('timestamps').selectOption(String(recorded))
  assert.equal(await position(),8)
  await click('jump')
  assert.equal(await position(),recorded)
  await audio.evaluate(el=>{fixture.ranges=[[0,3],[6,15]];el.dispatchEvent(new Event('progress'))})
  assert(await control('jump').isDisabled())
  assert.match(await root.innerText(),/outside the available recording/)
  await control('timestamps').selectOption('8')
  assert(!await control('jump').isDisabled())
  await audio.evaluate(el=>{fixture.ranges=[];el.dispatchEvent(new Event('durationchange'))})
  assert(await control('jump').isDisabled())
  assert(await control('back').isDisabled())
  assert.match(await root.innerText(),/Seeking is unavailable/)
  await audio.evaluate(el=>{fixture.ranges=[[0,70]];fixture.cannotSeek=true;el.dispatchEvent(new Event('timeupdate'))})
  assert(!await control('jump').isDisabled())
  await click('jump')
  assert.match(await root.innerText(),/Couldn’t jump/)
  assert.equal(await position(),recorded)
  await page.evaluate(()=>{fixture.cannotSeek=false;fixture.fixedRate=true})
  await control('speed').selectOption('2')
  assert.equal(await control('speed').inputValue(),'1.5')
  assert.doesNotMatch(await root.innerText(),/Private/)
  await audio.evaluate(el=>{fixture.fixedRate=false;el.playbackRate=0.25;el.dispatchEvent(new Event('ratechange'))})
  assert.equal(await control('speed').inputValue(),'0.25')
  assert.equal(await page.evaluate(()=>fixture.plays),0)
  const draft=root.locator('textarea')
  assert.equal(await draft.inputValue(),'Start <b>literal</b> next after pause')
  await draft.fill('Private intro. Discuss this passage. Private ending.')
  await draft.evaluate(el=>{el.setSelectionRange(15,36);el.dispatchEvent(new Event('select'))})
  await click('ask')
  assert.deepEqual(await page.evaluate(()=>[fixture.selection.text,fixture.selection.valid(),recorder.excerpt().text]),
    ['Discuss this passage.',true,'Discuss this passage.'])
  await draft.fill('Reviewed transcript')
  assert.equal(await page.evaluate(()=>fixture.selection.valid()),false)
  await click('ask')
  assert.equal(await page.evaluate(()=>fixture.selection.text),'Reviewed transcript')
  await page.evaluate(()=>fixture.accept=false)
  await click('insert')
  assert.match(await root.getByRole('status').textContent(),/Couldn’t add/)
  await page.evaluate(()=>fixture.accept=true)
  await click('insert')
  assert.equal(await page.evaluate(()=>fixture.inserts.at(-1)),'Reviewed transcript')
  assert(await control('insert').isDisabled())
  await draft.evaluate(el=>{el.setSelectionRange(0,8);el.dispatchEvent(new Event('select'))})
  await root.getByRole('button',{name:'Insert selection'}).click()
  assert.equal(await page.evaluate(()=>fixture.inserts.at(-1)),'Reviewed')
  await click('discard')
  assert(!await control('jump').isVisible())
  await click('keep')
  assert.deepEqual(await stamps(),['00:08',clock])
  assert(await busy())
  await discard()
  assert.deepEqual(await stamps(),[])
  assert.equal(await page.evaluate(()=>fixture.rate),1)
  assert.equal(await control('speed').locator('[data-other]').count(),0)

  await page.evaluate(()=>fixture.access='denied')
  await prepare()
  await click('start')
  await state('idle')
  assert.match(await root.innerText(),/denied/)
  assert.doesNotMatch(await root.innerText(),/Private microphone/)
  assert.equal(await busy(),false)
  await page.evaluate(()=>{fixture.access='yes';fixture.pack='downloadable';fixture.metadata=false})
  await prepare()
  await click('live')
  assert(!(await control('live').isChecked()))
  await click('start')
  await state('recording')
  await page.evaluate(()=>fixture.tracks.at(-1).onended())
  await state('ready')
  assert.match(await root.innerText(),/disconnected/)
  assert.equal(await page.evaluate(()=>fixture.recognition.length),2)
  assert(!await control('jump').isVisible())
  assert(await control('mark').isDisabled())
  assert.match(await root.innerText(),/Waiting for audio/)
  await audio.evaluate(el=>{fixture.metadata=true;el.dispatchEvent(new Event('loadedmetadata'))})
  assert(!await control('mark').isDisabled())
  await audio.evaluate(el=>{fixture.decodeError=true;el.dispatchEvent(new Event('error'))})
  assert(!await control('speed').isVisible())
  assert(await control('mark').isDisabled())
  assert(await control('download').isVisible())
  assert.match(await root.innerText(),/Playback is unavailable/)
  assert.doesNotMatch(await root.innerText(),/Private audio failure/)
  await discard()
  await page.evaluate(()=>{fixture.decodeError=false;fixture.silent=true})
  await prepare()
  await click('start')
  await click('mark')
  await click('stop')
  await state('idle')
  assert.equal(await busy(),false)
  assert.match(await root.innerText(),/No audio was captured/)
  assert.deepEqual(await stamps(),[])
  await page.evaluate(()=>fixture.silent=false)
  await prepare()
  await click('start')
  await click('mark')
  await click('stop')
  await state('ready')
  assert.deepEqual(await stamps(),['00:00'])
  await audio.evaluate(el=>{
    for(let seconds=1;seconds<=70;seconds++){
      el.currentTime=seconds
      document.querySelector('[data-nr=mark]').click()
    }
  })
  assert.equal((await stamps()).length,71)
  assert.equal(await root.locator('.nr-review button').count(),2)
  await layout(320)
  await page.evaluate(()=>{
    fixture.oldRecorder=document.querySelector('.note-recorder')
    recorder.dispose()
    mount()
  })
  assert.equal(await page.evaluate(()=>fixture.oldRecorder.querySelector('[data-nr=timestamps]').options.length),0)
  assert.equal(await page.evaluate(()=>fixture.urls.size),0)
  assert.deepEqual(await stamps(),[])
  await page.evaluate(()=>{fixture.pack='available';fixture.blockLocal=true})
  await prepare()
  await click('live')
  await click('start')
  await state('recording')
  assert.equal(await page.evaluate(()=>fixture.recognition.length),2)
  await advance(1800001)
  await state('recording')
  await advance(5400000)
  await state('ready')
  assert.equal(await root.locator('time').textContent(),'120:00')
  await discard()
  await page.evaluate(()=>{window.SpeechRecognition=undefined;mount()})
  await prepare()
  assert(!(await control('live').isVisible()))
  await click('start')
  await state('recording')
  await page.evaluate(()=>{
    const rec=fixture.recorders.at(-1)
    rec.mimeType='audio/webm;codecs=opus'
    rec.chunk(2)
    rec.chunk(64*1024*1024)
  })
  await state('ready')
  assert.match(await root.innerText(),/last part was too large/)
  await click('download')
  assert.match(await page.evaluate(()=>fixture.downloads.at(-1)[0]),/\.webm$/)
  assert.equal(await page.evaluate(()=>fixture.downloads.at(-1)[2]),2)
  await discard()

  await page.evaluate(()=>{window.SpeechRecognition=fixture.Speech;fixture.pack='checking';mount()})
  await prepare()
  await click('live')
  assert(await control('start').isDisabled())
  await click('cancel')
  await page.evaluate(()=>fixture.packReady('available'))
  await state('idle')
  await page.evaluate(()=>fixture.access='wait')
  await prepare()
  await click('start')
  await state('asking')
  await click('cancel')
  await page.evaluate(()=>fixture.allow())
  await state('idle')
  assert(await page.evaluate(()=>fixture.tracks.at(-1).stopped))
  await prepare()
  await click('start')
  await page.evaluate(()=>{recorder.dispose();fixture.allow()})
  assert(await page.evaluate(()=>fixture.tracks.at(-1).stopped))
  assert.equal(await root.count(),0)
  await page.evaluate(()=>{fixture.access='yes';fixture.holdFinal=true;mount()})
  await prepare()
  await click('start')
  await state('recording')
  await page.evaluate(()=>recorder.stop())
  await state('finishing')
  assert(await page.evaluate(()=>fixture.tracks.at(-1).stopped))
  await page.evaluate(()=>{recorder.dispose();fixture.final();mount()})
  await state('idle')
  assert.equal(await page.evaluate(()=>fixture.urls.size),0)
  await prepare()
  await click('start')
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  await state('idle')
  assert.equal(await busy(),false)
  await prepare()
  await click('start')
  await page.evaluate(()=>document.querySelector('#host').replaceChildren())
  assert(await page.evaluate(()=>fixture.tracks.every(t=>t.stopped)))

  // Video stays opt-in. Starting in a tab with audio disabled must never
  // silently turn the microphone on, nor begin playback or download.
  const before=await count()
  await page.evaluate(installDisplay)
  await layout(320)
  await control('screen').press('Enter')
  assert(await control('video').evaluate(el=>document.activeElement===el && el.checked))
  assert(!await control('live').isVisible())
  assert.match(await root.innerText(),/Video only.*No sound/)
  assert.match(await root.innerText(),/64 MiB or 2 hours/)
  assert(await control('start').isDisabled())
  await layout(320,'dark')
  await click('consent')
  await click('video')
  assert(!await control('consent').isChecked())
  await click('consent')
  assert(await control('start').isDisabled())
  await click('video')
  await click('consent')
  await control('start').evaluate(button=>button.click())
  assert.equal(await page.evaluate(()=>fixture.displays.length),0)
  await control('start').press('Enter')
  await state('recording')
  assert.equal(await count(),before)
  assert.equal(await page.evaluate(()=>fixture.displays[0].audio),false)
  assert.deepEqual(await page.evaluate(()=>fixture.recorders.at(-1).stream.getTracks().map(t=>t.kind)),['video'])
  await advance(16000)
  await click('mark')
  await page.evaluate(()=>fixture.display.getVideoTracks()[0].onended())
  await state('ready')
  await clean()
  assert.match(await root.innerText(),/Screen sharing ended/)
  assert(await root.locator('video[controls]').isVisible())
  assert(!await audio.isVisible())
  await click('jump')
  assert.equal(await root.locator('video').evaluate(el=>el.currentTime),Number((await stamps())[0].slice(3)))
  await layout(320)
  await click('download')
  assert.match(await page.evaluate(()=>fixture.downloads.at(-1)[0]),/^Luma-screen-.*\.webm$/)
  await discard()

  // Audio-only mixing keeps the picture out and the microphone separate
  // for optional local dictation. No node connects to speakers.
  await screenSetup('shared','mic','video','live')
  assert.match(await root.innerText(),/left out of the file/)
  await layout(320)
  await click('start')
  await state('recording')
  assert.equal(await count(),before+1)
  assert(await page.evaluate(()=>{
    const mix=fixture.mixes.at(-1),tracks=fixture.recorders.at(-1).stream.getTracks()
    return fixture.displays.at(-1).audio && tracks.length===1 && tracks[0]===mix.output.stream.getTracks()[0] &&
      mix.connections.filter(to=>to===mix.output).length===2 && !fixture.echo
  }))
  await page.evaluate(()=>{fixture.recognition.at(-1).result('Microphone transcript');fixture.quiet=true})
  assert.equal(await draft.inputValue(),'Microphone transcript')
  await advance(9100)
  assert.match(await root.innerText(),/No shared sound detected/)
  await layout(320,'dark')
  await click('pause')
  assert(await page.evaluate(()=>fixture.tracks.every(t=>t.stopped || !t.enabled)))
  await click('pause')
  await page.evaluate(()=>fixture.quiet=false)
  await advance(2000)
  assert(!await root.locator('.nr-warning').isVisible())
  await click('stop')
  await state('ready')
  await clean()
  assert(await audio.isVisible())
  assert(!await root.locator('video').isVisible())
  await discard()

  await page.evaluate(()=>fixture.noSound=true)
  await screenSetup('shared')
  await click('start')
  await state('recording')
  assert.match(await root.innerText(),/This video is silent/)
  await click('stop')
  await state('ready')
  assert.match(await root.innerText(),/This video is silent/)
  await discard()
  await screenSetup('shared','video')
  await click('start')
  await state('idle')
  assert.match(await root.innerText(),/No shared audio was provided/)
  assert.equal(await count(),before+1)
  await clean()

  await page.evaluate(()=>{fixture.noSound=false;fixture.displayAccess='deny'})
  await screenSetup('mic')
  await click('start')
  await state('idle')
  assert.equal(await count(),before+1)
  assert.match(await root.innerText(),/cancelled or unavailable/)
  assert.doesNotMatch(await root.innerText(),/Private screen/)
  await page.evaluate(()=>fixture.displayAccess='wait')
  await screenSetup('shared','mic')
  await click('start')
  await state('asking')
  await click('cancel')
  await page.evaluate(()=>fixture.releasePicker())
  await clean()
  assert.equal(await count(),before+1)
  await page.evaluate(()=>{fixture.displayAccess='yes';fixture.access='wait'})
  await screenSetup('mic')
  await click('start')
  await state('asking')
  await page.evaluate(()=>{fixture.display.getVideoTracks()[0].onended();fixture.allow()})
  await state('idle')
  await clean()
  await page.evaluate(()=>fixture.access='yes')

  // File writes are ordered and bounded by pending bytes instead of total
  // duration. Simulate >64 MiB without allocating a large media buffer.
  // A legacy workspace has no recovery key. Only a selected local file
  // can be used, with the limitation visible before recording.
  await page.evaluate(()=>mount(null))
  const downloads=await page.evaluate(()=>fixture.downloads.length)
  await screenSetup('shared','mic')
  assert(await control('start').isDisabled())
  assert.match(await root.innerText(),/Local recovery is unavailable/)
  await control('file').evaluate(el=>el.click())
  assert.equal(await page.evaluate(()=>fixture.files.length),0)
  await page.evaluate(()=>fixture.existing=1)
  await click('file')
  assert.match(await root.innerText(),/new, empty/)
  await page.evaluate(()=>fixture.existing=0)
  await click('file')
  assert.match(await root.innerText(),/Saving to a new file/)
  await click('start')
  await state('recording')
  for(const size of [31,35]) await page.evaluate(n=>fixture.recorders.at(-1).ondataavailable({data:{size:n*1024*1024}}),size)
  await state('recording')
  await click('stop')
  await state('ready')
  await clean()
  const file=await page.evaluate(()=>fixture.files.at(-1))
  assert(file.closed && !file.aborted)
  assert.match(file.name,/^Luma-screen-[0-9T-]+-[a-f0-9]{12}\.webm$/)
  assert.deepEqual(file.writes,[31*1024*1024,35*1024*1024,120])
  assert.match(await root.innerText(),/Saved to your file/)
  assert(!await control('download').isVisible())
  assert.equal(await page.evaluate(()=>fixture.downloads.length),downloads)
  await discard()

  await page.evaluate(()=>{fixture.fullDisk=true;mount()})
  await prepare()
  await click('file')
  await click('start')
  await state('recording')
  await page.evaluate(()=>fixture.recorders.at(-1).chunk())
  await state('idle')
  assert.match(await root.innerText(),/Couldn’t save/)
  assert.doesNotMatch(await root.innerText(),/Private path/)
  assert(await page.evaluate(()=>fixture.files.at(-1).aborted))
  await clean()
  await page.evaluate(()=>{fixture.fullDisk=false;fixture.holdWriter=true})
  await screenSetup('shared','mic')
  await click('file')
  await click('start')
  await state('asking')
  await page.waitForFunction(()=>!!fixture.releaseWriter)
  await page.evaluate(()=>{recorder.dispose();fixture.releaseWriter()})
  await clean()
  assert(await page.evaluate(()=>fixture.files.at(-1).aborted))
  await page.evaluate(()=>{window.AudioContext=window.webkitAudioContext=undefined;mount()})
  await screenSetup('shared','mic')
  assert.match(await root.innerText(),/Mixing is unavailable/)
  assert(await control('start').isDisabled())
  await click('mic')
  await click('consent')
  await click('start')
  await state('recording')
  assert.deepEqual(await page.evaluate(()=>fixture.recorders.at(-1).stream.getTracks().map(t=>t.kind)),['video','audio'])
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  await clean()
  // Real browser IndexedDB, synthetic audio only. Inspect the journal while
  // the recorder is running, then lose the page before a final stop event.
  const key='F'.repeat(42)+'A',other='G'.repeat(42)+'A'
  const recoverEmpty=async()=>{
    await click('recover')
    await root.getByText(/No recordings to recover/).waitFor()
  }
  await page.evaluate(key=>{
    fixture.holdWriter=false
    fixture.db=()=>new Promise((resolve,reject)=>{
      const open=indexedDB.open('luma.recordings.v1')
      open.onerror=()=>reject(Error())
      open.onsuccess=()=>{
        const db=open.result,tx=db.transaction(['chunks','takes'])
        const chunks=tx.objectStore('chunks').getAll(),takes=tx.objectStore('takes').getAll()
        tx.oncomplete=()=>{
          db.close()
          resolve({length:chunks.result.length,encrypted:[...chunks.result,...takes.result].every(v=>
            v.iv.byteLength===12 && v.box.byteLength>=16 && Object.keys(v).length===2 &&
            !new TextDecoder().decode(v.box).includes('First sentence'))})
        }
      }
    })
    mount(key)
  },key)
  const initialChunks=(await page.evaluate(()=>fixture.db())).length
  const prior=await page.evaluate(()=>fixture.downloads.length)
  await prepare()
  await click('start')
  await state('recording')
  await page.evaluate(()=>{
    for(const text of ['First sentence ', 'then more.'])
      fixture.recorders.at(-1).ondataavailable({data:new Blob([text],{type:'audio/webm'})})
  })
  await page.waitForFunction(async n=>(await fixture.db()).length===n+2,initialChunks)
  assert((await page.evaluate(()=>fixture.db())).encrypted)
  // A second editor in this browser must not offer another active take for
  // recovery or removal. The owner can recover it after the page closes.
  await page.evaluate(async key=>{
    const {noteRecorder}=await import('/note-recorder.js')
    const host=document.createElement('div')
    host.id='second'
    document.body.append(host)
    fixture.second=noteRecorder(host,{recordingKey:key})
  },key)
  await page.locator('#second [data-nr=recover]').click()
  await page.locator('#second').getByText(/No recordings to recover/).waitFor()
  await page.evaluate(()=>{fixture.second.dispose();document.querySelector('#second').remove()})
  await page.evaluate(key=>{window.dispatchEvent(new Event('pagehide'));mount(key)},other)
  await recoverEmpty()
  await page.evaluate(key=>mount(key),key)
  await click('recover')
  await state('recover')
  assert.equal(await control('copies').locator('option').count(),1)
  assert.match(await control('copies').textContent(),/Audio/)
  await layout(320,'dark')
  await control('restore').press('Enter')
  await state('ready')
  assert.match(await root.innerText(),/interrupted recording may be incomplete/)
  assert.equal(await page.evaluate(()=>fixture.downloads.length),prior)
  assert.equal(await page.evaluate(()=>fixture.urls.values().next().value.text()),'First sentence then more.')
  assert.equal(await root.locator('textarea').inputValue(),'')
  await click('download')
  assert.equal(await page.evaluate(()=>fixture.downloads.length),prior+1)
  await discard()
  await recoverEmpty()
  assert.equal((await page.evaluate(()=>fixture.db())).length,initialChunks)
  // A trusted stop requests one download. A denied request or non-confirmable
  // browser leaves recovery available. No file content is sent on restore.
  await page.evaluate(()=>{
    fixture.click=HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click=()=>{throw Error('Private browser detail')}
  })
  await prepare()
  await click('start')
  await click('stop')
  await state('ready')
  assert.match(await root.innerText(),/Allow downloads/)
  assert.doesNotMatch(await root.innerText(),/Private browser detail|Saved to your file/)
  await page.evaluate(()=>HTMLAnchorElement.prototype.click=fixture.click)
  await click('download')
  assert.equal(await page.evaluate(()=>fixture.downloads.length),prior+2)
  const interruptedName=await page.evaluate(()=>fixture.downloads.at(-1)[0])
  await page.evaluate(key=>mount(key),key)
  await click('recover')
  await state('recover')
  await click('restore')
  await state('ready')
  await click('download')
  assert.equal(await page.evaluate(()=>fixture.downloads.at(-1)[0]),interruptedName)
  await discard()

  // A successful file close clears recovery without another download. The
  // picker suggestion is unique even if two takes start in the same second.
  await prepare()
  await click('file')
  await click('start')
  await state('recording')
  await click('stop')
  await state('ready')
  assert.equal(await page.evaluate(()=>fixture.downloads.length),prior+3)
  assert.equal(await page.evaluate(()=>fixture.files.at(-1).closed),true)
  await discard()
  await recoverEmpty()
  // WKWebView confirms only the original suggested file. An unrelated
  // callback must neither clear recovery nor imply a save.
  await page.evaluate(()=>{document.documentElement.dataset.lumaRecording='available'})
  await prepare()
  await click('start')
  await click('stop')
  await state('ready')
  const nativeName=await page.evaluate(()=>fixture.downloads.at(-1)[0])
  assert.notEqual(nativeName,interruptedName)
  assert(await control('download').isDisabled())
  const nativeResult=(name,ok)=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('lumaRecordingSaved',{detail})),{name,ok})
  await nativeResult('another.webm',true)
  assert(await control('download').isDisabled())
  await nativeResult(nativeName,false)
  assert(await control('download').isEnabled())
  await click('download')
  await nativeResult(nativeName,true)
  assert.match(await root.innerText(),/Saved in Movies/)
  assert(!await control('download').isVisible())
  await discard()
  await recoverEmpty()
  const nativeCount=await page.evaluate(()=>fixture.downloads.length)
  await prepare()
  await click('start')
  await state('recording')
  await page.evaluate(()=>fixture.tracks.at(-1).onended())
  await state('ready')
  assert.equal(await page.evaluate(()=>fixture.downloads.length),nativeCount)
  assert.match(await root.innerText(),/Choose Save recording/)
  await page.evaluate(key=>{delete document.documentElement.dataset.lumaRecording;mount(key)},key)
  await click('recover')
  await state('recover')
  await click('remove')
  assert.equal(await control('remove').textContent(),'Confirm removal')
  await click('remove')
  await state('idle')
  await recoverEmpty()

  // When disk space runs out, stop capture, leave already committed parts,
  // present the complete in-memory take and offer the normal download.
  await prepare()
  await click('start')
  await state('recording')
  await page.evaluate(()=>fixture.recorders.at(-1).chunk(3))
  await page.waitForFunction(async n=>(await fixture.db()).length===n+1,initialChunks)
  await page.evaluate(()=>{
    fixture.add=IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add=()=>{throw new DOMException('Private disk','QuotaExceededError')}
    fixture.recorders.at(-1).chunk(4)
  })
  await state('ready')
  await page.evaluate(()=>IDBObjectStore.prototype.add=fixture.add)
  assert.match(await root.innerText(),/storage filled or failed/)
  assert.doesNotMatch(await root.innerText(),/Private disk/)
  assert.equal(await page.evaluate(()=>fixture.downloads.at(-1)[2]),127)
  await page.evaluate(key=>mount(key),key)
  await click('recover')
  await state('recover')
  await click('restore')
  await state('ready')
  assert.equal(await page.evaluate(()=>fixture.urls.values().next().value.size),3)
  await discard()
  await recoverEmpty()
  // The original encrypted piece must authenticate before a single byte can
  // be previewed. A damaged copy can still be removed by its owner.
  await prepare()
  await click('start')
  await click('stop')
  await state('ready')
  await page.evaluate(async key=>{
    const id=(await navigator.locks.query()).held.find(v=>v.name.startsWith('luma.recording.')).name.split('.').at(-1)
    const db=await new Promise((resolve,reject)=>{
      const open=indexedDB.open('luma.recordings.v1')
      open.onsuccess=()=>resolve(open.result)
      open.onerror=()=>reject(Error())
    })
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('chunks','readwrite')
      const cursor=tx.objectStore('chunks').openCursor()
      cursor.onsuccess=()=>{
        const row=cursor.result
        if(!row) return reject(Error())
        if(row.key[1]!==id) return row.continue()
        const value=row.value
        new Uint8Array(value.box)[0]^=1
        row.update(value)
      }
      tx.onabort=()=>reject(Error())
      tx.oncomplete=resolve
    })
    db.close()
    mount(key)
  },key)
  await click('recover')
  await state('recover')
  await click('restore')
  await root.getByText(/Couldn’t recover/).waitFor()
  assert.equal(await page.evaluate(()=>fixture.urls.size),0)
  await click('remove')
  await click('remove')
  await state('idle')
  // A denied browser store blocks recording before MediaRecorder starts.
  const recordCount=await page.evaluate(()=>fixture.recorders.length)
  await page.evaluate(key=>{
    fixture.openDB=indexedDB.open
    indexedDB.open=()=>{throw Error('Private browser details')}
    mount(key)
  },key)
  await prepare()
  await click('start')
  await state('idle')
  assert.equal(await page.evaluate(()=>fixture.recorders.length),recordCount)
  assert.match(await root.innerText(),/Check browser storage/)
  assert.doesNotMatch(await root.innerText(),/Private browser/)
  await clean()
  await page.evaluate(()=>indexedDB.open=fixture.openDB)

  // Stale recovery data is pruned only in the active owner's scope.
  await prepare()
  await click('start')
  await click('stop')
  await state('ready')
  await page.evaluate(other=>{const now=Date.now;Date.now=()=>now()+8*86400000;mount(other)},other)
  await recoverEmpty()
  assert.equal((await page.evaluate(()=>fixture.db())).length,initialChunks+1)
  await page.evaluate(key=>mount(key),key)
  await recoverEmpty()
  assert.equal((await page.evaluate(()=>fixture.db())).length,initialChunks)

  await page.evaluate(key=>{
    fixture.attempted=[]
    mount(key,{saveSpeech:true,attachRecording:async(file,meta)=>{
      fixture.attempted.push(meta)
      return fixture.attempted.length>1
    }})
  },key)
  for(const text of ['First take','Second take']){
    await prepare()
    await click('start')
    await state('recording')
    await click('stop')
    await state('ready')
    await root.locator('textarea').fill(text)
    await click('attach')
    if(text==='First take'){
      await state('ready')
      assert.equal(await root.locator('textarea').inputValue(),text)
      await click('attach')
    }
    await state('idle')
  }
  const attempts=await page.evaluate(()=>fixture.attempted)
  assert.deepEqual(attempts.map(r=>r.text),['First take','First take','Second take'])
  assert.equal(attempts[0].fileId,attempts[1].fileId)
  assert.notEqual(attempts[1].fileId,attempts[2].fileId)
  await page.evaluate(()=>{window.MediaRecorder=undefined;mount()})
  await state('unavailable')
  assert.equal(await control('record').isVisible(),false)
  assert.deepEqual(await page.evaluate(()=>[fixture.installs,fixture.submits,fixture.urls.size,fixture.plays]),[0,0,0,0])
  assert.deepEqual(errors,[])
  console.log('Note recorder passed consent, dictation, timestamps, review, display capture, sound mixing, automatic downloads, encrypted local recovery, owner isolation, caps, races, 320px, keyboard and axe.')
}finally{await browser.close()}
