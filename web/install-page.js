import {discoveryStep} from '/builds.js'
import {assetRoot,releaseBuild,releasePage,releasePrompt,phoneSetup,installOrigin} from '/release.js'
import icons from '/icons.js'

const icon=name=>`<svg aria-hidden="true" viewBox="0 0 24 24">${icons[name]}</svg>`
const labels={macos:['Mac','Apple silicon','Laptop'],windows:['Windows','x64','Monitor'],
  'linux-x64':['Linux','x64','Monitor'],'linux-arm64':['Linux','Arm64','Monitor'],
  ios:['iOS','iPhone','Smartphone'],android:['Android','Phone','Smartphone']}
function recommended(){
  const ua=navigator.userAgent
  if(/Android/i.test(ua)) return 'android'
  if(/iPhone|iPad|iPod/i.test(ua) || /Macintosh/i.test(ua) && navigator.maxTouchPoints>1) return 'ios'
  if(!navigator.userAgentData?.mobile && !/Mobile/i.test(ua)){
    if(/Windows NT/i.test(ua)) return 'windows'
    if(/Linux/i.test(ua)) return /aarch64|arm64/i.test(ua)?'linux-arm64':'linux-x64'
  }
  return 'macos'
}

// Shared by the app, the signed-in workspace and the public download page.
// Only public installation information goes into copied text and QR codes.
export function installPage(host,{platform,privateAccess=false,pool,beams}={}){
  if(host.querySelector('.install-grid')) return
  if(!document.getElementById('install-style')){
    const sheet=document.createElement('link')
    sheet.id='install-style'
    sheet.rel='stylesheet'
    sheet.href='/install-page.css'
    document.head.append(sheet)
  }
  const link='data-release target="_blank" rel="noopener noreferrer"'
  host.innerHTML=`${pool?'<div class="library-head"><h1>Install Luma</h1></div>':'<h1>Install Luma</h1>'}
    <p class="install-intro">Download Luma for desktop or build and sign the phone app.</p>
    <div class="install-grid">
      <section class="install-card" aria-label="Installation steps">
        <div class="install-choices" role="group" aria-label="Device">
          ${Object.entries(labels).map(([key,[name,cpu,symbol]])=>`<button type="button" data-platform="${key}">${icon(symbol)}<span>${name}<small>${cpu}</small></span></button>`).join('')}
        </div>
        <div id="release-steps" aria-live="polite">
          <h2></h2><p></p>
          <a id="download" ${link}>${icon('Download')}<span></span></a>
          <ol></ol>
          <a id="phone-source" ${link} hidden>View source on GitHub ${icon('ArrowUpRight')}</a>
        </div>
        <div id="phone-agent" hidden><h3>Install with an agent</h3><p></p></div>
        <div class="install-actions">
          <button type="button" id="copy-prompt">${icon('Sparkles')}Copy AI prompt</button>
          <button type="button" id="review-prompt" aria-expanded="false" aria-controls="prompt">View prompt</button>
        </div>
        <pre id="prompt" tabindex="0" aria-label="Installation prompt" hidden></pre>
        <p role="status" id="install-status"></p>
      </section>
      <div class="install-side">
        <section class="install-card">
          <div id="phone-pairing" hidden><h2>Pair your phone</h2><p></p></div>
          <div id="desktop-pairing"><h2>After installation</h2>
            <p>${discoveryStep}</p>
            <p>Keep Luma open on your main computer. Choose <b>Machines → + → My computer</b>. On the new computer, choose <b>I have a code</b> or <b>Connect to coordinator</b> on Windows.</p>
          </div>
          ${pool?'<button id="install-pool" type="button">Constellation '+icon('ChevronRight')+'</button>':''}
          ${privateAccess?'<button type="button" data-do="link-private">Private network options</button>':''}
        </section>
        ${beams?`<section class="install-card">
          <h2>Luma Beam</h2>
          <p>Set up Beam in a compatible browser on a machine running the paired Luma desktop app.</p>
          <div class="install-actions"><button id="install-beam" type="button">Open Beam setup</button></div>
        </section>`:''}
        <section class="install-card">
          <h2>On another device</h2><p id="share-description"></p>
          <div class="install-actions"><button id="copy-release" type="button">${icon('Copy')}Copy link</button>
            <button id="show-qr" type="button" aria-controls="install-code" aria-expanded="false">${icon('QrCode')}<span>Show QR</span></button></div>
          <div id="install-code" hidden></div>
          <a id="link-release" href="${releasePage}" ${link}>Visit GitHub ${icon('ArrowUpRight')}</a>
          <p id="share-address" tabindex="0" hidden></p>
          <p role="status" id="share-status"></p>
        </section>
      </div>
    </div>`
  const $=key=>host.querySelector('#'+key)
  if(beams) $('install-beam').onclick=beams
  const options=[...host.querySelectorAll('[data-platform]')]
  const code=$('install-code'),toggle=$('show-qr')
  let selected,shareURL
  function preview(show){
    $('prompt').hidden=!show
    $('review-prompt').textContent=show?'Hide prompt':'View prompt'
    $('review-prompt').setAttribute('aria-expanded',String(show))
  }
  function choose(key){
    if(!Object.hasOwn(labels,key)) key=recommended()
    if(selected===key) return
    selected=key
    for(const button of options) button.setAttribute('aria-pressed',String(button.dataset.platform===key))
    const phone=phoneSetup(key)
    const platform=phone||releaseBuild(key,{dmg:true})
    const steps=$('release-steps')
    steps.querySelector('h2').textContent='Luma for '+platform.title
    steps.querySelector('p').textContent=platform.requirements
    for(const id of ['download','desktop-pairing','link-release','show-qr']) $(id).hidden=!!phone
    for(const id of ['phone-source','phone-agent','phone-pairing']) $(id).hidden=!phone
    if(phone){
      $('download').removeAttribute('href')
      $('download').querySelector('span').textContent=''
      $('phone-source').href=phone.source
      $('phone-agent').querySelector('p').textContent=phone.agent
      $('phone-pairing').querySelector('p').textContent=phone.pairing
      showCode(false)
    }else{
      $('phone-source').removeAttribute('href')
      $('download').href=assetRoot+platform.file
      $('download').querySelector('span').textContent=platform.action
    }
    const lines=phone?platform.steps:['Download '+platform.file+'.',...platform.steps]
    steps.querySelector('ol').replaceChildren(...lines.map(line=>{
      const item=document.createElement('li')
      item.textContent=line
      return item
    }))
    $('prompt').textContent=phone?.prompt||releasePrompt(key,{dmg:true})
    $('prompt').scrollTop=0
    $('install-status').textContent=''
    shareURL=phone?installOrigin+'/'+key:releasePage
    $('share-description').textContent=phone?'Share the '+platform.title+' setup steps with the computer you’ll use to install Luma.':
      'Share a download link. It won’t give anyone access to your machines.'
    $('share-address').hidden=true
    $('share-status').textContent=''
  }
  for(const button of options) button.onclick=()=>{
    const key=button.dataset.platform
    if(standalone===host && location.pathname!=='/install/'+key) history.pushState(null,'','/install/'+key)
    choose(key)
  }
  choose(platform)
  if(standalone===host) window.addEventListener('popstate',()=>choose(location.pathname.split('/')[2]))
  $('review-prompt').onclick=()=>preview($('prompt').hidden)
  if(pool) $('install-pool').onclick=pool
  async function copy(prompt){
    const key=selected,value=prompt?$('prompt').textContent:shareURL
    const status=$(prompt?'install-status':'share-status')
    const valid=()=>host.isConnected && selected===key
    try{
      await navigator.clipboard.writeText(value)
      if(!valid()) return
      if(!prompt) $('share-address').hidden=true
      status.textContent=prompt?'AI prompt copied. Paste it on the computer you’re using for setup.':
        shareURL===releasePage?'Release link copied.':'Setup link copied.'
    }catch{
      if(!valid()) return
      const content=$(prompt?'prompt':'share-address')
      if(prompt) preview(true)
      else{
        content.textContent=value
        content.hidden=false
      }
      status.textContent=prompt?'Select the prompt and copy it.':'Select the link and copy it.'
      content.focus()
      window.getSelection()?.selectAllChildren(content)
    }
  }
  $('copy-prompt').onclick=()=>copy(true)
  $('copy-release').onclick=()=>copy(false)
  function showCode(show){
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
  toggle.onclick=()=>showCode(code.hidden)
}

const standalone=document.querySelector('[data-public-install]')
if(standalone){
  if(location.search || location.hash) history.replaceState(null,'',location.pathname)
  installPage(standalone,{platform:location.pathname.split('/')[2]})
}
