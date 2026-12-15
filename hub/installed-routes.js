// Display hints only. Never run a provider, resolve a configured path, load a
// skill, or infer that an integration has a usable account or permission.
import {constants} from 'node:fs'
import {lstat,open,opendir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {isAbsolute,join,parse,resolve} from 'node:path'

const maxBytes=512*1024, maxEntries=192, maxRows=160
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const regular=file=>file.isFile() && file.nlink===1 && file.size<=maxBytes
const readable=name=>typeof name==='string' && name.length<=64 &&
  /^[a-z0-9]+(?:[-_ ][a-z0-9]+)*$/i.test(name) && /[a-z]/i.test(name) &&
  !/^(?:localhost|constructor|prototype|_default|sk[-_]|xai-|AIza|AKIA|ASIA[A-Z0-9]{12}|gh[pousr]_|github_pat_|hf_|xox[baprs]-|eyJ|plugin_asdk_|asdk_app_)/i.test(name) &&
  !/(?:^|[-_ ])(?:token|passw(?:or)?d|bearer|secret|private[-_ ]?key|api[-_ ]?key|auth[-_ ]?key|credentials?)(?:$|[-_ ])/i.test(name) &&
  !/(?:[a-f0-9]{12}|[a-z0-9]{24}|^(?:app|connector|plugin)[_-][a-z0-9]*\d[a-z0-9]{6,})/i.test(name)

function pluginName(id){
  const pair=id.split('@')
  if(pair.length===2 && readable(pair[1])) return pair[0]
}

// Every component below home is a fixed path or a checked directory entry.
// Ignore links (including linked parent directories) and non-regular files.
async function folder(home,parts){
  let dir=home
  for(const part of parts){
    dir=join(dir,part)
    if(!(await lstat(dir)).isDirectory()) return
  }
  return dir
}

async function config(home,parts){
  const dir=await folder(home,parts.slice(0,-1))
  if(!dir) return
  const path=join(dir,parts.at(-1)),before=await lstat(path)
  if(!regular(before) || !before.size) return
  const file=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try{
    const stat=await file.stat()
    if(!regular(stat) || stat.ino!==before.ino || stat.dev!==before.dev || stat.size!==before.size) return
    const buffer=Buffer.alloc(stat.size+1)
    try{
      if((await file.read(buffer)).bytesRead!==stat.size) return
      return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,stat.size))
    }finally{buffer.fill(0)}
  }finally{await file.close()}
}

async function skills(home,root,via,add){
  const dir=await folder(home,[root,'skills'])
  if(!dir) return
  let scanned=0
  for await(const entry of await opendir(dir)){
    if(++scanned>maxEntries) break
    const name=entry.name
    if(!entry.isDirectory() || !readable(name) || (root==='.claude' && /^synced$/i.test(name))) continue
    try{
      const child=await folder(dir,[name])
      if(child && regular(await lstat(join(child,'SKILL.md')))) add('skill',name,via)
    }catch{} // Missing or temporarily unavailable marker.
  }
}

// Only complete Codex section headers and boolean switches are interesting.
// Skip quoted text, comments and multiline arrays so a prompt, command or
// environment value that looks like a header cannot become a route.
function* statements(text){
  let quote='',depth=0
  for(let line of text.split(/\r?\n/)){
    const continuation=!!quote || depth>0
    for(let i=0;i<line.length;i++){
      const ch=line[i]
      if(quote){
        if(quote[0]==='"' && ch==='\\') i++
        else if(line.startsWith(quote,i)){
          i+=quote.length-1
          quote=''
        }
      }else if(ch==='#'){
        line=line.slice(0,i)
        break
      }else if(ch==='"' || ch==="'"){
        quote=line.startsWith(ch.repeat(3),i)?ch.repeat(3):ch
        i+=quote.length-1
      }else if(ch==='[' || ch==='{') depth++
      else if(ch===']' || ch==='}') depth--
    }
    if(quote.length===1 || depth<0) throw new Error()
    if(!continuation && !quote && !depth) yield line.trim()
  }
  if(quote || depth) throw new Error()
}

