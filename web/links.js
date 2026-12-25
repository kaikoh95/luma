import {go} from './local-key.js'
import {setupSteps,setupText,onboardingPrompt,privacy,troubleshooting,privateInstaller} from './tailscale-setup.js'
import {platforms,valid} from './builds.js'
// Accept typing and pasting. The hub validates and redeems the original input.
export const validPairingCode=value=>typeof value==='string' && value.length<=1024 && /^[0-9A-HJKMNP-TV-Z]{24}$/i.test(value.replace(/[\s-]/g,''))
// Installed machines and browser profiles have independent invitations.
export function connectionControls({state,button,esc,icon,modal,confirmModal,close,post,api,toast,$,canJoin,copy,createInvite,canMove,move}) {
  // Change coordinator has this one entry, beside Resource settings, and only the owner on the coordinator sees it.
  const moveEntry=()=>canMove?.()?
    '<button class="btn" data-do="link-move" aria-haspopup="dialog">Change coordinator</button>':''
  function render() {
    const {linkedMac:mac,webOrigin}=state()
    return `<section class="machines">
      <button data-do="install"><span class="tile teal">${icon('Download')}</span><span class="flex"><b>Install on another device</b><span class="meta">${webOrigin?'Private Tailscale link active':'GitHub releases and AI setup prompts'}</span></span>${icon('ChevronRight')}</button>
      <button data-do="link-mac"><span class="tile blue">${icon('Laptop')}</span><span class="flex"><b>${mac?'Manage connection · '+esc(mac.accountName):'I have a code'}</b><span class="meta">${mac?esc(mac.name)+' · '+(mac.online?'Online':'Offline'):'Connect this computer with a code or private link'}</span></span>${icon('ChevronRight')}</button>
    </section>`
  }
  async function access(){
    modal('Private network options','<div class="meta" id="private-check">Checking private access…</div>')
    const check=$('#private-check')
    const info=await api('browser/status')
    if(!check.isConnected || !$('#dialog').open) return
    const enabled=info.enabled,origin=info.origin
    const address=enabled?origin+'/install':''
    modal('Private network options',`<p>Use Tailscale for a private download mirror or invited browser access.</p>
      <div class="row">${button('link-guide','Set up Tailscale')}</div>
      ${enabled?`<p class="meta schedule-note">Visit this address on a connected device. Anyone your Tailscale rules allow on port 9443 can download the builds. A private invitation is required for account access.</p>
        <div class="private-url">${esc(address)}</div>
        <div class="row">${button('link-copy',icon('Copy')+'Copy install link','primary')}${button('link-qr',icon('QrCode')+'Show QR')}</div>
        <div class="row">${button('link-browser','Link browser')}</div>
        <p class="meta schedule-note">The numeric address stays inside Tailscale. Its tunnel encrypts traffic. Browsers see HTTP and can restrict clipboard access and downloads.</p>
        <div class="row">${button('link-stop','Turn off web access','danger')}</div>`:
        `<p class="meta schedule-note">${esc(info.reason)||'Allow the download page and invited browsers on your private Tailscale address. No public DNS or certificate request. Access resumes when Luma restarts.'}</p>
        ${info.available?`<div class="private-url">${esc(origin)}</div>
        <div class="row">${button('link-start','Enable private web access','primary',origin)}</div>`:''}`}`)
  }
  let files=[]
  const options=()=>{
    const platform=$('#setup-platform')?.value
    return {origin:state().webOrigin,audience:$('#setup-audience')?.value,platform,file:files.find(f=>f.platform===platform)}
  }
  function guide(){
    modal('Set up Tailscale',`<p>Send these steps to the new device before it can reach your coordinator.</p>
      <div class="setup-grid">
        <div><label for="setup-audience">For</label><select id="setup-audience"><option value="personal">My devices</option><option value="guest">Another person</option></select></div>
        <div><label for="setup-platform">Installing on</label><select id="setup-platform"><option value="">Any computer</option>${Object.entries(platforms).map(([key,p])=>`<option value="${key}">${p.title}</option>`).join('')}</select></div>
      </div>
      <div class="row setup-buttons">${button('link-steps',icon('Copy')+'Copy steps')}${button('link-prompt',icon('Sparkles')+'Copy AI prompt','primary')}</div>
      <div role="status" id="setup-copied"></div>
      <div id="guide-body"></div>
      <div class="row">${button('link-private','Back to private access')}</div>`)
    const draw=()=>{
      const prefs=options()
      $('#guide-body').innerHTML=`${privateInstaller(prefs.origin)?'':'<p class="setup-notice">On this machine, connect Tailscale and enable private web access in Private network options. Copy again to include the private address.</p>'}
      ${prefs.audience==='guest'?'<p class="setup-notice">Create a separate Luma account. If needed, use Machines → Share in Tailscale to send a private, one-use machine invite. Check which services your network permits first.</p>':''}
      <ol class="setup-list">${setupSteps(prefs).map(s=>'<li>'+esc(s)+'</li>').join('')}</ol>
      <details><summary>Preview AI prompt</summary><p class="prompt-preview">${esc(onboardingPrompt(prefs))}</p></details>
      <details><summary>Connection help</summary><p>${esc(troubleshooting)} ${esc(privacy)}</p></details>`
    }
    const source=$('#setup-platform')
    source.onchange=$('#setup-audience').onchange=()=>{$('#setup-copied').textContent='';draw()}
    files=[]
    draw()
    fetch('/releases/manifest.json',{credentials:'omit',cache:'no-store',redirect:'error'}).then(r=>r.json()).then(result=>{
      if(source.isConnected && Array.isArray(result.files)){files=result.files.filter(valid);if(source.value) draw()}
    }).catch(()=>{}) // The written instructions still work before a build is staged.
  }
  async function command(action,id){
    const {linkedMac:mac,webOrigin,accounts}=state()
    if(action==='link-guide') return guide()
    if(action==='link-move') return move()
    if(action==='link-steps'||action==='link-prompt'){
      const prefs=options()
      await copy(action==='link-steps'?setupText(prefs):onboardingPrompt(prefs))
      if($('#setup-copied') && prefs.platform===$('#setup-platform')?.value){
        $('#modal-error').textContent=''
        $('#setup-copied').textContent=action==='link-steps'?'Setup instructions copied':'Installation prompt copied'
      }
      return
    }
    if(action==='link-private') return access()
    if(action==='link-qr'){
      const {qr}=await api('browser/qr')
      return modal('Download Luma',`<div class="center"><p>Scan from a device on Tailscale.</p><img class="qr" alt="Private install page" src="${qr}">
        <p class="meta">This code opens the download page. It does not sign you in.</p></div><div class="row">${button('link-copy','Copy install link','primary')}${button('link-private','Back')}</div>`)
    }
    if(action==='link-copy') {
      if(!webOrigin) throw new Error('Start private access first.')
      return copy(webOrigin+'/install')
    }
    if(action==='link-stop') return confirmModal('Turn off private web access?','The install link and connected browsers will be offline. Native device links and the owner dashboard will keep working.','link-off','Turn off')
    if(action==='link-start'||action==='link-off'){
      await post('browser/access',{enabled:action==='link-start',origin:id})
      return access()
    }
    if(action==='link-browser'){
      if(!webOrigin) return access()
      const recipients=id?accounts.filter(a=>a.id===id):accounts
      if(!recipients.length) throw Error('Select a current member in Constellation.')
      modal('Link a browser',`<p>Sign in once per browser profile for up to 30 days. You can revoke each profile in Constellation. For native controls, pair the installed app instead.</p>
        <label for="pair-account">Link to account</label>
        <select id="pair-account">${recipients.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} · ${a.role==='owner'?'Owner':'Member'}</option>`).join('')}</select>
        <p class="meta schedule-note">Only use a trusted browser on Tailscale. This link grants access to your account and expires in five minutes.</p>
        <div class="row">${button('link-invite','Create browser invite','primary')}${button('link-private','Back')}</div>`)
      return
    }
    if(action==='link-invite') return createInvite(true)
    if(action==='link-mac'){
      if(mac) return modal('Linked coordinator',`<p>This machine is linked to ${esc(mac.accountName)} as ${esc(mac.name)}. Open the linked workspace to send and approve actions, run goals and manage that account’s clipboard.</p>
        <div class="private-url">${esc(mac.host)} · ${mac.online?'Online':'Offline'}</div>
        <p>${mac.hostGoals?'AI sharing is on for this connection.':'AI sharing is off.'} With AI sharing, the Constellation owner can run chats and goals using this computer’s providers and permissions, review browser actions and take over public task tabs.</p>
        <div class="row" data-actions>${button('link-goals',mac.hostGoals?'Stop sharing AI':'Share this computer’s AI')}</div>
        <div class="row" data-actions>${button('link-open','Open linked workspace','primary')}${button('link-unpair','Disconnect','danger')}</div>
        ${mac.online?'':`<div class="row" data-actions>${button('link-forget','Forget offline link')}</div>`}`)
      const computer=state().devices.find(d=>d.id===state().self)
      modal('I have a code',`<div id="link-panel" class="sync-setup">
        <p id="link-hint">On the other computer or in the portal, select <b>+</b> beside <b>Machines</b> in Luma.</p>
        <label for="link-code">Pairing code or private link</label>
        <div class="pair-entry">
          <input id="link-code" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="1024" aria-describedby="link-hint" placeholder="Type or paste here">
          <button id="link-visibility" type="button" aria-controls="link-code">Show</button>
        </div>
        <label for="link-name">Computer name</label>
        <input id="link-name" maxlength="60" value="${esc(computer?.name)}" placeholder="Studio computer" autocomplete="off">
        <p>Connect only to someone you trust. Pairing shares app names, actions and resource use. Direct links can enable shared clipboard history, including files.</p>
        <p class="sync-hint" id="goals-access"><b>Connect with AI</b> lets the Constellation owner run chats and goals with this computer’s AI permissions, see providers and results, approve browser actions and take over public task tabs. Change this later in Manage connection.</p>
<label class="check"><input type="checkbox" id="link-mine" checked> This is my computer: it can then see and use this Mac.</label>
        <div class="row">${button('link-connect','Connect only','primary')}${button('link-connect-ai','Connect with AI')}</div></div>`)
      const code=$('#link-code'),toggle=$('#link-visibility')
      $('#dialog [data-do=link-connect-ai]').setAttribute('aria-describedby','goals-access')
      toggle.onclick=()=>{
        const reveal=code.type==='password'
        code.type=reveal?'text':'password'
        toggle.textContent=reveal?'Hide':'Show'
      }
      code.focus({preventScroll:true})
      $('#link-panel').onkeydown=e=>{
        if(e.key==='Enter' && !e.isComposing && (e.target.id==='link-code'||e.target.id==='link-name')){
          e.preventDefault()
          if(!e.repeat) $('#dialog [data-do=link-connect]').click()
        }
      }
      return
    }
    if(action==='link-connect' || action==='link-connect-ai'){
      const field=$('#link-code'),name=$('#link-name')?.value.trim(),link=field?.value.trim()
      if(field?.disabled) return
      if(mac || !field || !canJoin()) throw Error('Check your connection and reopen Constellation.')
      if(!link.startsWith('luma://pair?') && !validPairingCode(link)){
        field.focus()
        return toast('Enter all six groups of your pairing code or paste a private Luma link.')
      }
      if(!name){$('#link-name').focus();return toast('Enter a name for this computer.')}
      const controls=$('#dialog').querySelectorAll('.sync-setup input,.sync-setup button,.luma-modal-foot button')
      const hostGoals=action==='link-connect-ai'
      for(const control of controls) control.disabled=true
      field.type='password'
      $('#link-visibility').textContent='Show'
      $('#modal-error').textContent=''
      const connect=$('#dialog [data-do='+action+']'),label=connect.textContent
      connect.textContent='Connecting…'
      try{
        await post('linked/pair',{name,link,mine:$('#link-mine')?.checked===true,...(hostGoals?{hostGoals:true}:{})})
      }catch(error){
        if(!field.isConnected || !$('#dialog').open || !canJoin()) return
        for(const control of controls) control.disabled=false
        connect.textContent=label
        field.focus()
        throw error
      }
      if(!field.isConnected || !$('#dialog').open || !canJoin()) return
      close()
      return command('link-open')
    }
    if(action==='link-goals' && mac){
      await post('linked/host-goals',{id:mac.id,enabled:!mac.hostGoals})
      close()
      return toast(mac.hostGoals?'AI sharing stopped':'AI sharing enabled')
    }
    if(action==='link-open') return go('/linked')
    // What the coordinator's owner paired while driving this screen loses full control with the link.
    const also=Object.entries(state().pairedBy??{}).find(([id])=>id.startsWith('linked:'))?.[1]
    const stops=()=>also?'Full control also stops for '+esc(also.join(', '))+', paired from there. They stay paired. ':''
    if(action==='link-unpair'||action==='link-forget') return confirmModal('Disconnect this machine?',stops()+(action==='link-forget'?
      'This removes the saved link from this machine. The owner should revoke the old device in Constellation.':
      'This removes the device and its linked goals and schedules on the other coordinator. Your local work stays here.'),
      action==='link-forget'?'link-drop':'link-remove','Disconnect')
    if(action==='link-remove'||action==='link-drop'){
      await post('linked/'+(action==='link-drop'?'forget':'unpair'),{})
      close();toast('Machine disconnected')
    }
  }
  return {render,moveEntry,command}
}
