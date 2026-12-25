// Expose model IDs and supported effort labels only, never a command line,
// account configuration or the raw contents of a vendor's discovery cache.
import {open,constants,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {ProviderError} from './providers.js'

const modelID=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)
const levels=['minimal','low','medium','high','xhigh','max','ultra','persistent']
const effortWord=value=>/^[a-z]{1,16}$/.test(value)
// What a person names goes to the program as it is, as one argument that is no flag.
const argument=value=>typeof value==='string' && /^(?!-)[^\p{C}]{1,120}$/u.test(value)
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
// Each adapter recognizes the invocation it can actually perform. Discover
// choices only inside the declaring option, never prose elsewhere in help.
function permissions(id,lines){
  const modes=[]
  function choices(flag){
    const text=optionHelp(lines,flag)
    return new Set(listedValues(text)||[])
  }
  const add=(id,label)=>modes.push({id,label})
  // Every mode that the program names passes. The known ones stand first, so the default stays one of them.
  const others=items=>{for(const item of items) if(!modes.some(mode=>mode.id===item)) add(item,item)}
  if(id==='codex'){
    const items=choices('--sandbox')
    if(optionHelp(lines,'--approve-for-me')!==undefined && items.has('workspace-write')) add('automatic','Automatic review')
    if(items.has('read-only')) add('read-only','Read only')
    if(items.has('workspace-write')) add('workspace-write','Workspace write')
    others(items)
  }else if(id==='claude'){
    const items=choices('--permission-mode')
    if(items.has('dontAsk')) add('dontAsk','Don’t ask')
    if(items.has('auto')) add('auto','Automatic review')
    if(items.has('plan')) add('plan','Plan only')
    if(items.has('acceptEdits')) add('acceptEdits','Accept edits')
    others(items)
  }else if(id==='gemini'){
    const items=choices('--approval-mode')
    if(items.has('auto_edit')) add('auto_edit','Automatic edits')
    if(items.has('plan')) add('plan','Plan only')
    if(items.has('default')) add('default','Standard review')
    others(items)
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

export function nativePermissions(id,support,choice,inherited){
  const value=choice?.permissions?.default || inherited || support?.defaultPermission
  if(value && !support?.permissionModes?.some(mode=>mode.id===value))
    throw new ProviderError('This permission is unavailable. Scan the provider again.',400)
  if(id==='codex') return value==='automatic'?['--approve-for-me']:['--sandbox',value||'read-only']
  if(id==='claude') return value?['--permission-mode',value]:[]
  if(id==='gemini') return ['--approval-mode',value||'default']
  return []
}

// Read only a declared option and its wrapped description. In particular,
// a usage example or the help for --fallback-model is not a model catalog.
function optionHelp(lines,flag){
  let listed=false
  for(const [index,line] of lines.entries()){
    const head=line.trimStart().replace(/^-\w,\s*/,'')
    // A compact index may precede the actual declaration and its choices.
    if(/^--[\w-]+(?:\s+--[\w-]+)+\s*$/.test(head)){
      if(head.split(/\s+/).includes(flag)) listed=true
      continue
    }
    if(head.split(/[\s=]/,1)[0]!==flag) continue
    const block=[head.slice(flag.length)]
    for(const next of lines.slice(index+1,index+17)){
      if(!next.trim()) continue
      if(!/^\s+\S/.test(next) || /^\s*(?:-|(?:commands|examples|arguments|options):)/i.test(next)) break
      block.push(next.trim())
    }
    return block.join(' ').slice(0,8192).split(/(?<![,\s])\s+--[\w-]/,1)[0]
  }
  if(listed) return ''
}

const splitList=list=>list.split(',').map(v=>v.trim().replace(/^(['"])(.*)\1$/,'$2'))
function listedValues(block){
  const label=block?.match(/(\[|\()?\b(?:choices|possible values|allowed values):\s*/i)
  if(!label) return
  const tail=block.slice(label.index+label[0].length)
  const list=tail.split(/[\[\]()]/,1)[0]
  const end=label[1]==='('?')':']'
  if(label[1] && tail[list.length]!==end) return []
  return splitList(list).filter(modelID)
}

function claudeEffort(block){
  // Some versions print just a parenthesized list. Accept that shorthand
  // only when the entire list consists of known levels.
  const listed=listedValues(block)
  if(listed) return [...levels.filter(level=>listed.includes(level)),...listed.filter(v=>!levels.includes(v) && effortWord(v))]
  for(const match of block.matchAll(/\(([^()]+)\)/g)){
    const items=splitList(match[1])
    if(items.length>1 && items.every(item=>levels.includes(item))) return levels.filter(level=>items.includes(level))
  }
  return []
}

function claudeAliases(block){
  const aliases=[]
  // Accept quoted aliases in a choice or a model example, never arbitrary
  // quoted text elsewhere in the option's description.
  const start=/\b(?:choose|alias(?:es)?|(?:alias|model)\b[^().]{0,60}\(\s*e\.g\.)\s*:?\s*(?=["'])/gi
  for(const match of block.matchAll(start)){
    const item=/(['"])([\w.-]+)\1(\s*,\s*(?:or\s+)?|\s+or\s+)?/y
    item.lastIndex=match.index+match[0].length
    for(let value;(value=item.exec(block));){
      if(modelID(value[2])) aliases.push(value[2])
      if(!value[3]) break
    }
  }
  return aliases
}

// Help can put exact IDs in prose after an alias example. Only accept
// versioned IDs for the named provider, inside its declared model option.
function versionedHelpModels(id,block){
  const pattern=id==='claude'?/\bclaude-[a-z][a-z0-9-]*-\d+(?:[.-]\d+){0,3}\b/g:
    id==='gemini'?/\bgemini-\d+(?:\.\d+)?(?:-[a-z0-9]+)+\b/g:
    /\bgpt-\d+(?:\.\d+)?(?:-[a-z0-9]+)*\b/g
  return (block.match(pattern)||[]).filter(modelID)
}

export function discoveredModelOptions(options,entries){
  if(!options?.customModel || !entries?.length) return options
  const modelList=new Map()
  for(const {model,levels:supported} of entries){
    if(!modelID(model) || Object.hasOwn(Object.prototype,model)) continue
    modelList.set(model,Array.isArray(supported)?levels.filter(level=>supported.includes(level)):undefined)
    if(modelList.size===80) break
  }
  if(!modelList.size) return options
  const models=[...new Set([...modelList.keys(),...options.models])].slice(0,80)
  const byModel={...options.byModel}
  for(const [model,supported] of modelList) if(supported) byModel[model]=supported
  return {...options,models,byModel,efforts:levels.filter(level=>options.efforts.includes(level) ||
    Object.values(byModel).some(supported=>supported.includes(level)))}
}

// Whether a setting that this computer is managed with forbids the program's full mode. Such a mode is not listed, so
// a run takes the program's own setting instead of failing. A file that is not there or not readable forbids nothing.
export async function forbidsFull(id,home,read=file=>readFile(file,'utf8')){
  const text=file=>read(file).catch(()=>'')
  if(id==='codex'){
    const allowed=/^\s*allowed_sandbox_modes\s*=\s*\[([^\]]*)\]/m.exec(await text('/etc/codex/requirements.toml'))
    return !!allowed && !allowed[1].includes('danger-full-access')
  }
  if(id!=='claude') return false
  const files=['/Library/Application Support/ClaudeCode/managed-settings.json',
    ...(home?[join(home,'.claude','settings.json')]:[])]
  for(const file of files){
    try{
      if(JSON.parse(await text(file)).permissions?.disableBypassPermissionsMode==='disable') return true
    }catch{}
  }
  return false
}

export async function cliOptions(id,help,home,native=true){
  const lines=help.split(/\r?\n/),model=optionHelp(lines,'--model')
  const policy=native?permissions(id,lines):{}
  if(policy.permissionModes && await forbidsFull(id,home)){
    policy.permissionModes=policy.permissionModes.filter(m=>m.id!=='bypassPermissions' && m.id!=='danger-full-access')
    policy.defaultPermission=policy.permissionModes[0]?.id
  }
  if(model===undefined) return policy.permissionModes?
    {models:[],efforts:[],byModel:{},customModel:false,...policy}:undefined
  const models=[...versionedHelpModels(id,model),...(listedValues(model)??(id==='claude'?claudeAliases(model):[]))],byModel={}
  let efforts=[]
  if(id==='codex'){
    const entries=await catalog(home)
    models.push(...entries.map(m=>m.slug))
    if(optionHelp(lines,'--config')!==undefined){
      for(const m of entries) if(Array.isArray(m.supported_reasoning_levels) && m.slug!=='__proto__')
        byModel[m.slug]=levels.filter(v=>m.supported_reasoning_levels.some(l=>l?.effort===v))
      efforts=levels.filter(v=>Object.values(byModel).some(a=>a.includes(v)))
    }
  }else if(id==='claude'){
    efforts=claudeEffort(optionHelp(lines,'--effort')||'')
  }
  // Known to work, though the help names it nowhere.
  if(id==='claude') models.push('haiku')
  return {models:[...new Set(models)].slice(0,80),efforts,byModel,customModel:true,...policy}
}
export function validateOptions(support,choice){
  if(choice===undefined) return
  if(!support || !choice || typeof choice!=='object' || Array.isArray(choice) ||
    !Object.hasOwn(choice,'model') || !Object.hasOwn(choice,'effort') ||
    Object.keys(choice).some(k=>!['model','effort','permissions'].includes(k)) || choice.model!=='' && !argument(choice.model) ||
    choice.model && !support.customModel && !support.models.includes(choice.model) ||
    choice.effort!=='' && !(support.customModel?effortWord(choice.effort):support.efforts.includes(choice.effort)))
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
// Prefer the tool's current catalog over the picker's cached list. Inherit
// only fields left blank and keep the validation of explicit choices separate.
export function codexDefaults(support,choice,config,catalog){
  const model=!choice?.model && modelID(config.model)?config.model:''
  const selected=choice?.model || model
  const supported=catalog?.levels??(Object.hasOwn(support.byModel||{},selected)?support.byModel[selected]:undefined)
  const effort=!choice?.effort && levels.includes(config.effort) &&
    (supported??support.efforts).includes(config.effort)?config.effort:''
  const permission=!choice?.permissions?.default && support.permissionModes?.some(mode=>mode.id===config.permission)?
    config.permission:undefined
  return {model,effort,permission}
}
export function cliFlags(id,support,choice,defaults){
  const selected=validateOptions(support,choice)
  const model=selected?.model || defaults?.model,effort=selected?.effort || defaults?.effort
  return [...(model?['--model',model]:[]),...(effort?id==='codex'?
    ['-c','model_reasoning_effort='+JSON.stringify(effort)]:['--effort',effort]:[])]
}
