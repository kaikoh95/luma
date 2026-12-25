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
export function workspacePath(page,id){
  const slug=paths.get(page)
  if(!slug) return '/workspace'
  const note=page==='organizer' && typeof id==='string' && validNote.test(id)
  const universe=page==='universes' && typeof id==='string' && validUniverse.test(id)
  return '/workspace/'+slug+(note||universe?'/'+id:'')
}
function parse(name){
  const page=names.get(name)
  if(page) return {page,path:workspacePath(page)}
  const universe=/^universes\/(.+)$/.exec(name)?.[1]
  if(universe && validUniverse.test(universe)) return {page:'universes',id:universe,path:workspacePath('universes',universe)}
  const id=/^(?:notes|organizer\/note)\/(.+)$/.exec(name)?.[1]
  if(id && validNote.test(id)) return {page:'organizer',id,path:workspacePath('organizer',id)}
}
export function workspaceRoute(path){
  if(path==='/workspace') return parse('')
  if(path.startsWith('/workspace/')) return parse(path.slice(11))
}
// Public install links select a device on the same page on both portal hosts.
export function installPlatformRoute(path){
  return /^\/install\/(?:macos|windows|linux-x64|linux-arm64|ios|android)$/.test(path)
}
// Convert old bookmarks in place so Back never revisits a redirect.
export function currentWorkspace(){
  const old=location.hash && parse(location.hash.slice(1))
  const route=old || workspaceRoute(location.pathname) || parse('')
  if(old || (!location.search && !location.hash && location.pathname!==route.path && location.pathname.startsWith('/workspace/')))
    history.replaceState(history.state,'',route.path)
  return route
}
