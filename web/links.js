import {releasePage,releasePrompt} from './release.js'
import {setupSteps,setupText,onboardingPrompt,privacy,troubleshooting,privateInstaller} from './tailscale-setup.js'
import {platforms,valid,comingSoon} from './builds.js'
// Installed machines and browser profiles have independent invitations.
export function connectionControls({state,button,esc,icon,modal,confirmModal,close,post,api,toast,$,pairForm,copy,createInvite}) {
  function render() {
    const {linkedMac:mac,webOrigin}=state()
    return `<section class="machines">
      <button data-do="link-access"><span class="tile teal">${icon('Download')}</span><span class="flex"><b>Install on another device</b><span class="meta">${webOrigin?'Private Tailscale link active':'GitHub releases and AI setup prompts'}</span></span>${icon('ChevronRight')}</button>
      <button data-do="link-mac"><span class="tile blue">${icon('Laptop')}</span><span class="flex"><b>${mac?'Linked coordinator · '+esc(mac.accountName):'Join another coordinator'}</b><span class="meta">${mac?esc(mac.name)+' · '+(mac.online?'Online':'Offline'):'Use an app invitation from its owner'}</span></span>${icon('ChevronRight')}</button>
    </section>`
  }
  async function access() {
    modal('Install on another device','<div class="meta" id="private-check">Checking download options…</div>')
    const info=await api('browser/status')
    if(!$('#private-check') || !$('#dialog').open) return
    const enabled=info.enabled,origin=info.origin
    const data=state()
    const address=enabled?origin+'/install':''
    modal('Install on another device',`<div class="row">${icon('Download')}<b>GitHub Releases</b></div>
      <p class="schedule-note">Download for macOS, Windows or Linux. No VPN or sign-in needed. iOS and Android are coming soon.</p>
      <div class="row">${button('link-release',icon('Link2')+'Copy GitHub link','primary')}${button('link-release-qr',icon('QrCode')+'Show QR')}</div>
      <div class="row">${button('link-release-prompt',icon('Sparkles')+'Copy AI prompt')}<a class="btn" id="local-install" href="/install" target="_blank" rel="noopener noreferrer">${icon('Download')}Install steps</a></div>
      <details class="release-preview"><summary>Review installation prompt</summary><p class="prompt-preview">${esc(releasePrompt())}</p></details>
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
        <div><label for="setup-platform">Installing on</label><select id="setup-platform"><option value="">Any computer</option>${Object.entries(platforms).map(([key,p])=>`<option value="${key}">${p.title}</option>`).join('')}${Object.entries(comingSoon).map(([key,title])=>`<option value="${key}">${title} · Coming soon</option>`).join('')}</select></div>
      </div>
      <div class="row setup-buttons">${button('link-steps',icon('Copy')+'Copy steps')}${button('link-prompt',icon('Sparkles')+'Copy AI prompt','primary')}</div>
      <div role="status" id="setup-copied"></div>
      <div id="guide-body"></div>
      <div class="row">${button('link-access','Back to downloads')}</div>`)
    const draw=()=>{
      const prefs=options()
      const upcoming=Object.hasOwn(comingSoon,prefs.platform)
      $('.setup-buttons').hidden=upcoming
      if(upcoming){
        $('#guide-body').textContent=comingSoon[prefs.platform]+' · Coming soon'
        return
      }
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
  async function command(action,id){
    const {linkedMac:mac,webOrigin,accounts}=state()
    if(action==='link-release') return copy(releasePage)
    if(action==='link-release-prompt') return copy(releasePrompt())
    if(action==='link-release-qr'){
      const {qr}=await api('browser/release-qr')
      return modal('Get Luma from GitHub',`<div class="center"><p>Scan to choose your platform. Pair later on Wi-Fi.</p><img class="qr" alt="Public GitHub Release" src="${qr}"></div>
      <div class="row">${button('link-release','Copy GitHub link','primary')}${button('link-access','Back')}</div>`)
    }
    if(action==='link-guide') return guide()
    if(action==='link-steps'||action==='link-prompt'){
      const prefs=options()
      if(Object.hasOwn(comingSoon,prefs.platform)) return
      await copy(action==='link-steps'?setupText(prefs):onboardingPrompt(prefs))
      if($('#setup-copied') && prefs.platform===$('#setup-platform')?.value){
        $('#modal-error').textContent=''
        $('#setup-copied').textContent=action==='link-steps'?'Setup instructions copied':'Installation prompt copied'
      }
      return
    }
    if(action==='link-access') return access()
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
      modal('Link a browser',`<p>Sign in once per browser profile for up to 30 days. You can revoke each profile here in Accounts. For native controls, pair the installed app instead.</p>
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
        <div class="row">${button('link-open','Open linked workspace','primary')}${button('link-unpair','Disconnect','danger')}</div>
        ${mac.online?'':`<div class="row">${button('link-forget','Forget offline link')}</div>`}`)
      return modal('Join another coordinator',`<p>Use <b>Pair device</b> on the coordinator hosting your account. Paste its one-use app invitation here. Only join a coordinator whose owner you trust.</p>
        <p class="meta">Direct desktop pairing starts shared clipboard history. Supported Mac and Windows apps automatically share future copies, including files, with this account. Earlier and protected copies are skipped. Sensitive information can still be shared. Manage sync in Clipboard.</p>
        <label for="link-name">Name for this machine</label>
        <input id="link-name" maxlength="60" placeholder="Studio computer" autocomplete="off">
        <label for="link-code">Private app invitation</label>
        <input id="link-code" type="password" autocomplete="off" spellcheck="false" maxlength="1024" placeholder="luma://pair?…">
        <p class="meta">The coordinator receives this machine’s supported actions, resource usage and any available app names. Incoming actions need your approval. Your local history stays separate.</p>
        <div class="row">${button('link-connect','Join coordinator','primary')}${button('close','Cancel')}</div>`)
    }
    if(action==='link-connect'){
      await post('linked/pair',{name:$('#link-name').value.trim(),link:$('#link-code').value.trim()})
      close()
      return command('link-open')
    }
    if(action==='link-open') {location.assign('/linked');return}
    if(action==='link-unpair'||action==='link-forget') return confirmModal('Disconnect this machine?',action==='link-forget'?
      'This removes the saved link from this machine. The coordinator’s owner should revoke the old device in Accounts.':
      'This removes the device and its linked goals and schedules on the other coordinator. Your local work stays here.',
      action==='link-forget'?'link-drop':'link-remove','Disconnect')
    if(action==='link-remove'||action==='link-drop'){
      await post('linked/'+(action==='link-drop'?'forget':'unpair'),{})
      close();toast('Machine disconnected')
    }
  }
  return {render,command}
}
