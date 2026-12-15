// Public distribution never needs a profile, the Mac's address or a pairing code.
// Keep the versioned asset paths separate from the private installer.
import {platforms} from './builds.js'
export const repository='https://github.com/kaikoh95/companion-assistant'
export const releaseTag='v0.3.2'
export const releasePage=repository+'/releases/tag/'+releaseTag
export const assetRoot=repository+'/releases/download/'+releaseTag+'/'
export const packages={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip',android:'Luma-Android-debug.apk',ios:'Luma-iOS-source.zip'}
export function releasePrompt(platform=''){
  const build=Object.hasOwn(packages,platform)?platforms[platform]:null
  const steps=build?build.steps.slice(0,2):Object.values(platforms).map(p=>p.title+' ('+p.requirements+') — '+p.steps.slice(0,2).join(' '))
  return [
    'Help me install Luma '+releaseTag+(build?' for '+build.title:'')+' from its public GitHub Release. Confirm my platform and explain the steps. Ask before changing files, opening an app or replacing an existing installation.',
    releasePage,
    build?'Check compatibility ('+build.requirements+'). Download '+assetRoot+packages[platform]:'Use only the matching release asset. The Mac build requires Apple silicon. For iPhone use the iOS source ZIP on a Mac with Xcode.',
    'Download '+assetRoot+'SHA256SUMS and compare the SHA-256 of the file with its exact entry before extracting or opening it. Stop if an asset or checksum is missing, the digest differs or the OS blocks installation. Keep system protections enabled. These are development builds.',
    ...steps,
    'Verify the app opens. The local web dashboard is available from the Mac menu bar. Downloads need no VPN or Luma account. The release does not connect anyone to a private hub.',
    'For pairing, connect both machines to the same trusted private Wi-Fi. The owner opens Accounts → Pair device on the hub Mac, chooses the correct account and local Wi-Fi address and generates a one-use invitation. I will enter it directly in the receiving app within five minutes. On a second Mac use Accounts → Join another Mac. Leave all permissions and signing to me. Never ask for credentials, invitation links or codes. Do not expose a hub, change firewall or DNS settings, or start a remote control session.'
  ].join('\n\n')
}
