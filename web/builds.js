export const discoveryStep='On the coordinator, open Settings → Agent settings → Scan this computer. Expand On this computer to check for installed apps and command-line tools such as Codex, Claude and Gemini, plus models served by Ollama, LM Studio or llama.cpp. Start a missing local server yourself and scan again.'
export const permissionStep='Review permissions on each device and grant only what you need. On Mac, open Settings → Mac permissions for notifications, Accessibility or Screen Recording. Pairing does not approve system prompts.'
export const assistantSetup=[
  discoveryStep,
  'Report available models separately from detected apps and tools. Show me which ones may send data outside this machine or incur charges. Show me the built-in tools and explain that Agent can keep working and using tokens until it finishes or stops. Let me choose the provider and optional connector tools. Leave sign-in, operating system prompts and Agent consent to me. Never read or copy tokens, credentials or configuration secrets. Do not start models or submit a test prompt without asking.',
  'After I save Agent settings, show me how to use Check connection. It sends one fixed prompt to the saved provider and may incur charges. Leave this button to me.',
  permissionStep
]
function linuxBuild(arch){
  const folder='Luma-Linux-'+arch
  return {
    title:'Linux '+arch, publicOnly:true,
    requirements:'Linux '+arch+' · Kernel 4.18+ · glibc 2.28+',
    action:'Download tar.gz',
    destination:'a new '+folder+' folder under my home directory',
    steps:[
      'Check the processor architecture with uname -m. Choose '+arch+' for '+(arch==='x64'?'x86_64':'aarch64')+'. Extract '+folder+'.tar.gz under your home directory.',
      'As a regular user, open a terminal in '+folder+' and run ./Luma.sh. Keep the terminal open. The bundled Node runtime starts the coordinator. Install xdg-open for automatic browser launch.'
    ],
    verify:'Check that the private dashboard opens. Keep its local address private.'
  }
}

export const platforms = {
  macos: {
    title: 'macOS', requirements: 'Apple silicon · macOS 14 or later', action: 'Download ZIP',
    destination: 'the current user’s ~/Applications/Luma.app on an Apple silicon Mac running macOS 14 or later',
    steps: [
      'Unzip the download and move Luma.app to the Applications folder in your home folder.',
      'Open Luma from Applications and check for its main window and Dock icon. Click the Dock icon to reopen a closed window. This build is ad hoc signed and has no Apple notarization. Stop if macOS blocks it.',
      'Keep Luma running to host your devices. To join another coordinator, ask its owner for a one-use app invitation for your account.'
    ],
    verify: 'Verify the local app signature and confirm the desktop window, Dock icon and menu bar icon appear. Leave account setup and pairing to me.'
  },
  windows: {
    title: 'Windows', requirements: 'Windows x64 · Unsigned development build', action: 'Download ZIP',
    destination: String.raw`a new %LOCALAPPDATA%\Programs\Luma folder on my Windows x64 PC`,
    steps: [
      'Extract the entire ZIP under your user profile. Keep the coordinator folder beside Luma.exe. The .NET and Node runtimes are included.',
      'Open Luma.exe. Choose Start coordinator to host a dashboard here, or Connect to coordinator to join an existing one. Stop if Windows blocks this build.'
    ],
    verify: 'Check that Luma.exe opens. Let me choose whether to host or join.'
  },
  'linux-x64':linuxBuild('x64'),
  'linux-arm64':linuxBuild('arm64'),
  android: {
    title: 'Android', requirements: 'Android 8.0 or later · Development APK', action: 'Download APK',
    destination: 'the Downloads folder on my Android 8.0 or newer device, then the Android system package installer',
    steps: [
      'Save the development APK in Downloads. Open the file and review the app details in the Android installer.',
      'Confirm installation yourself, then open Luma. Stop if Android blocks the app.'
    ],
    verify: 'Guide me through the on-device installer. I will confirm installation myself. Verify that Luma opens to its phone pairing screen.'
  },
  ios: {
    title: 'iOS', requirements: 'iOS 17+ · Source project for Xcode 26.1+ on Mac', action: 'Get source ZIP',
    destination: 'a new ~/Developer/Luma folder on my Mac with Xcode 26.1 or later, for my iPhone running iOS 17 or later',
    steps: [
      'Unzip the source on a Mac. Open ios/Luma.xcodeproj in Xcode and choose your signing team for both the app and widget.',
      'Select your iPhone as the destination and run the Luma scheme. Review signing and device prompts yourself.'
    ],
    verify: 'I will handle Apple sign-in, signing and device confirmations myself. Verify that the Luma scheme builds and opens on my iPhone at its pairing screen.'
  }
}

export function valid(file) {
  return file && Object.hasOwn(platforms, file.platform) && !platforms[file.platform].publicOnly &&
    typeof file.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(file.name) &&
    file.name.endsWith(file.platform === 'android' ? '.apk' : '.zip') &&
    file.url === '/releases/' + file.name && Number.isSafeInteger(file.size) && file.size > 0 &&
    typeof file.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(file.sha256)
}
