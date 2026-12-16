import {packages,releasePage,releasePrompt} from './release.js'
import {setupSteps,setupText,onboardingPrompt,privacy,troubleshooting,privateInstaller} from './tailscale-setup.js'
import {platforms,valid} from './builds.js'
// Installed machines and browser profiles have independent invitations.
export function connectionControls({state,button,esc,icon,modal,confirmModal,close,post,api,toast,$,pairForm,copy,createInvite}) {
  function render() {
    const {linkedMac:mac,webOrigin}=state()
    return `<section class="machines">
      <button data-do="link-access"><span class="tile teal">${icon('Download')}</span><span class="flex"><b>Install on another device</b><span class="meta">${webOrigin?'Private Tailscale link active':'GitHub releases and AI setup prompts'}</span></span>${icon('ChevronRight')}</button>
      <button data-do="link-mac"><span class="tile blue">${icon('Laptop')}</span><span class="flex"><b>${mac?'Linked coordinator · '+esc(mac.accountName):'Join another coordinator'}</b><span class="meta">${mac?esc(mac.name)+' · '+(mac.online?'Online':'Offline'):'Use an app invitation from its owner'}</span></span>${icon('ChevronRight')}</button>
    </section>`
  }
  const github=()=>`<a class="btn primary" id="link-release" href="${releasePage}" target="_blank" rel="noopener noreferrer">Visit GitHub${icon('ArrowUpRight')}</a>`
  const back=action=>button('link-access','Back','',action)
  async function access(restore) {
    modal('Install on another device','<div class="meta" id="private-check">Checking download options…</div>')
    const check=$('#private-check')
    const info=await api('browser/status')
    if(!check.isConnected || !$('#dialog').open) return
    const enabled=info.enabled,origin=info.origin
    const data=state()
    const address=enabled?origin+'/install':''
    modal('Install on another device',`<div class="row">${icon('Download')}<b>GitHub Releases</b></div>
      <p class="schedule-note">Download for macOS, Windows or Linux. No VPN or sign-in needed.</p>
      <div class="release-actions">${github()}${button('link-release-qr',icon('QrCode')+'Show QR')}
        ${button('link-release-prompt',icon('Sparkles')+'AI prompt')}${button('link-release-steps',icon('ListChecks')+'Install steps')}</div>
      <div class="row">${button('people-pair','Pair installed app','',data.account.id)}</div>
      <hr><div class="row">${icon('ShieldCheck')}<b>Optional private access</b></div>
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
    const trigger=[...$('#dialog').querySelectorAll('.release-actions button')].find(el=>el.dataset.do===restore)
    ;(trigger || $('#link-release')).focus({preventScroll:true})
  }
  function installation(action,pointer){
    const prompt=action==='link-release-prompt'
    modal(prompt?'AI setup prompt':'Install steps',`
      ${prompt?'<p>Review the prompt, then copy it to your AI assistant on the new computer.</p>':''}
      <label for="release-platform">New computer</label>
      <select id="release-platform">${prompt?'<option value="">Any supported computer</option>':''}
        ${Object.entries(platforms).map(([key,p])=>`<option value="${key}">${esc(p.title)}</option>`).join('')}</select>
      ${prompt?'<div class="release-preview prompt-preview" tabindex="0" role="region" aria-label="Installation prompt"></div>':'<div id="release-steps"></div>'}
      <div class="row">${prompt?button('link-release-copy',icon('Copy')+'Copy AI prompt','primary'):github()}${back(action)}</div>`)
    const source=$('#release-platform')
    const draw=()=>{
      $('#modal-error').textContent=''
      const key=source.value
      if(prompt){
        const preview=$('.release-preview')
        preview.textContent=releasePrompt(key)
        preview.scrollTop=0
      }else{
        const platform=platforms[key]
        const steps=['Visit GitHub and download '+packages[key]+' from Assets. Check the file against SHA256SUMS.',...platform.steps]
        $('#release-steps').innerHTML=`<p class="schedule-note">${esc(platform.requirements)}</p>
          <ol class="setup-list">${steps.map(step=>'<li>'+esc(step)+'</li>').join('')}</ol>`
      }
    }
    source.onchange=draw
    draw()
    source.toggleAttribute('data-quiet-focus',pointer)
    source.focus({preventScroll:true})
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
      <div class="row">${button('link-access','Back to downloads')}</div>`)
    const draw=()=>{
      const prefs=options()
      $('#guide-body').innerHTML=`${privateInstaller(prefs.origin)?'':'<p class="setup-notice">On this machine, connect Tailscale and enable private web access in Install on another device. Copy again to include the private address.</p>'}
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
  async function command(action,id,pointer=false){
    const {linkedMac:mac,webOrigin,accounts}=state()
    if(action==='link-release-prompt' || action==='link-release-steps') return installation(action,pointer)
    if(action==='link-release-copy'){
      const preview=$('.release-preview'),text=preview.textContent
      return copy(text,()=>preview.isConnected && $('#dialog').open && preview.textContent===text)
    }
    if(action==='link-release-qr'){
      const trigger=$('.release-actions [data-do=link-release-qr]')
      const {qr}=await api('browser/release-qr')
      if(!trigger?.isConnected || !$('#dialog').open) return
      modal('Get Luma from GitHub',`<div class="center"><p>Scan to choose a download for your computer.</p><img class="qr" alt="Public GitHub Release" src="${qr}"></div>
      <div class="row">${github()}${back(action)}</div>`)
      return $('#link-release').focus({preventScroll:true})
    }
    if(action==='link-guide') return guide()
    if(action==='link-steps'||action==='link-prompt'){
      const prefs=options()
      await copy(action==='link-steps'?setupText(prefs):onboardingPrompt(prefs))
      if($('#setup-copied') && prefs.platform===$('#setup-platform')?.value){
        $('#modal-error').textContent=''
        $('#setup-copied').textContent=action==='link-steps'?'Setup instructions copied':'Installation prompt copied'
      }
      return
    }
    if(action==='link-access') return access(id)
    if(action==='link-qr'){
      const {qr}=await api('browser/qr')
      return modal('Download Luma',`<div class="center"><p>Scan from a device on Tailscale.</p><img class="qr" alt="Private install page" src="${qr}">
        <p class="meta">This code opens the download page. It does not sign you in.</p></div><div class="row">${button('link-copy','Copy install link','primary')}${button('link-access','Back')}</div>`)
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
      modal('Link a browser',`<p>Sign in once per browser profile for up to 30 days. You can revoke each profile here in Machine pool. For native controls, pair the installed app instead.</p>
        <label for="pair-account">Link to account</label>
        <select id="pair-account">${accounts.map(a=>`<option value="${a.id}" ${a.id===id?'selected':''}>${esc(a.name)} · ${a.role==='owner'?'Owner':'Member'}</option>`).join('')}</select>
        <p class="meta schedule-note">Only use a trusted browser on Tailscale. This link grants access to your account and expires in five minutes.</p>
        <div class="row">${button('link-invite','Create browser invite','primary')}${button('link-access','Back')}</div>`)
      return
    }
    if(action==='link-invite') return createInvite(true)
    if(action==='link-mac'){
      if(mac) return modal('Linked coordinator',`<p>This machine is linked to ${esc(mac.accountName)} as ${esc(mac.name)}. Open the linked workspace to send and approve actions, run goals and manage that account’s clipboard.</p>
        <div class="private-url">${esc(mac.host)} · ${mac.online?'Online':'Offline'}</div>
        <p>The pool owner ${mac.hostGoals?'can':'cannot'} run goals with this machine’s available AI providers and their existing permissions. Results return to the owner.</p>
        <div class="row">${button('link-goals',mac.hostGoals?'Stop hosting goals':'Allow owner goals')}</div>
        <div class="row">${button('link-open','Open linked workspace','primary')}${button('link-unpair','Disconnect','danger')}</div>
        ${mac.online?'':`<div class="row">${button('link-forget','Forget offline link')}</div>`}`)
      return modal('Join another coordinator',`<p>Paste the one-time app link from your coordinator or web workspace. Only join a coordinator whose owner you trust.</p>
        <p class="meta">Direct desktop pairing starts shared clipboard history. Supported Mac and Windows apps automatically share future copies, including files, with this account. Earlier and protected copies are skipped. Sensitive information can still be shared. Manage sync in Clipboard.</p>
        <label for="link-name">Name for this machine</label>
        <input id="link-name" maxlength="60" placeholder="Studio computer" autocomplete="off">
        <label for="link-code">Private app invitation</label>
        <input id="link-code" type="password" autocomplete="off" spellcheck="false" maxlength="1024" placeholder="luma://pair?…">
        <p class="meta">The coordinator receives supported actions, resource usage and app names. Your history stays separate.</p>
        <label><input id="link-goals" type="checkbox"> Allow the pool owner to run goals with this machine’s AI providers</label>
        <p class="meta">Share available provider names and goal results. Agents use their existing access on this computer. Only enable this for a coordinator you trust.</p>
        <div class="row">${button('link-connect','Join coordinator','primary')}${button('close','Cancel')}</div>`)
    }
    if(action==='link-connect'){
      await post('linked/pair',{name:$('#link-name').value.trim(),link:$('#link-code').value.trim(),
        ...($('#link-goals').checked?{hostGoals:true}:{})})
      close()
      return command('link-open')
    }
    if(action==='link-goals' && mac){
      await post('linked/host-goals',{id:mac.id,enabled:!mac.hostGoals})
      close()
      return toast(mac.hostGoals?'Stopped hosting goals':'Owner goals enabled')
    }
    if(action==='link-open') {location.assign('/linked');return}
    if(action==='link-unpair'||action==='link-forget') return confirmModal('Disconnect this machine?',action==='link-forget'?
      'This removes the saved link from this machine. The coordinator’s owner should revoke the old device in Machine pool.':
      'This removes the device and its linked goals and schedules on the other coordinator. Your local work stays here.',
      action==='link-forget'?'link-drop':'link-remove','Disconnect')
    if(action==='link-remove'||action==='link-drop'){
      await post('linked/'+(action==='link-drop'?'forget':'unpair'),{})
      close();toast('Machine disconnected')
    }
  }
  return {render,command}
}
