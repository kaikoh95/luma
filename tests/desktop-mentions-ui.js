// Real dashboard on a disposable loopback coordinator. All model calls are
// stubbed in the shared exercise, and browser requests stay on this origin.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {fixture} from './cloud-fixture.js'
import {mentions} from './portal-mentions-ui.js'
import {withKey} from './dashboard-key.js'

const source=await fixture()
let browser
try{
  const {hub,origin,token}=source,errors=[]
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  let log
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin!==origin){errors.push('Unexpected external request');return route.abort()}
    if(request.method()==='POST' && /^\/v1\/(ask|goals|schedules|organizer)$/.test(url.pathname))
      log(url.pathname.slice(4),request.postDataJSON())
    return route.continue()
  })
  await withKey(page,token)
  await mentions({page,hub,owner:'mac',ready:()=>page.locator('#session-bar').waitFor({state:'hidden'}),
    visit:async()=>{await page.goto(origin+'/');await page.waitForSelector('#target svg')},
    record:fn=>{log=fn}
  })
  assert.deepEqual(errors,[])
  console.log('PASS Desktop @ references · loopback chat, goal, schedule and Notes with keyboard and phone layout')
}finally{
  await browser?.close()
  source.close()
}
