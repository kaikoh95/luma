import test from 'node:test'
import assert from 'node:assert/strict'
import {browserDiscovery,browserInfo,installedBrowser} from '../hub/agent-browser.js'

const chrome='Google Chrome',edge='Microsoft Edge'
const mac=name=>'/Applications/'+name+'.app/Contents/MacOS/'+name
const signal=new AbortController().signal

test('macOS uses the HTTPS handler to select Comet without launching a browser or accepting a profile',async()=>{
  const files=new Set([mac(chrome),mac('Comet')])
  let probes=0,time=0,handler='ai.perplexity.comet'
  const browser=browserDiscovery({platform:'darwin',env:{HOME:'/Users/fixture',BROWSER:'/tmp/extra',SECRET:'private'},
    exists:file=>files.has(file),now:()=>time,async exec(file,args,options){
      probes++
      assert.equal(file,'/usr/bin/osascript')
      assert.ok(args.at(-1).includes('URLForApplicationToOpenURL'))
      assert.ok(args.at(-1).includes('https://example.invalid/'))
      assert.equal(options.env.SECRET,undefined)
      assert.equal(options.shell,false)
      assert.ok(options.timeout>0 && options.maxBuffer<=8192)
      return {stdout:handler+'\n'}
    }})
  for(let i=0;i<20;i++){
    assert.equal(browser.detect(),mac(chrome))
    assert.deepEqual(browser.info(),{selected:chrome,available:[chrome,'Comet']})
  }
  assert.equal(probes,0)
  const preferred={preferred:'Comet',selected:'Comet',available:[chrome,'Comet']}
  assert.deepEqual(await Promise.all([browser.refresh(),browser.refresh()]),[preferred,preferred])
  assert.deepEqual(browser.info(),preferred)
  assert.equal(browser.detect(),mac('Comet'))
  assert.equal(await browser.executable(signal),mac('Comet'))
  assert.equal(probes,1)
  // Uninstall between status poll and opening cannot launch a stale binary.
  files.delete(mac('Comet'))
  assert.equal(await browser.executable(signal),mac(chrome))
  assert.deepEqual(browser.info(),{preferred:'Comet',selected:chrome,available:[chrome]})
  handler='com.apple.Safari'
  time=61000
  assert.deepEqual(await browser.refresh(),{preferred:'Safari',selected:chrome,available:[chrome]})
  assert.equal(probes,2)
  files.clear()
  await assert.rejects(browser.executable(signal),/unavailable/)
  assert.deepEqual(browser.info(),{preferred:'Safari',available:[]})
})

test('Windows HTTPS ProgID ranks Edge without reading commands or interpreting untrusted registry data',async()=>{
  const env={ProgramFiles:'C:\\Program Files','ProgramFiles(x86)':'\\\\remote\\share',LOCALAPPDATA:'C:\\Temp\\..\\user'}
  const paths=[]
  const browser=browserDiscovery({platform:'win32',env,exists:path=>{paths.push(path);return true},
    async exec(file,args,options){
      assert.equal(file,'C:\\Windows\\System32\\reg.exe')
      assert.match(args[1],/\\https\\UserChoice$/)
      assert.deepEqual(args.slice(2),['/v','ProgId'])
      assert.equal(options.windowsHide,true)
      return {stdout:'\r\nHKEY_CURRENT_USER\\Software\\...\r\n    ProgId    REG_SZ    MSEdgeHTM\r\n'}
    }})
  assert.equal((await browser.refresh()).selected,edge)
  assert.equal(await browser.executable(signal),'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe')
  assert.ok(paths.every(path=>path.startsWith('C:\\Program Files\\')))
  assert.equal(installedBrowser('win32',{ProgramFiles:'X:relative'},()=>true),undefined)
  let probes=0
  const invalid=browserDiscovery({platform:'win32',env:{SystemRoot:'C:\\Temp\\attacker'},exec:()=>{probes++}})
  assert.deepEqual(await invalid.refresh(),{available:[]})
  assert.equal(probes,0)
})

test('a known macOS default installed in the user Applications folder outranks the system fallback',async()=>{
  const paths=[mac(chrome),'/Users/fixture'+mac(edge)]
  const browser=browserDiscovery({platform:'darwin',env:{HOME:'/Users/fixture'},exists:file=>paths.includes(file),
    exec:async()=>({stdout:'com.microsoft.edgemac'})})
  assert.deepEqual(await browser.refresh(),{preferred:edge,selected:edge,available:[chrome,edge]})
  assert.equal(await browser.executable(signal),paths[1])
  assert.equal(installedBrowser('darwin',{HOME:'/tmp/unsafe'},file=>file.startsWith('/tmp/')),undefined)
})

test('Linux uses desktop IDs for the HTTPS scheme, tolerates absent tools and ignores injected commands',async()=>{
  for(const [id,preferred] of [['chromium-browser.desktop','Chromium'],['firefox_firefox.desktop','Firefox'],
    ['../../chromium.desktop'],['chromium.desktop\nExec=/tmp/other'],['chromium.desktop --profile=/tmp/extra'],[null]]){
    let query
    const browser=browserDiscovery({platform:'linux',env:{PATH:'/tmp/unsafe',BROWSER:'/tmp/another'},
      exists:file=>['/usr/bin/google-chrome','/usr/bin/chromium'].includes(file),async exec(file,args,options){
        query=[file,args,options.env]
        if(!id) throw new Error('No desktop')
        return {stdout:id+'\n'}
      }})
    const info=await browser.refresh()
    assert.deepEqual(query,['/usr/bin/xdg-mime',['query','default','x-scheme-handler/https'],{PATH:'/usr/bin:/bin'}])
    assert.equal(info.preferred,preferred)
    assert.equal(info.selected,preferred==='Chromium'?'Chromium':chrome)
    assert.equal(await browser.executable(signal),preferred==='Chromium'?'/usr/bin/chromium':'/usr/bin/google-chrome')
  }
})

test('cancellation during discovery prevents launch and unknown defaults stay unnamed',async()=>{
  const controller=new AbortController()
  const browser=browserDiscovery({platform:'darwin',env:{HOME:'/tmp/work'},exists:()=>false,async exec(){
    controller.abort()
    return {stdout:'com.unknown.application'}
  }})
  await assert.rejects(browser.executable(controller.signal),{name:'AbortError'})
  assert.deepEqual(browser.info(),{available:[]})
})

test('paired metadata contains only known names and an installed engine, never executable paths',()=>{
  const info={preferred:'Safari',selected:chrome,available:[chrome,edge]}
  const clean=browserInfo({...info,path:'/tmp/browser',profile:'private'})
  assert.deepEqual(clean,info)
  assert.notEqual(clean.available,info.available)
  assert.deepEqual(browserInfo({available:[]}),{available:[]})
  assert.deepEqual(browserInfo({available:[],preferred:'Firefox'}),{available:[],preferred:'Firefox'})
  for(const value of [undefined,null,{},'Chrome',{...info,available:[edge]}, {...info,available:[chrome,chrome]},
    {...info,available:['Safari'],selected:'Safari'}, {...info,selected:undefined},{...info,preferred:'<script>'},
    {...info,available:['/tmp/browser'],selected:'/tmp/browser'}]) assert.equal(browserInfo(value),undefined)
})
