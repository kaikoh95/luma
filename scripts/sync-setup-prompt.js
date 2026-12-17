// Generate both offline copies from the same installer used by the app and portal.
import {readFileSync,writeFileSync} from 'node:fs'
import {releaseBuild,releasePage,releasePrompt,webSetup,repository} from '../web/release.js'

const prompt=releasePrompt('',{dmg:true})
if(!prompt || prompt.split(releasePage).length!==2) throw Error('Check the public setup prompt and release link.')
const html=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
// Keep the help section available before JavaScript loads.
const systems=[['Mac','macos'],['Windows','windows'],['Linux','linux-x64']].map(([label,key])=>{
  const {familyRequirements,requirements,steps}=releaseBuild(key,{dmg:true})
  return '            <dt>'+label+'</dt><dd><strong>'+html(familyRequirements||requirements)+'</strong>. '+html(steps.join(' '))+'</dd>'
})
systems.push('            <dt>iOS</dt><dd><strong>iOS 17+ · Mac with Xcode 26.1+</strong>. Open the <a href="'+repository+'/tree/main/ios">iOS project</a>, select your signing team and run it on your iPhone. A free Apple Account works with Personal Team. Rebuild and install every 7 days.</dd>')
systems.push('            <dt>Android</dt><dd><strong>Android 8+</strong>. Open the <a href="'+repository+'/tree/main/android">Android project</a> in Android Studio, select your phone and click Run. Or build a locally signed debug APK with Gradle and install it with adb.</dd>')
systems.push('            <dt>Web</dt><dd><span id="web-install-note">'+html(webSetup)+'</span> <a href="/workspace">Open the web workspace</a>.</dd>')
function sync(path,parts){
  const file=new URL('../'+path,import.meta.url)
  const source=readFileSync(file,'utf8')
  let output=source
  for(const [pattern,text] of parts){
    if(!pattern.test(output)) throw Error('Missing setup instructions in '+path)
    output=output.replace(pattern,(_,start,end)=>start+text+end)
  }
  if(source===output) return
  if(process.argv.includes('--check')) throw Error('Update '+path+' with node scripts/sync-setup-prompt.js')
  writeFileSync(file,output)
}
sync('docs/install.md',[
  [/(## Ask an AI assistant for help\n[\s\S]*?\x60{3}text\n)[\s\S]*?(\n\x60{3})/,prompt]
])
sync('site/public/index.html',[
  [/(<dl class="systems">\n)[\s\S]*?(\n +<\/dl>)/,systems.join('\n')],
  [/(<pre id="setup-prompt"[^>]*>)[\s\S]*?(<\/pre>)/,html(prompt)]
])
