// Shared between the host's pre-connection guide and the install page.
// Never include an account invitation, the current page URL or arbitrary caller text.
import {platforms,valid,assistantSetup} from './builds.js'
import {assetRoot,packages} from './release.js'
import {installerPath} from './routes.js'

export const tailscaleDownload='https://tailscale.com/download'
export function privateInstaller(origin){
  if(typeof origin!=='string' || !/^http:\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}:9443$/.test(origin)) return ''
  try{
    const url=new URL(origin)
    return url.origin===origin?origin+'/install':''
  }catch{return ''}
}
const deviceSteps={
  macos:'Open Tailscale from the menu bar and connect.',
  windows:'Open Tailscale from the system tray and connect.',
  generic:'Open Tailscale, allow its VPN configuration if prompted and connect.'
}
const signIn={
  personal:'Sign in with the same Tailscale account you use on your coordinator. If you belong to several networks, choose the one containing that coordinator.',
  guest:'Sign in with your own Tailscale account. If you’re on another network, ask the owner to share just the coordinator from Tailscale’s Machines page. Accept the private invitation yourself.',
  both:'For your own machines, use the same Tailscale account and network as your coordinator. For someone else’s coordinator, use your own account and accept the owner’s private machine share if needed.'
}
export const privacy='Keep the connection private. No public DNS, public certificates, Tailscale Serve, Funnel, port forwarding or exit node is needed.'
export const troubleshooting='If access is pending, ask the network administrator to approve this device in Machines. If the page won’t open, check that both devices are connected, the coordinator is awake and Luma’s private access is on. Ask the owner to confirm you have access to TCP 9443 for downloads and 9044 for installed apps.'
const supported=platform=>!platform || platform==='generic' || Object.hasOwn(platforms,platform)
export function installerURL(origin,platform){
  return supported(platform) && privateInstaller(origin)?origin+installerPath(platform):''
}
const publicDownload=platform=>'Download '+assetRoot+packages[platform]+' from GitHub. Compare the SHA-256 of the archive with its entry in '+assetRoot+'SHA256SUMS before extracting it. Stop if they differ or verification is unavailable.'
export function setupSteps({origin,platform='generic',audience='both'}={}){
  if(!supported(platform)) return []
  const url=installerURL(origin,platform)
  const build=Object.hasOwn(platforms,platform)?platforms[platform]:null
  return [
    'Install Tailscale from '+tailscaleDownload+' on the new device.',
    (signIn[audience]||signIn.both)+' '+(deviceSteps[platform]||deviceSteps.generic),
    'Once Tailscale shows Connected, '+(url?'open '+url+' on the new device.':'ask the host for the private Luma install link and open it.')+' '+(build?.publicOnly?publicDownload(platform):'Download '+(build?'Luma for '+build.title:'the build for your platform')+'. Check the file’s SHA-256 against the page before opening it. Stop if it differs or your operating system blocks installation.'),
    ...(build?build.steps.slice(0,2):['On Mac, unzip and move Luma.app to Applications. On Windows, extract the full ZIP and open Luma.exe. Choose Start coordinator to host a dashboard. On Linux, extract the matching x64 or arm64 GitHub archive, run ./Luma.sh and keep that terminal open.']),
    'On the main computer, open Settings → Constellation → Add a computer → More options. For a guest, choose Someone else’s computer, select the member and open More options. Choose the Tailscale address and Create private link. In Luma on the new computer, choose Machines → + → I have a code and paste the link within five minutes.'
  ]
}
export function setupText(options){
  if(!supported(options?.platform)) return ''
  return ['Connect to Luma over Tailscale',...setupSteps(options).map((s,i)=>(i+1)+'. '+s),troubleshooting,privacy,'Keep login details and invitations private.'].join('\n\n')
}
export function networkPrompt({origin,audience='both',platform}={}){
  if(!supported(platform)) return ''
  const url=installerURL(origin,platform)
  return [
    'Help me connect this device to my Luma coordinator using Tailscale. Detect my operating system and check whether Tailscale is already connected. If I need it, help me install the official app from '+tailscaleDownload+'. Preserve any existing connection and settings.',
    (audience==='personal'?'Guide me to sign in with the same Tailscale account and network I use on my coordinator.':audience==='guest'?'Use my own Tailscale identity. If the coordinator belongs to another network, guide me to accept the owner’s private share of just that coordinator.':'Guide me to use my existing Tailscale account and the network with the coordinator, or accept the owner’s private machine share using my own account.')+' Let me handle sign-in, VPN permission and any invitations. Never request passwords, authentication keys, codes or private invitations in chat.',
    'Do not change access policies, firewall rules, DNS settings, certificates, port forwarding or exit nodes. Do not enable Serve or Funnel. Keep everything private.',
    (url?'Once Tailscale is connected, open '+url+' directly on this device.':'Once connected, ask me to open the private installer link from Luma’s owner.')+' Verify that the Install Luma page loads. If it fails, check the selected network and any pending device approval. Stop and tell me what the owner needs to check. Do not create a public workaround.'
  ].join('\n\n')
}
export function onboardingPrompt(options={}){
  const {origin,platform,file}=options
  if(!supported(platform)) return ''
  const build=Object.hasOwn(platforms,platform)?platforms[platform]:null
  const artifact=valid(file)&&file.platform===platform?file:null
  return [
    'Help me install Luma'+(build?' for '+build.title:'')+'. Explain the steps and ask before making changes, replacing files or opening an app.',
    networkPrompt(options),
    build?.publicOnly?publicDownload(platform):artifact?'Download '+(privateInstaller(origin)?origin+artifact.url:artifact.name+' from the private installer page')+'. Calculate the SHA-256 of '+artifact.name+' before opening it. Stop if it differs from\n'+artifact.sha256:
      'Choose the compatible build on the private installer page. Verify the downloaded file’s SHA-256 against the value displayed there before opening it. Stop on a mismatch.',
    build?'Check compatibility ('+build.requirements+'). Use '+build.destination+'. '+build.steps.slice(0,2).join(' ')+' '+build.verify:
      'For Apple silicon macOS 14+, unzip into ~/Applications and open Luma.app. For Windows x64, extract the entire ZIP under my user profile and open Luma.exe. Choose Start coordinator only if I want to host a dashboard. For Linux, verify the matching x64 or arm64 GitHub package, extract it and run ./Luma.sh as my normal user. Keep the terminal open.',
    ...assistantSetup,
    'Stop if the OS blocks installation. Keep system protections enabled. Check that Luma opens. Ask the owner to open Settings → Constellation → Add a computer → More options. For a guest, choose Someone else’s computer, select the member and open More options. Use the Tailscale address and Create private link. I will enter the five-minute link myself in Luma under Machines → + → I have a code. Verify the intended machine appears under my account. Do not request secrets or run a test action.'
  ].join('\n\n')
}
