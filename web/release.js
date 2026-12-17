// Public distribution never needs a profile, a coordinator’s address or a pairing code.
// The app version describes this build. Installation links follow the latest public release.
import {platforms,installSteps,setupPrompt} from './builds.js'
export const repository='https://github.com/kaikoh95/luma'
export const releaseTag='v0.6.73'
export const releasePage=repository+'/releases/latest'
export const assetRoot=releasePage+'/download/'
export const macDiskImage='Luma-macOS-arm64.dmg'
export const webSetup='Use Luma in your browser. No installation needed, you just need to pair the machines you want to control.'
export const packages={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip','linux-x64':'Luma-Linux-x64.tar.gz','linux-arm64':'Luma-Linux-arm64.tar.gz'}
// Keep the download, on-screen steps and assistant instructions together.
export function releaseBuild(platform,{dmg=false}={}){
  if(!Object.hasOwn(packages,platform)) return
  const build=platforms[platform],disk=dmg && platform==='macos'
  const steps=build.steps.slice(0,2)
  if(disk) steps[0]='Open the DMG, drag Luma to Applications and eject the disk image.'
  return {...build,steps,file:disk?macDiskImage:packages[platform],
    sums:disk?'Luma-Extras-SHA256SUMS':'SHA256SUMS',action:disk?'Download DMG':build.action}
}
export function releasePrompt(platform='',options={}){
  if(platform && !Object.hasOwn(packages,platform)) return ''
  const build=platforms[platform],workspace='https://luma.kaikoh.io/workspace'
  const installers=(build?[platform]:Object.keys(packages)).map(key=>releaseBuild(key,options))
  const files=installers.map(({requirements,file,sums})=>requirements+' · '+file+' · '+sums)
  return setupPrompt('Help me install the latest Luma release'+(build?' for '+build.title:'')+' from GitHub.',[
    ...(!build?['On a phone or tablet, open '+workspace+'. '+webSetup,
      'To receive actions on a phone, build and sign the iOS or Android app from '+repository+'/blob/main/docs/mobile.md. Use my own developer signing identity. I will handle signing and pairing. Use the phone’s access screen to discover actions and on-device AI. Only offer models the phone reports as ready.']:[]),
    releasePage,
    'Open that link once and record the published tag. Get only the matching installer and checksum list from that same tag. Compare the SHA-256 with the exact filename’s entry before extracting or opening the file. Stop if anything is missing or the hash differs.',
    files.join('\n'),
    ...installSteps(installers),
    'Check that Luma opens. I can use one computer without an account. Ask whether to run tasks here or join another computer.',
    'To add my own computer, show me Machines → + → My computer on the main computer or in my linked workspace at '+workspace+'. For someone else, select their membership under People in Constellation. For direct Wi-Fi pairing, choose More options → Create private link on the trusted network.',
    'On the new machine, show me Machines → + → I have a code, or Connect to coordinator on Windows. I will enter the code or private link myself within five minutes.'
  ])
}
