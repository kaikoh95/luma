// The local admin manages membership. Permissions to actually send actions are separate.
import {ownerRow} from './live-sessions.js'

export function accountsPanel({state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,actions,listTitle,deviceIcon,pairForm}) {
  const byId=id=>state().accounts.find(a=>a.id===id)
  // People draws itself in the empty element; what stands under it is of a linked coordinator.
  function render(){
    const data=state(),host=data.assistance?.hostAvailable??data.assistance?.available,upstream=data.assistance?.upstream
    const directCount=(data.assistance?.trustedCount||0)-Number(!!upstream?.trusted)
    return '<div id="people-panel"></div>'+
      (host && upstream && !upstream.own?`<section class="intro-panel">
        <strong>Linked account · Screen control</strong>
        <p>Choose how your linked account can access this screen.</p>
        <button class="account-device screen-access" data-do="assist-upstream" ${upstream.enabled || data.linkedMac?.online?'':'disabled'}>
          ${icon('Monitor')}<span class="cut">${esc(data.linkedMac?.accountName||'Linked account')}${data.linkedMac?.online?'':' · Offline'}</span>
          <span class="flex"></span><b>${upstream.trusted?'Full control':upstream.enabled?'Ask each time':'Off'}</b>${icon('ChevronRight')}</button></section>`:'')+
      (upstream?.terminalAvailable && !upstream.own?`<section class="intro-panel">
        <strong>Linked account · tmux access</strong>
        <p>Allow the linked account owner to manage terminals on this machine without sharing its screen.</p>
        <button class="account-device screen-access" data-do="assist-terminal-access" ${upstream.terminalDirect || data.linkedMac?.online?'':'disabled'}>
          ${icon('Monitor')}<span class="cut">${esc(data.linkedMac?.accountName||'Linked account')}${data.linkedMac?.online?'':' · Offline'}</span>
          <span class="flex"></span><b>${upstream.terminalDirect?'Allowed':'Off'}</b>${icon('ChevronRight')}</button></section>`:'')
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
      const title=portal?'Disconnect portal access?':web?'Disconnect private browser?':'Disconnect machine?'
      const scope=portal?'Every browser using this portal link for <b>'+esc(account.name)+'</b> will lose access to this Constellation. Synced web chats for this link will be removed.':
        web?'Only the private browser <b>'+esc(d.name)+'</b> will lose access.':
        'Requests and clipboard sync will stop for <b>'+esc(d.name)+'</b>. Files already on the machine stay there.'
      const help=portal?'<br><br>To leave just one browser, choose <b>Sign out</b> in that browser instead.':''
      const also=data.pairedBy?.[d.id]
      const stops=also?' Full control also stops for '+esc(also.join(', '))+', which it paired. They stay paired.':''
      return confirmModal(title,scope+stops+' Linked goals, schedules and pending requests will be removed.'+help,
        'people-confirm-disconnect',portal?'Disconnect portal':'Disconnect',id)
    }
    if(action==='people-pair') return pairForm(person)
  }
  return {render,command}
}
