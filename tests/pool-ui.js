import {chromium} from 'playwright'
import {fixture,reading} from './cloud-fixture.js'
import {existsSync,mkdirSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {workspaceRoute} from '../site/public/workspace-routes.js'
import {pairingSecrets} from '../hub/pairing-code.js'
import assert from 'node:assert/strict'
import {withKey} from './dashboard-key.js'

const f=await fixture()
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
let heartbeat
async function interactWithMap(page,map){
  const desk=map.getByRole('button',{name:/Desk PC/})
  const path=map.locator('.cs-line').last()
  const start=await path.getAttribute('d')
  const grip=map.getByRole('separator',{name:'Map height'})
  const height=async()=>Number(await grip.getAttribute('aria-valuenow'))
  const originalHeight=await height()
  await desk.press('ArrowLeft')
  assert.notEqual(await path.getAttribute('d'),start)
  const {x,y,width}=await desk.boundingBox()
  await page.mouse.move(x+width/2,y+35)
  await page.mouse.down()
  await page.mouse.move(x+width/2+70,y-5,{steps:5})
  await page.mouse.up()
  assert.ok((await desk.boundingBox()).x>x+58)
  assert.equal(await desk.getAttribute('aria-pressed'),'false')
  await grip.press('ArrowDown')
  assert.equal(await height(),originalHeight+32)
  await map.getByRole('button',{name:'Zoom in'}).click()
  const fit=map.getByRole('button',{name:/Fit to view/})
  assert.equal(await fit.textContent(),'125%')
  await fit.click()
  assert.equal(await fit.textContent(),'100%')
  await map.getByRole('button',{name:'Reset map'}).click()
  assert.equal(await height(),originalHeight)
  assert.equal(await path.getAttribute('d'),start)
}
const shot=async(page,name)=>{
  if(!process.env.LUMA_SHOTS) return
  mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
  await page.screenshot({path:join(process.env.LUMA_SHOTS,name+'.png')})
}
try{
  const pc=await f.pair()
  f.hub.ai.enabled=()=>true
  f.hub.think=async query=>{
    assert(query.modelFirst)
    if(query.text==='What can you do?') return {action:'chat',reply:'A local answer.'}
    return {action:'note',value:query.text.slice(5),reply:''}
  }
  const report={...reading,cpuPercent:24,diskAvailableBytes:Math.floor(reading.diskTotalBytes/100),autoRun:true}
  const pulse=()=>f.hub.pool.record(pc.id,report)
  for(const n of [22,33,38,21,55,35,23,32,25]){
    f.hub.pool.record(pc.id,{...report,cpuPercent:n})
    f.hub.pool.readings.get(pc.id).at-=2500
  }
  pulse()
  const page=await browser.newPage({viewport:{width:1152,height:862},reducedMotion:'reduce',serviceWorkers:'block'})
  await page.route('**/*',r=>new URL(r.request().url()).origin===f.origin?r.continue():r.abort())
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  await withKey(page,f.token)
  await page.goto(f.origin+'/constellation')
  const click=op=>page.locator('[data-do="'+op+'"]:visible').first().click()
  await page.locator('.machine-card.limited').waitFor()
  const map=page.getByRole('region',{name:'Constellation connections'})
  await map.waitFor()
  assert.equal(await map.locator('.cs-line').count(),2)
  assert.equal(await map.locator('.cs-person').count(),1)
  const pcNode=map.getByRole('button',{name:/Desk PC/})
  await pcNode.press('Enter')
  assert.equal(await pcNode.getAttribute('aria-pressed'),'true')
  assert.equal(await map.locator('.cs-lit').count(),1)
  await pcNode.press('Escape')
  assert(await map.getByRole('status').isHidden())
  await interactWithMap(page,map)
  assert.equal(await page.locator('.machine-card.ready').count(),1)
  const capable=page.locator('.machine-card.ready')
  assert.equal(await capable.locator('.pool-status').textContent(),'Available')
  assert.deepEqual(await capable.locator('.resource b').allTextContents(),['24%','63%','99%'])
  assert.match(await capable.locator('.resource.stressed').textContent(),/Low storage/)
  assert.match(await page.locator('.pool-overview').textContent(),/Low storage alone/)
  // A disposable hub and intercepted relay agree on the same pairing ticket.
  // Do not copy the code or print it in assertion diagnostics.
  await page.locator('#pool-machines [data-do=pair]').click()
  await page.locator('#pair-panel [data-do=cloud-app]').click()
  const shortCode=await page.locator('#pair-code').textContent()
  const ticket=pairingSecrets(shortCode)
  assert.ok(ticket && ticket.pin===f.hub.invite.cloudPin && ticket.code===f.hub.invite.code)
  assert.equal(f.hub.invite.accountId,'owner')
  await Promise.all([page.waitForResponse(f.origin+'/v1/invite/cancel'),page.keyboard.press('Escape')])
  assert.ok(!f.hub.invite)
  assert.equal(await page.locator('#pair-code').count(),0)
  await click('pool-config')
  await page.fill('#pool-name','Studio')
  await page.fill('#pool-cpu','25')
  assert.equal(await page.locator('#pool-auto').count(),0)
  await click('pool-save')
  await page.getByRole('heading',{name:'Studio',exact:true}).waitFor()
  await map.getByRole('button',{name:/Studio/}).waitFor()
  const desktopLabels=await map.locator('.cs-label').allTextContents()
  await shot(page,'pool')
  await page.setViewportSize({width:375,height:820})
  assert(await page.locator('#content').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await shot(page,'pool-phone')
  await page.setViewportSize({width:1152,height:862})
  await page.locator('.machine-card.limited [data-do=select]').click()
  await page.fill('#input','Note Today’s agenda')
  await page.click('#send')
  await page.locator('[data-do=pool-run]').waitFor()
  assert.equal(f.hub.data.jobs.length,0)
  await shot(page,'machine-choice')
  await click('pool-run')
  await page.waitForFunction(()=>!document.querySelector('[data-do=pool-run]'))
  assert.equal(f.hub.data.jobs[0].target,pc.id)
  assert(f.hub.data.jobs[0].approvedUntil>Date.now())
  const guest=await browser.newPage({viewport:{width:1072,height:1080},reducedMotion:'reduce',serviceWorkers:'block'})
  guest.on('pageerror',e=>errors.push(e.message))
  guest.setDefaultTimeout(7000)
  const token=()=>randomBytes(32).toString('base64url')
  const accounts=new Map()
  let binding=token(), subject='first', email='alex@example.org'
  let signedIn=true,sessionChecks=0,signOutOnFrame=false,poolKeyChecks=0
  function account(){
    if(!accounts.has(subject)) accounts.set(subject,{key:token(),pools:new Map(),receipts:new Map()})
    return accounts.get(subject)
  }
  // Only the test browser and the synthetic coordinator exchange encrypted tasks.
  // This disposable account service stores ciphertext and never opens a socket.
  async function tasks(route){
    const req=route.request(), b=req.postDataJSON(), login=req.headers()['x-luma-binding']
    const reply=(json,status=200)=>route.fulfill({status,json})
    if(!signedIn || login!==binding) return reply({},401)
    const {pools,receipts}=account()
    if(b.op==='pools') return reply({pools:[...pools.values()].map(row=>row.grant)})
    if(b.op==='send'){
      const linked=[...accounts.values()].flatMap(a=>[...a.pools.values()]).find(row=>row.pin===b.pin)
      if(linked && !pools.has(linked.grant.id)) return reply({},403)
      const paired=f.hub.data.devices.some(d=>d.cloudPin===b.pin && d.platform==='web')
      const packet=await f.send(b)
      if(paired && !linked){
        const receipt=token()
        receipts.set(receipt,{pin:b.pin,login})
        return reply({...packet,receipt})
      }
      return reply(packet)
    }
    if(b.op==='link'){
      const proof=receipts.get(b.receipt)
      if(proof?.pin!==b.pin || proof?.login!==login) return reply({},403)
      receipts.delete(b.receipt)
      assert.match(b.box,/^[\w-]+$/)
      const id=randomBytes(16).toString('hex'),expires=Date.now()+86400000
      pools.set(id,{pin:b.pin,grant:{id,expires,box:b.box},history:{box:null,revision:0}})
      return reply({id,expires})
    }
    const row=pools.get(b.id)
    if(!row) return reply({},403)
    if(b.op==='leave'){
      pools.delete(b.id)
      return reply({ok:true})
    }
    if(b.op==='transcript') return reply(row.history)
    if(b.op==='saveTranscript'){
      if(b.revision!==row.history.revision) return reply({},409)
      assert.match(b.box,/^[\w-]+$/)
      assert.ok(b.box.length<=131072)
      row.history={box:b.box,revision:b.revision+1}
      return reply({revision:row.history.revision})
    }
    throw Error('Unexpected account request: '+b.op)
  }
  const controls=[]
  const assistance=f.cloud.services.assistance
  heartbeat=setInterval(()=>{
    const live=assistance.status('mac').session
    if(live?.active) assistance.handle('mac',{op:'heartbeat',id:live.id}).catch(e=>errors.push(e.message))
  },3000)
  // Only the disposable coordinator sees this adapter. It has no access to the host display.
  const image=await guest.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=1024
    canvas.height=576
    const ctx=canvas.getContext('2d')
    const glow=ctx.createLinearGradient(0,0,1024,576)
    glow.addColorStop(0,'#146d63')
    glow.addColorStop(1,'#94ddd1')
    ctx.fillStyle=glow
    ctx.fillRect(0,0,1024,576)
    ctx.fillStyle='#fff'
    ctx.font='36px sans-serif'
    ctx.fillText('Studio · Test desktop',64,104)
    return canvas.toDataURL('image/jpeg')
  })
  let frameChecks=0
  assistance.adapter=async command=>{
    if(command.op==='frame'){
      frameChecks++
      if(signOutOnFrame) signedIn=false
      return {ok:true,image}
    }
    if(command.op==='locate' && command.label==='Compose')
      return {ok:true,x:0.625,y:0.25,signature:'c'.repeat(64),application:'Studio Mail'}
    controls.push(command)
    return {ok:true}
  }
  await guest.route('**/*',async r=>{
    const url=new URL(r.request().url())
    if(url.origin!==site) return r.abort()
    if(url.pathname==='/') return r.fulfill({contentType:'text/html',body:'<main>Signed out</main>'})
    if(url.pathname==='/api/session'){
      sessionChecks++
      if(r.request().method()==='DELETE'){
        signedIn=false
        return r.fulfill({json:{ok:true}})
      }
      const headers=r.request().headers()
      assert.equal(headers['x-luma-workspace'],'1')
      const pools=headers['x-luma-pools']==='1'
      if(pools) poolKeyChecks++
      return r.fulfill({json:signedIn?{user:{name:'Alex',email},sync:true,binding,
        ...(pools?{poolKey:account().key}:{})}:{user:null}})
    }
    if(['/constellation.js','/constellation.css','/assist.js','/run-stream.js','/usage-chart.js','/usage-chart.css','/usage-search.js','/phone-preview.js','/chat-remotes.js','/browser-review.js','/browser-review.css','/conductor.js','/conductor.css','/voice-session.js','/sidebar.js','/icons.js','/theme.js','/theme.css','/agent-files.js','/agent-routing.js','/agent-routing.css','/tmux-card.js','/session-view.js','/workspace-home.css','/chat-history.js','/desktop-button.js','/chat-rich.js','/chat-rich.css','/work-preview.css','/work-preview.js','/session-view.css','/workflows.css','/workflows.js','/workflow-plan.js','/diagram-export.js','/workflow-canvas.js','/workflow-canvas.css','/diagram.js','/host-move.css','/host-move.js','/host-plan.js','/schedule-time.js','/usage-report.js','/table-data.js','/table-preview.js','/table-preview.css','/note-source.css','/note-source.js','/note-passages.js','/note-previews.js','/note-library.js','/note-library.css','/note-lines.js','/note-recorder.css','/note-editor.css','/note-recorder.js','/note-editor.js','/note-rich.js'].includes(url.pathname)) return r.fulfill({path:'web'+url.pathname})
    if(url.pathname==='/api/tasks'){
      return tasks(r).catch(e=>{errors.push(e.message);return r.fulfill({status:500,json:{error:'Fixture failed'}})})
    }
    const path=workspaceRoute(url.pathname)?'workspace.html':url.pathname.slice(1)
    if(!/^[a-z0-9.-]+$/.test(path)) return r.abort()
    return r.fulfill({path:'site/public/'+path})
  })
  await guest.goto(site+'/workspace')
  const nav=async page=>{
    const child=['machines','accounts','activity'].includes(page)
    // Pairing moves the account menu from setup into the rail, closing it.
    // Wait for the linked workspace's button before opening Settings.
    if(child || page==='settings') await guest.locator('#rail #account-button').click()
    if(child) await guest.locator('#rail [data-nav=settings]').click()
    await guest.locator((child?'#settings-links':'#rail')+' [data-nav="'+page+'"]').click()
    await guest.locator('[data-page="'+page+'"]').waitFor()
  }
  const {link}=await f.cloud.invite('owner',true)
  // This fixture exercises standard links including sign-out and reconnect.
  await guest.uncheck('#link-private')
  await guest.fill('#link',link)
  await guest.click('#join button')
  await guest.locator('#desk:visible').waitFor()
  await nav('machines')
  await guest.locator('#machines article').first().waitFor()
  const portalMap=guest.getByRole('region',{name:'Constellation connections'})
  await portalMap.waitFor()
  assert.deepEqual(await portalMap.locator('.cs-label').allTextContents(),desktopLabels)
  assert.equal(await portalMap.locator('.cs-line').count(),2)
  await interactWithMap(guest,portalMap)
  await shot(guest,'portal-constellation')
  assert.equal(account().pools.size,1)
  assert.deepEqual(await guest.locator('#machines article > strong').allTextContents(),['Studio','Desk PC'])
  assert(await guest.locator('#machines progress').count()>=3)
  const desk=guest.locator('#machines article').filter({hasText:'Desk PC'})
  assert.match(await desk.textContent(),/Online · Low storage/)
  assert.deepEqual(await desk.locator('.capacity strong').allTextContents(),['24%','63%','99%'])
  assert.equal(await desk.locator('progress.high').getAttribute('aria-label'),'Storage used')
  await guest.getByRole('button',{name:'Chat on Studio'}).click()
  assert.deepEqual(await guest.locator('#target option').allTextContents(),['Studio','Desk PC'])
  await guest.fill('#text','Note follow-up for Wednesday')
  assert.equal(await guest.inputValue('#target'),'mac')
  await guest.click('#send')
  await guest.locator('#offers button').first().waitFor()
  await guest.evaluate(()=>window.scrollTo(0,0))
  await guest.waitForFunction(()=>window.scrollY===0)
  assert((await guest.locator('.topbar').boundingBox()).y>=0)
  await shot(guest,'workspace')
  await guest.setViewportSize({width:1072,height:850})
  await guest.getByRole('button',{name:'Approve & run on Desk PC'}).click()
  await guest.locator('#offers article').waitFor({state:'detached'})
  await nav('activity')
  await guest.locator('#jobs article').first().waitFor()
  assert.equal(f.hub.data.jobs[0].target,pc.id)
  assert(f.hub.data.jobs[0].approvedUntil>Date.now())
  const handoff=f.hub.data.jobs[0]
  const [turn]=f.hub.sessions.list(handoff.from)
  assert.equal(turn.state,'waiting')
  assert.equal(turn.target,pc.id)
  assert.equal(turn.requestedTarget,'mac')
  // Complete the handoff from the synthetic receiving PC. The conversation
  // remains busy until the receipt arrives, even across a page navigation.
  await f.hub.resolve(pc.id,handoff.id,{status:'running'})
  await f.hub.resolve(pc.id,handoff.id,{status:'done',result:'Saved on the other machine.'})
  assert.equal(f.hub.sessions.list(handoff.from)[0].state,'complete')
  const linked=[...account().pools.values()][0]
  assert(linked.history.revision>=3)
  const initialKey=account().key
  await guest.click('#account-button')
  await guest.click('#signout')
  await guest.waitForURL(site+'/')
  await guest.getByText('Signed out',{exact:true}).waitFor()
  assert.equal(signedIn,false)
  assert.equal(account().pools.size,1)
  signedIn=true
  binding=token()
  await guest.goto(site+'/workspace#chat')
  await guest.locator('#jobs article').first().waitFor({state:'attached'})
  assert.equal(await guest.inputValue('#target'),'mac')
  assert.equal(initialKey,account().key)
  assert(poolKeyChecks>=2)
  await guest.locator('#transcript .user').filter({hasText:'Note follow-up for Wednesday'}).waitFor()
  assert.equal(await guest.locator('#screen-access,#request-screen').count(),0)
  const screen=guest.locator('#machines [data-screen-target=mac]')
  const frame=guest.locator('#live-frame')
  const viewer=guest.locator('#chat-remote-dialog')
  async function backToChat(){
    if(await viewer.isVisible()) await viewer.getByRole('button',{name:'Back to chat'}).click()
  }
  async function screenCommand(message){
    await backToChat()
    await guest.fill('#text',message)
    await guest.click('#send')
    await viewer.waitFor()
  }
  // Click once, immediately after observing a new preview. A click during
  // refresh must be discarded (covered separately in assist-ui.js).
  async function runAfterPreview(){
    await guest.locator('[data-do="assist-run"]').waitFor()
    // An unchanged frame no longer rewrites img.src. Observe the end of
    // the next frame check, including the lightweight unchanged response.
    await guest.locator('[data-do="assist-run"]').evaluate(button=>new Promise((resolve,reject)=>{
      const changes=new MutationObserver(records=>{
        if(!records.some(r=>r.oldValue==='true') || button.getAttribute('aria-disabled')!=='false') return
        clearTimeout(limit)
        changes.disconnect()
        resolve()
      })
      const limit=setTimeout(()=>{changes.disconnect();reject(Error('No verified screen refresh'))},4500)
      changes.observe(button,{attributes:true,attributeOldValue:true,attributeFilter:['aria-disabled']})
    }))
    await guest.locator('[data-do="assist-run"][aria-disabled=false]').click()
  }
  const cmd=action=>guest.locator('[data-do="assist-'+action+'"]').click()
  const access=allow=>assistance.handle('mac',{op:'access',accountId:'owner',allow})
  async function requestScreen(agent){
    await nav('machines')
    await screen.click()
    await guest.locator('#live-time').waitFor()
    assert.equal(await frame.count(),0)
    assert.equal(await guest.locator('[data-do=assist-approve]').count(),0)
    const current=assistance.status('mac').session
    assert(current && !current.active)
    await assistance.handle('mac',{op:'approve',id:current.id,agent})
    // Waiting workspaces must notice local consent before the ordinary 8.5 s refresh.
    await guest.waitForFunction(()=>document.querySelector('#live-frame[src]')?.naturalWidth===1024,null,{timeout:5500})
    return current.id
  }
  await nav('machines')
  await screen.waitFor()
  assert(await screen.isDisabled())
  await access(true)
  assert(await guest.locator('#refresh').isHidden())
  await guest.locator('#machines [data-screen-target=mac]:enabled').waitFor({timeout:15000})
  assert.equal(assistance.status('mac').session,null)
  await screen.click()
  await guest.locator('#live-time').waitFor()
  await viewer.getByRole('button',{name:'Cancel request'}).click()
  await guest.locator('#live-time').waitFor({state:'detached'})
  await backToChat()
  assert.equal(assistance.status('mac').session,null)

  await requestScreen(false)
  await guest.setViewportSize({width:375,height:820})
  assert(await guest.locator('#live-assist').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await guest.locator('#live-assist').evaluate(el=>el.scrollIntoView({block:'start'}))
  await shot(guest,'workspace-screen-phone')
  await guest.setViewportSize({width:1072,height:850})
  await backToChat()
  await guest.locator('#live-frame[src]').waitFor({state:'detached'})
  const paused=frameChecks
  await guest.fill('#text','Agent: press tab')
  await guest.click('#send')
  await guest.locator('#screen-notice').filter({hasText:'agent steps enabled'}).waitFor()
  assert.equal(controls.length,0)
  assert(await viewer.isHidden())
  assert(assistance.status('mac').session?.active)
  assert.equal(frameChecks,paused)
  await guest.locator('[data-chat-remote=desktops]').click()
  await guest.waitForFunction(()=>document.querySelector('#live-frame[src]')?.naturalWidth===1024)
  const beforeClick=sessionChecks
  await frame.click({position:{x:50,y:40}})
  await guest.locator('#live-feedback').filter({hasText:'Input sent'}).waitFor()
  assert.equal(controls[0].op,'click')
  assert(sessionChecks>beforeClick)
  await cmd('type')
  await guest.fill('#live-text','Fixture')
  await cmd('send')
  await guest.waitForFunction(()=>!document.querySelector('#live-text'))
  for(let n=0;controls.length<2 && n<80;n++) await sleep(25)
  assert.deepEqual(controls[1],{op:'type',text:'Fixture'})
  await cmd('stop')
  await guest.locator('#live-time').waitFor({state:'detached'})
  await backToChat()
  assert.deepEqual(controls.map(c=>c.op),['click','type'])
  assert.equal(assistance.status('mac').session,null)

  await requestScreen(true)
  await screenCommand('Agent: scroll down then press tab')
  await guest.locator('[data-do=assist-run]').waitFor()
  assert.equal(await guest.locator('#live-plan li').count(),2)
  assert.equal(controls.length,2)
  await guest.locator('#live-assist').evaluate(el=>el.scrollIntoView({block:'start'}))
  await shot(guest,'workspace-screen')
  await cmd('discard')
  assert.equal(await guest.locator('#live-plan li').count(),0)
  await screenCommand('Agent: press tab')
  await runAfterPreview()
  await guest.locator('#live-feedback').filter({hasText:'Steps sent'}).waitFor()
  assert.deepEqual(controls[2],{op:'key',key:'tab'})
  await screenCommand('Agent: click “Compose”')
  await guest.locator('#live-plan').filter({hasText:'Click “Compose” in Studio Mail'}).waitFor()
  await guest.locator('#live-marker').waitFor()
  await guest.selectOption('#target',pc.id)
  assert.equal(await guest.inputValue('#target'),'mac')
  assert.equal(controls.length,3)
  await runAfterPreview()
  await guest.locator('#live-marker').waitFor({state:'hidden'})
  await guest.locator('#live-feedback').filter({hasText:'Steps sent'}).waitFor()
  assert.deepEqual(controls[3],{op:'pressLabel',label:'Compose',signature:'c'.repeat(64)})
  await access(false)
  await frame.waitFor({state:'detached'})
  await backToChat()
  assert.equal(await guest.locator('#live-plan').count(),0)
  await guest.locator('#machines [data-screen-target=mac]:disabled').waitFor({state:'attached',timeout:15000})
  assert(await guest.locator('#refresh').isHidden())
  await guest.fill('#text','What can you do?')
  await guest.click('#send')
  await guest.waitForFunction(()=>document.querySelector('#text').value==='' && !document.querySelector('#send').disabled)
  await guest.reload()
  await guest.locator('#jobs article').first().waitFor({state:'attached'})
  await guest.locator('#transcript .user').filter({hasText:'What can you do?'}).waitFor()
  assert(!/Agent:|Fixture|Compose/.test(await guest.locator('#transcript').innerText()))
  await nav('settings')
  guest.once('dialog',d=>d.accept())
  await guest.click('#workspace-connection>summary')
  await guest.click('#disconnect')
  await guest.locator('#connect:visible').waitFor()
  assert.equal(f.hub.data.devices.length,1)
  assert.equal(account().pools.size,0)
  await access(true)
  const inviteAgain=await f.cloud.invite('owner',true)
  await guest.uncheck('#link-private')
  await guest.fill('#link',inviteAgain.link)
  await guest.click('#join button')
  await requestScreen(true)
  await cmd('type')
  await guest.fill('#live-text','Discard me')
  binding=token()
  await cmd('send')
  await guest.locator('#signin').waitFor()
  assert.equal(await frame.count(),0)
  assert.equal(await guest.locator('#live-text').count(),0)
  assert.equal(await guest.evaluate(()=>sessionStorage.getItem('luma.workspace.v1')),null)
  assert.equal(controls.length,4)
  await assistance.handle('mac',{op:'stop'})
  const reconnect=async()=>{
    await guest.reload()
    await nav('machines')
    await screen.waitFor()
    assert.equal(account().pools.size,1)
    assert.equal(await guest.locator('#transcript .message').count(),0)
  }
  await reconnect()
  email='mira@example.org'
  await screen.click()
  await guest.locator('#signin').waitFor()
  assert.equal(assistance.status('mac').session,null)
  // A different verified subject sharing the first user's display email must
  // still have an empty workspace and a different account key.
  subject='second'
  email='alex@example.org'
  binding=token()
  await guest.reload()
  await guest.locator('#connect:visible').waitFor()
  assert.equal(account().pools.size,0)
  assert.notEqual(account().key,initialKey)
  assert.equal(await guest.locator('#desk').isVisible(),false)
  subject='first'
  binding=token()
  await reconnect()
  await requestScreen(false)
  signOutOnFrame=true
  await guest.locator('#signin').waitFor()
  assert.equal(await frame.count(),0)
  assert.equal(await guest.locator('#desk').isVisible(),false)
  assert.equal(controls.length,4)
  assert.deepEqual(errors,[])
  console.log('PASS Pool settings, responsive meters, account-linked pools, encrypted chat restore, execution handoff, Mac consent, manual controls, reviewed steps, revocation, sign-out and subject isolation')
}finally{clearInterval(heartbeat);await browser.close();f.close()}
