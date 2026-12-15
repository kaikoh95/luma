// These are installation hints, never paths that can be executed. No shell,
// PATH lookup, registry commands, application launch or settings inspection.
import {lstat,opendir} from 'node:fs/promises'
import {userInfo} from 'node:os'
import {posix,win32} from 'node:path'

const apps=[
  ['codex','Codex',['Codex'],['OpenAI.Codex','Codex']],
  ['claude','Claude',['Claude'],['Claude','Anthropic.Claude']],
  ['gemini','Gemini',['Gemini','Google Gemini'],['Gemini','Google.Gemini']],
  ['chatgpt','ChatGPT',['ChatGPT'],['ChatGPT','OpenAI.ChatGPT']],
  ['ollama','Ollama',['Ollama'],['Ollama','Ollama App']],
  ['lmstudio','LM Studio',['LM Studio'],['LM Studio','lm-studio']]
]

export function installations({platform=process.platform,home=userInfo().homedir,inspect=lstat,directory=opendir}={}){
  const windows=platform==='win32',mac=platform==='darwin'
  const {join,parse}=windows?win32:posix
  const local=join(home,'AppData','Local'),programs=join(local,'Programs')
  const windowsApps=join(local,'Microsoft','WindowsApps')
  const systemPrograms=join(parse(home).root,'Program Files')
  const validHome=windows?/^[A-Za-z]:[\\/]/.test(home):home.startsWith('/')
  const present=async file=>{
    if(!validHome) return false
    try{
      const stat=await inspect(file)
      return stat.isFile() || stat.isSymbolicLink()
    }catch{return false}
  }
  async function any(files){
    for(const file of files) if(await present(file)) return true
    return false
  }
  async function detected(labels,filenames){
    if(mac){
      for(const root of ['/Applications',join(home,'Applications')]) for(const label of labels){
        const app=join(root,label+'.app')
        try{
          if(validHome && (await inspect(app)).isDirectory() && await present(join(app,'Contents','Info.plist'))) return true
        }catch{}
      }
      return false
    }
    if(windows){
      // Store aliases and desktop packages leave different markers. Check
      // known labels only, including the Windows Store launcher aliases.
      const paths=[]
      for(const filename of filenames){
        for(const root of [programs,local,systemPrograms]){
          for(const folder of labels) paths.push(join(root,folder,filename+'.exe'))
        }
        paths.push(join(windowsApps,filename+'.exe'))
      }
      return any(paths)
    }
    if(platform!=='linux') return false
    const dirs=[join(home,'.local','share','applications'),'/usr/local/share/applications',
      '/usr/share/applications','/var/lib/snapd/desktop/applications']
    const names=filenames.map(n=>n.toLowerCase().replaceAll(' ','-'))
    return any(dirs.flatMap(folder=>names.map(n=>join(folder,n+'.desktop'))))
  }
  async function discoverApps(){
    return Promise.all(apps.map(async([id,name,labels,filenames])=>{
      const found=await detected(labels,filenames)
      const service=id==='ollama'||id==='lmstudio'
      const detail=found?(service?'App detected. Start the local server to list models.':
        'Desktop app detected. Its chat and account are separate from Luma.'):'No standard installation found.'
      return {id,name,detected:found,detail}
    }))
  }
  async function cliHints(){
    if(!validHome) return new Set()
    const folders=windows?[windowsApps,join(local,'Microsoft','WinGet','Links'),join(local,'Volta','bin'),
      join(home,'scoop','shims'),join(home,'.bun','bin'),join(systemPrograms,'nodejs')]:
      [join(home,'.npm-global','bin'),join(home,'.npm-packages','bin'),join(home,'.volta','bin'),
        join(home,'.bun','bin'),join(home,'.asdf','shims'),join(home,'.local','share','mise','shims'),
        join(home,'.local','share','pnpm'),join(home,'Library','pnpm'),'/snap/bin']
    // A GUI launch usually inherits no interactive version-manager PATH.
    // Inspect bounded version directories only. Their shims are detect-only.
    const nvm=windows?join(home,'AppData','Roaming','nvm'):join(home,'.nvm','versions','node')
    try{
      if((await inspect(nvm)).isDirectory()){
        let count=0
        for await(const entry of await directory(nvm)){
          if(entry.isDirectory() && /^v?\d+\.\d+\.\d+$/.test(entry.name))
            folders.push(windows?join(nvm,entry.name):join(nvm,entry.name,'bin'))
          if(++count>=32) break
        }
      }
    }catch{}
    const result=new Set()
    await Promise.all(['claude','codex','gemini'].map(async id=>{
      const names=windows?[id+'.cmd',id+'.exe']:[id]
      const paths=folders.flatMap(folder=>names.map(n=>join(folder,n)))
      if(mac && id==='codex') for(const root of ['/Applications',join(home,'Applications')])
        paths.push(join(root,'Codex.app','Contents','Resources','codex'))
      if(await any(paths)) result.add(id)
    }))
    return result
  }
  return {discoverApps,cliHints}
}

export const discoverApps=()=>installations().discoverApps()
