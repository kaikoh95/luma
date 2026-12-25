import icons from '/icons.js'

// Invitations exist only in the open dialog. The coordinator checks the
// authenticated workspace again on creation, cancellation and redemption.
const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`
const pairingCode=/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}){5}$/
export function workspaceAccounts({host,send,pair,report}){
  host.innerHTML=`<section class="wa-members"><h2>People</h2><ul id="wa-list"></ul><div id="grants"></div><p id="wa-guide"></p></section>
    <section class="wa-profile">
      <h2>Connections</h2>
      <div class="row"><button id="wa-computers" type="button" class="btn" aria-haspopup="dialog">Signed-in computers</button>
        <button id="wa-pool" type="button" class="btn">Link another Constellation</button>
        <a class="btn" href="/workspace/install">Install on another device</a></div>
    </section>`
  const dialog=document.createElement('dialog')
  dialog.id='wa-dialog'
  dialog.setAttribute('aria-labelledby','wa-title')
  dialog.innerHTML=`<h2 id="wa-title">Add a computer</h2>
    <div id="wa-choose">
      <p>Whose computer is it?</p>
      <button type="button" class="wa-choice" id="wa-create">
        ${icon('Laptop')}<span><b>My computer</b><small>Give it owner access, including my shared clipboard.</small></span>${icon('ChevronRight')}
      </button>
      <button type="button" class="wa-choice" id="wa-other">
        ${icon('UsersRound')}<span><b>Someone else’s computer</b><small>Choose a member. They decide what to share.</small></span>${icon('ChevronRight')}
      </button>
    </div>
    <div id="wa-invite" hidden>
      <label class="field" for="wa-member">Who owns this computer?</label>
      <select id="wa-member" aria-describedby="wa-member-info"></select>
      <p id="wa-member-info"></p>
    </div>
    <div id="wa-ready" hidden>
      <p id="wa-access"></p>
      <div id="wa-code-card" hidden>
        <label class="field" for="wa-code">Pairing code</label>
        <input readonly autocomplete="off" autocorrect="off" spellcheck="false" dir="ltr" id="wa-code">
      </div>
      <div id="wa-link-card">
        <label class="field" for="wa-link">Private one-time link</label>
        <input type="password" readonly autocomplete="off" id="wa-link" spellcheck="false">
      </div>
      <p>In Luma on the new computer, select <b>+</b> beside <b>Machines</b>, then <b>I have a code</b>. <span id="wa-next"></span></p>
      <small>On Windows, enter it on the welcome screen and choose <b>Connect to coordinator</b>.</small>
      <small id="wa-expiry"></small>
    </div>
    <p role="status" id="wa-response"></p>
    <div class="row"><button type="button" id="wa-send" hidden class="btn primary">Create invitation</button>
      <button type="button" id="wa-copy" hidden class="btn primary">${icon('Copy')}<span></span></button>
      <button type="button" class="btn" id="wa-copy-link" hidden>Copy link</button>
      <button type="button" class="btn" id="wa-back" hidden>Back</button>
      <button type="button" class="btn quiet" id="wa-close">Cancel</button></div>`
  // The head, body and size of every Luma dialog, around what is written above.
  dialog.className='luma-modal luma-sheet'
  dialog.dataset.size='small'
  const head=document.createElement('header'),body=document.createElement('div')
  head.className='luma-modal-head'
  body.className='luma-modal-body'
  body.append(...dialog.childNodes)
  head.append(body.querySelector('#wa-title'))
  dialog.append(head,body)
  document.body.append(dialog)
  const $=id=>document.getElementById(id)
  const member=$('wa-member'),create=$('wa-create'),copy=$('wa-copy'),close=$('wa-close')
  const other=$('wa-other'),invite=$('wa-send'),back=$('wa-back')
  const field=$('wa-link'),code=$('wa-code'),copyLink=$('wa-copy-link'),reply=$('wa-response')
  const triggers=[$('accounts-pair'),$('pair-device-add')].filter(Boolean)
  let context,active,timer,stamp
  const update=text=>{reply.textContent=text}
  const allowed=state=>state?.account?.id==='owner' && state.account.role==='owner' && state.browserSession?.pairingV1===true
  const members=()=>context?.state.accounts?.filter(a=>a.role==='member' && a.id!=='owner')||[]
  const selected=()=>members().find(a=>a.id===member.value)
  function clear(){
    clearTimeout(timer)
    active=null
    field.value=code.value=''
    field.type='password'
    member.replaceChildren()
    update('')
    for(const id of ['wa-access','wa-expiry','wa-member-info']) $(id).textContent=''
    if(dialog.open) dialog.close()
  }
  const revoke=id=>send({op:'cancel',id}).catch(()=>report('Cancellation could not be confirmed. Keep this invitation private until it expires.'))
  function cancel(){
    const id=active?.scope===context?.scope && active?.id
    clear()
    if(id) void revoke(id)
  }
  close.onclick=cancel
  dialog.oncancel=e=>{e.preventDefault();cancel()}
  dialog.onclose=()=>{if(!dialog.open && active) cancel()}
  function choose(shared){
    update('')
    $('wa-choose').hidden=shared
    $('wa-invite').hidden=back.hidden=!shared
    $('wa-ready').hidden=copy.hidden=copyLink.hidden=true
    create.disabled=other.disabled=back.disabled=false
    close.textContent='Cancel'
    const options=shared?members():[]
    invite.hidden=!options.length
    invite.disabled=true
    member.replaceChildren(new Option('Select a member',''),...options.map(a=>new Option(a.name,a.id)))
    member.disabled=!options.length
    $('wa-member-info').textContent=options.length?'Members have separate clipboards. Only invite the person you choose.':
      'Add a member first in Constellation → People on your coordinator.'
    const first=shared?(options.length?member:back):create
    if(dialog.open) first.focus()
  }
  member.onchange=()=>{invite.disabled=!selected()}
  other.onclick=()=>choose(true)
  back.onclick=()=>choose(false)
  function open(){
    if(!allowed(context?.state) || active) return
    if(!context.ready) return report('Reconnect to your coordinator before pairing.')
    active={scope:context.scope}
    choose(false)
    dialog.showModal()
    create.focus()
  }
  for(const b of triggers){
    b.onclick=pair
    b.setAttribute('aria-controls','pair-sheet')
    b.setAttribute('aria-haspopup','dialog')
  }
  // This dialog is for members and phone apps. Pairing one's own devices is the Pair sheet.
  $('wa-computers').remove()
  $('wa-pool').remove()
  copy.onclick=()=>copyValue(code.value?code:field)
  copyLink.onclick=()=>copyValue(field)
  field.onblur=()=>{field.type='password'}
  async function copyValue(input){
    const request=active
    if(!request?.id || !input.value || request.expires<=Date.now()) return
    try{
      await navigator.clipboard.writeText(input.value)
      if(active===request) update((input===code?'Code':'Link')+' copied. Paste it only in Luma on the new computer.')
    }catch{
      if(active!==request) return
      if(input===field){
        $('wa-link-card').hidden=false
        field.type='text'
      }
      input.focus()
      input.select()
      update('Use Copy on the selected text.')
    }
  }
  create.onclick=()=>issue(context?.state.account)
  invite.onclick=()=>issue(selected())
  async function issue(target){
    if(!active || active.pending || active.id || !target || !context?.ready || !allowed(context.state)) return
    const personal=target.id===context.state.account.id
    const valid=personal?!$('wa-choose').hidden:!$('wa-invite').hidden && target===selected()
    if(!valid) return
    const request=active
    request.pending=true
    request.target=target.id
    request.known=new Set(context.state.devices.map(device=>device.id))
    member.disabled=create.disabled=invite.disabled=other.disabled=back.disabled=true
    update('Creating your invitation…')
    try{
      const prefix='luma://pair?url='+encodeURIComponent(location.origin)+'&pin='
      const {id,link,expires,shortCode}=await send({op:'create',accountId:target.id})
      if(!/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(expires) || expires<=Date.now() ||
        typeof link!=='string' || !link.startsWith(prefix) ||
        !/^[a-f0-9]{64}&code=[A-Za-z0-9_-]{43}$/.test(link.slice(prefix.length))) throw Error('Invalid invitation.')
      if(request!==active || !context?.ready || request.scope!==context.scope){
        if(request.scope===context?.scope) void revoke(id)
        return
      }
      Object.assign(request,{id,expires})
      field.value=link
      // The full link still works with older versions. Neither value enters
      // HTML attributes, local storage, navigation or a status message.
      const hasCode=typeof shortCode==='string' && pairingCode.test(shortCode)
      code.value=hasCode?shortCode:''
      $('wa-code-card').hidden=copyLink.hidden=!hasCode
      $('wa-link-card').hidden=hasCode
      copy.querySelector('span').textContent=hasCode?'Copy code':'Copy link'
      $('wa-next').textContent=hasCode?'Enter this code.':'Paste the link.'
      $('wa-access').textContent=personal?'Only use this on your own computer. It grants owner access.':
        'Send this privately to '+target.name+'. They choose whether to share their computer.'
      $('wa-expiry').textContent='Expires at '+new Date(expires).toLocaleTimeString()+'. Keep this window open until paired.'
      $('wa-choose').hidden=$('wa-invite').hidden=invite.hidden=back.hidden=true
      $('wa-ready').hidden=copy.hidden=false
      close.textContent='Cancel pairing'
      update('Waiting for the new computer…')
      copy.focus()
      timer=setTimeout(()=>{
        if(request===active){clear();report('The invitation expired. Add the computer again for a new one.')}
      },Math.max(0,expires-Date.now()))
    }catch(error){
      if(active!==request) return
      request.pending=false
      update(error.status===409?error.message:'Could not create the invitation. Check your coordinator and try again.')
      member.disabled=create.disabled=other.disabled=back.disabled=false
      invite.disabled=!selected()
      ;(personal?create:invite).focus()
    }
  }
  return {
    someone(){
      open()
      if(active) choose(true)
    },
    phone(){
      open()
      if(active) void issue(context.state.account)
    },
    reset(){
      clear()
      context=stamp=null
      $('connected-agents')?.remove()
      for(const id of ['wa-list','wa-guide','grants']) $(id).replaceChildren()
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
        else{
          // A fast redemption can happen between polls. A member's private
          // computer may stay invisible, so a closed link alone proves nothing.
          const added=state.devices.find(d=>d.platform!=='web' && d.accountId===active.target && !active.known.has(d.id))
          if(active.seen || added){
            clear()
            report(added?added.name+' is now in Machines.':'Pairing closed. Check your Constellation for shared computers.')
          }
        }
      }
      // Connected agents draws itself into this element, only where the engine offers it.
      const agents=$('connected-agents')
      if(!state.engine?.agents) agents?.remove()
      else if(!agents){
        const place=document.createElement('div')
        place.id='connected-agents'
        host.append(place)
      }
      if(stamp===key) return
      stamp=key
      $('wa-list').replaceChildren(...list.map(a=>{
        const item=document.createElement('li')
        const label=document.createElement('strong'),role=document.createElement('small')
        label.textContent=a.name+(a.id===state.account.id?' (you)':'')
        role.textContent=a.role==='owner'?'Owner':'Member'
        item.append(label,role)
        if(a.id===state.account.id){
          const portal=document.createElement('div')
          portal.className='wa-linked'
          portal.innerHTML=`${icon('Globe')}<div><strong>Linked portal account</strong><p id="wa-email"></p>
            <small>Signing out leaves this link in place. To disconnect all browsers on this account, use Settings → Remove this Constellation.</small></div>`
          portal.querySelector('#wa-email').textContent=email
          item.append(portal)
        }
        return item
      }))
      $('wa-guide').textContent=owner?
        'Invite members or change access in Constellation → People on your coordinator.':
        state.account.role==='owner'?'Update and link your coordinator to pair more devices here.':
        'Ask the Constellation owner for a private pairing link. You choose which computers to share.'
    }
  }
}
