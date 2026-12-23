// One call opens today's portal page in a real browser, signed in, on this machine only.
// The page comes from the real portal server under its own host name, through the link.
import {execFileSync,fork} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {profiles} from './profiles.js'

const origin='https://luma.kaikoh.io'
const owner='owner@example.test'
const READY_MS=15000,ANSWER_MS=5000,PAGE_MS=20000
// How long a child gets to leave after it was asked, and again after SIGTERM.
const LEAVE_MS=3000
// A probe is the harness's own request: the portal process counts it apart.
const SMALL='/robots.txt',LARGE='/inter.woff2',PAD=12000
// One CPU measurement is the middle of this many, so one noisy loop decides nothing.
const CPU_SAMPLES=3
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

// The first argument is Contract B. seam is for this piece's own tests:
// coordinator: false opens the page signed in and not linked, netLog: <file> makes the
// browser write its net log there, track(kind, value) hears of every process ('pid'),
// folder ('dir') and fact ('fact', {name, value}) of the stage.
export async function openStage({surface,profile='none',notes=[],store='small',model={times:[0]}}={},seam={}){
  if(surface!=='desktop-web' && surface!=='portal-web') throw Error('surface is desktop-web or portal-web')
  if(!Object.hasOwn(profiles,profile)) throw Error('no profile is called '+profile)
  if(surface==='desktop-web'){
    if(profile!=='none') throw Error('desktop-web takes only the profile none')
    throw Error('not built yet')
  }
  if(seam.coordinator!==false) throw Error('the coordinator is not built yet')
  const track=seam.track??(()=>{})
  const {viewport:[width,height],touch,cpuSlowdown,...numbers}=profiles[profile]
  let dir,portal,link,browser,closing
  // The link bytes of the stage's own probes. They are no traffic of the page.
  const probed={bytesUp:0,bytesDown:0}
  const counts=async()=>{
    const [{page,peers,hosts,outgoing,listening},{opened,bytesUp,bytesDown,peers:accepted,targets,listening:front}]=
      await Promise.all([portal.ask('counts'),link.ask('counts')])
    return {page:{requests:page.requests,refused:page.refused,signInReads:page.signInReads,
      bytesUp:bytesUp-probed.bytesUp,bytesDown:bytesDown-probed.bytesDown},
      connections:{portal:{peers,hosts,outgoing,listening},link:{peers:accepted,opened,targets,listening:front}}}
  }
  const report=async()=>track('fact',{name:'connections',value:(await counts()).connections})
  // Everything the stage started ends here, also after a failure half-way.
  const close=()=>closing??=(async()=>{
    if(portal && link) await report().catch(()=>{})
    await browser?.close().catch(()=>{})
    await Promise.all([link?.close(),portal?.close()])
    if(dir) rmSync(dir,{recursive:true,force:true})
  })()
  try{
    dir=mkdtempSync(join(tmpdir(),'luma-baseline-stage-'))
    track('dir',dir)
    mkdirSync(join(dir,'portal'))
    portal=await child('./portal-process.js',[join(dir,'portal')],track)
    link=await child('./link-process.js',[String(portal.ready.httpsPort)],track)
    // The full build, headless. Only the portal's name resolves, to the link, and
    // only the certificate made for this run is accepted for it.
    browser=await chromium.launch({channel:'chromium',headless:true,args:[
      '--host-resolver-rules=MAP '+new URL(origin).host+' 127.0.0.1:'+link.ready.port+', MAP * ~NOTFOUND',
      '--ignore-certificate-errors-spki-list='+portal.ready.spki,
      ...(seam.netLog?['--log-net-log='+seam.netLog]:[])]})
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
    // Page time of the first task after the next animation frame.
    await context.addInitScript(()=>{
      window.baselinePainted=()=>new Promise(resolve=>requestAnimationFrame(()=>{
        const channel=new MessageChannel()
        channel.port1.onmessage=()=>resolve(performance.timeOrigin+performance.now())
        channel.port2.postMessage(0)
      }))
    })
    const page=await context.newPage()
    page.setDefaultTimeout(PAGE_MS)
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
    await report()

    // Slowing starts here, so page loading is in no number.
    const control={rttMs:{expected:numbers.rttMs,before:null,after:null},downKbps:{expected:numbers.downKbps,before:null,after:null},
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
    // The link never releases early, and a busy machine only adds time. So of
    // several probes the quickest is the one that shows the link.
    async function probes(count,path,pad){
      const all=[]
      for(let i=0;i<count;i++) all.push(await probe(path,pad))
      return all.reduce((least,one)=>one.ms<least.ms?one:least)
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
    // Blocks of a fixed busy loop per millisecond, after a warm-up.
    const speed=ms=>page.evaluate(ms=>{
      const block=()=>{
        let x=1
        for(let i=0;i<20000;i++) x=(x*31+i)%1000003
        return x
      }
      for(const end=performance.now()+60;performance.now()<end;) block()
      const start=performance.now()
      let blocks=0
      while(performance.now()-start<ms){
        block()
        blocks++
      }
      return blocks/(performance.now()-start)
    },ms)
    // The loop unslowed, slowed and unslowed again. The slowed rate is put back at the end.
    async function factor(asked){
      const all=[]
      for(let i=0;i<CPU_SAMPLES;i++){
        await rate(1)
        const first=await speed(250)
        await rate(asked)
        const slow=await speed(500)
        await rate(1)
        const second=await speed(250)
        all.push((first+second)/2/slow)
      }
      await rate(asked)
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

    let last={requests:0,refused:0,signInReads:0,bytesUp:0,bytesDown:0}
    return {
      page,
      browserInfo:{name:'chromium',version:browser.version(),headless:true},
      // What served the portal page: the portal server with the made-up Google-shaped sign-in.
      standIn:'google-sign-in',
      // Since the last call. The coordinator's part stays at zero until there is one.
      async traffic(){
        const {page:now}=await counts(),before=last
        last=now
        return {page:Object.fromEntries(Object.keys(now).map(key=>[key,now[key]-before[key]])),
          coordinator:{requests:0,refused:0,transcriptWrites:0,stateWrites:0}}
      },
      control,
      // Measures again at the rate openStage settled on. It never calibrates again.
      async checkControl(){
        await measure('after')
        return control
      },
      close
    }
  }catch(error){
    await close()
    throw error
  }
}