function codex(text,add){
  const rows=[]
  let section,features,apps=true,defaultApps=true
  for(const line of statements(text)){
    if(line.startsWith('[')){
      features=/^\[\s*features\s*\]$/.test(line)
      section=undefined
      const header=/^\[\s*(mcp_servers|apps|plugins)\s*\.\s*(?:"([^"\\]+)"|'([^']+)'|([\w-]+))\s*\]$/.exec(line)
      if(!header) continue
      const id=header[2]||header[3]||header[4]
      if(id.length>140) continue
      section={type:header[1],id}
      if(rows.length<maxEntries) rows.push(section)
    }else if(features && /^apps\s*=/.test(line)) apps=/^apps\s*=\s*true$/.test(line)
    else if(section && /^enabled\s*=/.test(line)){
      section.enabled=/^enabled\s*=\s*true$/.test(line)
      if(section.type==='apps' && section.id==='_default') defaultApps=section.enabled
    }
  }
  for(const {type,id,enabled} of rows){
    if(enabled===false) continue
    if(type==='mcp_servers') add('mcp',id,'Codex')
    if(type==='apps' && apps && (enabled ?? defaultApps)) add('connector',id,'Codex')
    if(type==='plugins' && enabled) add('connector',pluginName(id),'Codex')
  }
}

function jsonRoutes(text,via,plugins,add){
  const data=JSON.parse(text)
  if(!object(data)) return
  const entries=plugins?data.enabledPlugins:data.mcpServers
  if(!object(entries)) return
  const policy=via==='Gemini'?data.mcp:undefined
  const allowed=Array.isArray(policy?.allowed)?new Set(policy.allowed):undefined
  const excluded=Array.isArray(policy?.excluded)?new Set(policy.excluded):undefined
  let scanned=0
  for(const name in entries){
    if(++scanned>maxEntries) break
    if(!Object.hasOwn(entries,name) || excluded?.has(name) || (allowed && !allowed.has(name))) continue
    const entry=entries[name]
    if(plugins){
      if(entry===true && name.length<=140) add('connector',pluginName(name),via)
    }else if(object(entry) && (entry.enabled===undefined || entry.enabled===true) &&
            (entry.disabled===undefined || entry.disabled===false)) add('mcp',name,via)
  }
}

export async function installedRoutes({home=homedir(),platform=process.platform}={}){
  if(typeof home!=='string' || !isAbsolute(home) || /^[\\/]{2}/.test(home) ||
     resolve(home)===parse(home).root || !['darwin','win32','linux'].includes(platform)) return []
  try{if(!(await lstat(home)).isDirectory()) return []}catch{return []}
  const routes=new Map()
  function add(kind,name,via){
    if(!readable(name)) return
    const key=kind+'|'+via+'|'+name.toLowerCase()
    if(!routes.has(key)) routes.set(key,{kind,name,via})
  }
  const desktop=platform==='darwin'?['Library','Application Support']:platform==='win32'?['AppData','Roaming']:['.config']
  const settings=[
    ['Codex',['.codex','config.toml']],
    ['Claude Code',['.claude.json']],
    ['Claude Code',['.claude','settings.json'],true],
    ['Claude Desktop',[...desktop,'Claude','claude_desktop_config.json']],
    ['Gemini',['.gemini','settings.json']]
  ]
  for(const [via,parts,plugins] of settings){
    try{
      const text=await config(home,parts)
      if(!text) continue
      if(via==='Codex') codex(text,add)
      else jsonRoutes(text,via,plugins,add)
    }catch{} // Never propagate config fragments or paths, even on malformed input.
  }
  for(const [root,via] of [['.agents','Codex'],['.codex','Codex'],['.claude','Claude Code'],['.gemini','Gemini']]){
    try{await skills(home,root,via,add)}catch{}
  }
  return [...routes.values()].sort((a,b)=>a.name.localeCompare(b.name,'en') ||
    a.kind.localeCompare(b.kind,'en') || a.via.localeCompare(b.via,'en')).slice(0,maxRows)
}
