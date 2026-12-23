// The page's key, tried against a stub of the dashboard routes. The stub stands in
// front of a disposable coordinator and swaps its own keys for that
// coordinator's bearer, so the page under test is the real one.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import http from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {withKey} from './dashboard-key.js'

const AGAIN='Open the dashboard again',MENU='In the Luma menu, choose Open Web Dashboard'
const dir=mkdtempSync(join(tmpdir(),'luma-local-key-')),token=randomBytes(32).toString('base64url')
const none=async()=>[],secret=()=>randomBytes(32).toString('base64url')
const codes=new Set(),keys=new Set(),calls=[],opened=[]
let app,stub,browser,revoked=false
// Statuses the stub answers next on a path, before it goes on as usual.
const script=new Map(),traded=[]
const mint=()=>{const code=secret();codes.add(code);return code}
const issue=()=>{const key=secret();keys.add(key);return key}

function answer(res,status,value){
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}
async function read(req){
  let raw=''
  for await(const part of req) raw+=part
  return JSON.parse(raw||'{}')
}
function forward(req,res,path=req.url){
  const host='127.0.0.1:'+app.port,headers={...req.headers,host}
  if(headers.origin) headers.origin='http://'+host
  const bearer=headers.authorization?.replace(/^Bearer /,'')
  if(keys.has(bearer)) headers.authorization='Bearer '+token
  const out=http.request({port:app.port,host:'127.0.0.1',path,method:req.method,headers},reply=>{
    res.writeHead(reply.statusCode,reply.headers)
    reply.pipe(res)
  })
  out.on('error',()=>res.destroy())
  req.pipe(out)
}
async function route(req,res){
  const bearer=req.headers.authorization?.replace(/^Bearer /,'')
  if(req.url.startsWith('/v1/')) calls.push({path:req.url,bearer})
  const next=script.get(req.url)?.shift()
  if(req.url==='/v1/dashboard-key'){
    const {code}=await read(req)
    traded.push(code)
    if(next) return answer(res,next,{error:'Scripted.'})
    return codes.delete(code)?answer(res,200,{key:issue()}):answer(res,401,{error:'Unauthorised.'})
  }
  if(next) return answer(res,next,{error:'Scripted.'})
  if(req.url==='/v1/dashboard-open'){
    opened.push(req.headers.origin)
    return answer(res,200,{ok:true})
  }
  if(req.url.startsWith('/v1/') && (revoked || !keys.has(bearer) && bearer!==token))
    return answer(res,401,{error:'Unauthorised.'})
  if(req.url==='/v1/dashboard-code') return answer(res,200,{code:mint()})
  // The coordinator has no linked machine. Its own state stands in for one.
  if(req.url==='/v1/linked/state') return forward(req,res,'/v1/state')
  // A page that is not linked, as a paired browser gets it.
  if(req.url.split('?')[0]==='/paired'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    return res.end(readFileSync(new URL('../web/peer.html',import.meta.url)))
  }
  forward(req,res)
}

