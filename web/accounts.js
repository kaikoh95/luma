// The local admin manages membership. Permissions to actually send actions are separate.
import {ownerRow} from './live-sessions.js'

export function accountsPanel({state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,actions,listTitle,deviceIcon,pairForm,connections}) {
  const byId=id=>state().accounts.find(a=>a.id===id)
  const own=()=>state().devices.filter(d=>!d.shared && d.platform!=='web')
  const peers=()=>state().accounts.filter(a=>a.id!==state().account.id)
  function connection(d,account,email){
    const web=d.platform==='web',portal=web && d.cloud
    const title=portal?'Linked portal account':web?'Private browser':d.name
    const detail=portal?(email||d.name)+' · Access across signed-in browsers':
      web?d.name+' · Until '+new Date(d.expiresAt).toLocaleDateString():
      d.cloud?'Luma sync':state().addresses.find(h=>h.host===d.host)?.name||'Offline'
    const name=portal?'Disconnect portal for '+account.name:'Disconnect '+d.name
    return `<div class="account-device person-connection">${deviceIcon(d)}
      <div><strong>${esc(title)}</strong><div class="meta">${esc(detail)}</div></div>
      <button class="btn" data-do="people-disconnect" data-id="${esc(account.id+'/'+d.id)}" aria-label="${esc(name)}" aria-haspopup="dialog">Disconnect</button>
    </div>`
  }
  function render(){
    const data=state(),host=data.assistance?.hostAvailable??data.assistance?.available,upstream=data.assistance?.upstream
    const directCount=(data.assistance?.trustedCount||0)-Number(!!upstream?.trusted)
    return listTitle('People',button('people-add',icon('Plus')+'Add member'))+
      '<p class="meta">Each member has their own chats, notes and clipboard. Choose which computers they can use.</p>'+
      (host && upstream && !upstream.own?`<section class="intro-panel">
        <strong>Linked account · Screen control</strong>
        <p>Choose how your linked account can access this screen.</p>
        <button class="account-device screen-access" data-do="assist-upstream" ${upstream.enabled || data.linkedMac?.online?'':'disabled'}>
          ${icon('Monitor')}<span class="cut">${esc(data.linkedMac?.accountName||'Linked account')}${data.linkedMac?.online?'':' · Offline'}</span>
          <span class="flex"></span><b>${upstream.trusted?'Full control':upstream.enabled?'Ask each time':'Off'}</b>${icon('ChevronRight')}</button></section>`:'')+
      (upstream?.terminalAvailable && !upstream.own?`<section class="intro-panel">
        <strong>Linked account · tmux access</strong>
        <p>Allow the linked account owner to manage terminals on this computer without sharing its screen.</p>
        <button class="account-device screen-access" data-do="assist-terminal-access" ${upstream.terminalDirect || data.linkedMac?.online?'':'disabled'}>
          ${icon('Monitor')}<span class="cut">${esc(data.linkedMac?.accountName||'Linked account')}${data.linkedMac?.online?'':' · Offline'}</span>
          <span class="flex"></span><b>${upstream.terminalDirect?'Allowed':'Off'}</b>${icon('ChevronRight')}</button></section>`:'')+
      data.accounts.map(a=>{
        const me=a.id===data.account.id
        const devices=data.managedDevices.filter(d=>d.accountId===a.id)
        const computers=devices.filter(d=>d.platform!=='web').length+Number(me)
        // A desktop sign-in alone doesn't identify a portal link. Never put
        // the owner's email on a member, private browser or ambiguous link.
        const email=me && ownerRow({},data) && data.cloud?.signedIn && data.cloud.paired &&
          devices.filter(d=>d.platform==='web' && d.cloud).length===1?data.cloud.email:undefined
        const screen=data.assistance?.accounts?.includes(a.id)
        const grants=data.shares.filter(s=>s.accountId===a.id)
        return `<article class="goal person">
          <div class="row"><span class="monogram">${esc(Array.from(a.name)[0].toUpperCase())}</span>
          <div class="flex person-name"><strong>${esc(a.name)}</strong><div class="meta">${me?'Owner · You':'Member'} · ${computers} computer${computers===1?'':'s'}</div></div>
          ${small('people-edit','Pencil',me?'Rename owner':'Rename member',a.id)}${me?'':small('people-remove','Trash2','Remove member',a.id)}</div>
          ${devices.map(d=>connection(d,a,email)).join('')}
          ${grants.map(s=>`<button class="account-device grant" data-do="people-grant" data-id="${a.id}/${s.deviceId}">${icon('Link2')}<span class="cut">${esc(own().find(d=>d.id===s.deviceId)?.name)} · ${s.capabilities.length} allowed</span>${icon('ChevronRight')}</button>`).join('')}
          ${host?`<button class="account-device screen-access" data-do="assist-access" data-id="${a.id}">${icon('Monitor')}<span>This machine · Screen control</span><span class="flex"></span><b>${me && directCount?'Full control · '+directCount:screen?'Ask each time':'Off'}</b>${icon('ChevronRight')}</button>`:''}
          ${me?'':`<div class="row">${button('people-pair','Add a computer','',a.id)}${data.webOrigin?button('link-browser','Link browser','',a.id):''}${button('people-grant','Manage access','',a.id)}</div>`}
        </article>`
      }).join('')+listTitle('Connections')+connections.render()+
      '<div class="row">'+button('cloud-info',icon('Globe')+(data.cloud?.enabled?'Manage sync':'Set up Luma sync'))+
      button('dest-edit',icon('Settings')+'Saved destinations')+'</div>'+
      // Connected agents draws itself into this element, only where the engine offers it.
      (data.engine?.agents?'<div id="connected-agents"></div>':'')
  }
  function grant(a,d){
    const existing=state().shares.find(s=>s.accountId===a.id && s.deviceId===d.id)
    modal('Manage access',`<label for="grant-account">With</label><select id="grant-account">${peers().map(person=>`<option value="${person.id}" ${person.id===a.id?'selected':''}>${esc(person.name)}</option>`).join('')}</select>
      <label for="grant-device">Your device</label><select id="grant-device">${own().map(o=>`<option value="${o.id}" ${d.id===o.id?'selected':''}>${esc(o.name)}</option>`).join('')}</select>
      <strong>Allowed requests</strong>
      <div class="grant-grid">${d.capabilities.filter(c=>c!=='ask_ai').map(c=>`<label class="check"><input type="checkbox" name="allow" value="${c}" ${existing?.capabilities.includes(c)?'checked':''}>${esc(actions[c]?.[2]||c)}</label>`).join('')}</div>
      <p class="meta">Anyone linked to ${esc(a.name)} can request these actions. You can decline them. Clipboard history, notes and conversations stay separate.</p>
      <div class="row">${button('people-save','Save access','primary',a.id+'/'+d.id)}
      ${existing?button('people-revoke','Revoke','danger',a.id+'/'+d.id):''}</div>`)
    const reload=()=>grant(byId($('#grant-account').value),own().find(it=>it.id===$('#grant-device').value))
    $('#grant-account').onchange=reload
    $('#grant-device').onchange=reload
  }
  async function command(action,id){
    const [person,device]=id.split('/')
    const account=byId(person)
    if(action==='people-disconnect' || action==='people-confirm-disconnect'){
      const data=state()
      const d=data.managedDevices?.find(d=>d.id===device && d.accountId===person)
      if(!account || !d || d.id===data.self || !ownerRow({},data)) throw Error('Connection changed. Check People and try again.')
      if(action==='people-confirm-disconnect'){
        await post('unpair',{id:d.id})
        close()
        return toast('Disconnected')
      }
      const web=d.platform==='web',portal=web && d.cloud
      const title=portal?'Disconnect portal access?':web?'Disconnect private browser?':'Disconnect computer?'
      const scope=portal?'Every browser using this portal link for <b>'+esc(account.name)+'</b> will lose access to this Constellation. Synced web chats for this link will be removed.':
        web?'Only the private browser <b>'+esc(d.name)+'</b> will lose access.':
        'Requests and clipboard sync will stop for <b>'+esc(d.name)+'</b>. Files already on the computer stay there.'
      const help=portal?'<br><br>To leave just one browser, choose <b>Sign out</b> in that browser instead.':''
      const also=data.pairedBy?.[d.id]
      const stops=also?' Full control also stops for '+esc(also.join(', '))+', which it paired. They stay paired.':''
      return confirmModal(title,scope+stops+' Linked goals, schedules and pending requests will be removed.'+help,
        'people-confirm-disconnect',portal?'Disconnect portal':'Disconnect',id)
    }
    if(action==='people-add' || action==='people-edit') {
      modal(account?'Edit display name':'Add member',`<p>${account?'This changes the name shown in Constellation.':'Create a local membership for someone you trust. They start without access to your computers.'}</p>
        ${account?'':'<p class="meta">Next, send them a private invitation. They use their own web sign-in. You can share a computer later in Constellation.</p>'}
        <label for="member-name">Name</label><input id="member-name" maxlength="40" placeholder="Person’s name" value="${esc(account?.name)}">
        <div class="row">${button('people-commit',account?'Save name':'Add member','primary',person)}</div>`)
      $('#member-name').focus()
      return
    }
    if(action==='people-pair') return pairForm(person)
    if(action==='people-commit') {
      const data=await post('accounts',{op:account?'rename':'create',accountId:person,name:$('#member-name').value})
      close()
      if(!account) return pairForm(data.account.id)
      return
    }
    if(action==='people-remove') return confirmModal('Remove '+account.name+'?','This disconnects their devices and deletes their notes in this Constellation, shared clips, goals, schedules and permissions.','people-delete','Remove',person)
    if(action==='people-delete') {await post('accounts',{op:'remove',accountId:person});close();return}
    if(action==='people-grant'){
      if(!peers().length) return command('people-add','')
      return grant(account||peers()[0],own().find(d=>d.id===device)||own()[0])
    }
    const selected=Array.from(document.querySelectorAll('input[name=allow]:checked'),c=>c.value)
    if(action==='people-save' && !selected.length) throw new Error('Choose at least one action or revoke access.')
    await post('shares',{accountId:person,deviceId:device,capabilities:action==='people-revoke'?[]:selected})
    close()
    toast(action==='people-revoke'?'Access revoked':'Permissions updated')
  }
  return {render,command}
}
