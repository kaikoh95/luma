// Invitations exist only in the open dialog. The coordinator checks the
// authenticated workspace again on creation, cancellation and redemption.
export function workspaceAccounts({host,send,link,computers,report}){
  host.innerHTML=`<section class="wa-profile">
      <div><h2 id="wa-account"></h2><p id="wa-email"></p></div>
      <div class="row"><button id="wa-computers" type="button" class="minor" aria-haspopup="dialog">Signed-in computers</button>
        <button id="wa-pool" type="button" class="minor">Link a pool</button></div>
    </section>
    <section class="wa-members"><h2>Pool members</h2><ul id="wa-list"></ul><p id="wa-guide"></p></section>
    <a class="minor" href="/#downloads" target="_blank" rel="noopener noreferrer">Install on another device ↗</a>`
  const dialog=document.createElement('dialog')
  dialog.id='wa-dialog'
  dialog.setAttribute('aria-labelledby','wa-title')
  dialog.innerHTML=`<h2 id="wa-title">Pair a device</h2>
    <label for="wa-member">Pool account</label><select id="wa-member"></select>
    <p id="wa-access"></p>
    <div id="wa-ready" hidden>
      <p>On the new Mac, choose <b>Devices → + → I have a pairing link</b>. On Windows, choose <b>Connect to coordinator</b>. Paste the link in Luma.</p>
      <label for="wa-link">Private one-time link</label>
      <input type="password" readonly autocomplete="off" id="wa-link" spellcheck="false">
      <small id="wa-expiry"></small>
    </div>
    <p role="status" id="wa-response"></p>
    <div class="row"><button type="button" id="wa-create">Create pairing link</button>
      <button type="button" id="wa-copy" hidden>Copy pairing link</button>
      <button type="button" class="minor" id="wa-close">Cancel</button></div>`
  document.body.append(dialog)
  const $=id=>document.getElementById(id)
  const member=$('wa-member'),create=$('wa-create'),copy=$('wa-copy'),close=$('wa-close')
  const field=$('wa-link'),reply=$('wa-response')
  const triggers=[$('accounts-pair'),$('pair-device-add')].filter(Boolean)
  let context,active,timer,stamp
  const update=text=>{reply.textContent=text}
  const allowed=state=>state?.account?.id==='owner' && state.account.role==='owner' && state.browserSession?.pairingV1===true
  function clear(){
    clearTimeout(timer)
    active=null
    field.value=''
    member.replaceChildren()
    update('')
    for(const id of ['wa-access','wa-expiry']) $(id).textContent=''
    if(dialog.open) dialog.close()
  }
  const revoke=id=>send({op:'cancel',id}).catch(()=>report('Cancellation could not be confirmed. Keep the link private until it expires.'))
  function cancel(){
    const id=active?.id
    clear()
    if(id) void revoke(id)
  }
  close.onclick=cancel
  dialog.oncancel=e=>{e.preventDefault();cancel()}
  function describe(){
    const target=context.state.accounts.find(row=>row.id===member.value)
    $('wa-access').textContent=target.role==='owner'?
      'Owner access, including shared clipboard history. Only pair a computer you own. Screen control has separate permissions.':
      target.name+' will use their own clipboard and the access shared with this member. Send the link only to them.'
  }
  member.onchange=describe
  function open(){
    if(!allowed(context?.state)) return
    if(!context.ready) return report('Reconnect to the coordinator before pairing a computer.')
    clear()
    active={scope:context.scope}
    member.replaceChildren(...context.state.accounts.map(a=>new Option(a.name+' · '+(a.role==='owner'?'Owner':'Member'),a.id)))
    member.value=context.state.account.id
    member.disabled=create.hidden=create.disabled=copy.disabled=false
    $('wa-ready').hidden=copy.hidden=true
    close.textContent='Cancel'
    describe()
    dialog.showModal()
    member.focus()
  }
  for(const b of triggers) b.onclick=open
  $('wa-computers').onclick=computers
  $('wa-pool').onclick=link
  copy.onclick=async()=>{
    const request=active
    if(!request?.id || !field.value || request.expires<=Date.now()) return
    try{
      await navigator.clipboard.writeText(field.value)
      if(active===request) update('Link copied. Paste it only in the new app.')
    }catch{
      if(active===request){field.focus();field.select();update('Copy the selected link with your keyboard.')}
    }
  }
  create.onclick=async()=>{
    if(!active || !context?.ready || !allowed(context.state) || create.disabled) return
    const request=active
    member.disabled=create.disabled=true
    update('Creating a one-time link…')
    try{
      const prefix='luma://pair?url='+encodeURIComponent(location.origin)+'&pin='
      const {id,link,expires}=await send({op:'create',accountId:member.value})
      if(!/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(expires) || expires<=Date.now() ||
        typeof link!=='string' || !link.startsWith(prefix) ||
        !/^[a-f0-9]{64}&code=[A-Za-z0-9_-]{43}$/.test(link.slice(prefix.length))) throw Error('The link could not be verified. Check your coordinator.')
      if(request!==active || !context?.ready || request.scope!==context.scope){
        if(request.scope===context?.scope) void revoke(id)
        return
      }
      Object.assign(request,{id,expires})
      field.value=link
      $('wa-expiry').textContent='Valid once until '+new Date(expires).toLocaleTimeString()+'. Keep this window open until paired.'
      $('wa-ready').hidden=copy.hidden=false
      create.hidden=true
      close.textContent='Cancel pairing'
      update('')
      copy.focus()
      timer=setTimeout(()=>{
        if(request===active){clear();report('The pairing link expired. Create a fresh link to continue.')}
      },Math.max(0,expires-Date.now()))
    }catch(error){
      if(active!==request) return
      update(error.status===409?error.message:'Could not create a link. Check the coordinator and try again.')
      member.disabled=create.disabled=false
    }
  }
  return {
    reset(){
      clear()
      context=stamp=null
      for(const id of ['wa-list','wa-account','wa-email','wa-guide']) $(id).replaceChildren()
      for(const b of triggers) b.hidden=true
    },
    render(state,email,scope,ready){
      context={state,scope,ready}
      const owner=allowed(state)
      for(const b of triggers) b.hidden=!owner
      const list=state.accounts||[state.account]
      const key=JSON.stringify([list,email,state.account,owner])
      if(active && (!ready || !owner || scope!==active.scope || key!==stamp)) cancel()
      if(active?.id){
        if(state.browserSession.openInvitation===active.id) active.seen=true
        else if(active.seen){clear();report('The pairing link is closed. Check Machine pool for the new computer.')}
      }
      if(stamp===key) return
      stamp=key
      $('wa-account').textContent=state.account.name+' · '+(state.account.role==='owner'?'Owner':'Member')
      $('wa-email').textContent=email
      $('wa-list').replaceChildren(...list.map(a=>{
        const item=document.createElement('li')
        const label=document.createElement('strong'),role=document.createElement('small')
        label.textContent=a.name+(a.id===state.account.id?' (you)':'')
        role.textContent=a.role==='owner'?'Owner':'Member'
        item.append(label,role)
        return item
      }))
      $('wa-guide').textContent=owner?
        'To invite a member or change their access, open Machine pool on the coordinator.':
        state.account.role==='owner'?'Update and link your coordinator to pair a device from this workspace.':
        'Ask the pool owner for a one-time device link. Each member controls which machines they share.'
    }
  }
}
