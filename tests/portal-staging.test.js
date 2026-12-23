// The real macOS installer runs in a disposable home under /tmp. Its copy,
// sign-in client build, sandbox and preflight are real. Stand-ins take the
// place of launchctl, npm, curl and cloudflared, so no service is loaded,
// no tunnel starts and nothing is downloaded.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {dirname,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const repo=dirname(dirname(fileURLToPath(import.meta.url)))
const installer=join(repo,'scripts/portal-macos.sh'),packages=join(repo,'site/node_modules')

function unavailable(){
  if(process.platform!=='darwin') return 'The portal installer runs on macOS only'
  // The coordinator's tests also run on older Node.js. The installer stages
  // the Node.js that runs this test, and the portal needs its own version.
  const needed=parseInt(JSON.parse(readFileSync(join(repo,'site/package.json'),'utf8')).engines?.node)
  if(parseInt(process.versions.node)<needed) return 'The portal needs Node.js '+needed+' and this is Node.js '+process.versions.node
  if(['jose','pdfjs-dist','esbuild','@supabase/auth-js'].some(name=>!existsSync(join(packages,name,'package.json'))))
    return 'Install the site packages first: run npm ci --prefix site --include=dev'
  // The installer runs python3. On a Mac without the command line tools
  // /usr/bin/python3 opens an install dialog when it runs. xcode-select says
  // where the tools are without one. Both are asked in an empty environment,
  // because the installer below does not inherit this one.
  const developer=spawnSync('/usr/bin/xcode-select',['-p'],{env:{},encoding:'utf8',timeout:10000})
  if(developer.status!==0 || !existsSync(join(developer.stdout.trim(),'usr/bin/python3')))
    return 'The Xcode command line tools, which provide python3, are not installed'
  if(spawnSync('/usr/bin/python3',['-I','-B','-c','pass'],{env:{},timeout:20000}).status!==0) return '/usr/bin/python3 cannot start'
  return false
}

const standIns={
  // Loads nothing. The installer reads the tunnel's state from print.
  launchctl:'if [[ "$1" == print ]]; then echo "state = running"; fi\n',
  // What a ready portal answers on its private socket.
  curl:'echo \'{"supabase":{},"nonce":"fixture"}\'\n',
  cloudflared:'exit 0\n',
  sleep:'exit 0\n',
  // The installer's two npm ci calls, served from the checkout's installed
  // packages. The production set is copied and not linked, because the
  // preflight's sandbox cannot read the checkout.
  npm:`set -eu
here="$(dirname "$0")"
[[ "$1" == ci ]]
case " $* " in
    *" --include=dev "*) ln -s "$here/packages" node_modules ;;
    *" --omit=dev "*) exec "$here/node" "$here/production.cjs" "$here/packages" ;;
    *) exit 64 ;;
esac
`}
const production=`const {cpSync,readFileSync}=require('node:fs')
const {join}=require('node:path')
for(const [path,entry] of Object.entries(JSON.parse(readFileSync('package-lock.json','utf8')).packages)){
  if(!path || entry.dev || entry.optional || entry.devOptional) continue
  if(!path.startsWith('node_modules/')) throw Error('Unexpected package path '+path)
  cpSync(join(process.argv[2],path.slice('node_modules/'.length)),path,{recursive:true})
}
`
// The installer's own preflight, for either sign-in method.
const starting=`import {portal} from './site/server.js'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const [dir,method]=process.argv.slice(1),secret=randomBytes(32).toString('base64url')
portal(method==='supabase'?{dir,secret,supabase:JSON.parse(readFileSync('site/supabase.json','utf8'))}
  :{dir,secret,clientId:'1-fixture.apps.googleusercontent.com'}).close()
`

