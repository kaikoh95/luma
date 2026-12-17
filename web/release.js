// Public distribution never needs a profile, a coordinator’s address or a pairing code.
// The app version describes this build. Installation links follow the latest public release.
import {platforms,installSteps,setupPrompt} from './builds.js'
export const repository='https://github.com/kaikoh95/luma'
export const installOrigin='https://luma.kaikoh.io/install'
export const releaseTag='v0.6.76'
export const releasePage=repository+'/releases/latest'
export const assetRoot=releasePage+'/download/'
export const macDiskImage='Luma-macOS-arm64.dmg'
export const webSetup='Use Luma in your browser. No installation needed, you just need to pair the machines you want to control.'
export const packages={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip','linux-x64':'Luma-Linux-x64.tar.gz','linux-arm64':'Luma-Linux-arm64.tar.gz'}
// Phones are built from source. Keep them separate from desktop release assets.
const phones={
  ios:{
    title:'iOS',requirements:'iOS 17+ · Mac with Xcode 26.1+',
    steps:[
      'Connect your iPhone to the Mac by USB. Trust the Mac and enable Developer Mode if prompted.',
      'Get the source from GitHub and open ios/Luma.xcodeproj in Xcode. In Signing & Capabilities, choose your team for Luma and LumaQuick.',
      'Choose your iPhone, select the Luma scheme and click Run. With a free Apple Account, choose Personal Team and reinstall every 7 days.'
    ],
    build:'Use Xcode 26.1 or later on this Mac. Open ios/Luma.xcodeproj and build the Luma scheme for my iPhone with my configured signing team for Luma and LumaQuick. If signing needs attention, tell me which target to check. Explain the 7-day renewal if I use Personal Team.'
  },
  android:{
    title:'Android',requirements:'Android 8+ · Android Studio or Gradle and the Android SDK',
    steps:[
      'Connect your phone by USB. Enable USB debugging in Developer options and approve the computer on your phone.',
      'Get the source from GitHub. Open the android folder in Android Studio and let Gradle finish syncing.',
      'Select your phone and click Run. From a terminal, you can also build with gradle assembleDebug and install the debug APK with adb.'
    ],
    build:'Check for the Android SDK, Gradle and adb. Follow android/README.md to build the locally signed debug APK with ML Kit. Use adb to install it on the selected Android phone only. Stop if the signing key does not match an existing installation.'
  }
}
export function phoneSetup(key){
  if(!Object.hasOwn(phones,key)) return
  const {title,requirements,steps,build}=phones[key]
  const device=key==='ios'?'iPhone':'Android phone'
  const pairing='On your main computer, choose Machines → + to create an invitation. In Luma on your phone, open '+(key==='ios'?'This iPhone':'This phone')+' and scan the QR code or paste the private link. Confirm your account and review phone access. Keep Luma open on your phone to receive tasks. In Clipboard, enable shared history and choose whether to sync copied text, images and files. You can also enable task previews on the phone.'
  const agent='Paste this into a coding agent on the connected '+(key==='ios'?'Mac':'computer')+'. In Luma, choose the connected Mac and its native agent in Chat settings.'
  const prompt=[
    'Help me install Luma on my '+device+' connected to this computer. Check the device and build tools. If several devices are connected, ask me which one to use.',
    'Use the source from '+repository+' and follow docs/mobile.md. Ask before downloading or changing files. '+build,
    'Confirm the target with me before installing or updating. Keep existing data and system protections intact. Leave sign-in, signing choices, device trust, permissions and pairing to me. Never ask for credentials or a pairing link.',
    'Verify the installed version. Guide me through pairing. '+pairing+' Check available actions and only offer on-device AI if the phone reports it as ready.'
  ].join('\n\n')
  return {title,requirements,steps,agent,pairing,prompt,source:repository+'/tree/main/'+key}
}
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
