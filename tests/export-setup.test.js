import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const origin='http://100.80.10.20:9443'
const build=(platform,name,hash)=>({platform,name,url:'/releases/'+name,size:1024,sha256:hash.repeat(64)})
const mac=build('macos','Luma-macOS-arm64.zip','a')
const win=build('windows','Luma-Windows-x64.zip','b')
const linux=build('linux-x64','Luma-Linux-x64.tar.gz','c')
const arm=build('linux-arm64','Luma-Linux-arm64.tar.gz','d')

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'luma-setup-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const dir of ['scripts','web','hub','releases','tmp']) mkdirSync(join(root,dir))
  for(const file of ['scripts/export-setup.js','web/builds.js','web/release.js','web/routes.js','web/tailscale-setup.js']){
    copyFileSync(new URL('../'+file,import.meta.url),join(root,file))
  }
  const write=(name,text)=>writeFileSync(join(root,name),text)
  write('package.json','{"type":"module"}')
  write('releases/SHA256SUMS',[mac,win,linux,arm].map(f=>f.sha256+'  '+f.name).join('\r\n')+'\r\n')
  // Stand in for network discovery, the private listener and the PDF renderer.
  write('hub/server.js',`
    import assert from 'node:assert/strict'
    export const interfaces=()=>[{kind:'tailscale',host:'${new URL(origin).hostname}'}]
    globalThis.fetch=async(url,options)=>{
      assert.equal(url,'${origin}/releases/manifest.json')
      assert.equal(options.redirect,'error')
      assert.equal(options.credentials,'omit')
      return Response.json(JSON.parse(process.env.TEST_MANIFEST))
    }
  `)
  write('scripts/setup-card.js',`
    import assert from 'node:assert/strict'
    import {writeFileSync} from 'node:fs'
    assert.deepEqual(process.argv.slice(2),['${origin}/install'])
    writeFileSync('tmp/Luma-Setup.pdf','sample PDF')
  `)
  return {
    dir:join(root,'setup'),
    run:files=>spawnSync(process.execPath,['scripts/export-setup.js'],{
      cwd:root,encoding:'utf8',timeout:10000,
      env:{HOME:root,TEST_MANIFEST:JSON.stringify({files})}
    })
  }
}

test('private setup exports one handout and four prompts or instructions for the two verified ZIPs',t=>{
  const {dir,run}=fixture(t)
  const result=run([win,mac])
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stdout,/Saved 5 private setup files/)
  assert.deepEqual(readdirSync(dir).sort(),[
    'Luma-AI-prompt.txt','Luma-Setup.pdf','Luma-Setup.txt','Luma-Windows-AI-prompt.txt','Luma-macOS-AI-prompt.txt'
  ])
  for(const [title,file] of [['Windows',win],['macOS',mac]]){
    const prompt=readFileSync(join(dir,'Luma-'+title+'-AI-prompt.txt'),'utf8')
    assert.ok(prompt.includes(origin+file.url))
    assert.ok(prompt.includes(file.sha256))
  }
  assert.equal(readFileSync(join(dir,'Luma-Setup.pdf'),'utf8'),'sample PDF')
})

test('private setup rejects missing, duplicate, extra or mismatched packages before writing anything',t=>{
  const {dir,run}=fixture(t)
  for(const files of [null,[mac],[win,win],[mac,win,linux,arm],[mac,linux],
    [mac,{...win,sha256:mac.sha256}],[win,{...mac,url:'/wrong'}]]){
    const result=run(files)
    assert.equal(result.status,1)
    assert.match(result.stderr,/Check the staged macOS and Windows ZIPs/)
    assert.ok(!existsSync(dir))
  }
})
