// For browser tests of other things. It stands in for the code exchange, so goto,
// reload and a full page move all go on working. A test of the exchange itself
// does not use it.
export async function withKey(target,token){
  await target.route('**/v1/dashboard-key',route=>route.fulfill({json:{key:token}}))
  await target.addInitScript(()=>{
    const parts=location.hash.slice(1).split('&').filter(Boolean)
    if(parts.some(part=>part.startsWith('code='))) return
    history.replaceState(history.state,'',location.pathname+location.search+'#'+[...parts,'code=test'].join('&'))
  })
}
