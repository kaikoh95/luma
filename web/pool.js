const fields={cpu:'CPU',memory:'Memory',disk:'Storage'}
const labels={ready:'Available',limited:'Near capacity',stale:'Reading expired',unknown:'No reading',offline:'Offline'}
const names={macos:'macOS',linux:'Linux',windows:'Windows',ios:'iOS',android:'Android'}
const bytes=n=>n>=2**40?(n/2**40).toFixed(1)+' TiB':n>=2**30?(n/2**30).toFixed(1)+' GiB':Math.round(n/2**20)+' MiB'
function trend(series=[]){
  if(series.filter(Number.isFinite).length<2) return ''
  const points=series.map((x,i)=>[i*6+2,29-0.27*(Number.isFinite(x)?x:0)])
  return `<svg aria-hidden="true" class="cpu-trend" viewBox="0 0 94 32"><polyline points="${points.map(a=>a.join(',')).join(' ')}"/></svg>`
}
export function poolPanel({state,owner,linked,button,icon,esc,modal,api,refresh,toast,$,resolved,inventoryScope}){
  const device=id=>state().devices.find(d=>d.id===id)
  // Only the local dashboard supplies a scope. A linked or paired view
  // never inherits this owner's access to the coordinator.
  function inventoryKey(){
    const scope=owner && !linked && inventoryScope?.()
    if(!scope) return
    const {self,account,pool}=state(),d=device('mac')
    if(self==='mac' && account?.id==='owner' && account.role==='owner' && pool?.coordinatorId==='mac' &&
      d?.online===true && !d.shared && d.accountId==='owner' && ['macos','linux'].includes(d.platform) &&
      pool.machines?.some(row=>row.id===d.id && row.coordinator && row.status!=='offline'))
      return JSON.stringify([scope,d.platform,d.name])
  }
  let inventory
  function dismissInventory(){
    const current=inventory
    if(!current) return
    inventory=null
    current.events.abort()
    current.read?.abort()
    current.view?.dispose()
  }
  function syncInventory(){
    if(inventory && !inventory.active()) dismissInventory()
  }
  async function inspect(trigger){
    const key=inventoryKey()
    if(!key || inventory || document.hidden || $('#dialog').open) return
    const entry=inventory={events:new AbortController()}
    const active=entry.active=()=>inventory===entry && !document.hidden && !$('#dialog').open && inventoryKey()===key
    const options={signal:entry.events.signal}
    window.addEventListener('pagehide',dismissInventory,options)
    window.addEventListener('offline',dismissInventory,options)
    document.addEventListener('visibilitychange',syncInventory,options)
    const close=()=>{
      if(inventory!==entry) return
      const restore=active()
      dismissInventory()
      // Capacity polling can replace the original button behind the dialog.
      if(restore) (trigger?.isConnected?trigger:$('[data-do="pool-inventory"]'))?.focus({preventScroll:true})
    }
    const load=async({countOnly})=>{
      if(!active()) throw Error('Reopen Machine pool.')
      entry.read?.abort()
      const read=entry.read=new AbortController()
      const timeout=setTimeout(()=>read.abort(),15000)
      try{
        return await api('inventory',{target:'mac',countOnly},read.signal)
      }catch(error){
        if(active() && !read.signal.aborted && (error.status===401 || error.status===403 || !error.status)){
          dismissInventory()
          toast('Unable to verify coordinator access. Reopen Machine pool to try again.')
          void refresh(true)
        }
        throw error
      }finally{clearTimeout(timeout)}
    }
    try{
      const {sessionView}=await import('./session-view.js')
      if(active()) entry.view=sessionView({host:document.body,load,active,machine:device('mac').name,close})
      else close()
    }catch{
      if(active()) toast('Unable to open tmux sessions. Refresh the dashboard and try again.')
      close()
    }
  }
  const label=id=>{
    const d=device(id)
    return d?esc((d.shared?d.accountName+' · ':'')+d.name):'Unavailable'
  }
  const pending=id=>state().pool?.offers.find(o=>o.id===id)
  function choice(id){
    if(!id) return ''
    const o=pending(id)
    if(!o) return '<p class="meta">This choice ended. Check Requests before sending again.</p>'
    const key=destination=>o.id+'/'+destination
    return `<article class="pool-choice">
      <strong>${icon('LineChart')} Choose a machine</strong>
      <p>${esc(o.summary)}</p>
      <p class="meta">${o.alternative?'The suggested machine has room beyond the reserve.':'No alternative is currently available.'} ${o.autoRun?'Approve once to run there, or send for review.':'Approval is still required on the receiving machine.'}</p>
      <div class="row">${o.autoRun?button('pool-run','Approve &amp; run on '+label(o.alternative),'primary',key(o.alternative)):''}${o.alternative?button('pool-send','Send to '+label(o.alternative),o.autoRun?'':'primary',key(o.alternative)):''}
      ${button('pool-send','Keep '+label(o.original),'',key(o.original))}${button('pool-send','Discard','',''+key(''))}</div>
    </article>`
  }
  function warning(id){
    const machine=state().pool?.machines.find(m=>m.id===id)
    if(machine?.status!=='limited') return ''
    const which=machine.pressure?.map(k=>fields[k]).join(' · ')
    return `<div class="alert pool-warning">${icon('LineChart')}<span class="cut">${label(id)} · ${which||'Machine'} near capacity</span><span class="flex"></span><button data-do="pool">View pool ${icon('ChevronRight')}</button></div>`
  }
  function meter(key,row){
    const {metrics:m,usage}=row
    const n=usage[key],reserve=state().pool.reserve[key]
    const available=m[key+'AvailableBytes'],total=m[key+'TotalBytes']
    const detail=key==='cpu'?(m.cores?m.cores+' logical cores':'System load'):
      available!=null?bytes(available)+' free of '+bytes(total):total?bytes(total)+' total':''
    const limited=row.pressure.includes(key)
    return `<div class="resource${limited?' stressed':''}">
      <div><span>${fields[key]}</span><b>${n==null?'—':Math.round(n)+'%'}</b></div>
      <svg role="img" aria-label="${fields[key]} ${n==null?'unavailable':Math.round(n)+'% used'}. ${reserve}% reserved" viewBox="0 0 100 5" preserveAspectRatio="none">
        <rect width="100" height="5" rx="1.5" class="track"/>
        ${n==null?'':`<rect width="${n}" height="5" rx="1.5" class="fill"/>`}
        <rect x="${100-reserve}" width="${reserve}" height="5" class="reserve"/>
        <path d="M${100-reserve} 0 v5" stroke="currentColor" stroke-width=".85"/>
      </svg>
      <small>${detail||'Unavailable'}</small></div>`
  }
  function card(row){
    const d=device(row.id)
    if(!d) return ''
    const own=!d.shared
    const tag=[names[d.platform]||'Computer',row.coordinator?'Coordinator':d.id===state().self?'This machine':'',own?'':d.accountName+' shared'].filter(Boolean).join(' · ')
    return `<article class="machine-card ${row.status}">
      <div class="machine-head"><span class="machine-icon">${icon(['android','ios'].includes(d.platform)?'Smartphone':'Laptop')}</span>
        <div class="flex cut"><h3 class="cut">${esc(d.name)}</h3><p class="meta cut">${esc(tag)}</p></div>
        ${trend(row.series)}<span class="pool-status">${labels[row.status]}</span></div>
      ${row.metrics?`<div class="resources">${Object.keys(fields).map(k=>meter(k,row)).join('')}</div>`:''}
      ${!own?'<p class="meta">Only shared actions are available. Resource details stay with the owner.</p>':
        !row.metrics?'<p class="meta">Open the latest Luma app on this machine to refresh its readings.</p>':''}
      <footer><span class="meta">${d.capabilities.length} actions${row.sampledAt && row.metrics?' · Updated '+esc(new Date(row.sampledAt).toLocaleTimeString()):''}</span>
      <div class="row">${d.id==='mac' && inventoryKey()?'<button class="btn" aria-haspopup="dialog" data-do="pool-inventory">'+icon('Monitor')+'tmux sessions</button>':''}
      ${own && owner?button('people-grant','Share','','/'+d.id):linked && d.id===state().self?button('mac-share','Share'):''}
      ${d.capabilities.length && d.online?button(owner?'select':'device','Use machine '+icon('ArrowUpRight'),'',d.id):''}</div></footer>
    </article>`
  }
  function render(){
    const p=state().pool
    if(!p) return '<p>Update the coordinator to view capacity.</p>'
    const online=p.machines.filter(m=>m.status!=='offline').length
    const limited=p.machines.filter(m=>m.status==='limited').length
    return `<div class="pool-board">
      <div class="list-title"><h2>Machine pool</h2>${owner?button('pool-config',icon('SlidersHorizontal')+(p.configured?'Settings':'Set up pool')):''}</div>
      <section class="pool-overview">
        <div class="row"><b>${online} of ${p.machines.length} online</b>${limited?`<span class="pool-status">${limited} near capacity</span>`:''}</div>
        <p>${owner&&!p.configured?'This computer coordinates the pool. Give it a name, then pair a machine or invite another account.':'When a request approaches a limit, Luma suggests another authorized machine. You choose where to send it.'}</p>
        <div class="pool-reserve">Reserved · ${Object.keys(fields).map(k=>fields[k]+' '+p.reserve[k]+'%').join(' · ')}</div>
        ${owner?`<div class="row">${button('pair',icon('Plus')+'Pair machine','primary')}${button('people-add','Add account')+button('cloud-info',state().cloud?.enabled?'Manage sync':'Luma sync')}${button(state().linkedMac?'link-open':'link-mac',state().linkedMac?'Open linked pool':'Join another pool')}</div>`:''}
      </section>
      ${p.offers.map(o=>choice(o.id)).join('')}
      ${p.machines.map(card).join('')||'<p>No shared machines yet. Ask an owner to allow specific actions.</p>'}
      <p class="meta pool-legend">Bars show usage. The last shaded segment is reserved. Only fresh readings count. Saved destinations and named requests stay on their assigned machines. Other accounts start with no access.</p>
    </div>`
  }
  function settings(){
    const p=state().pool
    modal('Set up your pool',`<label for="pool-name">Coordinator name</label>
      <input id="pool-name" maxlength="48" value="${esc(device(p.coordinatorId).name)}" autocomplete="off">
      <p>Keep room for other work. When free capacity drops to a reserve, Luma checks for another machine with permission and at least five more percentage points to spare.</p>
      <div class="pool-inputs">${Object.entries(fields).map(([k,name])=>`<div><label for="pool-${k}">${name} %</label><input type="number" id="pool-${k}" min="5" max="50" step="1" value="${p.reserve[k]}"></div>`).join('')}</div>
      <p class="meta">Choose 5–50% for each resource. These thresholds apply to the whole pool. Access still requires an explicit grant.</p>
      <label class="toggle"><input type="checkbox" id="pool-auto" ${p.autoRun?'checked':''}>Accept approved notes and timers</label>
      <p class="meta">Your other paired devices can approve a suggested note or timer for this computer. This also applies in your linked pool. Leave off to review each request here. Other accounts always need local approval.</p>
      <div class="row">${button('pool-save','Save settings','primary')}${button('close','Cancel')}</div>`)
  }
  const sending=new Set()
  async function command(action,id){
    if(action==='pool-inventory') return inspect()
    if(action==='pool-config' && owner) return settings()
    if(action==='pool-save' && owner){
      const reserve=Object.fromEntries(Object.keys(fields).map(k=>[k,Number($('#pool-'+k).value)]))
      await api('pool',{name:$('#pool-name').value,reserve,autoRun:$('#pool-auto').checked})
      $('#dialog').close()
      await refresh(true)
      toast('Pool settings saved')
    }
    if(action==='pool-send'||action==='pool-run'){
      const [offerId,target]=id.split('/')
      if(sending.has(offerId)) return
      sending.add(offerId)
      try{
        const result=await api('placement',{id:offerId,target:target||null,approve:action==='pool-run'})
        resolved(offerId,result)
        toast(result.reply||'Request discarded')
      }finally{sending.delete(offerId);await refresh(true)}
    }
  }
  return {render,command,choice,warning,syncInventory,dismissInventory,inspect,canInspect:()=>!!inventoryKey()}
}
