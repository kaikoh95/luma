// Run in a fresh source checkout. Keep one trusted origin per build.
import {chmodSync,lstatSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const upstream='luma.kaikoh.io',repository='https://github.com/kaikoh95/luma'
const hosts=[
  'hub/cloud.js','web/app.js','web/release.js','mac/Launcher/App.swift','windows/TaskRelay.cs',
  'ios/Luma/Protocol.swift','android/src/app/luma/Pairing.java',
  'site/server.js','site/lib/auth.js','site/client/auth-client.js',
  'site/public/index.html','site/public/privacy.html','site/public/robots.txt','site/public/sitemap.xml',
  'scripts/portal-macos.sh','scripts/portal-monitor.py',
  'README.md','docs/install.md','docs/portal-accounts.md','docs/agent.md','docs/tailscale.md',
  'android/README.md','ios/README.md','windows/README.md',
  'tests/portal-account-ui.js','tests/portal-monitor.test.py','windows/tests/CloudChecks.cs',
  'android/test/CloudTaskTest.java','ios/Tests/ProtocolSmoke.swift'
]
const downloads=['README.md','docs/install.md','web/release.js','web/index.html',
  'mac/Launcher/App.swift','windows/Settings.cs','site/public/index.html',
  'site/public/privacy.html','site/public/workspace.html','tests/portal-privacy-ui.js','tests/tailscale-setup-ui.js']
const patterns=['tests/routing-ui.js','tests/tailscale-setup-ui.js']
export const sources=[...new Set([...hosts,...downloads,...patterns])]
const usage='node scripts/configure-portal.js https://portal.example.org --repository https://github.com/OWNER/REPO [--apply | --check]'
function parse([origin,flag,repo,mode='--preview',...extra]){
  if(flag!=='--repository'||!repo||extra.length||!['--preview','--apply','--check'].includes(mode)) throw Error(usage)
  const host=origin.slice(8)
  if(!origin.startsWith('https://') || host.length>253 || !/\.[a-z]{2,63}$/.test(host) ||
    !host.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
    host===upstream || host.endsWith('.localhost') || new URL(origin).origin!==origin)
    throw Error('Use a new lowercase HTTPS origin with a DNS name only, without a trailing slash.')
  if(!/^https:\/\/github\.com\/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_-][a-z0-9_.-]{0,99}$/i.test(repo) ||
    !repo.startsWith('https://github.com/') || /\.git$/i.test(repo) || repo.toLowerCase()===repository)
    throw Error('Provide the HTTPS URL of your own GitHub release repository, without .git or a trailing slash.')
  return {host,repo,mode}
}

function source(file){
  const path=join(root,file),stat=lstatSync(path,{throwIfNoEntry:false})
  if(!stat?.isFile()||stat.nlink!==1||realpathSync(path)!==path)
    throw Error('Expected an ordinary source file in this checkout: '+file)
  return {file,path,mode:stat.mode&0o777,text:readFileSync(path,'utf8')}
}

function plan({host,repo,mode}){
  const check=mode==='--check'
  const regexPath=repo.slice('https://github.com/'.length).replaceAll('/','\\/').replaceAll('.','\\.')
  // Match the complete name, including URL-encoded invitation test fixtures.
  const exact=value=>new RegExp('(?:(?<![\\w.-])|(?<=%2F))'+value.replaceAll('\\','\\\\').replaceAll('.','\\.')+'(?![\\w-]|\\.[\\w-])','g')
  const changes=[]
  for(const file of sources){
    const entry=source(file)
    let text=entry.text
    function substitute(from,to){
      if(check){
        if(!exact(to).test(text) || exact(from).test(text)) throw Error('Configuration mismatch in '+file)
      }else{
        if(!exact(from).test(text)) throw Error('Expected the original source in '+file+'. Use a clean clone or --check.')
        text=text.replaceAll(exact(from),to)
      }
    }
    // Keep the legacy registration guard bound to its historical origin.
    if(file==='hub/cloud.js'){
      if(!text.includes("cloud?.origin??'https://"+upstream+"'"))
        throw Error('Check the historical sync registration guard in '+file)
      substitute("export const site='https://"+upstream+"'","export const site='https://"+host+"'")
    }else if(hosts.includes(file)) substitute(upstream,host)
    if(downloads.includes(file)) substitute(repository,repo)
    if(patterns.includes(file)) substitute('kaikoh95\\/luma\\/releases',regexPath+'\\/releases')
    if(!check) changes.push({...entry,text})
  }
  // This ignored asset is rebuilt by npm. Never patch a generated bundle.
  const client='site/public/auth-client.js'
  if(check && lstatSync(join(root,client),{throwIfNoEntry:false})){
    const {text}=source(client)
    if(exact(upstream).test(text)||!text.includes('https://'+host+'/'))
      throw Error('Stale auth bundle. Run npm --prefix site run build, then --check again.')
  }
  return changes
}

function run(args){
  const settings=parse(args)
  const changes=plan(settings) // Preflight every file before the first write.
  if(settings.mode==='--check') return console.log('Portal and release source settings verified.')
  console.log('Portal https://'+settings.host+'\nReleases '+settings.repo+'\n'+changes.map(c=>c.file).join('\n'))
  if(settings.mode!=='--apply') return console.log('Preview only. Add --apply to write these source files.')
  for(const {path,text,mode} of changes){
    const temp=path+'.'+randomUUID()
    writeFileSync(temp,text,{flag:'wx',mode})
    try{chmodSync(temp,mode);renameSync(temp,path)}
    catch(error){unlinkSync(temp);throw error}
  }
  console.log('Source configured. Rebuild the site and clients, then run --check. No services changed.')
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{run(process.argv.slice(2))}
  catch(error){console.error(error.message);process.exitCode=1}
}
