import {releasePage,releasePrompt,assetRoot,packages,iosSource,publicPlatforms} from './release.js'
import icons from './icons.js'

const $ = id => document.getElementById(id)
import {platforms,valid,discoveryStep,permissionStep} from './builds.js'
import {setupSteps,setupText,privacy,troubleshooting,onboardingPrompt,installerURL,privateInstaller} from './tailscale-setup.js'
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
  guide.open=!!route?.guide
}
readPath()
const local = location.hostname === '127.0.0.1'
const tailnet = !!privateInstaller(location.origin)
const choices = document.querySelectorAll('[data-platform]')
let files = null, failed = false, feedbackTimer
if (location.hash || location.search) history.replaceState(null, '', location.pathname)
$('public-sums').href=assetRoot+'SHA256SUMS'
if(local){
  document.querySelector('.subtitle').textContent='Download from GitHub. Pair privately on your Wi-Fi.'
  $('ai-info').textContent='Covers the download, checksums, AI discovery, permissions and private pairing.'
  guide.hidden=!guide.open
}

function drawIcon(element, name) {
  element.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>'
}
for (const icon of document.querySelectorAll('[data-icon]')) drawIcon(icon, icon.dataset.icon)

function render() {
  const publicBuild=local || platforms[selected].publicOnly
  const platform=(publicBuild?publicPlatforms:platforms)[selected]
  $('ios-options').hidden=selected!=='ios'
  $('ios-checksums').hidden=!!publicBuild
  $('ios-checksums').href=assetRoot+'SHA256SUMS'
  $('ios-alternate').href=assetRoot+(publicBuild?iosSource:packages.ios)
  $('ios-alternate').querySelector('span').textContent=publicBuild?'Xcode source ZIP':'GitHub IPA · Re-signing required'
  $('local').hidden=!publicBuild
  $('private').hidden=!!publicBuild
  if(!local) {
    document.querySelector('.subtitle').textContent=publicBuild?'Linux builds are available from GitHub. Pair privately with your coordinator.':'Use Tailscale to reach your coordinator’s downloads.'
    $('ai-info').textContent=publicBuild?'Covers the download, checksums, AI discovery, permissions and private pairing.':'Includes Tailscale, download verification and installation.'
  }
  const file = files?.find(item => item.platform === selected)
  const options={platform:selected,origin:location.origin,file}
  document.title='Install Luma for '+platform.title
  $('connection-steps').replaceChildren(...setupSteps(options).slice(0,2).map(s=>{
    const item=document.createElement('li')
    item.textContent=s
    return item
  }))
  $('connection-help').textContent=troubleshooting+' '+privacy
  $('setup-text').hidden=true
  $('setup-text').textContent=setupText(options)
  $('native-link').href='luma://open/'+(selected==='macos'?'join':'pair')
  $('native-link').hidden=selected!==recommended || !!platform.publicOnly
  $('copy-link').hidden=!tailnet && !local
  $('manual-link').hidden=true
  $('link-text').textContent=installerURL(location.origin,selected)
  $('installed').hidden=selected!==recommended && !tailnet && !local
  for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.platform === selected))
  $('build').textContent = 'Luma for ' + platform.title
  $('requirements').textContent = platform.requirements
  $('recommended').hidden = selected !== recommended
  $('availability').hidden = Boolean(file)
  $('retry').hidden = files === null
  $('message').textContent = failed ? 'Couldn’t load downloads. Check the connection to your coordinator.' :
    files === null ? 'Checking the coordinator for downloads…' : 'The coordinator doesn’t have the ' + platform.title + ' build yet.'
  $('download').hidden = $('assistant').hidden = $('verify').hidden = !file
  $('preview').open = $('verify').open = false
  $('feedback').textContent = ''
  $('download').removeAttribute('href')
  $('prompt').textContent = $('checksum').textContent = $('file').textContent = ''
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
  failed = false
  files = null
  render()
  if(local) return
  if (!tailnet) {
    $('message').textContent = 'Open the coordinator’s private install link over Tailscale.'
    return
  }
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

for (const button of choices) button.addEventListener('click', () => {
  if (selected === button.dataset.platform) return
  selected = button.dataset.platform
  writeRoute(installerPath(selected,guide.open))
  render()
})
guide.addEventListener('toggle',()=>{
  if(!!parsePage(location.pathname)?.guide!==guide.open) writeRoute(installerPath(selected,guide.open))
})
window.addEventListener('popstate',()=>{readPath();render()})
$('copy-link').addEventListener('click',()=>copy('link-text','Platform link'))
$('copy-steps').addEventListener('click',()=>copy('setup-text','Instructions'))
$('retry').addEventListener('click', load)
$('copy-prompt').addEventListener('click', () => copy('prompt', 'Setup prompt'))
$('copy-hash').addEventListener('click', () => copy('checksum', 'Checksum'))
load()
