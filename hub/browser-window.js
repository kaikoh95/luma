import {Problem,requireThat} from './core.js'
import {browserNetwork} from './browser-network.js'

// The coordinator environment can include private launch parameters and
// provider settings. Child browsers only need the OS and graphical desktop.
export function desktopEnvironment(env=process.env,mode='visible'){
  const names=['HOME','PATH','USER','LOGNAME','LANG','LC_ALL','LC_CTYPE','TMPDIR','TMP','TEMP',
    'SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)',
    ...(mode==='visible'?['DISPLAY','XAUTHORITY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS']:[])]
  return Object.fromEntries(names.filter(name=>env[name]).map(name=>[name,env[name]]))
}

const unavailable='The live tab is unavailable. Check Chrome, Edge or Chromium on the coordinator.'
// A short-lived Chrome instance doesn't need to hard-link its executable
// into an update backup. That operation can trigger macOS App Management
// for the launching app. Keep Chromium's sandbox and normal profile intact.
export function browserLaunchOptions(executablePath,mode,platform=process.platform){
  return {executablePath,env:desktopEnvironment(process.env,mode),headless:mode!=='visible',
    chromiumSandbox:true,timeout:15000,
    args:platform==='darwin'?['--disable-features=MacAppCodeSignClone']:[]}
}
const allowed=value=>{
  try{
    const url=new URL(value)
    return url.protocol==='https:' && !url.username && !url.password && !url.port && url.origin
  }catch{return false}
}
async function launch(options){
  const {chromium}=await import('playwright-core')
  return chromium.launch(options)
}

// One new instance per turn. Never attach to the person's browser.
// Each explicitly opened site has a separate temporary storage partition.
export async function openBrowserWindow(executablePath,signal,start=launch,mode='background'){
  let network,browser,closing
  const close=()=>{
    signal.removeEventListener('abort',close)
    network?.close()
    if(browser) closing??=browser.close().catch(()=>{})
    return closing
  }
  const check=()=>requireThat(!signal.aborted && !closing && browser.isConnected(),409,unavailable)
  try{
    network=await browserNetwork(signal)
    signal.throwIfAborted()
    const options=browserLaunchOptions(executablePath,mode)
    options.args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-quic')
    browser=await start({...options,proxy:network.proxy})
    check()
    signal.addEventListener('abort',close,{once:true})
    browser.once('disconnected',close)
    async function create(url){
      check()
      const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',
        viewport:mode==='visible'?null:{width:1280,height:800},
        permissions:[],extraHTTPHeaders:{'X-Luma-Browser':'assisted'}})
      try{
        context.setDefaultTimeout(5000)
        context.setDefaultNavigationTimeout(15000)
        const page=await context.newPage()
        const removed=new AbortController()
        let human=false,status,serial=0
        const approved=()=>!human && allowed(page.url())===url.origin
        const retire=()=>removed.abort()
        page.once('close',retire)
        page.once('crash',retire)
        const live=()=>{
          check()
          requireThat(!removed.signal.aborted && !page.isClosed(),409,unavailable)
        }
        // Context pages created by the website or address bar never become
        // agent tabs. Only the explicit task page can be returned to Agent.
        context.on('page',other=>{if(other!==page) void other.close().catch(()=>{})})
        page.on('download',item=>void item.cancel().catch(()=>{}))
        page.on('dialog',dialog=>void dialog.dismiss().catch(()=>{}))
        page.on('filechooser',()=>{})
        await context.routeWebSocket('**/*',socket=>socket.close())
        await context.route('**/*',route=>{
          try{
            const request=route.request(),origin=allowed(request.url())
            const main=request.isNavigationRequest() && request.frame()===page.mainFrame()
            if(origin && request.frame().page()===page && (!main || human || origin===url.origin))
              return route.continue().catch(()=>{})
          }catch{/* Unknown frames are out of scope. */}
          return route.abort().catch(()=>{})
        })
        // Recheck committed navigations, including server redirects which
        // Chromium may follow without another request interception callback.
        page.on('framenavigated',frame=>{
          if(frame===page.mainFrame()) serial++
        })
        page.on('response',response=>{
          const req=response.request()
          if(req.isNavigationRequest() && req.frame()===page.mainFrame())
            status=allowed(response.url())===url.origin?response.status():undefined
        })
        const response=await page.goto(url.href,{waitUntil:'domcontentloaded'})
        live()
        requireThat(response,409,unavailable)
        return {page,signal:removed.signal,check:live,
          get serial(){return serial},
          get status(){return approved()?status:undefined},
          get readable(){return approved() && status>=200 && status<400},
          setHuman(value){live();requireThat(mode==='visible',409,unavailable);human=value},
          async close(){retire();await context.close().catch(()=>{})}}
      }catch(error){await context.close().catch(()=>{});throw error}
    }
    return {create,close}
  }catch{
    await close()
    throw new Problem(409,unavailable)
  }
}
