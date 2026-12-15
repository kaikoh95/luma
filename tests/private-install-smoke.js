// Read-only smoke on this Mac's own, already enabled private installation page.
// It never starts a listener, pairs a device or changes network settings.
import {interfaces} from '../hub/server.js'
import {createHash} from 'node:crypto'
import {readFileSync,mkdirSync} from 'node:fs'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {join} from 'node:path'
const host=interfaces().find(a=>a.kind==='tailscale')?.host
assert.ok(host,'No verified Tailscale address')
const origin='http://'+host+':9443'
const get=async path=> {
  const res=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(30000)})
  assert.equal(res.status,200)
  return res
}
const local=Object.fromEntries(readFileSync('releases/SHA256SUMS','utf8').trim().split('\n').map(line=>line.split(/\s+/).reverse()))
const {files}=await (await get('/releases/manifest.json')).json()
assert.equal(files.length,4)
for(const file of files) {
  assert.equal(local[file.name],file.sha256)
  assert.equal(file.url,'/releases/'+file.name)
  const res=await get(file.url)
  const hash=createHash('sha256')
  let size=0
  for await(const part of res.body){hash.update(part);size+=part.length}
  assert.equal(size,file.size)
  assert.equal(hash.digest('hex'),file.sha256)
  console.log(file.name,'matches release')
}
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage({viewport:{width:1160,height:865},reducedMotion:'reduce'})
  const unexpected=[]
  await page.route('**/*',request=> {
    const url=new URL(request.request().url())
    if(url.origin===origin || url.protocol==='data:') return request.continue()
    unexpected.push(url.origin)
    return request.abort()
  })
  await page.goto(origin+'/install')
  await page.waitForSelector('#download:visible',{timeout:6500})
  if(process.env.LUMA_SHOTS){
    mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
    await page.screenshot({path:join(process.env.LUMA_SHOTS,'installer.png'),fullPage:true})
  }
  for(const file of files) {
    await page.click('[data-platform="'+file.platform+'"]')
    await page.click('#preview summary')
    const prompt=await page.locator('#prompt').innerText()
    assert.ok(prompt.includes(origin+file.url) && prompt.includes(file.sha256))
    assert.ok(prompt.includes('https://tailscale.com/download') && prompt.includes(origin+'/install/'+file.platform))
    assert.ok(!prompt.includes('127.0.0.1') && !prompt.includes('#token='))
    await page.goto(origin+'/install/'+file.platform+'/tailscale')
    await page.locator('#tailscale-guide[open]').waitFor()
    await page.locator('#copy-prompt').waitFor()
    assert.equal(await page.locator('[data-platform="'+file.platform+'"]').getAttribute('aria-pressed'),'true')
    assert.ok(!prompt.includes('#join=') && !prompt.includes('luma://pair'))
    assert.equal(await page.locator('#download').evaluate(a=>a.href),origin+file.url)
  }
  await page.goto(origin+'/usage')
  await page.waitForSelector('#join-form:visible',{timeout:6500})
  assert.deepEqual(unexpected,[])
  console.log('Chrome verified all private setup prompts, download links and the signed-out browser page.')
}finally{await browser.close()}
