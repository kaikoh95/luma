import {execFile} from 'node:child_process'
import {accessSync,constants,realpathSync,statSync} from 'node:fs'
import {posix,win32} from 'node:path'
import {promisify} from 'node:util'
import {Problem,requireThat} from './core.js'
import {browserLaunchOptions,openBrowserWindow} from './browser-window.js'
import {publicPage,fetchPublicPage} from './agent-public-page.js'

const chrome='Google Chrome',edge='Microsoft Edge',chromium='Chromium',comet='Comet'
const supported=[chrome,edge,chromium,comet]
const known=[...supported,'Safari','Firefox','Brave','Arc','Opera','Vivaldi']

// Transport names only. Never accept executable paths, labels or launch arguments
// from paired hosts or assume a reported default supports an isolated tab.
export function browserInfo(value){
  const {preferred,selected,available}=value||{}
  if(!Array.isArray(available) || available.length>supported.length ||
    [...available].some(name=>!supported.includes(name)) || new Set(available).size!==available.length ||
    (preferred!==undefined && !known.includes(preferred)) ||
    (available.length?!available.includes(selected):selected!==undefined)) return
  return {...(preferred?{preferred}:{}),...(selected?{selected}:{}),available:[...available]}
}

const windowsRoot=dir=>typeof dir==='string' && /^[a-z]:[\\/]/i.test(dir) &&
  !/[<>:"|?*\x00-\x1f]/.test(dir.slice(2)) && !dir.split(/[\\/]/).some(part=>/^[. ]+$/.test(part))

// Use only the existing fixed installation locations. The OS handler can rank
// a known installation, never supply a path, profile, flags or browser code.
function candidates(platform,env){
  if(platform==='darwin'){
    const dirs=['/Applications']
    if(/^\/Users\/[^./][^/]*\/?$/.test(env.HOME)) dirs.push(posix.join(env.HOME,'Applications'))
    return dirs.flatMap(dir=>supported.map(name=>[name,posix.join(dir,name+'.app','Contents','MacOS',name)]))
  }
  if(platform==='win32') return [env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA]
    .filter(windowsRoot).flatMap(dir=>[[chrome,win32.join(dir,'Google/Chrome/Application/chrome.exe')],
      [edge,win32.join(dir,'Microsoft/Edge/Application/msedge.exe')],[chromium,win32.join(dir,'Chromium/Application/chrome.exe')]])
  if(platform==='linux') return [[chrome,'/usr/bin/google-chrome'],[chromium,'/usr/bin/chromium'],
    [edge,'/usr/bin/microsoft-edge'],[chrome,'/usr/bin/google-chrome-stable'],
    [chromium,'/usr/bin/chromium-browser'],[chromium,'/snap/bin/chromium']]
  return []
}

function trustedExecutable(file,platform){
  try{
    accessSync(file,constants.X_OK)
    const real=realpathSync.native(file),stat=statSync(real)
    if(!stat.isFile()) return false
    if(platform==='win32') return real.toLowerCase()===file.toLowerCase()
    if(platform==='darwin') return real===file && (stat.uid===0 || stat.uid===process.getuid()) &&
      !(stat.mode&0o6002) && (!(stat.mode&0o020) || stat.gid===80)
    // Distribution-managed links may point into the browser package.
    return stat.uid===0 && !(stat.mode&0o6022) && /^\/(?:usr\/(?:bin|lib(?:64)?)|opt\/(?:google\/chrome|microsoft\/msedge)|snap)\//.test(real)
  }catch{return false}
}

const macHandlers=new Map([['com.google.chrome',chrome],['com.microsoft.edgemac',edge],['org.chromium.chromium',chromium],
  ['ai.perplexity.comet',comet],['com.apple.safari','Safari'],['org.mozilla.firefox','Firefox'],
  ['com.brave.browser','Brave'],['company.thebrowser.browser','Arc'],['com.operasoftware.opera','Opera'],['com.vivaldi.vivaldi','Vivaldi']])
const linuxHandlers=new Map([['google-chrome.desktop',chrome],['google-chrome-stable.desktop',chrome],['com.google.chrome.desktop',chrome],
  ['microsoft-edge.desktop',edge],['microsoft-edge-stable.desktop',edge],['com.microsoft.edge.desktop',edge],
  ['chromium.desktop',chromium],['chromium-browser.desktop',chromium],['chromium_chromium.desktop',chromium],['org.chromium.chromium.desktop',chromium],
  ['firefox.desktop','Firefox'],['firefox_firefox.desktop','Firefox'],['org.mozilla.firefox.desktop','Firefox'],
  ['brave-browser.desktop','Brave'],['opera.desktop','Opera'],['vivaldi-stable.desktop','Vivaldi']])
const windowsHandlers=new Map([['chromehtml',chrome],['msedgehtm',edge],['chromiumhtml',chromium],['firefoxurl','Firefox'],
  ['bravehtml','Brave'],['operastable','Opera'],['vivaldihtm','Vivaldi']])
const macDefault='ObjC.import("AppKit"); const app=$.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.invalid/")); ObjC.unwrap($.NSBundle.bundleWithURL(app).bundleIdentifier)'
const execute=promisify(execFile)

async function defaultBrowser(platform,env,exec){
  const options={timeout:1800,maxBuffer:8192,shell:false,windowsHide:true,env:{PATH:'/usr/bin:/bin'}}
  if(platform==='darwin'){
    const {stdout}=await exec('/usr/bin/osascript',['-l','JavaScript','-e',macDefault],options)
    return macHandlers.get(stdout.trim().toLowerCase())
  }
  if(platform==='linux'){
    for(const key of ['HOME','DISPLAY','WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS','XDG_CURRENT_DESKTOP','XDG_CONFIG_HOME',
      'XDG_CONFIG_DIRS','XDG_DATA_HOME','XDG_DATA_DIRS','XDG_RUNTIME_DIR']) if(env[key]) options.env[key]=env[key]
    const {stdout}=await exec('/usr/bin/xdg-mime',['query','default','x-scheme-handler/https'],options)
    return linuxHandlers.get(stdout.trim().toLowerCase())
  }
  if(platform==='win32'){
    const root=env.SystemRoot||'C:\\Windows'
    if(!/^[a-z]:\\Windows$/i.test(root)) return
    options.env={SystemRoot:root}
    const registry='HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice'
    const {stdout}=await exec(win32.join(root,'System32','reg.exe'),['query',registry,'/v','ProgId'],options)
    const id=stdout.match(/^\s*ProgId\s+REG_SZ\s+([a-z0-9]+)(?:[.-][a-z0-9._-]+)?\s*$/im)?.[1]
    return windowsHandlers.get(id?.toLowerCase())
  }
}

// Status polls are synchronous and share a cached inventory. Only launch,
// startup and explicit discovery can start the bounded asynchronous OS query.
export function browserDiscovery({platform=process.platform,env=process.env,exists=trustedExecutable,exec=execute,now=()=>performance.now()}={}){
  let preferred,pending,inventory,checkFiles=0,checkDefault=0
  function installed(){
    if(!inventory || now()>=checkFiles){
      inventory=new Map()
      for(const [name,file] of candidates(platform,env)) if(!inventory.has(name) && exists(file,platform)) inventory.set(name,file)
      checkFiles=now()+30000
    }
    return inventory
  }
  function info(){
    const available=[...installed().keys()],selected=available.includes(preferred)?preferred:available[0]
    return {...(preferred?{preferred}:{}),...(selected?{selected}:{}),available}
  }
  function detect(){return installed().get(info().selected)}
  async function refresh(){
    if(pending) return pending
    if(now()<checkDefault || (exec===execute && process.env.NODE_TEST_CONTEXT)) return info()
    pending=defaultBrowser(platform,env,exec).catch(()=>undefined).then(name=>{
      preferred=name
      inventory=undefined
      checkDefault=now()+30000
      return info()
    }).finally(()=>{pending=undefined})
    return pending
  }
  async function executable(signal){
    signal.throwIfAborted()
    await refresh()
    signal.throwIfAborted()
    inventory=undefined
    const file=detect()
    requireThat(file,409,unavailable)
    return file
  }
  return {info,detect,refresh,executable}
}

const discovery=browserDiscovery()
export function installedBrowser(platform=process.platform,env=process.env,exists=trustedExecutable){
  return arguments.length?browserDiscovery({platform,env,exists}).detect():discovery.detect()
}

export function canOpenWindow(platform=process.platform,env=process.env){
  return platform==='darwin' || platform==='win32' || platform==='linux' && !!(env.DISPLAY || env.WAYLAND_DISPLAY)
}

const unavailable='Luma Browser is unavailable. Check Chrome, Edge, Chromium or Comet (macOS) on this machine.'
const missing='This Luma Browser tab is closed or has changed. Choose another tab.'
const shell='<!doctype html><html lang="en"><head><meta charset="utf-8">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
  '<title>Luma Browser</title><style>'+
  '::highlight(luma){background:#ffe7a0;color:#232a24}li{scroll-margin-top:132px}'+
  ':root{color-scheme:light dark;--ink:light-dark(#222839,#edf2ff);--muted:light-dark(#535f73,#abb9d1);--accent:light-dark(#4854a6,#b0bafa)}'+
  '*{box-sizing:border-box}body{margin:0;background:light-dark(#f9fafc,#181a21);color:var(--ink);font:17px/1.68 system-ui,sans-serif}'+
  'header{position:sticky;top:0;background:light-dark(#ffffff,#20232e);border-bottom:1px solid #8890ac44;padding:16px clamp(15px,5vw,48px);display:flex;align-items:center;gap:13px;flex-wrap:wrap}'+
  'b{color:var(--accent);font-size:15px}b::before{content:"";display:inline-block;vertical-align:-2px;margin-right:10px;width:16px;height:16px;border-radius:50%;background:radial-gradient(at 30% 22%,#effffc,#65cbda 25%,#8372ec 72%)}'+
  'small{font-size:14px;color:var(--muted)}main{max-width:770px;margin:36px auto;padding:0 24px 60px;overflow-wrap:anywhere}'+
  'h1{font-size:clamp(25px,4vw,36px);line-height:1.3}p{white-space:pre-wrap}li{font-size:15px;margin-block:7px}li::marker{color:var(--accent)}'+
  '</style></head><body><header><b>Luma Browser</b><small id="tab"></small><small>Public text only · Manage in chat</small></header>'+
  '<main><small id="address"></small><h1></h1><p></p><h2>Links</h2><ol></ol></main></body></html>'

// The source stays in an inert template in an offline window. Nothing
// supplied by a website is adopted into the live DOM or evaluated as code.
function extract(document,html){
  const template=document.createElement('template')
  template.innerHTML=html
  const root=template.content
  const clean=value=>value.replace(/[\p{C}\s]+/gu,' ').trim()
  const title=clean(root.querySelector('title')?.textContent||'').slice(0,160).toWellFormed()
  for(const el of root.querySelectorAll('script,style,link,meta,title,base,template,iframe,object,embed,svg,canvas,form,input,button,select,textarea,dialog,noscript,[hidden],[inert],[aria-hidden="true"]')) el.remove()
  const parts=[],links=[]
  const block=/^(?:P|DIV|H[1-6]|TR|LI|HR|BR|ARTICLE|SECTION|HEADER|FOOTER|ASIDE|NAV|MAIN|PRE|BLOCKQUOTE)$/
  const walk=node=>{
    if(node.nodeType===3){parts.push(node.data.replace(/[\p{C}\s]+/gu,' '));return}
    if(block.test(node.tagName)) parts.push('\n')
    const href=node.tagName==='A' && node.getAttribute('href')
    if(href && href.length<=500 && links.length<512){
      const label=clean(node.textContent).slice(0,110).toWellFormed()
      if(label) links.push({label,href})
    }
    for(let child=node.firstChild;child;child=child.nextSibling) walk(child)
    if(block.test(node.tagName)) parts.push('\n')
    if(node.tagName==='TD'||node.tagName==='TH') parts.push(' ')
  }
  walk(root)
  return {title,text:parts.join('').replace(/ +/g,' ').replace(/ *\n[ \n]*/g,'\n').trim(),links}
}

function paint(document,{address,title,text,links,id}){
  document.querySelector('#tab').textContent='Tab '+id
  CSS.highlights?.clear()
  document.title=title+' · Luma'
  document.querySelector('#address').textContent=address
  document.querySelector('h1').textContent=title
  document.querySelector('p').textContent=text
  document.querySelector('h2').hidden=!links.length
  const ol=document.querySelector('ol')
  ol.replaceChildren()
  for(const link of links){
    const li=document.createElement('li')
    li.textContent=link
    ol.append(li)
  }
  window.scrollTo(0,0)
}

// Highlight only validated offsets in the text we rendered. Do not
// evaluate query text or accept a model-provided selector.
function reveal(document,{offset,length,links}){
  CSS.highlights?.clear()
  if(links){
    document.querySelector('ol').children[offset]?.scrollIntoView({block:'center'})
    return
  }
  const node=document.querySelector('p').firstChild
  if(!node || offset>=node.length) return
  if(!offset && !length) return window.scrollTo(0,0)
  const range=document.createRange()
  range.setStart(node,offset)
  range.setEnd(node,Math.min(node.length,offset+(length||1)))
  if(length && CSS.highlights) CSS.highlights.set('luma',new Highlight(range))
  window.scrollBy(0,range.getBoundingClientRect().top-window.innerHeight*.4)
}

async function launch(executablePath,mode){
  const {chromium}=await import('playwright-core')
  return chromium.launch(browserLaunchOptions(executablePath,mode))
}

export async function openReader(path,signal,start=launch,initialTab='t1',mode='background'){
  let browser,closing
  // A null value reserves a new ID or retires a closed one for the rest of
  // this reader. Never discover, adopt or replace a tab opened by the user.
  const tabs=new Map()
  const close=()=>{
    signal.removeEventListener('abort',close)
    tabs.clear()
    if(browser) closing??=browser.close().catch(()=>{})
    return closing
  }
  try{
    signal.throwIfAborted()
    browser=await start(path,mode)
    signal.throwIfAborted()
    signal.addEventListener('abort',close,{once:true})
    const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',javaScriptEnabled:false,offline:true})
    await context.route('**/*',route=>route.abort())
    let ended=false
    context.once('close',()=>{ended=true})
    const live=()=>requireThat(!signal.aborted && !closing && !ended && browser.isConnected(),409,unavailable)
    function owned(id){
      live()
      const tab=tabs.get(id)
      if(tab && (tab.page.isClosed() || tab.page.url()!=='about:blank')) tab.retire()
      requireThat(tab && tabs.get(id)===tab,409,missing)
      return tab
    }
    function check(id){
      if(id===undefined) live()
      else owned(id)
    }
    async function create(id){
      live()
      requireThat(typeof id==='string' && /^t[1-9]\d{0,14}$/.test(id) && !tabs.has(id),409,missing)
      tabs.set(id,null)
      const page=await context.newPage()
      live()
      const tab={page,retire(){
        if(tabs.get(id)===tab) tabs.set(id,null)
      }}
      tabs.set(id,tab)
      page.once('close',tab.retire)
      page.once('crash',tab.retire)
      // A reload or a navigation back to about:blank also replaces our
      // document. Pin both evaluations to the original document handle.
      page.on('framenavigated',frame=>{if(frame===page.mainFrame()) tab.retire()})
      check(id)
      await page.setContent(shell)
      check(id)
      tab.document=await page.evaluateHandle(()=>document)
      check(id)
    }
    async function select(id){
      const tab=owned(id)
      try{await tab.page.bringToFront()}
      catch{throw new Problem(409,missing)}
      check(id)
    }
    async function show(id,offset,length=0,links=false){
      const tab=owned(id)
      await select(id)
      await tab.document.evaluate(reveal,{offset,length,links})
      check(id)
    }
    async function closeTab(id){
      const tab=owned(id)
      tab.retire()
      try{await tab.page.close()}
      catch{throw new Problem(409,missing)}
    }
    async function render(url,html,id='t1'){
      const fresh=!tabs.has(id)
      try{
        if(fresh) await create(id)
        const tab=owned(id)
        const {title,text,links}=await tab.document.evaluate(extract,html)
        check(id)
        requireThat(text,409,'No public page text was available. The site may require an interactive browser.')
        const visible=[],seen=new Set([url.href])
        for(const {label,href} of links){
          let link
          try{link=publicPage(new URL(href,url).href)}catch{continue}
          if(link.origin!==url.origin || seen.has(link.href)) continue
          seen.add(link.href)
          visible.push({label,url:link})
        }
        await tab.document.evaluate(paint,{id,address:url.href,title:title||url.hostname,text,links:visible.map(item=>item.label)})
        await select(id)
        return {title,text,links:visible}
      }catch(error){
        if(fresh && tabs.get(id)) await closeTab(id).catch(()=>{})
        if(error instanceof Problem) throw error
        throw new Problem(409,missing)
      }
    }
    await create(initialTab)
    return {close,check,render,select,closeTab,show}
  }catch{
    await close()
    throw new Problem(409,unavailable)
  }
}

export const browserSupport={detect:discovery.detect,info:discovery.info,refresh:discovery.refresh,fetch:fetchPublicPage,canOpenWindow,
  live:async(_path,signal,mode)=>openBrowserWindow(await discovery.executable(signal),signal,undefined,mode),
  open:async(_path,signal,initialTab,mode)=>openReader(await discovery.executable(signal),signal,launch,initialTab,mode)}
