// All changes, including the Git index used to check reversibility, occur in
// a disposable copy of the public source files. Nothing is built or deployed.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {sources} from '../scripts/configure-portal.js'

const script='scripts/configure-portal.js',original='luma.kaikoh.io',upstream='https://github.com/kaikoh95/luma'
const host='desk.example.test',origin='https://'+host,repo='https://github.com/test-team/custom.desk'
const args=[origin,'--repository',repo]
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'luma-source-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path=file=>join(root,file)
  function write(file,text){
    mkdirSync(dirname(path(file)),{recursive:true})
    writeFileSync(path(file),text)
  }
  const read=file=>readFileSync(path(file),'utf8')
  const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
  // Also run the same tests in a configured fork.
  const from=source('hub/cloud.js').match(/export const site='https:\/\/([^']+)'/)[1]
  const repository=source('web/release.js').match(/export const repository='([^']+)'/)[1]
  const escaped=repository.slice('https://github.com/'.length).replaceAll('/','\\/').replaceAll('.','\\.')
  for(const file of sources) write(file,source(file).replaceAll(from,original)
    .replaceAll(repository,upstream).replaceAll(escaped+'\\/releases','kaikoh95\\/luma\\/releases'))
  write(script,source(script))
  write('package.json','{"type":"module"}')
  for(const file of ['scripts/sync-setup-prompt.js','web/builds.js']) write(file,source(file))
  const env={HOME:root,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'}
  const run=(cmd,argv)=>spawnSync(cmd,argv,{cwd:root,env,encoding:'utf8',timeout:10000})
  const node=(...argv)=>run(process.execPath,argv)
  const git=(...argv)=>run('git',argv)
  const configure=(...argv)=>node(script,...argv)
  return {path,read,write,configure,git,node}
}
function ok(result){
  assert.equal(result.status,0,result.stderr||String(result.error))
  return result.stdout
}

test('source-only preview, complete portal and installer retargeting, bundle check and clean Git restore',t=>{
  const {read,write,configure,path,git,node}=fixture(t)
  const tunnel='scripts/portal-macos.sh'
  chmodSync(path(tunnel),0o755)
  write('web/app.js',read('web/app.js')+"\n// Unrelated https://sub."+original+" and https://"+original+".test\n"+
    "// Encoded invite "+encodeURIComponent("https://"+original)+"\n")
  ok(git('init','--quiet','--template='))
  ok(git('add','--','.'))
  const ignored=['.env','state/tasks.json','site/supabase.json','releases/old.zip','tmp/other.js','setup/handout.txt']
  for(const file of ignored) write(file,original)
  assert.match(ok(configure(...args)),/Preview only/)
  ok(git('diff','--quiet'))
  assert.notEqual(configure(...args,'--check').status,0)
  ok(configure(...args,'--apply'))
  assert.deepEqual(ok(git('diff','--name-only')).trim().split('\n'),[...sources].sort())
  if(process.platform!=='win32') assert.equal(statSync(path(tunnel)).mode&0o777,0o755)
  ok(configure(...args,'--check'))
  ok(node('scripts/sync-setup-prompt.js','--check'))
  for(const file of sources){
    if(!['hub/cloud.js','web/app.js'].includes(file)) assert(!read(file).includes(original),file)
    assert(!read(file).includes(upstream),file)
  }
  assert(read('hub/cloud.js').includes("export const site='"+origin+"'"))
  assert(read('hub/cloud.js').includes("cloud?.origin??'https://"+original+"'"))
  assert(read('web/app.js').includes('https://sub.'+original+' and https://'+original+'.test'))
  assert(read('web/app.js').includes(origin+'/workspace'))
  assert(read('web/app.js').includes(encodeURIComponent(origin)))
  assert(read('web/release.js').includes("repository='"+repo+"'"))
  assert(read('site/public/index.html').includes(repo+'/releases/latest/download/'))
  for(const file of ['web/index.html','mac/Launcher/Navigation.swift','windows/Settings.cs','site/public/workspace.html'])
    assert(read(file).includes(repo+'/blob/main/docs/self-hosting.md'),file)
  assert(read('site/client/auth-client.js').includes("home='"+origin+"/'"))
  assert(read('site/lib/auth.js').includes("origin='"+origin+"'"))
  assert(read('site/server.js').includes("origin='"+origin+"'"))
  assert(read(tunnel).includes("httpHostHeader':'"+host+"'"))
  assert(read(tunnel).includes('http://'+host+'/api/session'))
  assert(read('scripts/portal-monitor.py').includes('HOST = "'+host+'"'))
  assert(read('windows/TaskRelay.cs').includes('"'+origin+'"'))
  assert(read('windows/tests/CloudChecks.cs').includes(origin+'/api/tasks'))
  assert(read('tests/routing-ui.js').includes('test-team\\/custom\\.desk\\/releases'))
  for(const file of ignored) assert.equal(read(file),original)
  const bundle='site/public/auth-client.js'
  write(bundle,'https://'+original+'/')
  assert.match(configure(...args,'--check').stderr,/Stale auth bundle/)
  assert.equal(read(bundle),'https://'+original+'/')
  write(bundle,origin+'/')
  ok(configure(...args,'--check'))
  const cloud=read('hub/cloud.js')
  write('hub/cloud.js',cloud.replaceAll(original,host))
  assert.match(configure(...args,'--check').stderr,/historical sync registration/)
  write('hub/cloud.js',cloud)
  write('site/server.js',read('site/server.js').replace(origin,'https://other.'+host))
  assert.notEqual(configure(...args,'--check').status,0)
  ok(git('restore','--worktree','--','.'))
  ok(git('diff','--quiet'))
  for(const file of ignored) assert.equal(read(file),original)
})

