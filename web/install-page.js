import {platforms} from '/builds.js'
import {assetRoot,macDiskImage,packages,releasePage,releasePrompt} from '/release.js'
import icons from '/icons.js'

const icon=name=>`<svg aria-hidden="true" viewBox="0 0 24 24">${icons[name]}</svg>`
const labels={macos:['Mac','Apple silicon','Laptop'],windows:['Windows','x64','Monitor'],
  'linux-x64':['Linux','x64','Monitor'],'linux-arm64':['Linux','Arm64','Monitor']}
function recommended(){
  const ua=navigator.userAgent
  if(!navigator.userAgentData?.mobile && !/Mobile/i.test(ua)){
    if(/Windows NT/i.test(ua)) return 'windows'
    if(/Linux/i.test(ua)) return /aarch64|arm64/i.test(ua)?'linux-arm64':'linux-x64'
  }
  return 'macos'
}

// Shared by the app, the signed-in workspace and the public download page.
// Only release information goes into copied text and QR codes.
export function installPage(host,{platform,privateAccess=false,pool}={}){
  if(host.querySelector('.install-grid')) return
  if(!document.getElementById('install-style')){
    const sheet=document.createElement('link')
    sheet.id='install-style'
    sheet.rel='stylesheet'
    sheet.href='/install-page.css'
    document.head.append(sheet)
  }
  const selected=Object.hasOwn(labels,platform)?platform:recommended()
  const link='data-release target="_blank" rel="noopener noreferrer"'
  host.innerHTML=`<h1>Install Luma</h1>
    <p class="install-intro">Choose the computer you’re setting up. Downloads come from the latest GitHub release.</p>
    <div class="install-grid">
      <section class="install-card" aria-label="Choose a download">
        <div class="install-choices" role="group" aria-label="Computer">
          ${Object.entries(labels).map(([key,[name,cpu,symbol]])=>`<button type="button" data-platform="${key}">${icon(symbol)}<span>${name}<small>${cpu}</small></span></button>`).join('')}
        </div>
        <div id="release-steps" aria-live="polite"><h2></h2><p></p><a id="download" ${link}>${icon('Download')}<span></span></a><ol></ol></div>
        <div class="install-actions">
          <button type="button" id="copy-prompt">${icon('Sparkles')}Copy AI prompt</button>
          <button type="button" id="review-prompt" aria-expanded="false" aria-controls="prompt">View prompt</button>
        </div>
        <pre id="prompt" tabindex="0" aria-label="Installation prompt" hidden></pre>
        <p role="status" id="install-status"></p>
      </section>
      <div class="install-side">
        <section class="install-card">
          <h2>On another device</h2><p>Share a download link. It won’t give anyone access to your machines.</p>
          <div class="install-actions"><button id="copy-release" type="button">${icon('Copy')}Copy link</button>
            <button id="show-qr" type="button" aria-controls="install-code" aria-expanded="false">${icon('QrCode')}<span>Show QR</span></button></div>
          <div id="install-code" hidden></div>
          <a id="link-release" href="${releasePage}" ${link}>Visit GitHub ${icon('ArrowUpRight')}</a>
          <p role="status" id="share-status"></p>
        </section>
        <section class="install-card"><h2>After installation</h2>
          <p>Keep Luma open on your main computer. Choose <b>Machines → + → My computer</b>. On the new computer, choose <b>I have a code</b> or <b>Connect to coordinator</b> on Windows.</p>
          ${pool?'<button id="install-pool" type="button">Constellation '+icon('ChevronRight')+'</button>':''}
          ${privateAccess?'<button type="button" data-do="link-private">Private network options</button>':''}
        </section>
      </div>
    </div>`
  const $=key=>host.querySelector('#'+key)
  const options=[...host.querySelectorAll('[data-platform]')]
  function preview(show){
    $('prompt').hidden=!show
    $('review-prompt').textContent=show?'Hide prompt':'View prompt'
    $('review-prompt').setAttribute('aria-expanded',String(show))
  }
  function choose(key){
    for(const button of options) button.setAttribute('aria-pressed',String(button.dataset.platform===key))
    const platform=platforms[key],disk=key==='macos',file=disk?macDiskImage:packages[key]
    const steps=$('release-steps')
    steps.querySelector('h2').textContent='Luma for '+platform.title
    steps.querySelector('p').textContent=platform.requirements
    $('download').href=assetRoot+file
    $('download').querySelector('span').textContent=disk?'Download DMG':platform.action
    const lines=['Download '+file+'.',...platform.steps.slice(0,2)]
    if(disk) lines[1]='Open the disk image, drag Luma to Applications, then eject the disk image.'
    steps.querySelector('ol').replaceChildren(...lines.map(line=>{
      const item=document.createElement('li')
      item.textContent=line
      return item
    }))
    $('prompt').textContent=releasePrompt(key,{dmg:true})
    $('prompt').scrollTop=0
    $('install-status').textContent=''
  }
  for(const button of options) button.onclick=()=>choose(button.dataset.platform)
  choose(selected)
  $('review-prompt').onclick=()=>preview($('prompt').hidden)
  if(pool) $('install-pool').onclick=pool
  async function copy(prompt){
    const value=prompt?$('prompt').textContent:releasePage
    const status=$(prompt?'install-status':'share-status')
    const valid=()=>host.isConnected && (!prompt || value===$('prompt').textContent)
    try{
      await navigator.clipboard.writeText(value)
      if(valid()) status.textContent=prompt?'AI prompt copied. Paste it on the new computer.':'Release link copied.'
    }catch{
      if(!valid()) return
      if(prompt) preview(true)
      status.textContent=prompt?'Select the prompt and copy it.':'Copy the address of the GitHub link.'
      $(prompt?'prompt':'link-release').focus()
    }
  }
  $('copy-prompt').onclick=()=>copy(true)
  $('copy-release').onclick=()=>copy(false)
  const code=$('install-code'),toggle=$('show-qr')
  toggle.onclick=()=>{
    const show=code.hidden
    code.hidden=!show
    toggle.setAttribute('aria-expanded',String(show))
    toggle.querySelector('span').textContent=show?'Hide QR':'Show QR'
    if(!show || code.querySelector('img')) return
    code.textContent='Preparing code…'
    const fail=()=>{code.textContent='QR unavailable. Copy the release link instead.'}
    try{
      const image=document.createElement('img')
      image.alt='Scan to visit the latest Luma release on GitHub'
      image.className='qr'
      image.onerror=fail
      image.src='/release-qr.png'
      code.replaceChildren(image)
    }catch{fail()}
  }
}

const standalone=document.querySelector('[data-public-install]')
if(standalone){
  if(location.search || location.hash) history.replaceState(null,'',location.pathname)
  const account=document.getElementById('install-account')
  if(account){
    if(location.protocol==='https:'){
      document.getElementById('install-workspace').href='/workspace'
      const link=document.getElementById('install-account-link')
      link.href='/#signin'
      link.textContent='Sign in or manage account'
    }
    const dismiss=e=>{if(!account.contains(e.target)) account.open=false}
    document.addEventListener('click',dismiss)
    document.addEventListener('focusin',dismiss)
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape' && account.open){
        account.open=false
        account.querySelector('summary').focus()
      }
    })
  }
  installPage(standalone,{platform:location.pathname.split('/')[2]})
}
