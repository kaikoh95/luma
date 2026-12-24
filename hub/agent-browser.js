import {execFile} from 'node:child_process'
import {accessSync,constants,realpathSync,statSync} from 'node:fs'
import {posix,win32} from 'node:path'
import {promisify} from 'node:util'
import {Problem,requireThat} from './core.js'

const chrome='Google Chrome',edge='Microsoft Edge',chromium='Chromium',comet='Comet'
const supported=[chrome,edge,chromium,comet]
const known=[...supported,'Safari','Firefox','Brave','Arc','Opera','Vivaldi']

const unavailable='Luma Browser is unavailable. Check Chrome, Edge, Chromium or Comet (macOS) on this machine.'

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
  async function executable(){
    await refresh()
    inventory=undefined
    const file=detect()
    requireThat(file,409,unavailable)
    return file
  }
  return {info,detect,refresh,executable}
}

// A task tab is Luma's own empty instance of an installed browser. On a Mac it must not set off App Management.
export const browserArgs=(platform=process.platform)=>platform==='darwin'?['--disable-features=MacAppCodeSignClone']:[]

const discovery=browserDiscovery()
export const browserSupport={refresh:discovery.refresh,executable:discovery.executable}
