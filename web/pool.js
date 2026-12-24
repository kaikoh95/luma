import {phoneSummary} from '/sidebar.js'

const fields={cpu:'CPU',memory:'Memory',disk:'Storage'}
const labels={ready:'Available',limited:'Busy',stale:'Reading expired',unknown:'Load unknown',offline:'Offline'}
const diskOnly=row=>row.pressure?.length===1 && row.pressure[0]==='disk'
function workload(row){
  const cpu=row.pressure?.includes('cpu'),memory=row.pressure?.includes('memory')
  if(row.status==='limited'){
    if(cpu && memory) return 'CPU & memory busy'
    if(cpu) return 'High CPU'
    if(memory) return 'High memory use'
    // Older coordinators could mark an otherwise idle machine as limited.
    if(diskOnly(row)) return [row.usage?.cpu,row.usage?.memory].some(Number.isFinite)?labels.ready:labels.unknown
  }
  return labels[row.status]||labels.unknown
}
const names={ios:'iOS',android:'Android',macos:'macOS',linux:'Linux',windows:'Windows'}
const bytes=n=>n>=2**40?(n/2**40).toFixed(1)+' TiB':n>=2**30?(n/2**30).toFixed(1)+' GiB':Math.round(n/2**20)+' MiB'
function trend(series=[]){
  if(series.filter(Number.isFinite).length<2) return ''
  const points=series.map((x,i)=>[i*6+2,29-0.27*(Number.isFinite(x)?x:0)])
  return `<svg aria-hidden="true" class="cpu-trend" viewBox="0 0 94 32"><polyline points="${points.map(a=>a.join(',')).join(' ')}"/></svg>`
}
export function poolPanel({state,owner,linked,button,icon,esc,modal,api,refresh,toast,$,resolved,loadSessionView,inventoryScope,inventoryTarget=()=>'mac'}){
  const device=id=>state().devices.find(d=>d.id===id)
  // Only the local dashboard supplies a scope. A linked or paired view
  // never inherits this owner's access to the coordinator.
  function inventoryAccess(target=inventoryTarget()){
    const scope=owner && !linked && inventoryScope?.()
    if(!scope) return
    const {self,account,pool,assistance}=state(),d=device(target)
    const local=target==='mac'
    if(self!=='mac' || account?.id!=='owner' || account.role!=='owner' || pool?.coordinatorId!=='mac' ||
      d?.online!==true || d.shared || d.accountId!=='owner' || !['macos','linux'].includes(d.platform) ||
      !pool.machines?.some(row=>row.id===target && !!row.coordinator===local && row.status!=='offline')) return
    const session=assistance?.session?.target===target?assistance.session:undefined
    const host=local?assistance:assistance?.targets?.find(t=>t.id===target)
    const direct=!local && !session && host?.terminalDirect===true && host.terminalInline===true
    if(!local && !direct){
      if(host?.inventoryV1!==true || host.canRequest!==true || session?.inventoryV1!==true ||
         session.active!==true || session.hosting!==false || session.sender!==self || session.target!==target ||
         session.manual || typeof session.id!=='string' || !session.id || !(session.until>Date.now())) return
    }
    const sessionId=local?undefined:session?.id
    const interactive=direct || (local?((!session || !!assistance?.terminalRef) && assistance?.terminalV1 && assistance.terminalInline):session.terminalV1 && session.terminalInline && !['running','waiting'].includes(session.work?.stage))===true
    // The local owner, a direct peer and an attended screen have separate
    // grants. Only the selected grant can name this view's attached clients.
    const grant=interactive?(local || direct?host:session):undefined
    const refs=Array.isArray(grant?.terminalRefs)?grant.terminalRefs:undefined
    const ref=grant?.terminalRef
    const manage=interactive && !session && host?.sessionManage===true
    return {target,sessionId,interactive,ref,refs,manage,until:session?.until,key:JSON.stringify([scope,target,sessionId,d.platform,d.name,interactive,manage])}
  }
  let inventory,changingTerminal=false
  function terminalAllows(access,op,ref){
    if(!access?.interactive || typeof ref!=='string' || !/^[0-9a-f]{32}$/.test(ref)) return false
    if(op==='terminalAttach'){
      if(access.target==='mac' && state().assistance?.session?.target===access.target) return false
      return access.refs?!access.refs.includes(ref):!access.ref
    }
    return access.refs?access.refs.includes(ref):access.ref===ref
  }
  async function changeTerminal(op,ref,access){
    const now=inventoryAccess()
    if(changingTerminal || document.hidden || !terminalAllows(now,op,ref) || now.key!==access?.key)
      throw Error('Session changed. Refresh and select the machine again.')
    changingTerminal=true
    try{
      const {target,sessionId}=now
      const result=await api(sessionId?'assist':'terminal',{op,target,ref,...(sessionId?{id:sessionId}:{})})
      if(!result?.ok) throw Error('Terminal change not confirmed.')
    }finally{
      await refresh(true).finally(()=>{changingTerminal=false})
    }
  }
  function detach(ref){
    return changeTerminal('terminalDetach',ref,inventoryAccess())
  }
  function dismissInventory(){
    const current=inventory
    if(!current) return
    inventory=null
    clearTimeout(current.expiry)
    current.events.abort()
    current.view?.dispose()
  }
  function syncInventory(){
    if(inventory && !inventory.active()) dismissInventory()
    inventory?.view?.sync()
  }
  async function inspect(host){
    syncInventory()
    const access=inventoryAccess()
    const panel=host?.closest('details')
    if(!access || !host?.isConnected || !panel?.open || inventory || document.hidden || $('#dialog').open) return
    const {target,sessionId,key}=access
    host.replaceChildren()
    const entry=inventory={events:new AbortController()}
    // A lost link or an ended grant keeps the view, so that its rows can say
    // why. It gives no access: every operation asks inventoryAccess() again.
    const scope=inventoryScope?.()
    let held=access
    const there=()=>{
      const d=device(target)
      return inventoryScope?.()===scope && d?.accountId==='owner' && !d.shared
    }
    const offline=()=>there() && (device(target).online!==true ||
      !!state().pool?.machines?.some(row=>row.id===target && row.status==='offline'))
    const current=()=>{
      const now=inventoryAccess()
      if(!now) return there()?held:undefined
      if(now.key===key) return held=now
    }
    const granted=()=>inventoryAccess()?.key===key
    const terminalGrant=()=>granted() || offline()?(held.interactive?'control':'view'):sessionId?'expired':'revoked'
    const active=entry.active=()=>inventory===entry && host.isConnected && panel.open && !document.hidden && !$('#dialog').open && !!current()
    if(sessionId) entry.expiry=setTimeout(syncInventory,Math.max(1,access.until-Date.now()+1))
    const {signal}=entry.events
    window.addEventListener('pagehide',dismissInventory,{signal})
    document.addEventListener('visibilitychange',syncInventory,{signal})
    const close=()=>{if(inventory===entry) dismissInventory()}
    const call=async(path,data)=>{
      if(!active()) throw Error('Session no longer available.')
      const timeout=new AbortController()
      const cancel=()=>timeout.abort()
      signal.addEventListener('abort',cancel,{once:true})
      const deadline=setTimeout(cancel,12000)
      try{
        const result=await api(path,data,timeout.signal)
        if(!active()) throw Error('Access changed.')
        return result
      }finally{
        signal.removeEventListener('abort',cancel)
        clearTimeout(deadline)
      }
    }
    const load=()=>call('inventory',{target,countOnly:false,...(sessionId?{sessionId}:{})})
    const interact=async(op,ref,input)=>{
      const same=()=>active() && !changingTerminal && terminalAllows(inventoryAccess(),op,ref)
      if(!same()) throw Error('Terminal changed.')
      const result=await call(sessionId?'assist':'terminal',{op,target,ref,...(sessionId?{id:sessionId}:{}),...(input?{input}:{})})
      if(!same() || result?.ok!==true) throw Error('Terminal changed.')
      return result
    }
    try{
      const {sessionView}=await loadSessionView(host,signal)
      const reach={online:()=>!offline(),grant:terminalGrant}
      const kept=()=>active() && (granted() || offline())
      const terminal=access.interactive?{...reach,
        remote:target!=='mac',attached:()=>kept()?current()?.ref:undefined,
        refs:()=>kept()?current()?.refs:held.refs?[]:undefined,
        attach:ref=>changeTerminal('terminalAttach',ref,active()?access:undefined),
        detach:ref=>changeTerminal('terminalDetach',ref,active()?access:undefined),
        frame:async ref=>(await interact('terminalFrame',ref)).frame,
        input:(ref,input)=>interact('terminalInput',ref,input),
        hint:'Enter runs the current line. Detach leaves the session and other clients running.'
      }:{...reach,hint:sessionId?'To attach, ask the owner to allow tmux in a new screen session.':
        state().assistance?.session?.target===target?'Finish sharing this desktop before attaching.':'Install tmux 3.4 or later to attach inside Luma.'}
      const manage=access.manage?{
        create:name=>call('session-manage',{target,action:'create',name}),
        kill:ref=>call('session-manage',{target,action:'kill',ref})
      }:undefined
      if(active()) entry.view=sessionView({host,load,active,machine:device(target).name,platform:device(target).platform,close,terminal,manage,inline:true})
      else close()
    }catch{
      if(active()) host.textContent='Could not load sessions. Refresh Luma and try again.'
      else close()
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
      <p class="meta">${o.alternative?'The suggested machine has spare capacity for this task.':'No alternative is currently available.'} ${o.autoRun?'Approve once to run there, or send for review.':'Approval is still required on the receiving machine.'}</p>
      <div class="row">${o.autoRun?button('pool-run','Approve &amp; run on '+label(o.alternative),'primary',key(o.alternative)):''}${o.alternative?button('pool-send','Send to '+label(o.alternative),o.autoRun?'':'primary',key(o.alternative)):''}
      ${button('pool-send','Keep '+label(o.original),'',key(o.original))}${button('pool-send','Discard','',''+key(''))}</div>
    </article>`
  }
  function warning(id){
    const machine=state().pool?.machines.find(m=>m.id===id)
    if(!machine || (machine.status!=='limited' && !machine.pressure?.includes('disk'))) return ''
    const text=[workload(machine),machine.pressure?.includes('disk')?'Low storage':''].filter(Boolean).join(' · ')
    const readings=machine.usage?Object.entries(fields).map(([k,title])=>
      title+' '+(Number.isFinite(machine.usage[k])?Math.round(machine.usage[k])+'%':'—')).join(' · '):''
    return `<div class="alert pool-warning">${icon('LineChart')}<div class="flex"><div class="cut">${label(id)} · ${text}</div>${readings?`<small>${readings}</small>`:''}</div><button data-do="pool">Constellation ${icon('ChevronRight')}</button></div>`
  }
  function meter(key,row){
    const {metrics:m,usage}=row
    const n=usage[key],reserve=state().pool.reserve[key]
    const available=m[key+'AvailableBytes'],total=m[key+'TotalBytes']
    const detail=key==='cpu'?(m.cores?m.cores+' logical cores':'System load'):
      available!=null?bytes(available)+' free of '+bytes(total):total?bytes(total)+' total':''
    const limited=row.pressure?.includes(key)
    return `<div class="resource${limited?' stressed':''}">
      <div><span>${fields[key]}</span><b>${n==null?'—':Math.round(n)+'%'}</b></div>
      <svg role="img" aria-label="${fields[key]} ${n==null?'unavailable':Math.round(n)+'% used'}. ${key==='disk'?'Warning at '+reserve+'% free':reserve+'% reserved'}" viewBox="0 0 100 5" preserveAspectRatio="none">
        <rect width="100" height="5" rx="1.5" class="track"/>
        ${n==null?'':`<rect width="${n}" height="5" rx="1.5" class="fill"/>`}
        <rect x="${100-reserve}" width="${reserve}" height="5" class="reserve"/>
        <path d="M${100-reserve} 0 v5" stroke="currentColor" stroke-width=".85"/>
      </svg>
      <small>${key==='disk' && limited?'Low storage · ':''}${detail||'Unavailable'}</small></div>`
  }
  function card(row){
    const d=device(row.id)
    if(!d) return ''
    const own=!d.shared
    const target=state().assistance?.targets?.find(t=>t.id===d.id)
    const phone=phoneSummary(d)
    const tag=[names[d.platform]||'Computer',row.coordinator?'Coordinator':d.id===state().self?'This machine':'',own?'':d.accountName+' shared'].filter(Boolean).join(' · ')
    return `<article class="machine-card ${row.status}">
      <div class="machine-head"><span class="machine-icon">${icon(phone?'Smartphone':'Laptop')}</span>
        <div class="flex cut"><h3 class="cut">${esc(d.name)}</h3><p class="meta cut">${esc(tag)}</p></div>
        ${trend(row.series)}<span class="pool-status">${workload(row)}</span></div>
      ${row.metrics?`<div class="resources">${Object.keys(fields).map(k=>meter(k,row)).join('')}</div>`:''}
      ${phone?'<p class="meta">'+esc(phone)+'</p>':!own?'<p class="meta">Only shared actions are available. Resource details stay with the owner.</p>':
        !row.metrics?'<p class="meta">Open the latest Luma app on this machine to refresh its readings.</p>':''}
      <footer><span class="meta">${row.sampledAt && row.metrics?'Updated '+esc(new Date(row.sampledAt).toLocaleTimeString()):''}</span>
      <div class="row">
      ${owner && d.id!==state().self && d.online && !state().assistance?.session &&
          target?.canRequest?button('advanced-screen',target.trusted===true?'Connect':'Request control','primary',d.id):''}
      ${own && owner?button('people-grant','Manage access','','/'+d.id):linked && d.id===state().self?button('mac-share','Share'):''}
      ${d.capabilities.length && d.online?button(owner?'select':'device','Use machine '+icon('ArrowUpRight'),'',d.id):''}</div></footer>
    </article>`
  }
  function render(){
    const p=state().pool
    if(!p) return '<p>Update Luma on your coordinator to see device capacity.</p>'
    const online=p.machines.filter(m=>m.status!=='offline').length
    const limited=p.machines.filter(m=>m.status==='limited' && !diskOnly(m)).length
    const storage=p.machines.filter(m=>m.pressure?.includes('disk')).length
    return `<div class="pool-board">
      <div class="list-title"><h2>Constellation</h2>${owner?button('pair',icon('Plus')+'Add a computer','primary'):''}</div>
      <div data-constellation="${owner && !linked?'local':'remote'}"></div>
      <section class="pool-overview">
        <div class="row"><b>${online} of ${p.machines.length} online</b>${limited?`<span class="pool-status">${limited} busy</span>`:''}${storage?`<span class="pool-status">${storage} low on storage</span>`:''}</div>
        <p>${storage?'Low storage alone doesn’t stop tasks. Check free space before saving large files.':owner&&!p.configured?'This is your coordinator. Add another computer to run tasks there or invite someone under People.':'When CPU or memory use is high, Luma can suggest another authorized machine. You choose where to send it.'}</p>
        <div class="pool-reserve">Reserves · CPU ${p.reserve.cpu}% · Memory ${p.reserve.memory}% · Storage warning at ${p.reserve.disk}% free</div>
        ${owner?`<div class="row">${button('pool-config',icon('SlidersHorizontal')+'Resource settings')}${button('pool-move','Change coordinator')}</div>`:''}
      </section>
      ${p.offers.map(o=>choice(o.id)).join('')}
      ${p.machines.map(card).join('')||'<p>No shared machines yet. Ask an owner to allow specific actions.</p>'}
      <p class="meta pool-legend">Bars show usage. Shading marks your thresholds. Only fresh CPU and memory readings affect suggestions. Saved destinations and named requests stay on their assigned machines.</p>
    </div>`
  }
  function settings(){
    const p=state().pool
    modal('Resource settings',`<label for="pool-name">Coordinator name</label>
      <input id="pool-name" maxlength="48" value="${esc(device(p.coordinatorId).name)}" autocomplete="off">
      <p>When CPU or memory reaches its reserve, Luma looks for an authorized machine with another five percentage points to spare. Low storage shows a warning only.</p>
      <div class="pool-inputs">${Object.entries(fields).map(([k,name])=>`<div><label for="pool-${k}">${name} %</label><input type="number" id="pool-${k}" min="5" max="50" step="1" value="${p.reserve[k]}"></div>`).join('')}</div>
      <p class="meta">Choose 5–50% for each resource. These thresholds apply to your Constellation.</p>
      <div class="row">${button('pool-save','Save settings','primary')}${button('close','Cancel')}</div>`)
  }
  const sending=new Set()
  async function command(action,id){
    if(action==='pool-config' && owner) return settings()
    if(action==='pool-save' && owner){
      const reserve=Object.fromEntries(Object.keys(fields).map(k=>[k,Number($('#pool-'+k).value)]))
      await api('pool',{name:$('#pool-name').value,reserve})
      $('#dialog').close()
      await refresh(true)
      toast('Resource settings saved')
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
  return {render,command,choice,warning,syncInventory,dismissInventory,inspect,detach,inventoryAccess,canInspect:()=>!!inventoryAccess()}
}
