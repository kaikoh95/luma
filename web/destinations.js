// Per-sender rules only apply to effective capabilities supplied by the hub.
export const machines=state=>state.devices.filter(d=>d.platform!=='web')
export const labels={note:'Save a note',timer:'Start a timer',launch:'Open an app',browse:'Use a browser',open_url:'Open a link',clipboard:'Copy text',maps:'Search Maps',window:'Position a window',volume:'Change volume',reminder:'Add a reminder',shortcut:'Run a Shortcut'}
export function destinations({state,api,refresh,button,esc,icon,modal,$,toast,close}){
  const caption=d=>esc((d.shared?d.accountName+' · ':'')+d.name+' · '+(d.online?'Online':'Offline'))
  function show(action){
    const data=state(),rules=data.destinations||[]
    const devices=machines(data)
    const choices=Object.keys(labels).filter(k=>devices.some(d=>d.capabilities.includes(k)) || rules.some(rule=>rule.action===k))
    modal('Saved destinations',`<p>Always send an action from this device to one machine. The receiving machine still approves it. If it goes offline or loses permission, the request stops.</p>
      ${rules.length?`<div class="dest-rules">${rules.map(rule=>{
        const d=devices.find(d=>d.id===rule.target && d.capabilities.includes(rule.action))
        return `<button data-do="dest-edit" data-id="${esc(rule.action)}"><span>${esc(labels[rule.action])}</span><span class="cut">${d?caption(d):'Unavailable'}</span>${icon('ChevronRight')}</button>`
      }).join('')}</div>`:''}
      ${choices.length?`<label for="dest-action">Action</label><select id="dest-action">${choices.map(key=>`<option value="${key}" ${key===action?'selected':''}>${labels[key]}</option>`).join('')}</select>
      <div id="dest-editor"></div>`:'<p class="setup-notice">Pair an installed app with your account or ask its owner to share an action.</p>'}`)
    if(!choices.length) return
    const draw=()=>{
      const key=$('#dest-action').value
      const selected=rules.find(r=>r.action===key)
      const eligible=devices.filter(d=>d.capabilities.includes(key))
      $('#dest-editor').innerHTML=`<label for="dest-machine">Only on</label>
        <select id="dest-machine">${selected && !eligible.some(d=>d.id===selected.target)?'<option value="">Unavailable</option>':''}${eligible.map(d=>`<option value="${esc(d.id)}" ${selected?.target===d.id?'selected':''}>${caption(d)}</option>`).join('')}</select>
        <p class="meta schedule-note">Saving cancels pending requests for this action on other machines. Existing plans keep their reviewed targets.</p>
        <div class="row">${eligible.length?button('dest-save','Save destination','primary'):''}${selected?button('dest-remove','Remove','danger'):''}</div>`
    }
    $('#dest-action').onchange=draw
    draw()
  }
  return async(action,id)=>{
    if(action==='dest-edit') return show(id)
    const target=action==='dest-remove'?'':$('#dest-machine').value
    if(action!=='dest-remove' && !target) throw new Error('Choose a machine first.')
    await api('destinations',{action:$('#dest-action').value,target})
    close()
    await refresh(true)
    toast(target?'Saved destination':'Destination removed')
  }
}
