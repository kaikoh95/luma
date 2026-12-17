// Run on macOS with node tests/beam-browser-ui.js [chrome|comet].
// Playwright creates a temporary browser profile. Its native host path and
// the site's HTTPS response are fixture-only. DevTools uses an inherited pipe.
import assert from 'node:assert/strict'
import {mkdtemp,rm,mkdir,copyFile,readFile,writeFile,cp} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {Beams} from '../hub/beam.js'
import {beamOrigin,beamHost} from '../hub/beam-host.js'

const browserName=process.argv[2]||'chrome'
const browserSettings={
  chrome:{executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',folder:'Google/Chrome'},
  comet:{executablePath:'/Applications/Comet.app/Contents/MacOS/Comet',folder:'Google/Chrome'}
}
const settings=browserSettings[browserName]
assert.ok(process.platform==='darwin' && settings,'Select Google Chrome or Comet on macOS.')
const fixture=await mkdtemp(join(tmpdir(),'beam-fixture-'))
const home=join(fixture,'home'),extension=join(fixture,'extension')
const url='https://beam-fixture.test/results?q=red#summary'
await mkdir(home)
await cp(fileURLToPath(new URL('../beam/',import.meta.url)),extension,{recursive:true})
const manifest=JSON.parse(await readFile(join(extension,'manifest.json'),'utf8'))
// The fixture origin is pregranted so the browser test needs no interactive
// permission prompt. A separate origin exercises the production denial.
manifest.host_permissions=['https://beam-fixture.test/*']
await writeFile(join(extension,'manifest.json'),JSON.stringify(manifest))
const hub={data:{},save(){},identity(){return {id:'owner'}},device(){return {name:'Fixture Mac'}}}
const service=new Beams(hub,fixture,{home})
let browser
try{
  await service.start()
  const {code}=service.install(browserName)
  browser=await chromium.launch({
    executablePath:settings.executablePath,headless:true,chromiumSandbox:true,
    args:['--enable-automation','--enable-unsafe-extension-debugging','--host-resolver-rules=MAP * ~NOTFOUND','--no-first-run','--no-default-browser-check','--use-mock-keychain'],
    ignoreDefaultArgs:['--disable-extensions'],env:{...process.env,HOME:home,CFFIXED_USER_HOME:home}
  })
  const cdp=await browser.newBrowserCDPSession()
  const {arguments:flags}=await cdp.send('Browser.getBrowserCommandLine')
  const profile=flags.find(arg=>arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)
  assert.match(profile,/\/playwright_chromiumdev_profile-/)
  const hostFolder=join(profile,'NativeMessagingHosts')
  await mkdir(hostFolder,{recursive:true})
  if(browserName==='chrome') await copyFile(join(home,'Library','Application Support',settings.folder,'NativeMessagingHosts',beamHost+'.json'),
    join(hostFolder,beamHost+'.json'))
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension})
  assert.equal('chrome-extension://'+id+'/',beamOrigin)
  const views=new Map()
  let sequence=0
  cdp.on('Target.receivedMessageFromTarget',({sessionId,message})=>{
    const transport=views.get(sessionId)
    if(!transport) return
    const packet=JSON.parse(message)
    if(packet.id){
      transport.pending.get(packet.id)?.(packet)
      transport.pending.delete(packet.id)
    }else transport.event?.(packet)
  })
  async function attach(targetId){
    const {sessionId}=await cdp.send('Target.attachToTarget',{targetId})
    const transport={pending:new Map(),event:undefined}
    views.set(sessionId,transport)
    transport.send=async(method,params={})=>{
      const id=++sequence,{promise,resolve,reject}=Promise.withResolvers()
      const timer=setTimeout(()=>reject(new Error('Fixture timed out at '+method)),5000)
      timer.unref()
      transport.pending.set(id,resolve)
      try{
        await cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})})
        const packet=await promise
        if(packet.error || packet.result?.exceptionDetails) throw Error(JSON.stringify(packet.error||packet.result.exceptionDetails))
        return packet.result
      }finally{
        clearTimeout(timer)
        transport.pending.delete(id)
      }
    }
    return transport
  }
  async function eventually(fn){
    for(let index=0;index<35;index++){
      const value=await fn()
      if(value) return value
      await delay(100)
    }
    throw Error('The fixture did not observe the expected browser state.')
  }
  const popupTarget=await cdp.send('Target.createTarget',{url:beamOrigin+'popup.html'})
  const popup=await attach(popupTarget.targetId)
  const evaluate=async expression=>(await popup.send('Runtime.evaluate',{
    expression,awaitPromise:true,returnByValue:true,userGesture:true
  })).result.value
  await eventually(async()=>await evaluate('document.title')==='Luma Beam')
  const post=(op,fields={})=>evaluate('chrome.runtime.sendMessage('+JSON.stringify({op,...fields})+')')
  await post('connect',{code,name:'Fixture'})
  try{await eventually(()=>service.links.size===1)}catch(error){
    throw new Error('Native bridge: '+JSON.stringify(await post('status')),{cause:error})
  }
  assert.equal((await post('status')).connected,true)
  await assert.rejects(service.open({chat:crypto.randomUUID(),url:'https://ungranted.test/'}),/Grant this site/)
  const first=await service.open({chat:crypto.randomUUID(),url})
  const target=await eventually(async()=>{
    const {targetInfos}=await cdp.send('Target.getTargets')
    return targetInfos.find(t=>t.type==='page' && t.url===url)
  })
  const tab=await attach(target.targetId)
  tab.event=event=>{
    if(event.method!=='Fetch.requestPaused') return
    tab.send('Fetch.fulfillRequest',{requestId:event.params.requestId,responseCode:200,
      responseHeaders:[{name:'Content-Type',value:'text/html'}],
      body:Buffer.from('<!doctype html><title>Beam fixture</title><main><h1>Fixture</h1><p>The body result is golden.</p>'+
        '<button onclick="this.outerHTML=&quot;<h2>Fixture ready</h2>&quot;">Show results</button></main>').toString('base64')
    }).catch(error=>{throw error})
  }
  await tab.send('Fetch.enable',{patterns:[{urlPattern:'https://beam-fixture.test/*'}]})
  await tab.send('Page.navigate',{url})
  const inspect=()=>service.handle('mac',{op:'inspect',key:first.key})
  const started=performance.now()
  const {view}=await eventually(()=>inspect().catch(()=>null))
  const inspectMs=Math.round(performance.now()-started)
  assert.equal(view.url,url)
  assert.match(view.pageText,/body result is golden/)
  const control=view.controls.find(c=>c.label==='Show results')
  assert.ok(control)
  const actionStart=performance.now()
  const clicked=await service.handle('mac',{op:'click',key:first.key,revision:view.revision,ref:control.ref})
  const actionMs=Math.round(performance.now()-actionStart)
  assert.ok(clicked.view.headings.includes('Fixture ready'))
  await service.handle('mac',{op:'takeover',key:first.key})
  const tabs=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]})
  const browserTab=tabs.targetInfos.find(t=>t.url===url)
  assert.ok(browserTab)
  await cdp.send('Extensions.triggerAction',{id,targetId:browserTab.targetId})
  const previewStart=performance.now()
  const preview=await post('preview',{tab:first.id})
  assert.ok(preview.id && preview.image,JSON.stringify(preview))
  const previewMs=Math.round(performance.now()-previewStart)
  assert.equal((await post('publish',{tab:first.id,id:preview.id})).status,'Preview sent to Luma.')
  await eventually(async()=>(await service.handle('mac',{op:'state',key:first.key})).frame)
  await service.handle('mac',{op:'private',key:first.key})
  assert.equal((await service.handle('mac',{op:'state',key:first.key})).frame,undefined)
  assert.ok((await post('preview',{tab:first.id})).error)
  assert.equal((await service.handle('mac',{op:'revoke',beam:first.beam})).ok,true)
  await eventually(async()=>(await post('status')).connected===false)
  console.log(browserName+' · native host, denied origin, body text, exact tab, gesture preview, private mode and revoke')
  console.log('One fixture observation '+inspectMs+' ms · click and verification '+actionMs+' ms · preview '+previewMs+' ms')
}finally{
  await browser?.close()
  service.close()
  await rm(fixture,{recursive:true,force:true})
}
