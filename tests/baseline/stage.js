// One call opens today's desktop page or portal page in a real browser, signed in and linked
// to a baseline coordinator, on this machine only. The portal page comes from the real portal
// server under its own host name, through the link.
import {execFileSync,fork} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {forkCoordinator} from './coordinator-process.js'
import {profiles} from './profiles.js'

const origin='https://luma.kaikoh.io'
const owner='owner@example.test'
const READY_MS=15000,ANSWER_MS=5000,PAGE_MS=20000
// How long a child gets to leave after it was asked, and again after SIGTERM.
const LEAVE_MS=3000
// How long one click on a note is given to show the editor. A slowed link needs seconds.
const OPEN_MS=4000
// A probe is the harness's own request: the portal process counts it apart.
const SMALL='/robots.txt',LARGE='/inter.woff2',PAD=12000
// One CPU measurement is the middle of this many short slowed runs, each set against the
// unslowed runs on both sides of it, so a passing load on the machine cancels out.
const CPU_PAIRS=12
const now=()=>performance.timeOrigin+performance.now()
// Page time of the first task after the next animation frame, and every state read the
// page made, to the second frame after its response. Entries are only observed.
function watchPage(){
  window.baselinePainted=()=>new Promise(resolve=>requestAnimationFrame(()=>{
    const channel=new MessageChannel()
    channel.port1.onmessage=()=>resolve(performance.timeOrigin+performance.now())
    channel.port2.postMessage(0)
  }))
  const reads=window.baselineReads=[]
  new PerformanceObserver(list=>{
    for(const entry of list.getEntries()){
      const path=new URL(entry.name).pathname
      if(path!=='/api/tasks' && path!=='/v1/state') continue
      requestAnimationFrame(()=>window.baselinePainted().then(end=>reads.push({relay:path==='/api/tasks',
        start:performance.timeOrigin+entry.startTime,response:performance.timeOrigin+entry.responseEnd,end})))
    }
  }).observe({type:'resource'})
}
// Calibration stops when the loop measures the expected factor this closely.
const CPU_CLOSE=0.05,CPU_STEPS=3

// Contract B's ranges: the round trip by 10 percent or 10 ms, a rate by 10 percent,
// the CPU factor by 15 percent.
function inRange(name,expected,measured){
  const off=Math.abs(measured-expected)
  return name==='rttMs'?off<=Math.max(expected*0.1,10):off<=expected*(name==='cpu'?0.15:0.1)
}
// The middle of the values: of two, their mean.
function middle(values){
  const sorted=values.toSorted((a,b)=>a-b),half=sorted.length>>1
  return sorted.length%2?sorted[half]:(sorted[half-1]+sorted[half])/2
}

