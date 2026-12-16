// The local admin manages membership. Permissions to actually send actions are separate.
export function accountsPanel({state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,actions,listTitle,deviceIcon,pairForm,connections}) {
  const byId=id=>state().accounts.find(a=>a.id===id)
  const own=()=>state().devices.filter(d=>!d.shared && d.platform!=='web')
  const peers=()=>state().accounts.filter(a=>a.id!==state().account.id)
  function render(){
    const data=state(),host=data.assistance?.hostAvailable??data.assistance?.available,upstream=data.assistance?.upstream
    return listTitle('Pool members',button('people-add',icon('Plus')+'Add pool member'))+
      '<p class="meta">Each member has their own chats and clipboard. Choose which machines they can use.</p>'+
      (host && upstream?`<section class="intro-panel">
        <strong>Linked pool · Screen control</strong>
        <p>Allow my account in the linked pool to request this screen. Each session needs approval on this computer.</p>
        <button class="account-device screen-access" data-do="assist-upstream" ${upstream.enabled || data.linkedMac?.online?'':'disabled'}>
          ${icon('Monitor')}<span class="cut">${esc(data.linkedMac?.accountName||'Linked account')}${data.linkedMac?.online?'':' · Offline'}</span>
          <span class="flex"></span><b>${upstream.enabled?'Ask each time':'Off'}</b>${icon('ChevronRight')}</button></section>`:'')+
      (upstream?.terminalAvailable?`<section class="intro-panel">
        <strong>Linked pool · tmux access</strong>
        <p>Allow the linked pool owner to manage terminals on this computer without sharing its screen.</p>
        <button class="account-device screen-access" data-do="assist-terminal-access" ${upstream.terminalDirect || data.linkedMac?.online?'':'disabled'}>
          ${icon('Monitor')}<span class="cut">${esc(data.linkedMac?.accountName||'Linked account')}${data.linkedMac?.online?'':' · Offline'}</span>
          <span class="flex"></span><b>${upstream.terminalDirect?'Allowed':'Off'}</b>${icon('ChevronRight')}</button></section>`:'')+
      data.accounts.map(a=>{
        const me=a.id===data.account.id
        const devices=data.managedDevices.filter(d=>d.accountId===a.id)
        const screen=data.assistance?.accounts?.includes(a.id)
        const grants=data.shares.filter(s=>s.accountId===a.id)
        return `<article class="goal person">
          <div class="row"><span class="monogram">${esc(Array.from(a.name)[0].toUpperCase())}</span>
          <div class="flex cut"><strong>${esc(a.name)}</strong><div class="meta">${me?'Owner · You':'Member'} · ${devices.length+Number(me)} linked</div></div>
          ${small('people-edit','Pencil',me?'Rename owner':'Rename pool member',a.id)}${me?'':small('people-remove','Trash2','Remove pool member',a.id)}</div>
          ${devices.map(d=>`<div class="account-device">${deviceIcon(d)}<span class="cut">${esc(d.name)}</span><span class="flex"></span><span class="meta">${d.cloud?'Luma sync':d.platform==='web'?'Browser · until '+esc(new Date(d.expiresAt).toLocaleDateString()):esc(data.addresses.find(h=>h.host===d.host)?.name||'Offline')}</span>${small('disconnect','X','Unpair device',d.id)}</div>`).join('')}
          ${grants.map(s=>`<button class="account-device grant" data-do="people-grant" data-id="${a.id}/${s.deviceId}">${icon('Link2')}<span class="cut">${esc(own().find(d=>d.id===s.deviceId)?.name)} · ${s.capabilities.length} allowed</span>${icon('ChevronRight')}</button>`).join('')}
          ${host?`<button class="account-device screen-access" data-do="assist-access" data-id="${a.id}">${icon('Monitor')}<span>This machine · Screen control</span><span class="flex"></span><b>${me && data.assistance?.trustedCount?'Full control · '+data.assistance.trustedCount:screen?'Ask each time':'Off'}</b>${icon('ChevronRight')}</button>`:''}
          ${me?'':`<div class="row">${button('people-pair','Invite device','',a.id)}${data.webOrigin?button('link-browser','Link browser','',a.id):''}${button('people-grant','Share device','',a.id)}</div>`}
        </article>`
      }).join('')+listTitle('Connections')+connections.render()+
      '<div class="row">'+button('cloud-info',icon('Globe')+(data.cloud?.enabled?'Manage sync':'Set up Luma sync'))+
      button('dest-edit',icon('Settings')+'Saved destinations')+'</div>'
  }
  function grant(a,d){
    const existing=state().shares.find(s=>s.accountId===a.id && s.deviceId===d.id)
    modal('Share device',`<label for="grant-account">With</label><select id="grant-account">${peers().map(person=>`<option value="${person.id}" ${person.id===a.id?'selected':''}>${esc(person.name)}</option>`).join('')}</select>
      <label for="grant-device">Your device</label><select id="grant-device">${own().map(o=>`<option value="${o.id}" ${d.id===o.id?'selected':''}>${esc(o.name)}</option>`).join('')}</select>
      <strong>Allowed requests</strong>
      <div class="grant-grid">${d.capabilities.map(c=>`<label class="toggle"><input type="checkbox" name="allow" value="${c}" ${existing?.capabilities.includes(c)?'checked':''}>${esc(actions[c]?.[2]||c)}</label>`).join('')}</div>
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
    if(action==='people-add' || action==='people-edit') {
      modal(account?'Edit display name':'Add pool member',`<p>${account?'This changes the name shown in this pool.':'Create a local membership on this coordinator. Members start without access to your machines.'}</p>
        ${account?'':'<p class="meta">Next, send them a private link for their app or web workspace. They use their own web sign-in. You can share a device later in Machine pool.</p>'}
        <label for="account-name">Name</label><input id="account-name" maxlength="40" placeholder="Person’s name" value="${esc(account?.name)}">
        <div class="row">${button('people-commit',account?'Save name':'Add member','primary',person)}</div>`)
      $('#account-name').focus()
      return
    }
    if(action==='people-pair') return pairForm(person)
    if(action==='people-commit') {
      const data=await post('accounts',{op:account?'rename':'create',accountId:person,name:$('#account-name').value})
      close()
      if(!account) return pairForm(data.account.id)
      return
    }
    if(action==='people-remove') return confirmModal('Remove '+esc(account.name)+'?','This disconnects their devices and removes their shared clips, goals, schedules and permissions.','people-delete','Remove',person)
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
