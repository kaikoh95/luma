// Real dashboard, browser UI and API. Only the Mac screen adapter and stop
// indicator are synthetic. This never reads a screen or posts system input.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'
import {withKey} from './dashboard-key.js'

const dir=mkdtempSync(join(tmpdir(),'luma-assist-ui-'))
const controls=[],errors=[],lookups=[]
const match={ok:true,x:.25,y:.6,application:'Fixture Mail',signature:randomBytes(32).toString('hex')}
let app,browser,image,frames=0,holdFrame
try {
  app=await start({hostPlatform:'macos',dir,port:0,lanPort:0,browserOrigin:'loopback',hosts:()=>[],
    execute:null,think:null,instance:null,token:randomBytes(32).toString('base64url'),
    assistAdapter:async(command,args)=>{
      assert.deepEqual(args,['--assist'])
      if(command.op==='frame'){
        frames++
        if(holdFrame) await holdFrame
        return {ok:true,image,width:640,height:360}
      }
      if(command.op==='locate'){
        lookups.push(command)
        return match
      }
      controls.push(command)
      return {ok:true}
    }})
  app.hub.assistance.trustEligible=()=>false
  const mac='http://127.0.0.1:'+app.port, client=app.browserURL
  assert.notEqual(client,mac)
  assert.equal(new URL(client).hostname,'127.0.0.1')
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  async function open(origin,token) {
    const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce',serviceWorkers:'block'})
    page.setDefaultTimeout(9000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin || url.protocol==='data:') return route.continue()
      errors.push('Unexpected request outside the assigned loopback origin')
      return route.abort()
    })
    if(token) await withKey(page,token)
    if(token) await page.addInitScript(()=>{
      window.indicator=[]
      window.permissionRequests=[]
      window.webkit={messageHandlers:{lumaPermissions:{postMessage:msg=>window.permissionRequests.push(msg)},lumaAssist:{postMessage:({active})=>window.indicator.push(active)}}}
    })
    await page.goto(origin)
    return page
  }
  const owner=await open(mac,app.token)
  const peer=await open(client)
  image=await peer.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=640
    canvas.height=360
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#124c47'
    ctx.fillRect(0,0,640,360)
    ctx.fillStyle='#fff'
    ctx.fillRect(100,196,120,40)
    ctx.fillStyle='#124c47'
    ctx.textAlign='center'
    ctx.font='16px system-ui'
    ctx.fillText('Compose',160,221)
    return canvas.toDataURL('image/jpeg')
  })
  const button=(page,key)=>page.locator('[data-do="'+key+'"]:visible').first()
  const guest=owner.locator('article.person').filter({hasText:'Remy'})
  const permission=guest.locator('[data-do="assist-access"]')
  const frame=peer.locator('#live-frame')
  const chat=async text=>{
    await peer.fill('#input',text)
    await peer.click('#send')
  }
  async function operation(page,op,perform){
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/v1/assist' &&
      r.request().postDataJSON()?.op===op),perform()])
    assert.equal(response.status(),200,'Assist operation '+op)
    await response.finished()
    return response
  }
  async function approve(agent){
    if(agent) await owner.evaluate(()=>window.dispatchEvent(new Event('lumaReview')))
    else await button(owner,'assist-review').click()
    await button(owner,'assist-approve').waitFor()
    assert.match(await owner.locator('#assist-consent').innerText(),/Studio browser on Remy/)
    assert.equal(await owner.isChecked('#allow-agent'),false)
    assert.equal(await button(owner,'assist-approve').innerText(),'Share screen')
    if(agent) await owner.check('#allow-agent')
    await operation(owner,'approve',()=>button(owner,'assist-approve').click())
    await peer.bringToFront()
    await frame.waitFor()
    await frame.evaluate(el=>el.decode())
    assert.ok(await frame.evaluate(el=>el.naturalWidth===640 && el.naturalHeight===360))
    assert.equal(await owner.evaluate(()=>window.indicator.at(-1)),true)
  }

  // Create a member, invite their browser through the owner UI, and pair it.
  await owner.keyboard.press('Control+,')
  await owner.locator('#settings-links [data-do=pool]').click()
  await owner.locator('[data-do="assist-access"][data-id="owner"]').click()
  assert.deepEqual(await owner.evaluate(()=>window.permissionRequests),[])
  await button(owner,'mac-full-control').click()
  assert.deepEqual(await owner.evaluate(()=>window.permissionRequests),['fullControl'])
  assert.deepEqual(app.hub.data.assistAccounts,[])
  await button(owner,'people-add').click()
  await owner.fill('#account-name','Remy')
  await button(owner,'people-commit').click()
  await guest.waitFor()
  await owner.keyboard.press('Escape')
  assert.match(await permission.innerText(),/Off/)
  await guest.locator('[data-do="link-browser"]').click()
  const [invite]=await Promise.all([owner.waitForResponse(mac+'/v1/browser/invite'),button(owner,'link-invite').click()])
  const link=new URL((await invite.json()).link)
  assert.equal(link.origin,client)
  await peer.fill('#code',new URLSearchParams(link.hash.slice(1)).get('join'))
  await peer.fill('#name','Studio browser')
  await peer.click('#pair')
  await peer.locator('#target').waitFor()
  assert.equal(await peer.inputValue('#target'),'','No ordinary device sharing is required')
  await owner.locator('#dialog').waitFor({state:'hidden'})

  // Permission to ask and consent to a particular session are separate.
  await button(peer,'assist-request').click()
  await peer.getByText('Screen control is off',{exact:true}).waitFor()
  await peer.keyboard.press('Escape')
  assert.equal(frames,0)
  await permission.click()
  await operation(owner,'access',()=>button(owner,'assist-allow').click())
  await permission.getByText('Ask each time').waitFor()
  await peer.reload()
  await operation(peer,'request',()=>button(peer,'assist-request').click())
  await peer.getByText('Waiting for Mac approval').waitFor()
  await button(owner,'assist-review').waitFor()
  assert.equal(frames,0)
  assert.equal(await frame.count(),0)
  assert.deepEqual(controls,[])
  await approve(true)

  // Manual input arrives as normalized coordinates, a named key and plain text.
  await peer.locator('#live-feedback').filter({hasText:'Click to control'}).waitFor()
  await operation(peer,'input',()=>frame.click())
  assert.equal(controls[0].op,'click')
  assert.ok(Math.abs(controls[0].x-.5)<.01 && Math.abs(controls[0].y-.5)<.01)
  await peer.locator('#live-key').click()
  await operation(peer,'input',()=>peer.locator('#live-keyboard [data-key=tab]').click())
  await peer.locator('#live-key').click()
  await button(peer,'assist-type').click()
  await peer.fill('#live-text','Synthetic test')
  await operation(peer,'input',()=>button(peer,'assist-send').click())
  assert.deepEqual(controls.slice(1),[{op:'key',key:'tab'},{op:'type',text:'Synthetic test'}])

  // A plan is a preview. Only explicit confirmation can produce input.
  await operation(peer,'plan',()=>chat('Agent: scroll down'))
  await peer.getByText('Scroll down 400 pixels',{exact:true}).waitFor()
  assert.equal(controls.length,3)
  // During a slow frame, the reviewed button must communicate that it is
  // unavailable. No click is queued for the next frame or another session.
  let release
  const seen=frames
  holdFrame=new Promise(resolve=>{release=resolve})
  try{
    const review=button(peer,'assist-run')
    await peer.waitForFunction(()=>document.querySelector('[data-do=assist-run]')?.getAttribute('aria-disabled')==='true')
    for(let i=0;i<60 && frames===seen;i++) await peer.waitForTimeout(20)
    assert(frames>seen)
    assert(await review.isDisabled())
    await review.evaluate(el=>el.click())
    await peer.locator('#live-feedback').filter({hasText:'Screen updating'}).waitFor()
    assert.equal(controls.length,3)
  }finally{holdFrame=null;release()}
  await peer.waitForFunction(()=>document.querySelector('[data-do=assist-run]')?.getAttribute('aria-disabled')==='false')
  assert.equal(controls.length,3)
  await operation(peer,'run',()=>button(peer,'assist-run').click())
  assert.deepEqual(controls[3],{op:'scroll',x:.5,y:.5,dy:400})
  await peer.locator('#live-plan li').waitFor({state:'detached'})

  // Locate a named control in the synthetic frame. Only a marker and review
  // reach the client. The native signature stays at the receiving Mac.
  const marker=peer.locator('#live-marker')
  const planResponse=await operation(peer,'plan',()=>chat('Agent: click "Compose"'))
  const proposal=await planResponse.json()
  assert.deepEqual(lookups,[{op:'locate',label:'Compose'}])
  assert.deepEqual(proposal.marker,{x:match.x,y:match.y})
  assert(!JSON.stringify(proposal).includes(match.signature))
  await peer.locator('#live-plan').filter({hasText:'Click “Compose” in Fixture Mail'}).waitFor()
  await marker.waitFor()
  // The marker must follow the displayed image, even in a letterboxed stage.
  await peer.waitForFunction(({x,y})=>{
    const target=document.querySelector('#live-marker')?.getBoundingClientRect()
    const image=document.querySelector('#live-frame')?.getBoundingClientRect()
    return target?.width && image?.width &&
      Math.abs(target.left+target.width/2-(image.left+image.width*x))<3 &&
      Math.abs(target.top+target.height/2-(image.top+image.height*y))<3
  },proposal.marker)
  assert.equal(controls.length,4)
  const runResponse=await operation(peer,'run',()=>button(peer,'assist-run').click())
  const request=runResponse.request().postDataJSON()
  assert.ok(request.chatId)
  assert.equal(request.chatId,planResponse.request().postDataJSON().chatId)
  assert.equal(request.plan,proposal.plan)
  assert.deepEqual(controls.slice(4),[{op:'pressLabel',label:'Compose',signature:match.signature}])
  await marker.waitFor({state:'hidden'})
  await operation(owner,'stop',()=>owner.evaluate(()=>window.dispatchEvent(new Event('lumaStopAssist'))))
  await frame.waitFor({state:'detached'})
  assert.deepEqual(await owner.evaluate(()=>window.indicator),[true,false])

  // A host whose display went to sleep stays online. Stop sending old frames
  // and keep the interruption dismissible, even after another snapshot.
  await operation(peer,'request',()=>button(peer,'assist-request').click())
  await approve(false)
  app.hub.assistance.stop('asleep')
  await frame.waitFor({state:'detached'})
  const interruption=peer.locator('#live-assist .share-ended')
  await interruption.getByText(/The display went to sleep/).waitFor()
  const reconnect=interruption.getByRole('button',{name:'Reconnect'})
  await reconnect.waitFor()
  const hostNotice=owner.locator('#live-assist .share-ended')
  await hostNotice.waitFor()
  assert.equal(await hostNotice.getByRole('button',{name:'Reconnect'}).count(),0)
  await hostNotice.getByRole('button',{name:'Dismiss'}).click()
  await hostNotice.waitFor({state:'detached'})
  await owner.waitForFunction(()=>window.indicator.at(-1)===false)

  // Consent does not carry over. This time leave agent steps off and revoke
  // the account grant while the session is still active.
  await operation(peer,'request',()=>reconnect.click())
  assert.equal(app.hub.assistance.session.active,false)
  await approve(false)
  await chat('Agent: scroll down')
  await peer.getByText(/Start a screen session with agent steps enabled/).waitFor()
  assert.equal(await button(peer,'assist-run').count(),0)
  await permission.click()
  await operation(owner,'access',()=>button(owner,'assist-revoke').click())
  await frame.waitFor({state:'detached'})
  await permission.getByText('Off',{exact:true}).waitFor()
  await button(peer,'assist-request').click()
  await peer.getByText('Screen control is off',{exact:true}).waitFor()
  assert.deepEqual(await owner.evaluate(()=>window.indicator),[true,false,true,false,true,false])
  assert.equal(controls.length,5)
  assert.equal(lookups.length,1)
  assert.ok(frames>=2)
  assert.equal(app.hub.data.jobs.length,0)
  assert.deepEqual(errors,[])
  console.log('PASS Assistance UI · invitation, consent, synthetic frames, manual input, reviewed steps, named control marker, native stop and revocation')
} finally {
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}
