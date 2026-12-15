// No browser permissions, audio hardware, local speech services or external
// requests. All media, clocks, transcript events and interruptions are fixtures.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://recorder.test',errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({locale:'en-US',reducedMotion:'reduce',viewport:{width:720,height:800},serviceWorkers:'block'})
page.setDefaultTimeout(4500)
page.on('pageerror',error=>errors.push(error.message))
await page.route('**/*',async route=>{
  const url=new URL(route.request().url())
  if(url.origin===origin && route.request().method()==='GET'){
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:`
      <!doctype html><html lang="en"><meta charset="utf-8"><title>Test notes</title>
      <link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/panels.css">
      <link rel="stylesheet" href="/appearance.css"><link rel="stylesheet" href="/note-recorder.css">
      <style>body{display:block;height:auto;overflow:auto;margin:0}main{max-width:650px;padding:16px}form{display:block}</style>
      <body><main data-page="notes"><form><div id="host"></div></form></main></body></html>`})
    if(['/app.css','/panels.css','/appearance.css','/note-recorder.css','/note-recorder.js','/inter.woff2'].includes(url.pathname))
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
  Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(options){
    f.attempts.push(options)
    if(f.access==='denied') throw new DOMException('Private microphone','NotAllowedError')
    if(f.access==='wait') await new Promise(resolve=>f.allow=resolve)
    const track={enabled:true,stopped:false,readyState:'live',stop(){this.stopped=true;this.readyState='ended'}}
    f.tracks.push(track)
    return {getTracks:()=>[track],getAudioTracks:()=>[track]}
  }}})
  window.MediaRecorder=f.Recorder=class {
    constructor(){
      this.mimeType='audio/mp4;codecs=mp4a.40.2'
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
      if(!this.processLocally || track!==f.tracks.at(-1) || !track.enabled || !f.checks.length) throw Error('Unexpected speech source')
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
try{
  await page.goto(origin)
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.evaluate(async()=>{
    const {noteRecorder}=await import('/note-recorder.js')
    window.mount=()=>{window.recorder=noteRecorder(document.querySelector('#host'),{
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
  await click('download')
  const [[name,type,size]]=await page.evaluate(()=>fixture.downloads)
  assert.match(name,/^Luma-audio-[0-9T-]+\.m4a$/)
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
  assert.match(await root.innerText(),/outside the available audio/)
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
  await draft.fill('Reviewed transcript')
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
  await page.evaluate(()=>{window.MediaRecorder=undefined;mount()})
  await state('unavailable')
  assert.equal(await control('record').isVisible(),false)
  assert.deepEqual(await page.evaluate(()=>[fixture.installs,fixture.submits,fixture.urls.size,fixture.plays]),[0,0,0,0])
  assert.deepEqual(errors,[])
  console.log('Note recorder passed consent, local speech, timestamp jumps, rewind, speed, playback errors, pause, caps, races, 320px, keyboard and axe.')
}finally{await browser.close()}
