// Expose model IDs and supported effort labels only, never a command line,
// account configuration or the raw contents of a vendor's discovery cache.
import {open,constants} from 'node:fs/promises'
import {join} from 'node:path'
import {ProviderError} from './providers.js'

const modelID=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)
const levels=['minimal','low','medium','high','xhigh','max','ultra','persistent']
async function catalog(home){
  if(!home) return []
  let file
  try{
    file=await open(join(home,'.codex','models_cache.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const stat=await file.stat()
    if(!stat.isFile() || stat.size>4*1024*1024 || stat.uid!==process.getuid()) return []
    const {models}=JSON.parse(await file.readFile('utf8'))
    return Array.isArray(models)?models.filter(m=>m?.visibility==='list' && modelID(m.slug)).slice(0,80):[]
  }catch{return []}finally{await file?.close()}
}

// A CLI may expose modes intended for an interactive TTY, an SDK permission
// callback or a different command. Only advertise modes this headless runner
// can apply within its existing workspace. Never splice help text into argv.
const scopes=['default','chat','notes','goals','schedules']
function permissions(id,help){
  const modes=[]
  function add(code,label){modes.push({id:code,label})}
  function choices(flag){
    const line=help.split('\n').findIndex(l=>l.trimStart().startsWith(flag+' '))
    if(line<0) return []
    const block=help.split('\n').slice(line,line+10).join('\n').split(/\n\s*-/)[0]
    const values=block.match(/(?:possible values|choices):\s*([^\])]+)/i)?.[1]||''
    return values.split(',').map(s=>s.trim().replace(/^["']|["']$/g,''))
  }
  if(id==='codex'){
    const items=choices('--sandbox').length?choices('--sandbox'):choices('-s, --sandbox')
    if(/^\s*--approve-for-me(?:\s|$)/m.test(help) && items.includes('workspace-write')) add('automatic','Automatic review')
    if(items.includes('read-only')) add('read-only','Read only')
    if(items.includes('workspace-write')) add('workspace-write','Workspace write')
  }else if(id==='claude'){
    const items=choices('--permission-mode')
    if(items.includes('dontAsk')) add('dontAsk','Don’t ask · deny prompts')
    if(items.includes('auto')) add('auto','Automatic review')
    if(items.includes('plan')) add('plan','Plan only')
    if(items.includes('acceptEdits')) add('acceptEdits','Accept edits')
  }else if(id==='gemini'){
    const items=choices('--approval-mode')
    if(items.includes('auto_edit')) add('auto_edit','Automatic edits')
    if(items.includes('plan')) add('plan','Plan only')
    if(items.includes('default')) add('default','Provider default')
  }
  return modes.length?{permissionModes:modes,defaultPermission:modes[0].id}:{}
}

export function activeOptions(saved,feature='chat',permission){
  const selected=permission || saved?.permissions?.[feature] || saved?.permissions?.default
  if(!selected && !saved?.permissions) return saved
  return {model:saved?.model||'',effort:saved?.effort||'',...(selected?{permissions:{default:selected}}:{})}
}

// Resolve overrides against this provider only. Preserve an explicit empty
// model or effort (use the CLI default) and never write to global preferences.
export function chatOptions(support,choice){
  if(['model','effort','permission'].every(k=>choice[k]===undefined) && !support) return
  if(['model','effort','permission'].some(k=>choice[k]!==undefined && typeof choice[k]!=='string'))
    throw new ProviderError('Choose a supported chat option.',400)
  const permission=choice.permission || support?.permissions?.chat || support?.permissions?.default
  return validateOptions(support,{model:choice.model??support?.model??'',effort:choice.effort??support?.effort??'',
    ...(permission?{permissions:{default:permission}}:{})})
}

export function nativePermissions(id,support,choice){
  const value=choice?.permissions?.default || support?.defaultPermission
  if(value && !support?.permissionModes?.some(mode=>mode.id===value))
    throw new ProviderError('This permission is unavailable. Scan the provider again.',400)
  if(id==='codex') return value==='automatic'?['--approve-for-me']:['--sandbox',value||'read-only']
  if(id==='claude') return value?['--permission-mode',value]:[]
  if(id==='gemini') return ['--approval-mode',value||'default']
  return []
}

export async function cliOptions(id,help,home,native=true){
  const policy=native?permissions(id,help):{}
  if(!/(?:^|\s)--model(?:\s|=)/m.test(help)) return policy.permissionModes?
    {models:[],efforts:[],byModel:{},customModel:false,...policy}:undefined
  let models=[],efforts=[],byModel={}
  if(id==='codex'){
    const entries=await catalog(home)
    models=entries.map(m=>m.slug)
    if(help.includes('--config')){
      for(const m of entries) if(Array.isArray(m.supported_reasoning_levels) && m.slug!=='__proto__')
        byModel[m.slug]=levels.filter(v=>m.supported_reasoning_levels.some(l=>l?.effort===v))
      efforts=levels.filter(v=>['low','medium','high'].includes(v) || Object.values(byModel).some(a=>a.includes(v)))
    }
  }else if(id==='claude'){
    const effort=help.match(/--effort\s+[^\n]*(?:\n[ \t]+\([^)]*\))?/i)?.[0]||''
    if(effort) efforts=levels.filter(v=>new RegExp('\\b'+v+'\\b').test(effort))
    const line=help.match(/--model\s+[^\n]*(?:\n[ \t]+[^-\s][^\n]*){0,4}/)?.[0]||''
    models=[...new Set([...line.matchAll(/'([a-z][a-z0-9-]{1,40})'/g)].map(m=>m[1]))]
  }
  return {models,efforts,byModel,customModel:true,...policy}
}
export function validateOptions(support,choice){
  if(choice===undefined) return
  if(!support || !choice || typeof choice!=='object' || Array.isArray(choice) ||
    !Object.hasOwn(choice,'model') || !Object.hasOwn(choice,'effort') ||
    Object.keys(choice).some(k=>!['model','effort','permissions'].includes(k)) || choice.model!=='' && !modelID(choice.model) ||
    choice.model && !support.customModel && !support.models.includes(choice.model) ||
    choice.effort!=='' && !(Object.hasOwn(support.byModel||{},choice.model)?
      support.byModel[choice.model]:support.efforts).includes(choice.effort))
    throw new ProviderError('Choose a supported model and effort for this CLI.',400)
  const configured={}
  if(Object.hasOwn(choice,'permissions')){
    const input=choice.permissions
    if(!support.permissionModes?.length || !input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(key=>!scopes.includes(key))) throw new ProviderError('Choose permissions for a supported feature.',400)
    for(const feature of scopes){
      if(!Object.hasOwn(input,feature) || input[feature]==='') continue
      if(!support.permissionModes.some(mode=>mode.id===input[feature]))
        throw new ProviderError('Choose a supported permission for this CLI.',400)
      configured[feature]=input[feature]
    }
  }
  return {model:choice.model,effort:choice.effort,...(Object.keys(configured).length?{permissions:configured}:{})}
}
export function cliFlags(id,support,choice){
  if(!choice) return []
  const {model,effort}=validateOptions(support,choice)
  return [...(model?['--model',model]:[]),...(effort?id==='codex'?
    ['-c','model_reasoning_effort='+JSON.stringify(effort)]:['--effort',effort]:[])]
}
