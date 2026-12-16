// Public distribution never needs a profile, a coordinator’s address or a pairing code.
// The app version describes this build. Installation links follow the latest public release.
import {platforms,assistantSetup} from './builds.js'
export const repository='https://github.com/kaikoh95/luma'
export const releaseTag='v0.6.48'
export const releasePage=repository+'/releases/latest'
export const assetRoot=releasePage+'/download/'
export const macDiskImage='Luma-macOS-arm64.dmg'
export const packages={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip','linux-x64':'Luma-Linux-x64.tar.gz','linux-arm64':'Luma-Linux-arm64.tar.gz'}
const diskSteps=[
  'Open the DMG, drag Luma to Applications and eject the disk image.',
  platforms.macos.steps[1]
]
export function releasePrompt(platform='',{dmg=false}={}){
  if(platform && !Object.hasOwn(packages,platform)) return ''
  const build=platforms[platform]
  const steps=(build?[platform]:Object.keys(packages)).map(key=>{
    const item=platforms[key],disk=dmg && key==='macos'
    const name=disk?macDiskImage:packages[key]
    const sums=disk?'Luma-Extras-SHA256SUMS':'SHA256SUMS'
    return item.title+' ('+item.requirements+') · '+name+' · '+sums+'\n'+
      (disk?diskSteps:item.steps.slice(0,2)).join(' ')
  })
  return [
    'Help me install the latest Luma release'+(build?' for '+build.title:'')+' from GitHub. Confirm my platform and explain the steps. Ask before downloading or changing files, opening an app or replacing an existing installation.',
    releasePage,
    'Open that link once and record the published tag. Check compatibility and download only the matching installer and checksum list from the Assets on that same tag.',
    'Compare the file’s SHA-256 with the exact filename’s entry before extracting, signing or opening it. Stop if the tag, file or checksum is missing, the digest differs or the OS blocks installation. Keep system protections enabled. These are development builds.',
    ...steps,
    ...assistantSetup,
    'Verify the app opens. Downloads need no VPN or Luma account. Joining a coordinator is a separate step.',
    'For different networks, offer encrypted Luma sync on the coordinator. Let me sign in to https://luma.kaikoh.io/workspace to link my pool. Do not change network settings.',
    'For direct pairing, connect both machines to the same trusted private Wi-Fi. The owner opens Settings → Machine pool → Pair machine on the coordinator, chooses the correct account and local Wi-Fi address and generates a one-use invitation. I will enter it directly in the receiving app within five minutes. In a second desktop dashboard use Devices → + → I have a pairing link. Leave all permissions and signing to me. Never ask for credentials, invitation links or codes. Do not expose a coordinator, change firewall or DNS settings, or start a remote control session.'
  ].join('\n\n')
}
