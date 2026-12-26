// Only page destinations belong here. Commands, invitations and account IDs
// deliberately have no routable equivalent.
export const sharedScreens = ['home','pool','goals','activity','clipboard','schedules','usage']
export const ownerScreens = [...sharedScreens,'overview','workflows','chats','desktops','notes','universes','storage','advanced','settings','account','install','tailscale','pair','join']
export const overlays = ['tailscale','pair','join']
export const enginePages = ['chat','chats','notes','goals','schedules','workflows','universes','clipboard','storage','usage']
export const stoppedSentence = 'Luma on this computer needs you. Restart Luma to see why.'
export const pageOf = (screen,engine,pages) =>
  (engine && !engine.fault && pages[screen]) || (enginePages.includes(screen) ? 'stopped' : null)
export const installerPlatforms = ['macos','windows','linux-x64','linux-arm64']
const phoneGuides = ['ios','android']

export function screenPath(screen,linked=false){
  const base=linked?'/linked':''
  if(screen==='home') return base || '/'
  if(!linked && screen==='desktops') return '/remotes/desktops'
  if(!linked && screen==='install') return '/setup'
  if(!linked && screen==='tailscale') return '/setup/tailscale'
  return base+'/'+screen
}
export function installerPath(platform='',guide=false){
  if(!guide && phoneGuides.includes(platform)) return '/install/'+platform
  const suffix=installerPlatforms.includes(platform)?'/'+platform:''
  return '/install'+suffix+(guide?'/tailscale':'')
}
export function notePathId(path){
  return /^\/notes\/(new|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$/.exec(path)?.[1]
}
// One goal, schedule or workflow by its opaque ID. Never a title or a text.
export function itemPathId(path){
  const [,page,id]=/^\/(goals|schedules|workflows)\/([A-Za-z0-9_-]{1,64})$/.exec(path)||[]
  return page?{page,id}:undefined
}
export function machinePathId(path){
  return /^\/pool\/([A-Za-z0-9_-]{1,64})$/.exec(path)?.[1]
}
// What a page's address carries after its name for what go() was given: an ID, or the {open} of a row.
export function itemTail(page,id){
  const key=id?.open??id
  if(typeof key!=='string') return ''
  if(page==='universes') return '/'+key
  if(page==='pool') return machinePathId('/pool/'+key)?'/'+key:''
  return (page==='notes'?notePathId('/notes/'+key):itemPathId('/'+page+'/'+key))?'/'+key:''
}
export function universeNodePathId(path){
  return /^\/universes\/(system|intelligence|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(path)?.[1]
}
export function parsePage(path,privateBrowser=false){
  if(typeof path!=='string' || path.length>80) return null
  const installer=/^\/install(?:\/(macos|windows|linux-x64|linux-arm64))?(\/tailscale)?$/.exec(path)
  if(installer) return {page:'install',platform:installer[1]||'',guide:!!installer[2]}
  if(!privateBrowser){
    // Phones use the public source guide. Private package manifests are desktop-only.
    const phone=phoneGuides.find(key=>path==='/install/'+key)
    if(phone) return {page:'install',platform:phone,guide:false}
    if(universeNodePathId(path)) return {page:'index',screen:'universes',linked:false}
    if(notePathId(path)) return {page:'index',screen:'notes',linked:false}
    if(machinePathId(path)) return {page:'index',screen:'pool',linked:false}
    const item=itemPathId(path)
    if(item) return {page:'index',screen:item.page,linked:false}
    // The addresses of the pages that Desktops took the place of.
    if(['/browsers','/remotes','/remotes/browsers','/remotes/beams'].includes(path)) return {page:'index',screen:'desktops',linked:false}
    const child=new Map([['/settings/account','account'],['/settings/install','install'],['/settings/history','activity'],['/settings/activity','activity'],['/settings/accounts','pool'],['/accounts','pool'],
      ['/constellation','pool'],['/settings/constellation','pool'],['/settings/machine-pool','pool'],['/settings/pool','pool'],['/history','activity']]).get(path)
    if(child) return {page:'index',screen:child,linked:false}
  }
  const linked=!privateBrowser && (path==='/linked'||path.startsWith('/linked/'))
  const peer=linked||privateBrowser
  const screen=(peer?sharedScreens:ownerScreens).find(name=>screenPath(name,linked)===path)
  if(screen) return {page:peer?'peer':'index',screen,linked}
  return null
}
export function writeRoute(path,replace=false,state=null){
  if(location.pathname!==path || location.search || location.hash || history.state?.chat!==state?.chat)
    history[replace?'replaceState':'pushState'](state,'',path)
}
