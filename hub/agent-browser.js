import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {Problem,requireThat} from './core.js'
import {desktopEnvironment,openBrowserWindow} from './browser-window.js'
import {publicPage,fetchPublicPage} from './agent-public-page.js'

// Only an installed browser. Never look for a debug port, import a
// profile, or let model or site data select binaries, flags or browser code.
export function installedBrowser(platform=process.platform,env=process.env,exists=existsSync){
  const paths=platform==='darwin'?[
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...(env.HOME?['Google Chrome','Microsoft Edge','Chromium'].map(name=>
      join(env.HOME,'Applications',name+'.app','Contents','MacOS',name)):[])
  ]:platform==='win32'?[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean)
    .flatMap(dir=>['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].map(file=>join(dir,file))):
    platform==='linux'?
      ['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/microsoft-edge','/usr/bin/google-chrome-stable','/usr/bin/chromium-browser','/snap/bin/chromium']:[]
  return paths.find(exists)
}

export function canOpenWindow(platform=process.platform,env=process.env){
  return platform==='darwin' || platform==='win32' || platform==='linux' && !!(env.DISPLAY || env.WAYLAND_DISPLAY)
}

const unavailable='Luma Browser is unavailable. Check Chrome, Edge or Chromium on the coordinator.'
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
  return chromium.launch({executablePath,env:desktopEnvironment(process.env,mode),headless:mode!=='visible',chromiumSandbox:true,timeout:15000})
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

export const browserSupport={detect:installedBrowser,fetch:fetchPublicPage,canOpenWindow,
  live:(path,signal,mode)=>openBrowserWindow(path,signal,undefined,mode),
  open:(path,signal,initialTab,mode)=>openReader(path,signal,launch,initialTab,mode)}
