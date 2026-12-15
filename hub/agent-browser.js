import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {Problem,requireThat} from './core.js'
import {publicPage,fetchPublicPage} from './agent-public-page.js'

// Only an installed, visible browser. Never look for a debug port, import a
// profile, or let model or site data select binaries, flags or browser code.
export function installedBrowser(platform=process.platform,env=process.env,exists=existsSync){
  const paths=platform==='darwin'?[
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ]:platform==='win32'?[env.ProgramFiles,env['ProgramFiles(x86)']].filter(Boolean)
    .flatMap(dir=>['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].map(file=>join(dir,file))):
    platform==='linux' && (env.DISPLAY || env.WAYLAND_DISPLAY)?
      ['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/microsoft-edge']:[]
  return paths.find(exists)
}

const unavailable='The separate browser window is unavailable. Check the coordinator and start a new request.'
const shell='<!doctype html><html lang="en"><head><meta charset="utf-8">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
  '<title>Luma Reader</title><style>'+
  ':root{color-scheme:light dark;--ink:light-dark(#222839,#edf2ff);--muted:light-dark(#535f73,#abb9d1);--accent:light-dark(#4854a6,#b0bafa)}'+
  '*{box-sizing:border-box}body{margin:0;background:light-dark(#f9fafc,#181a21);color:var(--ink);font:17px/1.68 system-ui,sans-serif}'+
  'header{position:sticky;top:0;background:light-dark(#ffffff,#20232e);border-bottom:1px solid #8890ac44;padding:16px clamp(15px,5vw,48px);display:flex;align-items:center;gap:13px;flex-wrap:wrap}'+
  'b{color:var(--accent);font-size:15px}b::before{content:"";display:inline-block;vertical-align:-2px;margin-right:10px;width:16px;height:16px;border-radius:50%;background:radial-gradient(at 30% 22%,#effffc,#65cbda 25%,#8372ec 72%)}'+
  'small{font-size:14px;color:var(--muted)}main{max-width:770px;margin:36px auto;padding:0 24px 60px;overflow-wrap:anywhere}'+
  'h1{font-size:clamp(25px,4vw,36px);line-height:1.3}p{white-space:pre-wrap}li{font-size:15px;margin-block:7px}li::marker{color:var(--accent)}'+
  '</style></head><body><header><b>Luma Reader</b><small>Public text only · Manage this task in chat</small></header>'+
  '<main><small id="address"></small><h1></h1><p></p><h2>Links</h2><ol></ol></main></body></html>'

// The source stays in an inert template in an offline window. Nothing
// supplied by a website is adopted into the live DOM or evaluated as code.
function extract(html){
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

function paint({address,title,text,links}){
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

async function launch(executablePath){
  const {chromium}=await import('playwright-core')
  return chromium.launch({executablePath,headless:false,chromiumSandbox:true,timeout:15000})
}

export async function openReader(path,signal,start=launch){
  let browser,page,closing
  const close=()=>{
    signal.removeEventListener('abort',close)
    if(browser) closing??=browser.close().catch(()=>{})
    return closing
  }
  try{
    signal.throwIfAborted()
    browser=await start(path)
    signal.throwIfAborted()
    signal.addEventListener('abort',close,{once:true})
    const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',javaScriptEnabled:false,offline:true})
    await context.route('**/*',route=>route.abort())
    page=await context.newPage()
    await page.setContent(shell)
    const check=()=>requireThat(!signal.aborted && browser.isConnected() && !page.isClosed() && page.url()==='about:blank',409,unavailable)
    return {close,check,async render(url,html){
      check()
      const {title,text,links}=await page.evaluate(extract,html)
      check()
      requireThat(text,409,'No public page text was available. The site may require an interactive browser.')
      const visible=[],seen=new Set([url.href])
      for(const {label,href} of links){
        let link
        try{link=publicPage(new URL(href,url).href)}catch{continue}
        if(link.origin!==url.origin || seen.has(link.href)) continue
        seen.add(link.href)
        visible.push({label,url:link})
      }
      await page.evaluate(paint,{address:url.href,title:title||url.hostname,text,links:visible.map(item=>item.label)})
      check()
      return {title,text,links:visible}
    }}
  }catch{
    await close()
    throw new Problem(409,unavailable)
  }
}

export const browserSupport={detect:installedBrowser,fetch:fetchPublicPage,open:openReader}
