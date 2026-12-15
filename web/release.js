// Public distribution never needs a profile, a coordinator’s address or a pairing code.
// Keep the versioned asset paths separate from the private installer.
import {platforms,assistantSetup} from './builds.js'
export const repository='https://github.com/kaikoh95/companion-assistant'
export const releaseTag='v0.6.17'
export const releasePage=repository+'/releases/tag/'+releaseTag
export const assetRoot=repository+'/releases/download/'+releaseTag+'/'
export const packages={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip','linux-x64':'Luma-Linux-x64.tar.gz','linux-arm64':'Luma-Linux-arm64.tar.gz',android:'Luma-Android-debug.apk',ios:'Luma-iOS-unsigned.ipa'}
export const iosSource='Luma-iOS-source.zip'
export const publicPlatforms={...platforms,ios:{
  ...platforms.ios,requirements:'iOS 17+ · Unsigned IPA · Re-signing required',action:'Get unsigned IPA',
  steps:[
    'For the IPA, provision and re-sign both the app and embedded widget with your Apple team before installing. The widget identifier must be the app identifier plus .quick.',
    'For a source build, unzip the Xcode project on a Mac. Open ios/Luma.xcodeproj in Xcode 26.1 or later, choose your team for both targets and run Luma on your iPhone.'
  ]
}}
export function releasePrompt(platform=''){
  const build=Object.hasOwn(packages,platform)?publicPlatforms[platform]:null
  const steps=build?build.steps.slice(0,2):Object.entries(publicPlatforms).map(([key,p])=>p.title+' ('+p.requirements+') · '+assetRoot+packages[key]+'\n'+p.steps.slice(0,2).join(' '))
  return [
    'Help me install Luma '+releaseTag+(build?' for '+build.title:'')+' from its public GitHub Release. Confirm my platform and explain the steps. Ask before downloading or changing files, opening an app or replacing an existing installation.',
    releasePage,
    build?'Check compatibility ('+build.requirements+'). The release file is '+assetRoot+packages[platform]:'Use only the matching release asset. On Linux check the CPU architecture before choosing x64 or arm64.',
    ...(!build || platform==='ios'?['For iPhone, ask me to choose the unsigned IPA or the Xcode source ZIP. Download only my choice. I will provision and sign both targets myself. The source ZIP is at '+assetRoot+iosSource]:[]),
    'Download '+assetRoot+'SHA256SUMS and compare the SHA-256 of the file with its exact entry before extracting, signing or opening it. Stop if an asset or checksum is missing, the digest differs or the OS blocks installation. Keep system protections enabled. These are development builds.',
    ...steps,
    ...assistantSetup,
    'Verify the app opens. Downloads need no VPN or Luma account. Joining a coordinator is a separate step.',
    'For different networks, offer encrypted Luma sync on the coordinator. Let me sign in to https://luma.kaikoh.io/workspace to link my pool. Do not change network settings.',
    'For direct pairing, connect both machines to the same trusted private Wi-Fi. The owner opens Accounts → Pair device on the coordinator, chooses the correct account and local Wi-Fi address and generates a one-use invitation. I will enter it directly in the receiving app within five minutes. In a second desktop dashboard use Accounts → Join another coordinator. Leave all permissions and signing to me. Never ask for credentials, invitation links or codes. Do not expose a coordinator, change firewall or DNS settings, or start a remote control session.'
  ].join('\n\n')
}
