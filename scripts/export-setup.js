// Export a private local handout and one pre-install prompt for each package.
// Requires the existing private listener. Does not turn on sharing or issue invites.
import {interfaces} from '../hub/server.js'
import {onboardingPrompt,privateInstaller,setupText} from '../web/tailscale-setup.js'
import {valid,platforms} from '../web/builds.js'
import {mkdir,writeFile,copyFile,chmod,readFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
const root=fileURLToPath(new URL('../',import.meta.url))
const dir=join(root,'setup')
const host=interfaces().find(x=>x.kind==='tailscale')?.host
const origin='http://'+host+':9443'
const url=privateInstaller(origin)
if(!url) throw new Error('Connect this Mac to Tailscale first.')
const manifest=await fetch(origin+'/releases/manifest.json',{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000)})
if(!manifest.ok) throw new Error('Open Luma and enable private web access first.')
const files=(await manifest.json())?.files
const expected=(await readFile(join(root,'releases/SHA256SUMS'),'utf8')).trim().split(/\r?\n/)
const required=['macos','windows']
if(!Array.isArray(files) || files.length!==required.length ||
   !files.every(f=>valid(f) && expected.includes(f.sha256+'  '+f.name)) ||
   !required.every(platform=>files.some(f=>f.platform===platform)))
  throw new Error('Check the staged macOS and Windows ZIPs against the local release manifest before exporting.')
await mkdir(dir,{recursive:true,mode:0o700})
const save=async(file,content)=>writeFile(join(dir,file),content+'\n',{mode:0o600})
await save('Luma-Setup.txt',setupText({origin}))
await save('Luma-AI-prompt.txt',onboardingPrompt({origin}))
for(const file of files){
  const platform=file.platform
  await save('Luma-'+platforms[platform].title+'-AI-prompt.txt',onboardingPrompt({origin,platform,file}))
}
execFileSync(process.execPath,['scripts/setup-card.js',url],{cwd:root})
await copyFile(join(root,'tmp/Luma-Setup.pdf'),join(dir,'Luma-Setup.pdf'))
await chmod(join(dir,'Luma-Setup.pdf'),0o600)
console.log('Saved '+(files.length+3)+' private setup files in setup/. No invitations or credentials included.')
