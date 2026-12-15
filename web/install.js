import {releasePage,releasePrompt,assetRoot,packages} from './release.js'
import icons from './icons.js'

const $ = id => document.getElementById(id)
import {platforms,valid,discoveryStep,permissionStep,comingSoon} from './builds.js'
import {setupSteps,setupText,privacy,troubleshooting,onboardingPrompt,installerURL,privateInstaller,tailscaleDownload} from './tailscale-setup.js'
import {parsePage,installerPath,writeRoute} from './routes.js'
function detect() {
  const ua = navigator.userAgent
  if (/Android/i.test(ua)) return 'android'
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Windows/i.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macos'
  if (/Linux/i.test(ua)) {
    if (/arm64|aarch64/i.test(ua)) return 'linux-arm64'
    if (/x86_64|amd64/i.test(ua)) return 'linux-x64'
  }
  return ''
}

const recommended = detect()
let selected = recommended || 'macos'
const guide = $('tailscale-guide')
function readPath(){
  const route=parsePage(location.pathname)
  selected=route?.platform || recommended || 'macos'
  guide.open=!!route?.guide && !Object.hasOwn(comingSoon,selected)
}
readPath()
const local = location.hostname === '127.0.0.1'
const tailnet = !!privateInstaller(location.origin)
const choices = document.querySelectorAll('[data-platform]')
let files = null, failed = false, feedbackTimer, loading=false
if (location.hash || location.search) history.replaceState(null, '', location.pathname)

function drawIcon(element, name) {
  element.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>'
}
for (const icon of document.querySelectorAll('[data-icon]')) drawIcon(icon, icon.dataset.icon)

function render() {
  const upcoming=Object.hasOwn(comingSoon,selected)
  const platform=platforms[selected]
  const title=upcoming?comingSoon[selected]:platform.title
  document.title=(upcoming?'Luma for ':'Install Luma for ')+title
  for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.platform === selected))
  $('build').textContent='Luma for '+title
  $('recommended').hidden=!upcoming && selected!==recommended
  $('recommended').textContent=upcoming?'Coming soon':'For this device'
  $('steps').hidden=upcoming
  $('steps').replaceChildren()
  $('preview').open=$('manual-link').open=$('verify').open=false
  $('manual-link').hidden=$('setup-text').hidden=true
  $('download').removeAttribute('href')
  $('download').removeAttribute('download')
  for(const id of ['feedback','prompt','setup-text','checksum','file','link-text']) $(id).textContent=''
  guide.hidden=upcoming || local && !guide.open
  if(upcoming){
    guide.open=false
    document.querySelector('.subtitle').textContent='Available now for macOS, Windows and Linux.'
    $('requirements').textContent='You can use Luma in your browser today.'
    for(const id of ['local','private','availability','download','verify','assistant','installed']) $(id).hidden=true
    for(const id of ['public-sums','tailscale-link','native-link']) $(id).removeAttribute('href')
    $('connection-steps').replaceChildren()
    $('connection-help').textContent=''
    return
  }
  const publicBuild=local || platform.publicOnly
  $('tailscale-link').href=tailscaleDownload
  $('public-sums').href=assetRoot+'SHA256SUMS'
  $('local').hidden=!publicBuild
  $('private').hidden=!!publicBuild
  document.querySelector('.subtitle').textContent=local?'Download from GitHub. Pair privately on your Wi-Fi.':
    publicBuild?'Linux builds are available from GitHub. Pair privately with your coordinator.':'Use Tailscale to reach your coordinator’s downloads.'
  $('ai-info').textContent=publicBuild?'Covers the download, checksums, AI discovery, permissions and private pairing.':'Includes Tailscale, download verification and installation.'
  const file = files?.find(item => item.platform === selected)
  const options={platform:selected,origin:location.origin,file}
  $('connection-steps').replaceChildren(...setupSteps(options).slice(0,2).map(s=>{
    const item=document.createElement('li')
    item.textContent=s
    return item
  }))
  $('connection-help').textContent=troubleshooting+' '+privacy
  $('setup-text').textContent=setupText(options)
  $('native-link').href='luma://open/'+(selected==='macos'?'join':'pair')
  $('native-link').hidden=selected!==recommended || !!platform.publicOnly
  $('copy-link').hidden=!tailnet && !local
  $('link-text').textContent=installerURL(location.origin,selected)
  $('installed').hidden=selected!==recommended && !tailnet && !local
  $('requirements').textContent = platform.requirements
  $('availability').hidden = Boolean(file)
  $('retry').hidden = files === null
  $('message').textContent = failed ? 'Couldn’t load downloads. Check the connection to your coordinator.' :
    files === null ? 'Checking the coordinator for downloads…' : 'The coordinator doesn’t have the ' + platform.title + ' build yet.'
  $('download').hidden = $('assistant').hidden = $('verify').hidden = !file
  const steps = [...platform.steps,permissionStep,discoveryStep]
  if (platform.publicOnly) {
    steps.push('To join an existing coordinator, choose Accounts → Join another coordinator and paste your private invitation.')
  } else if (selected !== 'macos') {
    steps.push('To pair this device, ask the coordinator’s owner for a one-use app invitation and enter it directly in Luma.')
  }
  $('steps').replaceChildren(...steps.map(step => {
    const item = document.createElement('li')
    item.textContent = step
    return item
  }))
  if(publicBuild){
    $('availability').hidden=$('verify').hidden=true
    $('download').hidden=$('assistant').hidden=false
    $('download').removeAttribute('download')
    $('download').href=assetRoot+packages[selected]
    $('download').target='_blank'
    $('download').rel='noopener noreferrer'
    $('download').querySelector('span').textContent=platform.action
    $('link-text').textContent=assetRoot+packages[selected]
    $('prompt').textContent=local?releasePrompt(selected):onboardingPrompt(options)
    $('steps').insertAdjacentHTML('afterbegin','<li><span>Download from <a target="_blank" rel="noreferrer noopener" href="'+releasePage+'">GitHub Releases</a> and compare the SHA-256 with the release checksum before opening.</span></li>')
    return
  }
  if (!file) return
  const size = file.size >= 1e6 ? (file.size / 1e6).toFixed(1) + ' MB' : Math.ceil(file.size / 1000) + ' KB'
  $('download').href = file.url
  $('download').removeAttribute('target')
  $('download').download = file.name
  $('download').querySelector('span').textContent = platform.action
  $('file').textContent = file.name + ' · ' + size + ' · SHA-256'
  $('checksum').textContent = file.sha256
  $('prompt').textContent = onboardingPrompt(options)
}

