// Only public page names and opaque note IDs belong in paths. Pairing
// invitations stay in fragments and are consumed by workspace-pools.
const paths=new Map([
  ['overview',''],['chat','chat'],['chats','chats'],['desktops','remotes/desktops'],
  ['organizer','notes'],['goals','goals'],
  ['schedules','schedules'],['workflows','workflows'],['clips','clipboard'],['universes','universes'],['storage','storage'],['advanced','advanced'],
  ['usage','usage'],['settings','settings'],['account','account'],['machines','constellation'],['activity','history'],['install','install']
])
const names=new Map([
  ['home','overview'],['pool','machines'],['accounts','machines'],['remotes','desktops'],['browsers','desktops'],['remotes/browsers','desktops'],['remotes/beams','desktops'],
  ['settings/account','account'],['settings/constellation','machines'],['settings/pool','machines'],['settings/accounts','machines'],
  ['settings/machine-pool','machines'],['settings/machines','machines'],['settings/install','install'],
  ['settings/activity','activity'],['settings/history','activity']
])
for(const [page,slug] of paths){
  names.set(page,page)
  names.set(slug,page)
}
const validNote=/^(?:new|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i
const validUniverse=/^(?:system|intelligence|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/
// One goal, schedule or workflow by its opaque ID.
const items=['goals','schedules','workflows']
const validItem=/^[A-Za-z0-9_-]{1,64}$/
export function workspacePath(page,id){
  const slug=paths.get(page)
  if(!slug) return '/workspace'
  const note=page==='organizer' && typeof id==='string' && validNote.test(id)
  const universe=page==='universes' && typeof id==='string' && validUniverse.test(id)
  const key=id?.open??id
  const item=(items.includes(page) || page==='machines') && typeof key==='string' && validItem.test(key)
  return '/workspace/'+slug+(note||universe?'/'+id:item?'/'+key:'')
}
function parse(name){
  const page=names.get(name)
  if(page) return {page,path:workspacePath(page)}
  const universe=/^universes\/(.+)$/.exec(name)?.[1]
  if(universe && validUniverse.test(universe)) return {page:'universes',id:universe,path:workspacePath('universes',universe)}
  const id=/^(?:notes|organizer\/note)\/(.+)$/.exec(name)?.[1]
  if(id && validNote.test(id)) return {page:'organizer',id,path:workspacePath('organizer',id)}
  const [,kind,item]=/^(goals|schedules|workflows|constellation)\/(.+)$/.exec(name)||[]
  if(item && validItem.test(item)){
    const to=kind==='constellation'?'machines':kind
    return {page:to,id:item,path:workspacePath(to,item)}
  }
}
export function workspaceRoute(path){
  if(path==='/workspace') return parse('')
  if(path.startsWith('/workspace/')) return parse(path.slice(11))
}
// Public install links select a device on the same page on both portal hosts.
export function installPlatformRoute(path){
  return /^\/install\/(?:macos|windows|linux-x64|linux-arm64|ios|android)$/.test(path)
}
// A link to one thing outlives the way through sign-in, which returns to the page alone. Only the path is kept,
// which holds opaque IDs, in this tab and for ten minutes.
const LINK='luma.link'
export function keepLink(storage,now=Date.now()){
  try{
    if(workspaceRoute(location.pathname)?.id) storage.setItem(LINK,JSON.stringify([location.pathname,now]))
  }catch{}
}
export function resumeLink(storage,now=Date.now()){
  try{
    const [path,at]=JSON.parse(storage.getItem(LINK))
    if(now-at>600000) return storage.removeItem(LINK)
    if(!path.startsWith(location.pathname+'/') || !workspaceRoute(path)?.id) return
    storage.removeItem(LINK)
    history.replaceState(history.state,'',path)
  }catch{}
}
// Convert old bookmarks in place so Back never revisits a redirect.
export function currentWorkspace(){
  const old=location.hash && parse(location.hash.slice(1))
  const route=old || workspaceRoute(location.pathname) || parse('')
  if(old || (!location.search && !location.hash && location.pathname!==route.path && location.pathname.startsWith('/workspace/')))
    history.replaceState(history.state,'',route.path)
  return route
}
