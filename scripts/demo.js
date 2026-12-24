// Record the real dashboard against a fresh local-only store. Requires Chrome and ffmpeg.
import { chromium } from 'playwright'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { start } from '../hub/server.js'

mkdirSync('tmp/preview',{recursive:true})
const dir=mkdtempSync('tmp/preview/capture-')
const app=await start({dir,port:0,lanPort:0,hosts:()=>[],execute:null,think:null})
app.hub.data.profile.name='Alex'
app.hub.manage({op:'rename',accountId:'owner',name:'Alex'})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'no-preference'})
page.setDefaultTimeout(6000)
const pause=ms=>page.waitForTimeout(ms)
const frames=[]
const selector=action=>'[data-do="'+action+'"]:visible'
const click=async (query,duration=540) => {
  const target=page.locator(query).first()
  await target.waitFor()
  const box=await target.boundingBox()
  const x=box.x+(query==='#brief'?0.22:0.57)*box.width
  const y=box.y+(query==='#brief'?0.48:0.62)*box.height
  await page.evaluate(({x,y,duration})=>window.movePointer(x,y,duration),{x,y,duration})
  await page.mouse.move(x,y)
  await pause(90)
  await page.evaluate(()=>window.touchPointer())
  await page.mouse.click(x,y)
  await pause(180)
}
let duration
try {
  await page.goto('http://127.0.0.1:'+app.port+'/#code='+app.code())
  await page.waitForSelector('#target svg')
  await page.evaluate(()=>document.fonts.ready)
  assert.equal(await page.evaluate(()=>location.hash),'')
  await page.evaluate(()=>{
    const cursor=document.createElement('div')
    cursor.setAttribute('aria-hidden','true')
    cursor.style.cssText='position:fixed;z-index:2147483647;top:0;left:0;width:22px;height:26px;pointer-events:none;filter:drop-shadow(0 1px 1.5px #13282036);opacity:0;transition:opacity .4s'
    cursor.innerHTML='<svg viewBox="0 0 22 26" width="22" height="26" fill="#1f302e" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"><path d="M1 1 L2 21 L7.6 15.6 L11.7 24 L16 22 L11.8 13.6 L19.8 13.5 Z"/></svg>'
    const dialog=document.querySelector('dialog')
    const attach=()=> (dialog.open ? dialog : document.body).append(cursor)
    attach()
    new MutationObserver(attach).observe(dialog,{attributes:true,attributeFilter:['open']})
    let x=938,y=612
    window.movePointer=(tx,ty,duration)=>new Promise(resolve=>{
      const start=performance.now()
      cursor.style.opacity=1
      const run=now=>{
        const r=Math.max(0,Math.min(1,(now-start)/duration))
        const k=r*r*(3-2*r)
        const px=x+(tx-x)*k,py=y+(ty-y)*k-23*Math.sin(k*Math.PI)
        cursor.style.transform='translate3d('+px+'px,'+py+'px,0)'
        if(r<1)requestAnimationFrame(run)
        else{x=tx;y=ty;resolve()}
      }
      requestAnimationFrame(run)
    })
    window.touchPointer=()=>cursor.firstChild.animate(
      [{transform:'scale(1)'},{transform:'scale(.75)'},{transform:'scale(1)'}],{duration:210})
    window.fadePointer=()=>cursor.style.opacity=0
  })
  const cdp=await page.context().newCDPSession(page)
  cdp.on('Page.screencastFrame',({data,metadata,sessionId})=>{
    cdp.send('Page.screencastFrameAck',{sessionId}).catch(()=>{})
    frames.push({data:Buffer.from(data,'base64'),time:metadata.timestamp})
  })
  const begin=Date.now()
  await cdp.send('Page.startScreencast',{format:'jpeg',quality:97,everyNthFrame:1})
  await pause(2450)
  await click(selector('goals'),790)
  await pause(380)
  await click(selector('goal'),740)
  await click('#brief',450)
  await page.evaluate(()=>window.fadePointer())
  await page.keyboard.type('Note Outline the spring edit',{delay:59})
  await page.keyboard.press('Enter')
  await pause(190)
  await page.keyboard.type('Set a 25 minute timer',{delay:61})
  await pause(440)
  await click(selector('create-goal'),420)
  await pause(1220)
  await click(selector('g-start'),480)
  await page.evaluate(()=>window.fadePointer())
  await page.waitForSelector(selector('g-accept'))
  await pause(820)
  await click(selector('g-accept'),335)
  await pause(520)
  await click(selector('activity'),560)
  await page.evaluate(()=>window.fadePointer())
  await pause(1780)
  await click('nav '+selector('new'),500)
  await page.evaluate(()=>window.fadePointer())
  await pause(1840)
  duration=(Date.now()-begin)/1000
  await cdp.send('Page.stopScreencast')
  assert.equal(app.hub.data.goals[0].state,'complete')
  assert.equal(app.hub.data.notes.length,1)
  assert.equal(app.hub.data.timers.length,1)
} finally {
  await browser.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}
assert.ok(frames.length>100)
console.log('Captured '+frames.length+' frames over '+duration.toFixed(2)+' seconds.')
const proc=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','30','-vcodec','mjpeg','-i','pipe:0',
  '-an','-vf','scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p',
  '-c:v','libx264','-preset','fast','-crf','15','-colorspace','bt709','-color_trc','bt709','-color_primaries','bt709',
  '-movflags','+faststart','docs/Luma-preview.mp4'],{stdio:['pipe','inherit','inherit']})
const done=once(proc,'close')
for(let n=0,index=0;n<Math.round(duration*30);n++){
  while(index+1<frames.length && frames[index+1].time-frames[0].time<=n/30) index++
  if(!proc.stdin.write(frames[index].data)) await once(proc.stdin,'drain')
}
proc.stdin.end()
assert.equal((await done)[0],0)