async function load() {
  if(loading) return render()
  failed = false
  files = null
  render()
  if(local || Object.hasOwn(comingSoon,selected)) return
  if (!tailnet) {
    $('message').textContent = 'Open the coordinator’s private install link over Tailscale.'
    return
  }
  loading=true
  try {
    const response = await fetch('/releases/manifest.json', {
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)
    })
    if (!response.ok) throw new Error()
    const manifest = await response.json()
    files = manifest.files.filter(valid)
  } catch {
    failed = true
    files = []
  }
  loading=false
  render()
}

// HTTP over the private network may lack the async Clipboard API. A temporary
// text control preserves exact line breaks when copying the multi-line prompt.
function copySelectedText(content) {
  const input = document.createElement('textarea')
  const previous = document.activeElement
  input.className = 'copy-buffer'
  input.readOnly = true
  input.value = content
  document.body.append(input)
  try {
    input.focus({ preventScroll: true })
    input.select()
    input.setSelectionRange(0, content.length)
    return document.execCommand('copy')
  } catch { return false }
  finally {
    input.remove()
    previous?.focus({ preventScroll: true })
  }
}

async function copy(id, description) {
  const source = $(id)
  const content = source.textContent
  if (!content) return
  clearTimeout(feedbackTimer)
  let copied = false
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(content)
      copied = true
    } catch { /* Fall back to a copy command or manual selection. */ }
  }
  if (content !== source.textContent) return
  if (copied || copySelectedText(content)) {
    $('feedback').textContent = description + ' copied'
  } else {
    source.hidden=false
    source.closest('details').hidden=false
    source.closest('details').open = true
    const range = document.createRange()
    range.selectNodeContents(source)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    source.scrollIntoView({ block: 'nearest' })
    $('feedback').textContent = description + ' selected. Use Copy on your device.'
  }
  feedbackTimer = setTimeout(() => { $('feedback').textContent = '' }, 3000)
}

const update=()=>files===null?load():render()
for (const button of choices) button.addEventListener('click', () => {
  if (selected === button.dataset.platform) return
  selected = button.dataset.platform
  writeRoute(installerPath(selected,guide.open))
  update()
})
guide.addEventListener('toggle',()=>{
  if(Object.hasOwn(comingSoon,selected)) return
  if(!!parsePage(location.pathname)?.guide!==guide.open) writeRoute(installerPath(selected,guide.open))
})
window.addEventListener('popstate',()=>{readPath();update()})
$('copy-link').addEventListener('click',()=>copy('link-text','Platform link'))
$('copy-steps').addEventListener('click',()=>copy('setup-text','Instructions'))
$('retry').addEventListener('click', load)
$('copy-prompt').addEventListener('click', () => copy('prompt', 'Setup prompt'))
$('copy-hash').addEventListener('click', () => copy('checksum', 'Checksum'))
load()
