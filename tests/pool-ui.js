import {chromium} from 'playwright'
import {fixture,reading} from './cloud-fixture.js'
import {existsSync,mkdirSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import assert from 'node:assert/strict'

const f=await fixture()
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
let heartbeat
const shot=async(page,name)=>{
  if(!process.env.LUMA_SHOTS) return
  mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
  await page.screenshot({path:join(process.env.LUMA_SHOTS,name+'.png')})
}
try{
  const pc=await f.pair()
  const report={...reading,cpuPercent:24,autoRun:true}
  const pulse=()=>f.hub.pool.record(pc.id,report)
  for(const n of [22,33,38,21,55,35,23,32,25]){
    f.hub.pool.record(pc.id,{...report,cpuPercent:n})
    f.hub.pool.readings.get(pc.id).at-=2500
  }
  pulse()
  const page=await browser.newPage({viewport:{width:1152,height:862},reducedMotion:'reduce'})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.goto(f.origin+'/pool#token='+f.token)
  const click=op=>page.locator('[data-do="'+op+'"]:visible').first().click()
  await page.locator('.machine-card.limited').waitFor()
  assert.equal(await page.locator('.machine-card.ready').count(),1)
  await click('pool-config')
  await page.fill('#pool-name','Studio')
  await page.fill('#pool-cpu','25')
  await page.check('#pool-auto')
  await click('pool-save')
  await page.getByRole('heading',{name:'Studio',exact:true}).waitFor()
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
  const guest=await browser.newPage({viewport:{width:1072,height:1080}})
  guest.on('pageerror',e=>errors.push(e.message))
  guest.setDefaultTimeout(7000)
  let binding=randomBytes(32).toString('base64url')
  let signedIn=true,email='alex@example.org',sessionChecks=0,signOutOnFrame=false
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
  assistance.adapter=async command=>{
    if(command.op==='frame'){
      if(signOutOnFrame) signedIn=false
      return {ok:true,image}
    }
    controls.push(command)
    return {ok:true}
  }
  await guest.route('**/*',async r=>{
    const url=new URL(r.request().url())
    if(url.origin!==site) return r.abort()
    if(url.pathname==='/api/session'){
      sessionChecks++
      assert.equal(r.request().headers()['x-luma-workspace'],'1')
      return r.fulfill({json:signedIn?{user:{name:'Alex',email},sync:true,binding}:{user:null}})
    }
    if(url.pathname==='/assist.js') return r.fulfill({path:'web/assist.js',contentType:'text/javascript'})
    if(url.pathname==='/api/tasks'){
      const b=r.request().postDataJSON()
      return r.fulfill({json:await f.send(b)})
    }
    const path=url.pathname==='/workspace'?'workspace.html':url.pathname.slice(1)
    if(!/^[a-z0-9.-]+$/.test(path)) return r.abort()
    return r.fulfill({path:'site/public/'+path})
  })
  await guest.goto(site+'/workspace')
  const {link}=await f.cloud.invite('owner',true)
  await guest.fill('#link',link)
  await guest.click('#join button')
  await guest.locator('#desk:visible').waitFor()
  await guest.locator('#machines article').first().waitFor()
  assert.deepEqual(await guest.locator('#machines strong').allTextContents(),['Studio','Desk PC'])
  assert.deepEqual(await guest.locator('#target option').allTextContents(),['Studio','Desk PC'])
  await guest.fill('#text','Note follow-up for Wednesday')
  await guest.selectOption('#target','mac')
  await guest.click('#ask button')
  await guest.locator('#offers button').first().waitFor()
  await guest.evaluate(()=>window.scrollTo(0,0))
  await guest.waitForFunction(()=>window.scrollY===0)
  assert((await guest.locator('body > header').boundingBox()).y>=0)
  await shot(guest,'workspace')
  await guest.setViewportSize({width:1072,height:850})
  await guest.getByRole('button',{name:'Approve & run on Desk PC'}).click()
  await guest.locator('#jobs article').first().waitFor()
  assert.equal(f.hub.data.jobs[0].target,pc.id)
  assert(f.hub.data.jobs[0].approvedUntil>Date.now())
  await guest.reload()
  await guest.locator('#jobs article').first().waitFor()
  const screen=guest.locator('#request-screen')
  const frame=guest.locator('#live-frame')
  const cmd=action=>guest.locator('[data-do="assist-'+action+'"]').click()
  const access=allow=>assistance.handle('mac',{op:'access',accountId:'owner',allow})
  async function requestScreen(agent){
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
  await screen.waitFor()
  assert(await screen.isDisabled())
  await access(true)
  await guest.click('#refresh')
  await screen.click()
  await guest.locator('#live-time').waitFor()
  await cmd('stop')
  await screen.waitFor()
  assert.equal(assistance.status('mac').session,null)

  await requestScreen(false)
  await guest.setViewportSize({width:375,height:820})
  assert(await guest.locator('#live-assist').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await guest.locator('#live-assist').evaluate(el=>el.scrollIntoView({block:'start'}))
  await shot(guest,'workspace-screen-phone')
  await guest.setViewportSize({width:1072,height:850})
  await guest.fill('#text','Agent: press tab')
  await guest.click('#ask button')
  await guest.locator('#reply').filter({hasText:'agent steps enabled'}).waitFor()
  assert.equal(controls.length,0)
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
  await screen.waitFor()
  assert.deepEqual(controls.map(c=>c.op),['click','type'])
  assert.equal(assistance.status('mac').session,null)

  await requestScreen(true)
  await guest.fill('#text','Agent: scroll down then press tab')
  await guest.click('#ask button')
  await guest.locator('[data-do=assist-run]').waitFor()
  assert.equal(await guest.locator('#live-plan li').count(),2)
  assert.equal(controls.length,2)
  await guest.locator('#live-assist').evaluate(el=>el.scrollIntoView({block:'start'}))
  await shot(guest,'workspace-screen')
  await cmd('discard')
  assert.equal(await guest.locator('#live-plan li').count(),0)
  await guest.fill('#text','Agent: press tab')
  await guest.click('#ask button')
  await cmd('run')
  await guest.locator('#live-feedback').filter({hasText:'Steps sent'}).waitFor()
  assert.deepEqual(controls[2],{op:'key',key:'tab'})
  await access(false)
  await frame.waitFor({state:'detached'})
  assert.equal(await guest.locator('#live-plan').count(),0)
  await guest.click('#refresh')
  await screen.waitFor()
  assert(await screen.isDisabled())
  await guest.fill('#text','What can you do?')
  await guest.click('#ask button')
  await guest.waitForFunction(()=>document.querySelector('#text').value==='')
  await guest.reload()
  await guest.locator('#jobs article').first().waitFor()
  guest.once('dialog',d=>d.accept())
  await guest.click('#disconnect')
  await guest.locator('#connect:visible').waitFor()
  assert.equal(f.hub.data.devices.length,1)
  await access(true)
  const inviteAgain=await f.cloud.invite('owner',true)
  await guest.fill('#link',inviteAgain.link)
  await guest.click('#join button')
  await requestScreen(true)
  await cmd('type')
  await guest.fill('#live-text','Discard me')
  binding=randomBytes(32).toString('base64url')
  await cmd('send')
  await guest.locator('#signin').waitFor()
  assert.equal(await frame.count(),0)
  assert.equal(await guest.locator('#live-text').count(),0)
  assert.equal(await guest.evaluate(()=>sessionStorage.getItem('luma.workspace.v1')),null)
  assert.equal(controls.length,3)
  await assistance.handle('mac',{op:'stop'})
  const reconnect=async()=>{
    await guest.reload()
    const invite=await f.cloud.invite('owner',true)
    await guest.fill('#link',invite.link)
    await guest.click('#join button')
    await screen.waitFor()
  }
  await reconnect()
  email='mira@example.org'
  await screen.click()
  await guest.locator('#signin').waitFor()
  assert.equal(assistance.status('mac').session,null)
  email='alex@example.org'
  await reconnect()
  await requestScreen(false)
  signOutOnFrame=true
  await guest.locator('#signin').waitFor()
  assert.equal(await frame.count(),0)
  assert.equal(await guest.locator('#desk').isVisible(),false)
  assert.equal(controls.length,3)
  assert.deepEqual(errors,[])
  console.log('PASS Pool settings, responsive meters, encrypted workspace, renewal, explicit execution handoff, Mac consent, manual controls, reviewed agent steps, revocation and session binding')
}finally{clearInterval(heartbeat);await browser.close();f.close()}