// A child process of the stage: its messages carry an id, and the answer repeats it.
async function child(file,args,track){
  const process_=fork(fileURLToPath(new URL(file,import.meta.url)),args,{stdio:['ignore','inherit','inherit','ipc']})
  track('pid',process_.pid)
  const waiting=new Map,exit=Promise.withResolvers(),ready=Promise.withResolvers()
  let last=0
  process_.on('message',message=>{
    if(message.op==='ready') return ready.resolve(message)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  process_.on('exit',()=>{
    exit.resolve(true)
    ready.reject(Error(file+' ended before it was ready'))
  })
  const within=(promise,ms,what)=>Promise.race([promise,delay(ms,null,{ref:false}).then(()=>{throw Error(what)})])
  const self={
    pid:process_.pid,
    ask(op,more){
      const id=++last
      if(!process_.connected) return Promise.reject(Error(file+' is gone'))
      const answer=new Promise(resolve=>waiting.set(id,resolve))
      process_.send({id,op,...more})
      return within(answer,ANSWER_MS,file+' did not answer '+op)
    },
    // Asked first. Only a child that stays is stopped, by its own process ID.
    async close(){
      const left=ms=>Promise.race([exit.promise,delay(ms,false,{ref:false})])
      if(process_.exitCode!==null || process_.signalCode!==null) return
      if(process_.connected) process_.send({id:++last,op:'close'},()=>{})
      for(const signal of ['SIGTERM','SIGKILL']){
        if(await left(LEAVE_MS)) return
        try{process.kill(process_.pid,signal)}catch{}
      }
      await left(LEAVE_MS)
    }
  }
  try{
    self.ready=await within(ready.promise,READY_MS,file+' was not ready in time')
  }catch(error){
    await self.close()
    throw error
  }
  return self
}

// The largest difference between two of the page's, the coordinator's and this process's
// clock. Each is read several times and the reading with the shortest way round counts.
async function clockError(page,coordinator){
  async function off(read){
    let best
    for(let i=0;i<5;i++){
      const before=now(),at=await read(),after=now()
      if(!best || after-before<best.took) best={took:after-before,off:at-(before+after)/2}
    }
    return best.off
  }
  const inPage=await off(()=>page.evaluate(()=>performance.timeOrigin+performance.now()))
  // The coordinator's clock shows in the mark of a state read of the harness's own.
  const there=await off(async()=>{
    await coordinator.marks()
    const response=await fetch(coordinator.url+'/v1/state',{headers:{Authorization:'Bearer '+coordinator.token},
      signal:AbortSignal.timeout(ANSWER_MS)})
    await response.arrayBuffer()
    const mark=(await coordinator.marks()).find(mark=>mark.kind==='state-start')
    if(!mark) throw Error('the coordinator marked no state read')
    return mark.at
  })
  return Math.max(Math.abs(inPage),Math.abs(there),Math.abs(inPage-there))
}

// The first argument is Contract B. seam is for this piece's own tests:
// coordinator: false opens the portal page signed in and not linked, netLog: <file> makes the
// browser write its net log there, wrap(coordinator) stands in for the coordinator,
// track(kind, value) hears of every process ('pid'), folder ('dir') and fact ('fact', {name, value}).
export async function openStage({surface,profile='none',notes=[],store='small',model={times:[0]}}={},seam={}){
  if(surface!=='desktop-web' && surface!=='portal-web') throw Error('surface is desktop-web or portal-web')
  if(!Object.hasOwn(profiles,profile)) throw Error('no profile is called '+profile)
  const desktop=surface==='desktop-web'
  if(desktop && profile!=='none') throw Error('desktop-web takes only the profile none')
  const linked=desktop || seam.coordinator!==false
  const track=seam.track??(()=>{})
  const {viewport:[width,height],touch,cpuSlowdown,...numbers}=profiles[profile]
  let dir,portal,link,coordinator,browser,closing
  // The link bytes of the stage's own probes. They are no traffic of the page.
  const probed={bytesUp:0,bytesDown:0}
  // What the desktop page asked of its coordinator, from the browser's network events.
  const direct={requests:0,refused:0,signInReads:0,bytesUp:0,bytesDown:0},sizing=new Set
  const counts=async()=>{
    const [{page,peers,hosts,outgoing,listening},{opened,bytesUp,bytesDown,peers:accepted,targets,listening:front}]=
      await Promise.all([portal.ask('counts'),link.ask('counts')])
    return {page:{requests:page.requests,refused:page.refused,signInReads:page.signInReads,
      bytesUp:bytesUp-probed.bytesUp,bytesDown:bytesDown-probed.bytesDown},
      connections:{portal:{peers,hosts,outgoing,listening},link:{peers:accepted,opened,targets,listening:front}}}
  }
  const pageCounts=async()=>{
    if(!desktop) return (await counts()).page
    await Promise.all(sizing)
    return {...direct}
  }
  const coordinatorCounts=async()=>{
    const all=coordinator?await coordinator.counts():{relayRequests:0,relayRefused:0,transcriptWrites:0,stateWrites:0}
    return {requests:all.relayRequests,refused:all.relayRefused,transcriptWrites:all.transcriptWrites,stateWrites:all.stateWrites}
  }
  const report=async()=>track('fact',{name:'connections',value:(await counts()).connections})
  // Everything the stage started ends here, also after a failure half-way. Each is closed
  // in turn whatever the one before did, and the first error comes out at the end.
  const close=()=>closing??=(async()=>{
    const failed=[]
    if(portal && link) await report().catch(()=>{})
    await browser?.close().catch(()=>{})
    for(const step of [()=>coordinator?.close(),()=>link?.close(),()=>portal?.close(),
      ()=>dir && rmSync(dir,{recursive:true,force:true})])
      try{await step()}catch(error){failed.push(error)}
    if(failed.length) throw failed[0]
  })()
  try{
    dir=mkdtempSync(join(tmpdir(),'luma-baseline-stage-'))
    track('dir',dir)
    let origins=['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
    if(!desktop){
      mkdirSync(join(dir,'portal'))
      portal=await child('./portal-process.js',[join(dir,'portal')],track)
      link=await child('./link-process.js',[String(portal.ready.httpsPort)],track)
      // Only the portal's name resolves, to the link, and only the certificate made
      // for this run is accepted for it.
      origins=['--host-resolver-rules=MAP '+new URL(origin).host+' 127.0.0.1:'+link.ready.port+', MAP * ~NOTFOUND',
        '--ignore-certificate-errors-spki-list='+portal.ready.spki]
    }
    if(linked){
      mkdirSync(join(dir,'coordinator'))
      // The coordinator connects straight to the portal, never through the link.
      coordinator=await forkCoordinator({dir:join(dir,'coordinator'),store,notes,model,
        relay:desktop?null:{host:'::1',port:portal.ready.relayPort}})
      if(seam.wrap) coordinator=seam.wrap(coordinator)
    }
    // The full build, headless.
    browser=await chromium.launch({channel:'chromium',headless:true,
      args:[...origins,...(seam.netLog?['--log-net-log='+seam.netLog]:[])]})
    const system=await browser.newBrowserCDPSession()
    const {processInfo}=await system.send('SystemInfo.getProcessInfo')
    const browserPid=processInfo.find(info=>info.type==='browser').id
    track('pid',browserPid)
    await system.detach()
    // Both builds share one version, so the stage also says which program runs:
    // the last part of its path, never the path.
    track('fact',{name:'browser',value:{program:basename(
      execFileSync('ps',['-o','command=','-p',String(browserPid)],{encoding:'utf8',timeout:ANSWER_MS}).split(' --')[0].trim())}})
    const context=await browser.newContext({viewport:{width,height},hasTouch:touch})
    await context.addInitScript(watchPage)
    if(desktop){
      context.on('response',response=>{if(response.status()===429) direct.refused++})
      context.on('requestfinished',request=>{
        direct.requests++
        const sized=request.sizes().then(size=>{
          direct.bytesUp+=size.requestHeadersSize+size.requestBodySize
          direct.bytesDown+=size.responseHeadersSize+size.responseBodySize
        },()=>{}).finally(()=>sizing.delete(sized))
        sizing.add(sized)
      })
    }
    const page=await context.newPage()
    page.setDefaultTimeout(PAGE_MS)
    if(desktop){
      const {code}=await (await fetch(coordinator.url+'/v1/dashboard-code',{method:'POST',body:'{}',signal:AbortSignal.timeout(ANSWER_MS),
        headers:{Authorization:'Bearer '+coordinator.token,'Content-Type':'application/json'}})).json()
      await page.goto(coordinator.url+'/#code='+code)
      await page.waitForSelector('#target svg')
    }else{
      // Sign in as the page would after Google's answer: the page's own challenge,
      // then the made-up owner's token, both through the page's own requests.
      await page.goto(origin+'/workspace')
      await page.waitForSelector('#signin:not([hidden])')
      const nonce=await page.evaluate(async()=>(await (await fetch('/api/session')).json()).nonce)
      const {credential}=await portal.ask('credential',{nonce})
      const status=await page.evaluate(async credential=>(await fetch('/api/session',{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({credential})})).status,credential)
      if(status!==200) throw Error('the portal answered the sign-in with '+status)
      await page.goto(origin+'/workspace')
      await page.waitForSelector('#connect:not([hidden])')
      await page.waitForFunction(owner=>document.getElementById('account-name').textContent===owner,owner)
      // The product's own way: the page's ticket, set-up and invitation on the
      // coordinator, and the link pasted into the page's form. No browser key.
      if(linked){
        await page.click('#issue')
        await page.waitForFunction(()=>document.getElementById('ticket').value)
        const invitation=await coordinator.invite(await page.inputValue('#ticket'),{share:true})
        await page.uncheck('#link-private')
        await page.fill('#link',invitation)
        await page.click('#join button')
        await page.waitForSelector('#target option',{state:'attached'})
      }
      await report()
    }
    const clockErrorMs=coordinator?await clockError(page,coordinator):0

    // What the coordinator marked, kept for marks() and, for its state reads, for polls().
    const marked=[],stateReads=[]
    async function pull(){
      for(const mark of await coordinator.marks()){
        marked.push(mark)
        if(mark.kind==='state-start') stateReads.push(mark.at)
      }
    }
    let control=null,checkControl=async()=>null
    if(!desktop){
    // Slowing starts here, so page loading is in no number.
    control={rttMs:{expected:numbers.rttMs,before:null,after:null},downKbps:{expected:numbers.downKbps,before:null,after:null},
      upKbps:{expected:numbers.upKbps,before:null,after:null},cpu:{expected:cpuSlowdown,asked:null,before:null,after:null}}
    await link.ask('set',{profile:seam.link??numbers})
    const cdp=await context.newCDPSession(page)
    const rate=rate=>cdp.send('Emulation.setCPUThrottlingRate',{rate})
    // One request on a warm connection: its time from the browser's own stamps, which
    // a slowed CPU does not move, and its bytes as the link counted them meanwhile.
    async function probe(path,pad){
      for(let tries=0;tries<6;tries++){
        const before=await link.ask('counts')
        const timing=await page.evaluate(async({path,pad})=>{
          const url=new URL(path,location.href).href
          const entry=new Promise(resolve=>{
            const observer=new PerformanceObserver(list=>{
              const found=list.getEntriesByName(url).at(-1)
              if(!found) return
              observer.disconnect()
              resolve(found)
            })
            observer.observe({type:'resource'})
          })
          const response=await fetch(path,{cache:'no-store',headers:{'X-Baseline-Probe':'1',...(pad?{'X-Baseline-Pad':'x'.repeat(pad)}:{})}})
          await response.arrayBuffer()
          const {requestStart,responseEnd,connectStart,connectEnd}=await entry
          return {status:response.status,ms:responseEnd-requestStart,fresh:connectEnd>connectStart}
        },{path,pad})
        const after=await link.ask('counts')
        const bytesUp=after.bytesUp-before.bytesUp,bytesDown=after.bytesDown-before.bytesDown
        probed.bytesUp+=bytesUp
        probed.bytesDown+=bytesDown
        if(timing.status!==200) throw Error('the portal answered a probe of '+path+' with '+timing.status)
        // A new connection is charged a round trip of its own. The probe must be warm.
        if(!timing.fresh) return {ms:timing.ms,bytesUp,bytesDown}
      }
      throw Error('no probe of '+path+' found a warm connection')
    }
    // The link never releases early, and a busy machine only adds time. So of several
    // probes the quickest time shows the link. A probe's own size is the least seen
    // each way: anything above it is other traffic of the page, such as a state read.
    async function probes(count,path,pad){
      const all=[]
      for(let i=0;i<count;i++) all.push(await probe(path,pad))
      const least=key=>Math.min(...all.map(one=>one[key]))
      return {ms:least('ms'),bytesUp:least('bytesUp'),bytesDown:least('bytesDown')}
    }
    // From measured times and counted bytes alone. No expected number goes in,
    // except that a rate with no cap expected is not measured.
    async function measureLink(){
      const small=await probes(5,SMALL),result={rttMs:small.ms,downKbps:null,upKbps:null},behind={small}
      if(numbers.downKbps){
        const down=behind.down=await probes(3,LARGE)
        result.downKbps=(down.bytesDown-small.bytesDown)*8/(down.ms-small.ms)
        result.rttMs-=small.bytesDown*8/result.downKbps
      }
      if(numbers.upKbps){
        const up=behind.up=await probes(4,SMALL,PAD)
        result.upKbps=(up.bytesUp-small.bytesUp)*8/(up.ms-small.ms)
        result.rttMs-=small.bytesUp*8/result.upKbps
      }
      return {result,behind}
    }
    // Blocks of a fixed busy loop per millisecond. The loop stays in the page, compiled.
    const loop=await page.evaluateHandle(()=>{
      const block=()=>{
        let x=1
        for(let i=0;i<2000;i++) x=(x*31+i)%1000003
        return x
      }
      return ms=>{
        const start=performance.now()
        let blocks=0,at=start
        while((at=performance.now())-start<ms){
          block()
          blocks++
        }
        return blocks/(at-start)
      }
    })
    const speed=ms=>loop.evaluate((loop,ms)=>loop(ms),ms)
    // Slowed and unslowed runs in turn. The slowed rate is put back at the end.
    async function factor(asked){
      const fast=[],slow=[]
      await rate(1)
      await speed(300)
      for(let i=0;i<CPU_PAIRS;i++){
        fast.push(await speed(50))
        await rate(asked)
        slow.push(await speed(100))
        await rate(1)
      }
      fast.push(await speed(50))
      await rate(asked)
      const all=slow.map((slowed,i)=>(fast[i]+fast[i+1])/2/slowed)
      return {asked,measured:middle(all),samples:all}
    }
    // The profile's number is what the page must measure, not what the browser is asked for.
    async function calibrate(){
      const steps=[]
      steps.push(await factor(seam.cpuRate??cpuSlowdown))
      for(let step=0;seam.cpuRate===undefined && step<CPU_STEPS && Math.abs(steps.at(-1).measured/cpuSlowdown-1)>CPU_CLOSE;step++)
        steps.push(await factor(steps.at(-1).asked*cpuSlowdown/steps.at(-1).measured))
      control.cpu.asked=steps.at(-1).asked
      return steps
    }
    async function measure(when,steps){
      steps??=cpuSlowdown>1?[await factor(control.cpu.asked)]:null
      if(steps) control.cpu[when]=steps.at(-1).measured
      const {result,behind}=await measureLink()
      for(const key of ['rttMs','downKbps','upKbps']) control[key][when]=result[key]
      track('fact',{name:'control',value:{when,cpu:steps,link:behind}})
      const off=Object.entries(control).filter(([key,entry])=>entry[when]!==null && !inRange(key,entry.expected,entry[when]))
      if(off.length) throw Error(off.map(([key,entry])=>
        'control '+key+' is out of range: expected '+entry.expected+', measured '+Math.round(entry[when]*100)/100).join('; '))
    }
    await measure('before',cpuSlowdown>1?await calibrate():null)

    checkControl=async()=>{
      await measure('after')
      return control
    }
    }
    // The first call of traffic() counts from the start.
    let lastPage={requests:0,refused:0,signInReads:0,bytesUp:0,bytesDown:0}
    let lastCoordinator={requests:0,refused:0,transcriptWrites:0,stateWrites:0}
    const since=(next,before)=>Object.fromEntries(Object.keys(next).map(key=>[key,next[key]-before[key]]))
    const stage={
      page,
      browserInfo:{name:'chromium',version:browser.version(),headless:true},
      // What served the portal page: the portal server with the made-up Google-shaped sign-in.
      standIn:desktop?null:'google-sign-in',
      async traffic(){
        const [nextPage,nextCoordinator]=await Promise.all([pageCounts(),coordinatorCounts()])
        const result={page:since(nextPage,lastPage),coordinator:since(nextCoordinator,lastCoordinator)}
        lastPage=nextPage
        lastCoordinator=nextCoordinator
        return result
      },
      control,
      // Measures again at the rate openStage settled on. It never calibrates again.
      checkControl,
      clockErrorMs,
      close
    }
    if(!coordinator) return stage
    await pull()
    marked.length=stateReads.length=0
    await page.evaluate(()=>window.baselineReads.length=0)
    return {...stage,
      async openChat(){
        const fresh=page.locator('#new-chat,[data-do=new]').filter({visible:true})
        if(!await fresh.count()) await page.locator(desktop?'header [data-do=sidebar]':'#sidebar-toggle').click()
        await fresh.first().click()
        await page.locator(desktop?'#input':'#text').focus()
      },
      async openNote(i){
        const {id}=(await coordinator.sizes()).notes[i]
        const note=page.locator('[data-do=edit-note][data-id="'+id+'"]').filter({visible:true})
        if(!await note.count()){
          const notes=page.locator(desktop?'[data-do=notes]':'[data-nav=organizer]').filter({visible:true})
          if(!await notes.count()) await page.locator(desktop?'header [data-do=sidebar]':'#sidebar-toggle').click()
          await notes.first().click()
        }
        // The page drops a click while it is still reading the list, so the note is
        // clicked again for as long as it shows and no editor has come.
        const editor=page.locator('.ne-rich,.ne-draft').filter({visible:true}).first()
        await note.first().waitFor()
        for(const end=Date.now()+PAGE_MS;Date.now()<end;){
          if(await note.first().isVisible()) await note.first().click()
          if(await editor.waitFor({timeout:OPEN_MS}).then(()=>true,()=>false)) break
        }
        await editor.focus()
      },
      noteText:i=>coordinator.noteText(i),
      async marks(){
        await pull()
        return marked.splice(0)
      },
      usage:turnId=>coordinator.usage(turnId),
      sizes:()=>coordinator.sizes(),
      refuseNextSave:()=>coordinator.refuseNextSave(),
      // A state read is a request of the desktop page for the state, or on the portal a
      // relay request whose interval holds a state read of the coordinator.
      async polls(){
        const reads=await page.evaluate(()=>window.baselineReads.splice(0))
        await pull()
        const found=reads.filter(read=>!read.relay || stateReads.some(at=>at>=read.start && at<=read.response))
        return found.map(({start,end})=>({start,end}))
      }
    }
  }catch(error){
    // The error that ended the opening is the one that comes out.
    await close().catch(()=>{})
    throw error
  }
}