// Every file that the portal's relative imports reach, with the file that
// names it. An import whose path is computed cannot be followed.
function reached(){
  const files=new Map([['site/server.js',''],
    ...readdirSync(join(repo,'site/lib')).filter(name=>name.endsWith('.js')).map(name=>['site/lib/'+name,''])])
  for(const [file,from] of files){
    assert.ok(existsSync(join(repo,file)),from+' imports '+file+', which does not exist')
    for(const [,,specifier] of readFileSync(join(repo,file),'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/g)){
      const target=relative(repo,resolve(repo,dirname(file),specifier))
      if(!files.has(target)) files.set(target,file)
    }
  }
  return files
}

test('the macOS installer stages what the portal imports and reads',{skip:unavailable()},async t=>{
  // The installer refuses a long Unix socket path, and its sandbox rules
  // name real paths. So the home sits under the real /tmp.
  const root=realpathSync(mkdtempSync('/tmp/luma-staging-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const home=join(root,'home'),base=join(home,'Library/Application Support/LumaPortal'),tools=join(root,'tools')
  mkdirSync(base,{recursive:true})
  mkdirSync(tools)
  writeFileSync(join(base,'tunnel.json'),'{"TunnelID":"00000000-0000-4000-8000-000000000000"}')
  writeFileSync(join(base,'supabase.json'),
    JSON.stringify({url:'https://fixture.supabase.co',publishableKey:'sb_publishable_fixture_only',email:true}))
  // The installer puts its Node's directory first on PATH. With Node among
  // the stand-ins, the npm beside the real Node stays out of reach.
  symlinkSync(process.execPath,join(tools,'node'))
  symlinkSync(packages,join(tools,'packages'))
  writeFileSync(join(tools,'production.cjs'),production)
  for(const [name,text] of Object.entries(standIns)){
    writeFileSync(join(tools,name),'#!/bin/bash\n'+text)
    chmodSync(join(tools,name),0o700)
  }
  const env={HOME:home,TMPDIR:root,PATH:tools+':/usr/bin:/bin',LUMA_NODE:join(tools,'node')}
  // A stand-in on PATH protects nothing once the installer names a program
  // by its path or searches another directory first, and the real launchctl
  // would act on this Mac's own portal.
  const text=readFileSync(installer,'utf8')
  assert.doesNotMatch(text,/\/(?:launchctl|npm|curl|cloudflared)(?![\w.-])/)
  assert.deepEqual(text.match(/\bPATH=.*/g),['PATH="$(dirname "$node"):$PATH"'])
  const found=spawnSync('/bin/bash',['-c','command -v '+Object.keys(standIns).join(' ')],{env,encoding:'utf8',timeout:10000})
  assert.deepEqual(found.stdout.split('\n').filter(Boolean),Object.keys(standIns).map(name=>join(tools,name)))

  const install=spawnSync('/bin/bash',[installer],{cwd:root,env,encoding:'utf8',timeout:120000})
  assert.equal(install.status,0,'The installer failed.\n'+install.stdout+install.stderr+(install.error?String(install.error):''))
  const app=join(base,'app')

  await t.test('the installed app starts with Supabase sign-in and with Google sign-in',()=>{
    for(const method of ['supabase','google']){
      const state=join(root,'state-'+method)
      mkdirSync(state)
      const start=spawnSync(process.execPath,['--input-type=module','-e',starting,state,method],
        {cwd:app,env:{},encoding:'utf8',timeout:60000})
      assert.equal(start.status,0,'The installed app cannot start with '+method+' sign-in.\n'+start.stderr+(start.error?String(start.error):''))
    }
  })

  await t.test('every import that leaves site/ is staged and named in the Linux guide',()=>{
    const guide=readFileSync(join(repo,'docs/self-hosting.md'),'utf8'),problems=[]
    const outside=[...reached().keys()].filter(file=>!file.startsWith('site/'))
    assert.notEqual(outside.length,0,'The walk found no import that leaves site/')
    for(const file of outside){
      const staged=join(app,file)
      if(!existsSync(staged) || !readFileSync(staged).equals(readFileSync(join(repo,file))))
        problems.push(file+' is not staged by the installer')
      // The guide's runtime copy is site/, the web/ tree and the files it names.
      if(!file.startsWith('web/') && !guide.includes(file)) problems.push(file+' is not named in docs/self-hosting.md')
    }
    assert.deepEqual(problems,[])
  })
})
