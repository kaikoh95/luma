// One call opens today's portal page in a real browser, signed in, on this machine only.
// The page comes from the real portal server under its own host name, through the link.
import {fork} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {profiles} from './profiles.js'

const origin='https://luma.kaikoh.io'
const owner='owner@example.test'
const READY_MS=15000,ANSWER_MS=5000,PAGE_MS=20000
// How long a child gets to leave after it was asked, and again after SIGTERM.
const LEAVE_MS=3000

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
  if(profile!=='none') throw Error('not built yet')
  if(seam.coordinator!==false) throw Error('the coordinator is not built yet')
  const track=seam.track??(()=>{})
  const {viewport:[width,height],touch}=profiles[profile]
  let dir,portal,link,browser,closing
  const counts=async()=>{
    const [{page,peers,hosts,outgoing},{opened,bytesUp,bytesDown,peers:accepted}]=await Promise.all([portal.ask('counts'),link.ask('counts')])
    return {page:{requests:page.requests,refused:page.refused,signInReads:page.signInReads,bytesUp,bytesDown},
      connections:{portal:{peers,hosts,outgoing},link:{peers:accepted,opened}}}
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
    track('pid',processInfo.find(info=>info.type==='browser').id)
    await system.detach()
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
      close
    }
  }catch(error){
    await close()
    throw error
  }
}
