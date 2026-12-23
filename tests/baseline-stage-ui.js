// The baseline's stage: today's real pages in a real browser, on this machine only.
// usage: node tests/baseline-stage-ui.js [name ...] runs the cases whose name holds
// one of the words, or all of them. Run after npm --prefix site run build.
// BASELINE_EVIDENCE=<folder> saves screenshots and a small JSON of facts there.
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

// One limit over all cases, so a run that hangs still ends and says where.
const LIMIT_MS=10*60*1000
const evidence=process.env.BASELINE_EVIDENCE
const here=new URL('.',import.meta.url)
const text=path=>readFileSync(new URL(path,here),'utf8')
const open=new Set()
let running='nothing'

// What a stage starts and makes, so a case can prove that close left nothing.
function tracker(){
  const seen={pids:[],dirs:[],facts:[]}
  const track=(kind,value)=>seen[kind+'s'].push(value)
  return {seen,track}
}
function alive(pid){
  try{process.kill(pid,0);return true}catch(error){return error.code!=='ESRCH'}
}
async function gone({pids,dirs}){
  for(let waited=0;pids.some(alive) && waited<3000;waited+=100) await delay(100)
  assert.deepEqual(pids.filter(alive),[],'a process outlived close')
  assert.deepEqual(dirs.filter(dir=>existsSync(dir)),[],'a folder outlived close')
}
async function stageOf(options,seam){
  // Imported here, so a missing or broken stage fails the case and not the runner.
  const {openStage}=await import('./baseline/stage.js')
  const stage=await openStage(options,seam)
  open.add(stage)
  return stage
}
async function shut(stage){
  open.delete(stage)
  await stage.close()
}

const cases={
  // The workspace page opens signed in through the portal server with no intercepted request.
  async 'write-first'(){
    const {seen,track}=tracker()
    let stage
    try{
      stage=await stageOf({surface:'portal-web'},{coordinator:false,track})
      const {page}=stage
      assert.equal(page.url(),'https://luma.kaikoh.io/workspace')
      assert.equal(await page.evaluate(()=>isSecureContext),true)
      assert.equal(await page.locator('#connect').isVisible(),true,'the signed-in view is not showing')
      assert.equal(await page.locator('#signin').isVisible(),false)
      assert.equal(await page.locator('#account-name').textContent(),'owner@example.test')
      const pinned=JSON.parse(text('../node_modules/playwright-core/browsers.json')).browsers.find(b=>b.name==='chromium')
      assert.deepEqual(stage.browserInfo,{name:'chromium',version:pinned.browserVersion,headless:true})
      assert.equal(stage.standIn,'google-sign-in')

      const loaded=await stage.traffic()
      assert.ok(loaded.page.requests>5,'the portal process counted '+loaded.page.requests+' requests')
      assert.ok(loaded.page.signInReads>=2)
      assert.equal(loaded.page.refused,0)
      assert.ok(loaded.page.bytesUp>0 && loaded.page.bytesDown>loaded.page.bytesUp,'the link carried '+JSON.stringify(loaded.page))
      assert.deepEqual(loaded.coordinator,{requests:0,refused:0,transcriptWrites:0,stateWrites:0})

      // No request is answered by the harness: what the page fetches, the portal
      // process counts, and the bytes are the file's own.
      const file=readFileSync(new URL('../site/public/robots.txt',here))
      await stage.traffic()
      const bodies=await page.evaluate(()=>Promise.all(Array.from({length:5},async()=>{
        const response=await fetch('/robots.txt',{cache:'no-store'})
        return [response.status,Array.from(new Uint8Array(await response.arrayBuffer()))]
      })))
      const fetched=await stage.traffic()
      assert.equal(fetched.page.requests,5)
      for(const [status,bytes] of bodies){
        assert.equal(status,200)
        assert.ok(Buffer.from(bytes).equals(file),'the page did not get the file\'s own bytes')
      }
      assert.doesNotMatch(text('./baseline/stage.js'),/\.route\(|routeFromHAR|routeWebSocket|Fetch\.|\.clock\b|reducedMotion|emulateNetworkConditions/)

      if(evidence){
        // The owner's address sits in the account menu. Open it for the picture.
        await page.locator('#account-button').click()
        await page.screenshot({path:join(evidence,'write-first.png')})
      }
      await shut(stage)
      stage=null
      // The stage reports its connections when the page is ready and again when it closes.
      assert.ok(seen.facts.filter(fact=>fact.name==='connections').length>=2)
      for(const {name,value} of seen.facts){
        if(name!=='connections') continue
        assert.deepEqual(value.portal.hosts,{page:['luma.kaikoh.io'],relay:[]})
        assert.deepEqual(value.portal.peers,{page:['127.0.0.1'],relay:[]})
        assert.deepEqual(value.portal.outgoing,[])
        assert.deepEqual(value.link.peers,['127.0.0.1'])
        assert.ok(value.link.opened>0)
      }
      assert.ok(seen.pids.length>=3,'the stage tracked '+seen.pids.length+' processes')
      assert.equal(seen.dirs.length,1)
      await gone(seen)
      if(evidence) writeFileSync(join(evidence,'write-first.json'),JSON.stringify({
        address:'https://luma.kaikoh.io/workspace',browserInfo:{name:'chromium',version:pinned.browserVersion,headless:true},
        standIn:'google-sign-in',loaded,fetched,connections:seen.facts.at(-1).value,processes:seen.pids.length},null,2)+'\n')
    }finally{
      if(stage) await shut(stage)
    }
  }
}

const words=process.argv.slice(2)
const chosen=Object.keys(cases).filter(name=>!words.length || words.some(word=>name.includes(word)))
if(!chosen.length){
  console.log('no case matches '+words.join(' '))
  process.exit(1)
}
if(evidence) mkdirSync(evidence,{recursive:true})
const limit=setTimeout(async()=>{
  console.log('not ok - '+running+'\n  the run passed its limit of '+LIMIT_MS/60000+' minutes')
  await Promise.allSettled([...open].map(stage=>stage.close()))
  process.exit(1)
},LIMIT_MS)
let failed=0
for(const name of chosen){
  running=name
  const start=performance.now()
  try{
    await cases[name]()
    console.log('ok - '+name+' ('+((performance.now()-start)/1000).toFixed(1)+' s)')
  }catch(error){
    failed++
    console.log('not ok - '+name+'\n  '+String(error?.stack||error).replaceAll('\n','\n  '))
  }
}
clearTimeout(limit)
process.exit(failed?1:0)
