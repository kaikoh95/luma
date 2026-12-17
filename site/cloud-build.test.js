import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {buildPortal} from './cloud/build.js'
import {assets,origin} from './server.js'

const config=JSON.parse(readFileSync(new URL('./wrangler.json',import.meta.url)))

test('cloud release publishes just the current public portal and routes HTML through the Worker',async t=>{
  const out=mkdtempSync(join(tmpdir(),'luma-cloud-build-'))
  t.after(()=>rmSync(out,{recursive:true,force:true}))
  const dir=join(out,'static')
  const {pages,version}=assets(true)
  await buildPortal(out)
  writeFileSync(join(dir,'obsolete.txt'),'older build')
  await buildPortal(out)
  const expected=['_headers','release-qr.png']
  for(const [path,{files,type}] of pages){
    const file=path==='/'?'index.html':path.slice(1)+(type==='html'?'.html':'')
    expected.push(file)
    assert.ok(readFileSync(join(dir,file)).equals(files.identity),file)
    if(type==='html') assert.ok(config.assets.run_worker_first.includes(path),path)
  }
  assert.deepEqual(readdirSync(dir).sort(),expected.sort())
  assert.equal(config.assets.directory,'./build/cloud/static')
  assert.ok(config.assets.run_worker_first.includes('/api/*'))
  assert.ok(config.assets.run_worker_first.includes('/workspace/*'))
  assert.ok(config.assets.run_worker_first.includes('/install/*'))
  assert.equal(config.workers_dev,false)
  assert.equal(config.preview_urls,false)
  const routes=await import('data:text/javascript;base64,'+readFileSync(join(out,'generated.js')).toString('base64'))
  assert.equal(routes.origin,origin)
  assert.equal(routes.version,version)
  assert.ok(readFileSync(join(out,'static','workspace-routes.js'),'utf8').includes('workspaceRoute'))
})