test('a fork resolves one public tag for matching installers and checksums',async t=>{
  const {path,read,configure}=fixture(t)
  ok(configure(...args,'--apply'))
  const {releasePage,assetRoot,packages,macDiskImage,releasePrompt}=await import(pathToFileURL(path('web/release.js')))
  assert.equal(releasePage,repo+'/releases/latest')
  assert.equal(assetRoot,releasePage+'/download/')
  assert.equal(packages.macos,'Luma-macOS-arm64.zip')
  assert.equal(macDiskImage,'Luma-macOS-arm64.dmg')
  for(const file of ['mac/Launcher/Navigation.swift','mac/Tests/NavigationTests.swift'])
    assert(read(file).includes(releasePage),file)
  for(const file of ['README.md','docs/install.md','site/public/index.html']){
    const source=read(file)
    assert(source.includes(releasePage),file)
    assert(!source.includes(repo+'/releases/tag/') && !source.includes(repo+'/releases/download/'),file)
    for(const asset of [macDiskImage,packages.windows,packages['linux-x64'],packages['linux-arm64']])
      assert(source.includes(assetRoot+asset),file+' '+asset)
  }
  for(const dmg of [true,false]) for(const key of ['',...Object.keys(packages)]){
    const prompt=releasePrompt(key,{dmg})
    assert.equal(prompt.split(releasePage).length-1,1)
    assert(!prompt.includes(upstream) && !prompt.includes(assetRoot))
    assert(prompt.includes(origin+'/workspace'))
    assert.match(prompt,/published tag.*same tag.*SHA-256.*exact filename/is)
    for(const [platform,asset] of Object.entries(packages)){
      const include=!key || platform===key
      assert.equal(prompt.includes(asset+' · SHA256SUMS'),include && !(dmg && platform==='macos'))
    }
    assert.equal(prompt.includes(macDiskImage+' · Luma-Extras-SHA256SUMS'),dmg && (!key || key==='macos'))
    if(key==='macos') assert.match(prompt,dmg?/Open the DMG/:/Unzip the download/)
  }
})

test('the install guide and landing page both track the shared assistant prompt',t=>{
  const {read,write,node}=fixture(t)
  const sync='scripts/sync-setup-prompt.js'
  ok(node(sync,'--check'))
  for(const [file,phrase] of [
    ['docs/install.md','Help me install the latest Luma release'],
    ['site/public/index.html','Help me install the latest Luma release'],
    ['site/public/index.html','<span id="web-install-note">Use Luma']
  ]){
    const original=read(file)
    write(file,original.replace(phrase,'Stale setup instructions'))
    assert.notEqual(node(sync,'--check').status,0)
    ok(node(sync))
    assert.equal(read(file),original)
  }
  ok(node(sync,'--check'))
})

test('reject unsafe origins, upstream builds and unexpected arguments before writing',t=>{
  const {read,configure}=fixture(t)
  const initial=read('hub/cloud.js')
  for(const bad of ['http://portal.test','https://'+original,'https://localhost','https://127.0.0.1',
    'https://user@portal.test','https://*.test','https://demo-.test',origin+'/',origin+':443',
    origin+'#anything',origin+'?query',origin+'/workspace',origin+'\n','https://'+('a'.repeat(64))+'.test'])
    assert.notEqual(configure(bad,'--repository',repo,'--apply').status,0)
  for(const bad of [upstream,upstream.toUpperCase(),'https://github.com/user','https://other.test/user/repo',
    repo+'.git',repo+'/path',repo+'?next',repo+'#frag','https://github.com/user/..'])
    assert.notEqual(configure(origin,'--repository',bad,'--apply').status,0)
  assert.notEqual(configure(origin,'--apply').status,0)
  assert.notEqual(configure(...args,'--check','--apply').status,0)
  assert.equal(read('hub/cloud.js'),initial)
})

test('unexpected source or a linked path fails preflight before the first write',t=>{
  const {read,write,path,configure}=fixture(t)
  const first=read('hub/cloud.js'),last=sources.at(-1)
  write(last,'Changed upstream source')
  assert.notEqual(configure(...args,'--apply').status,0)
  assert.equal(read('hub/cloud.js'),first)
  renameSync(path('site'),path('outside'))
  symlinkSync(path('outside'),path('site'),'junction')
  assert.match(configure(...args,'--apply').stderr,/ordinary source file/)
  assert.equal(read('hub/cloud.js'),first)
})
