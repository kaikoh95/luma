// Idle New chat in both shells. All input remains an unsent fixture draft.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {start} from './apple-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

const failures=[],draft=Array(14).fill('A line of the draft').join('\n')
async function check(page,shell){
  const input=page.getByRole('textbox',{name:'Message Luma'})
  await input.waitFor()
  await page.evaluate(()=>document.fonts.ready)
  for(const [width,height,colorScheme] of [[1440,1000,'light'],[390,844,'dark'],[320,640,'light'],[390,440,'dark']]){
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme})
    await page.waitForSelector('html[data-theme='+colorScheme+']')
    let idle
    const keyboard=width===390 && height===844?['keyboard-open','keyboard-closed']:[]
    for(const phase of ['idle','draft',...keyboard,'clear']){
      // Observe initial placement before Playwright can scroll a field into view.
      if(phase==='draft' || phase==='clear') await input.fill(phase==='draft'?draft:'')
      if(phase==='draft') await page.waitForSelector('#send:enabled')
      const open=phase==='keyboard-open'
      if(keyboard.includes(phase)){
        // The keyboard changes the visual viewport while the focused field,
        // draft and layout viewport stay in place. Keep the real event target.
        await page.evaluate(open=>{
          if(open) Object.defineProperty(visualViewport,'height',{configurable:true,value:455})
          else delete visualViewport.height
          visualViewport.dispatchEvent(new Event('resize'))
        },open)
        assert.equal(await input.inputValue(),draft)
      }
      const box=await input.evaluate(async field=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
        const form=field.form.getBoundingClientRect(),send=document.querySelector('#send')
        const visibleHeight=visualViewport.height
        const visible=el=>{
          const r=el.getBoundingClientRect()
          return r.top>=0 && r.bottom<=visibleHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        }
        const greeting=[...document.querySelectorAll('#greeting,#welcome p')].filter(el=>el.getClientRects().length)
        const actions=[...field.form.querySelectorAll('.tools button')].filter(el=>el.getClientRects().length)
        const sendBox=send.getBoundingClientRect()
        const controlsFit=actions.every(el=>{
          const rect=el.getBoundingClientRect()
          return rect.bottom>sendBox.top && rect.top<sendBox.bottom && visible(el)
        })
        return {visibleHeight,innerHeight,bottom:visibleHeight-form.bottom,inputHeight:field.clientHeight,
          gap:greeting.length?form.top-greeting.at(-1).getBoundingClientRect().bottom:null,
          fits:form.left>=0 && form.right<=innerWidth && form.top>=0 && visible(field) && visible(send),
          controlsFit:controlsFit && form.right-sendBox.right<25,
          scrollable:field.scrollHeight>field.clientHeight && /auto|scroll/.test(getComputedStyle(field).overflowY),
          focused:document.activeElement===field}
      })
      idle??=box
      const anchored=open?box.bottom>=8 && box.bottom<=30:
        box.bottom>=0 && box.bottom<=40 && Math.abs(box.bottom-idle.bottom)<=1
      const ok=box.innerHeight===height && box.visibleHeight===(open?455:height) &&
        anchored && box.fits && box.controlsFit && (phase==='idle' || box.focused) &&
        (box.gap===null?box.visibleHeight<500:box.gap>=8) &&
        (phase==='idle' || phase==='clear'?box.inputHeight===idle.inputHeight:box.inputHeight>idle.inputHeight && box.scrollable)
      if(!ok) failures.push({shell,width,height,colorScheme,phase,...box})
      if(process.env.LUMA_SHOTS && phase!=='clear') await page.screenshot({path:join(process.env.LUMA_SHOTS,
        [shell,width,height,phase].join('-')+'.png')})
    }
  }
}

const none=async()=>[],dir=mkdtempSync(join(tmpdir(),'luma-composer-'))
let app,browser
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:true}),
    providerFetch:async()=>Response.json({models:[]}),
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  app.hub.data.profile.name='Alex'
  app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:true}
  const base='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>failures.push(e.message))
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort())
  await withKey(page,app.token)
  await page.goto(base+'/')
  await page.waitForSelector('#target svg')
  await check(page,'desktop')
}finally{
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}
await portalFixture(async({page,hub,settled})=>{
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture',enabled:true,local:true})
  hub.data.agentSettings={...hub.agent.settings(),enabled:true}
  await page.goto(site+'/workspace')
  await settled()
  await page.click('#new-chat')
  await check(page,'portal')
})
assert.equal(failures.length,0,failures.map(row=>JSON.stringify(row)).join('\n'))
console.log('PASS New chat composer · desktop and portal, mobile keyboard resize, short screens, themes, draft growth and focus')
