import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {fixture} from './cloud-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'
import {site} from '../hub/cloud.js'
import {browserSupport} from '../hub/agent-browser.js'

const url='https://beam-fixture.test/'
function browserFixture(hub){
  const beam=hub.beams,profile=randomUUID()
  beam.detected=()=>[{id:'comet',name:'Comet',supported:true},{id:'chrome',name:'Google Chrome',supported:true}]
  beam.profiles[profile]={browser:'chrome',name:'Work browser'}
  beam.links.set(profile,{socket:{destroy(){}}})
  let next=1
  beam.send=async(id,op,input)=>{
    assert.equal(id,profile)
    if(op==='open'){assert.equal(input.url,url);return {id:next++,window:1}}
    if(op==='inspect') return {url,revision:randomUUID(),title:'Fixture article',pageText:['Unrelated answers excluded.'],
      headings:['Fixture article'],controls:[{ref:0,role:'button',label:'Show results',op:'click'}]}
    assert.ok(['focus','resume','act','release'].includes(op))
    return true
  }
}

async function exercise(page,prefix){
  await page.getByRole('heading',{name:'Remotes',exact:true}).waitFor()
  await page.getByText('Work browser',{exact:true}).waitFor()
  assert.equal(new URL(page.url()).pathname,prefix+'/remotes/beams')
  await page.getByRole('button',{name:'Set up Beam',exact:true}).click()
  assert.equal(await page.getByRole('combobox',{name:'Browser for Beam setup'}).inputValue(),process.platform==='darwin'?'chrome':'')
  await page.getByRole('combobox',{name:'Browser for Beam setup'}).selectOption('comet')
  await page.getByRole('button',{name:'Set up with Luma'}).waitFor()
  const form=page.getByRole('textbox',{name:'Website address'})
  await form.fill(url)
  await page.getByRole('button',{name:'Open in Beam'}).click()
  await page.getByRole('button',{name:'Inspect page'}).click()
  await page.getByText('Unrelated answers excluded.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Hand back',exact:true}).click()
  await page.getByRole('button',{name:'Take over',exact:true}).click()
  await page.getByRole('button',{name:'Private step',exact:true}).click()
  await page.getByText('Private step. Complete it in the browser, then hand back.').waitFor()
  await page.getByRole('button',{name:'Close viewer'}).click()
  await page.getByRole('button',{name:'Open Beam tab',exact:true}).click()
  await page.getByText('Private step. Complete it in the browser, then hand back.').waitFor()
}

const source=await fixture()
const discoverDefault=browserSupport.refresh
browserSupport.refresh=async()=>({preferred:'Google Chrome'})
let browser
try{
  browserFixture(source.hub)
  const errors=[]
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:380,height:780},reducedMotion:'reduce',colorScheme:'dark'})
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(source.origin+'/remotes/beams#token='+source.token)
  await exercise(page,'')
  assert.deepEqual(errors,[])
  await page.goto(source.origin+'/install')
  await page.getByRole('heading',{name:'Install Luma',exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Open Beam setup'}).count(),0)
  await page.goto(source.origin+'/settings/install#token='+source.token)
  await page.getByRole('button',{name:'Open Beam setup'}).click()
  await page.getByRole('button',{name:'Set up Beam',exact:true}).click()
  await page.getByRole('heading',{name:'Connect a browser profile'}).waitFor()
  await page.route('**/v1/beam',async route=>{
    if(route.request().postDataJSON().op!=='install') return route.continue()
    return route.fulfill({json:{browser:'Google Chrome',code:'12345678',expires:Date.now()+300000,folder:'/fixture/Luma.app/Resources/beam/'}})
  })
  await page.getByRole('combobox',{name:'Browser for Beam setup'}).selectOption('chrome')
  const contrast=await page.locator('.beam-setup .remote-actions button').evaluateAll(buttons=>{
    const luminance=rgb=>{
      const [r,g,b]=rgb.match(/[\d.]+/g).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
      return .2126*r+.7152*g+.0722*b
    }
    return buttons.map(button=>{
      const style=getComputedStyle(button),ink=luminance(style.color),background=luminance(style.backgroundColor)
      return (Math.max(ink,background)+.05)/(Math.min(ink,background)+.05)
    })
  })
  assert.equal(contrast.length,2)
  assert(contrast.every(value=>value>=4.5),JSON.stringify(contrast))
  await page.getByRole('button',{name:'Manual setup',exact:true}).click()
  const enrollment=page.getByRole('heading',{name:'Connect Google Chrome',exact:true}).locator('..')
  await enrollment.getByText('Pair the browser profile',{exact:true}).waitFor()
  assert.equal(await enrollment.getByText('12345678',{exact:true}).count(),1)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
}finally{
  await browser?.close()
  source.close()
}

await portalFixture(async({page,hub,desk,chatId,open})=>{
  browserFixture(hub)
  await page.goto(site+'/workspace/remotes/beams')
  await exercise(page,'/workspace')
  assert.equal(await page.getByRole('combobox',{name:'Machine for Beam setup'}).locator('option:disabled').count(),1)
  assert.equal(await page.getByRole('button',{name:'Manual setup'}).count(),0)
  await page.goto(site+'/workspace/chats')
  await open(chatId)
  await page.locator('#target').selectOption(desk.id)
  await page.getByRole('button',{name:'Use Beams',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Beams',exact:true})
  await dialog.getByText('Beam is available on your workspace’s coordinator Mac.',{exact:false}).waitFor()
  assert.equal(await dialog.getByRole('button',{name:'Open in Beam'}).count(),0)
  await dialog.getByRole('button',{name:'Close',exact:true}).click()
  await page.locator('#target').selectOption('mac')
  await page.getByRole('button',{name:'Use Beams',exact:true}).click()
  await dialog.waitFor()
  await dialog.getByRole('textbox',{name:'Website address'}).fill(url)
  await dialog.getByRole('button',{name:'Open in Beam'}).click()
  await dialog.getByRole('button',{name:'Inspect page'}).click()
  await dialog.getByText('Unrelated answers excluded.',{exact:true}).waitFor()
  await dialog.getByRole('button',{name:'Close',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
})
browserSupport.refresh=discoverDefault
console.log('PASS Beam app and signed-in portal deep links, chat viewer, private handoff and viewer rejoin')
