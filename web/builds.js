export const discoveryStep='On the coordinator, open Settings → Luma intelligence → Scan this computer. In the web workspace, use Settings → Luma intelligence → Models by feature → Scan coordinator.'
export const permissionStep='Review permissions on each device. On a Mac, choose Luma → Mac permissions… for notifications, Accessibility and Screen Recording. Pairing does not grant these permissions.'
const assistantSetup=[
  discoveryStep,
  'Expand “On this computer” in the app or “On the coordinator” on the web. Look for installed tools like Codex, Claude Code and Gemini CLI. List available models separately, including Ollama, LM Studio or llama.cpp models. Detection does not confirm sign-in.',
  'Explain which machine runs the model, where actions happen and what the provider receives. Include usage limits and costs for repeated requests.',
  'Let me choose the provider, model, effort and permissions from the available options. Review tools, connectors and existing skills. In Models by feature, help me choose a fallback and review Notes and Schedules. Use Apple Intelligence only if I choose it.',
  permissionStep,
  'Show me Check connection after I save. It sends a test prompt that may incur charges. Leave that button to me. Select the Luma mascot and show me the voice controls without starting the microphone.'
]

export function setupPrompt(intro,steps){
  return [
    intro,
    'Confirm my operating system and processor. If Luma is already installed, ask whether to skip to setup. Ask before downloading, opening an app or changing files. Keep system protections enabled. Stop if installation is blocked.',
    'Leave sign-in, pairing codes, signing, permissions and approvals to me. Never request private links or credentials, read secrets, change network settings or start remote control. Ask before starting a model or sending a test prompt.',
    ...steps,
    ...assistantSetup
  ].join('\n\n')
}

// A prompt covering several platforms needs the shared Linux steps only once.
export function installSteps(builds){
  return [...new Set(builds.map(build=>build.steps.slice(0,2).join('\n')))]
}
function linuxBuild(arch){
  const folder='Luma-Linux-'+arch
  const runtime='Kernel 4.18+ · glibc 2.28+ · libatomic'
  return {
    title:'Linux '+arch, publicOnly:true,
    requirements:'Linux '+arch+' · '+runtime,
    familyRequirements:'Linux x64 or arm64 · '+runtime,
    action:'Download tar.gz',
    destination:'a new '+folder+' folder under my home directory',
    steps:[
      'On Linux, check uname -m. Choose x64 for x86_64 or arm64 for aarch64. Extract the archive under your home directory.',
      'Run ./Luma.sh in the extracted folder as a regular user. Keep the terminal open. Automatic browser launch needs xdg-open.'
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
      'Open Luma from Applications and check for its Dock icon. This development build is ad hoc signed without Apple notarization. Stop if macOS blocks it.',
      'Keep Luma running to host your devices. To join another coordinator, ask its owner for a one-use app invitation for your account.'
    ],
    verify: 'Verify the local app signature and confirm the desktop window, Dock icon and menu bar icon appear. Leave account setup and pairing to me.'
  },
  windows: {
    title: 'Windows', requirements: 'Windows x64 · Unsigned development build', action: 'Download ZIP',
    destination: String.raw`a new %LOCALAPPDATA%\Programs\Luma folder on my Windows x64 PC`,
    steps: [
      'On Windows, extract the entire ZIP under your user profile. Keep the coordinator folder beside Luma.exe.',
      'Open Luma.exe. Choose Start coordinator to host a dashboard here, or Connect to coordinator to join an existing one. Stop if Windows blocks this build.'
    ],
    verify: 'Check that Luma.exe opens. Let me choose whether to host or join.'
  },
  'linux-x64':linuxBuild('x64'),
  'linux-arm64':linuxBuild('arm64')
}

export function valid(file) {
  return file && Object.hasOwn(platforms, file.platform) && !platforms[file.platform].publicOnly &&
    typeof file.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(file.name) &&
    file.name === (file.platform==='macos'?'Luma-macOS-arm64.zip':'Luma-Windows-x64.zip') &&
    file.url === '/releases/' + file.name && Number.isSafeInteger(file.size) && file.size > 0 &&
    typeof file.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(file.sha256)
}