const errors=[]
async function open({platform='Win32',handler}={}){
  const context=await browser.newContext({reducedMotion:'reduce',serviceWorkers:'block'})
  const page=await context.newPage()
  page.setDefaultTimeout(7500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(platform=>{
    Object.defineProperty(navigator,'platform',{get:()=>platform})
    // The address at the moment of every request the page sends.
    window.seen=[]
    const send=window.fetch
    window.fetch=(url,options)=>{window.seen.push({url:String(url),address:location.href});return send(url,options)}
  },platform)
  if(handler) await page.addInitScript(key=>{
    window.webkit={messageHandlers:{lumaKey:{postMessage:async()=>{
      sessionStorage.setItem('asks',Number(sessionStorage.getItem('asks')||0)+1)
      return {key}
    }}}}
  },handler)
  return {context,page}
}
const ready=page=>page.locator('#app:not([data-luma-pending]) #target svg').first().waitFor({state:'attached'})
const linkedReady=page=>page.locator('#app').waitFor({state:'visible'})
const again=page=>page.getByRole('dialog').filter({hasText:AGAIN})
const move=(page,path)=>page.evaluate(path=>{void import('/local-key.js').then(m=>m.go(path))},path)
const quiet=async page=>{
  await page.waitForTimeout(500)
  const before=calls.length
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await page.waitForTimeout(4500)
  return calls.length===before
}
// Everything the browser keeps for the page, as one string.
const kept=async(context,page)=>{
  const stores=await page.evaluate(async()=>{
    const rows=[]
    for(const {name} of await indexedDB.databases()){
      const db=await new Promise((done,fail)=>{const r=indexedDB.open(name);r.onsuccess=()=>done(r.result);r.onerror=()=>fail(r.error)})
      for(const store of db.objectStoreNames){
        const read=call=>new Promise(done=>{const r=db.transaction(store).objectStore(store)[call]();r.onsuccess=()=>done(r.result)})
        rows.push([name,store,await read('getAllKeys'),await read('getAll')])
      }
      db.close()
    }
    return JSON.stringify([{...localStorage},{...sessionStorage},rows,location.href,history.state,document.cookie])
  })
  const session=await context.newCDPSession(page)
  const {entries}=await session.send('Page.getNavigationHistory')
  await session.detach()
  // userTypedURL is the browser's own note of the address as it was first
  // loaded. No page can rewrite it, so it may show a code, which is spent by then.
  return {page:stores+JSON.stringify(entries.map(e=>e.url)),typed:JSON.stringify(entries.map(e=>e.userTypedURL))}
}

try{
  app=await start({dir,releaseDir:dir,token,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:false}),
    providerFetch:async()=>Response.json({models:[]}),cloudSend:async()=>{throw Error('Offline fixture')},
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  const note={id:randomUUID(),text:'Synthetic field guide',createdAt:new Date().toISOString()}
  app.hub.data.notes.push(note)
  app.hub.save()
  stub=http.createServer((req,res)=>void route(req,res).catch(()=>res.destroy()))
  await new Promise(done=>stub.listen(0,'127.0.0.1',done))
  const origin='http://127.0.0.1:'+stub.address().port
  browser=await chromium.launch()
  const source=page=>page.locator('.ne-draft')

  {
    const {context,page}=await open()
    await page.addInitScript(()=>{if(!sessionStorage.getItem('once')){
      sessionStorage.setItem('once','1');sessionStorage.setItem('luma','an-old-bearer')}})
    const code=mint()
    await page.goto(origin+'/notes#note/'+note.id+'&code='+code)
    await page.locator('.ne-rich').waitFor()
    const seen=await page.evaluate(()=>window.seen)
    assert(seen.length && seen.every(r=>!r.address.includes('code=')) && await source(page).inputValue()===note.text &&
      page.url()===origin+'/notes/'+note.id,
    'code in the hash: it is gone from the address before the first request, and #note/<id> beside it still opens the note')

    await page.goto(origin+'/overview#code='+mint())
    await ready(page)
    await move(page,'/activity')
    await page.waitForURL(origin+'/activity')
    await ready(page)
    const [key]=[...keys].slice(-1),dump=await kept(context,page)
    const spent=[...dump.typed.matchAll(/[#&]code=([\w-]+)/g)].map(match=>match[1])
    assert(![...keys,code,'an-old-bearer'].some(value=>dump.page.includes(value)) && !/[#&]code=/.test(dump.page) && key &&
      ![...keys].some(value=>dump.typed.includes(value)) && spent.every(value=>!codes.has(value)) &&
      await page.evaluate(()=>sessionStorage.getItem('luma'))===null,
    'after use neither localStorage, sessionStorage, IndexedDB, the address nor history holds the key or the code')

    await page.reload()
    await again(page).waitFor()
    const reloaded=await quiet(page)
    assert.equal(await page.getByText('Open your private Luma link').count(),0,
      'a page without a key shows one state, not the older message too')
    await again(page).getByRole('button',{name:'Open dashboard'}).click()
    await page.waitForTimeout(300)
    if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,'open-again.png')})
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const stays=await again(page).isVisible()
    await page.goto(origin+'/overview#code='+mint())
    await ready(page)
    revoked=true
    await again(page).waitFor()
    const rejected=await quiet(page)
    revoked=false
    assert(reloaded && rejected && stays && opened.length===1 && opened[0]===origin,
      'a reload shows the state, and polling has stopped. A 401 does the same')
    await context.close()
  }

  {
    const {context,page}=await open({platform:'MacIntel'})
    await page.goto(origin+'/')
    await again(page).waitFor()
    assert(await again(page).getByText(MENU).isVisible() && !await again(page).getByRole('button').count(),
      'on a Mac the state names the menu and has no button')
    await context.close()
  }

  {
    const key=issue(),{context,page}=await open({platform:'MacIntel',handler:key})
    const asks=()=>page.evaluate(()=>Number(sessionStorage.getItem('asks')))
    const traded=calls.filter(c=>c.path==='/v1/dashboard-key').length
    await page.goto(origin+'/overview')
    await ready(page)
    const first=await asks()
    await page.reload()
    await ready(page)
    const second=await asks()
    await move(page,'/linked')
    await page.waitForURL(origin+'/linked')
    await linkedReady(page)
    assert(first===1 && second===2 && await asks()===3 && !await again(page).count() &&
      calls.some(c=>c.path==='/v1/linked/state' && c.bearer===key) &&
      !calls.some(c=>c.path==='/v1/dashboard-code' && c.bearer===key) &&
      calls.filter(c=>c.path==='/v1/dashboard-key').length===traded,
    'with a made-up lumaKey handler the page asks again at each load and /linked works')
    await context.close()
  }

  {
    const {context,page}=await open()
    await page.goto(origin+'/linked#code='+mint())
    await linkedReady(page)
    await page.locator('aside a.install',{hasText:'Back to this machine'}).click()
    await page.waitForURL(origin+'/')
    await ready(page)
    await move(page,'/linked')
    await page.waitForURL(origin+'/linked')
    await linkedReady(page)
    revoked=true
    await again(page).waitFor()
    const stopped=await quiet(page)
    revoked=false
    assert(stopped && page.url()===origin+'/linked','in a browser a move to and from /linked keeps a key, and a 401 there stays')
    await page.goto(origin+'/linked')
    await again(page).waitFor()
    assert(await quiet(page),'a linked page without a key says what to do and sends nothing more')
    await context.close()
  }

  {
    const {context,page}=await open()
    await withKey(page,token)
    await page.goto(origin+'/overview')
    await ready(page)
    await page.reload()
    await ready(page)
    await page.goto(origin+'/notes#note/'+note.id)
    await page.locator('.ne-rich').waitFor()
    const opensNote=await source(page).inputValue()===note.text
    await move(page,'/linked')
    await page.waitForURL(origin+'/linked')
    await linkedReady(page)
    assert(opensNote && !await again(page).count(),'withKey: goto, reload, a note hash and a move to /linked all work')
    await context.close()
  }

  {
    const {context,page}=await open({handler:issue()})
    const before=calls.length
    await page.goto(origin+'/paired#code='+mint())
    await page.locator('#connect').waitFor()
    await page.waitForTimeout(3500)
    assert(await page.evaluate(()=>!sessionStorage.getItem('asks')) &&
      !calls.slice(before).some(c=>c.path==='/v1/dashboard-key' || c.bearer),
    'peer.js on a page that is not linked asks local-key.js for no key and sends no request for one')
    await context.close()
  }
  // The other machine refuses the link, and the hub passes its 401 on.
  const linked='/v1/linked/state'
  const asked=from=>calls.slice(from).filter(c=>c.path===linked).map(c=>c.bearer)
  const onLinked=async()=>{
    // A case that stopped early must not leave answers for the next one.
    script.clear()
    const {context,page}=await open()
    await page.goto(origin+'/#code='+mint())
    await ready(page)
    await move(page,'/linked')
    await page.waitForURL(origin+'/linked')
    await linkedReady(page)
    return {context,page}
  }

  {
    const {context,page}=await onLinked(),from=calls.length,key=[...keys].at(-1)
    script.set(linked,[401,409])
    const home=await page.waitForURL(origin+'/').then(()=>true,()=>false)
    assert(home,'a 401 of /v1/linked/state that is followed by a 409 leads back to /, and the key stays good')
    await ready(page)
    assert(!await again(page).count() && asked(from).length===2 && asked(from).every(bearer=>bearer===key) &&
      calls.slice(from).some(c=>c.path==='/v1/dashboard-code' && c.bearer===key),
    'a 401 of /v1/linked/state that is followed by a 409 leads back to /, and the key stays good')
    await context.close()
  }

  {
    const {context,page}=await onLinked(),from=calls.length
    script.set(linked,[401,401])
    await again(page).waitFor()
    assert(asked(from).length===2 && await quiet(page) && page.url()===origin+'/linked',
      'a 401 of /v1/linked/state that is followed by a second 401 shows the state')
    await context.close()
  }

  {
    const {context,page}=await onLinked()
    script.set(linked,[409])
    await page.waitForURL(origin+'/')
    await ready(page)
    await page.goBack()
    await page.waitForTimeout(500)
    assert(!new URL(page.url()).pathname.startsWith('/linked'),'after a disconnect Back does not return to /linked')
    await context.close()
  }

  {
    const {context,page}=await open()
    await page.goto(origin+'/')
    await again(page).waitFor()
    const code=mint(),from=traded.length
    script.set('/v1/dashboard-key',[500,500])
    const began=Date.now()
    await page.goto(origin+'/overview#code='+code)
    const loaded=await ready(page).then(()=>true,()=>false)
    const retried=loaded && Date.now()-began>=2600 && traded.slice(from).join()===[code,code,code].join()
    const after=traded.length
    await page.goto(origin+'/activity#code=used-before')
    await again(page).waitFor()
    await page.waitForTimeout(3000)
    assert(retried && traded.length===after+1,'a 500 of dashboard-key is asked again with the same code, and a 401 is final')
    await context.close()
  }

  {
    const {context,page}=await open()
    await page.goto(origin+'/#code='+mint())
    await ready(page)
    const from=calls.length
    script.set('/v1/linked/forget',[401,409])
    await page.evaluate(()=>{
      const button=document.createElement('button')
      button.dataset.do='link-drop'
      document.querySelector('main').prepend(button)
      button.textContent='Forget'
      button.click()
    })
    await page.waitForTimeout(1000)
    assert(calls.slice(from).filter(c=>c.path==='/v1/linked/forget').length===2 && !await again(page).count(),
      'the dashboard asks a path under /v1/linked once more before it gives up its key')
    await context.close()
  }
  assert.deepEqual(errors,[])
  console.log('local key: ok')
}finally{
  await browser?.close()
  stub?.closeAllConnections()
  stub?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}
