// Run the real dashboard offline. Every device, request and receipt is synthetic.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19383'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:1120,height:800}})
  page.setDefaultTimeout(4500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)||'index.html'
    if(url.origin!==origin || !/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.clock.install({time:new Date('2026-01-03T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-01-03T10:00:01Z'))
  const exact='<strong>Rain & sun</strong>\r\nDetails\t🍐\n'+'X'.repeat(400)
  const id='00000000-0000-4000-8000-000000000001'
  await page.addInitScript(({value,id})=>{
    const device={accountId:'owner',accountName:'Ada',shared:false,capabilities:['note','shortcut'],online:true}
    const desk={...device,id:'mac',name:'Desk',platform:'macos'}
    const tablet={...device,id:'tablet',name:'Studio & Lab',platform:'windows'}
    const job={id,from:'mac',target:'tablet',action:'note',summary:'Save a project note',value,
      createdAt:new Date().toISOString(),status:'pending',canReview:true}
    const jobs=[job,{...job,id:'incoming',from:'tablet',target:'mac'},
      {...job,id:'local',target:'mac'},{...job,id:'unknown',canReview:undefined},
      {...job,id:'other',from:'elsewhere'},{...job,id:'shortcut',action:'shortcut'},
      {...job,id:'approved',approvedUntil:Date.now()+60000},{...job,id:'shared',target:'shared'},
      {...job,id:'offline',target:'offline'},{...job,id:'finished',status:'done'}]
    const data={self:'mac',account:{id:'owner',name:'Ada'},accounts:[],profile:{},jobs,
      goals:[],schedules:[],chatSessions:[],notes:[],timers:[],managedDevices:[],shares:[],addresses:[],
      pool:{offers:[],machines:[],reserve:{}},devices:[desk,tablet,{...tablet,id:'offline',online:false},
        {...tablet,id:'shared',accountId:'other',shared:true}]}
    const f=window.fixture={data,job,tablet,posts:[]}
    localStorage.setItem('chats',JSON.stringify([{id:'c',title:'Launch day',target:'tablet',items:[
      {text:'Make a note',jobId:id,phase:'complete',received:true}
    ]}]))
    window.fetch=async(path,init)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'fixture'})
      if(path==='/v1/state' && init.method==='GET'){
        if(f.holdRead) await new Promise(resolve=>f.releaseRead=resolve)
        if(f.failRead) throw Error('Offline fixture')
        return Response.json(data)
      }
      f.posts.push([init.method,path,init.body])
      if(path==='/v1/jobs/'+id+'/approve'){
        if(f.holdApproval) await new Promise(resolve=>f.releaseApproval=resolve)
        if(f.reject) return Response.json({error:'Already handled.'},{status:409})
        job.canReview=false
        job.approvedUntil=Date.now()+60000
        if(f.drop) throw Error('Acknowledgment lost')
      }else if(path==='/v1/jobs/'+id+'/resolve' && JSON.parse(init.body).status==='cancelled') job.status='cancelled'
      else throw Error('Unexpected operation')
      return Response.json({job})
    }
  },{value:exact,id})
  await withKey(page,'fixture')
  await page.goto(origin+'/')
  const tick=()=>page.clock.runFor(2100)
  const card=page.locator('.job[data-job="'+id+'"]')
  const review=card.getByRole('button',{name:'Review on Studio & Lab'})
  const dialog=page.getByRole('dialog',{name:'Review request'})
  const send=dialog.locator('#outbound-confirm')
  const hint=dialog.locator('#outbound-hint')
  const posts=()=>page.evaluate(()=>fixture.posts)
  const dismiss=()=>page.keyboard.press('Escape')
  const approval=['POST','/v1/jobs/'+id+'/approve','{}']

  await page.click('aside [data-do=chats]')
  await page.locator('.cl-list button').first().click()
  await page.fill('#input','Unsent draft')
  await review.press('Enter')
  assert.equal(await dialog.locator('#outbound-value').textContent(),exact)
  assert.equal(await dialog.locator('#outbound-value *').count(),0)
  assert.match(await dialog.innerText(),/Save a project note/)
  assert.match(await dialog.innerText(),/Save a note/)
  assert.equal(await dialog.getByRole('button',{name:'Approve & run on Studio & Lab'}).count(),1)
  await send.focus()
  await tick()
  assert(await send.evaluate(el=>document.activeElement===el && getComputedStyle(el).outlineStyle!=='none'))
  await dismiss()
  assert(await review.evaluate(el=>document.activeElement===el))
  assert.equal(await page.inputValue('#input'),'Unsent draft')
  assert.equal(await page.locator('#outbound-value').count(),0)

  // The last preflight must catch a changed value even before an ordinary poll.
  await review.click()
  await page.evaluate(()=>fixture.job.value='New exact text')
  await send.click()
  await hint.filter({hasText:'changed'}).waitFor()
  assert(await send.isDisabled())
  await dismiss()
  await review.click()
  assert.equal(await dialog.locator('#outbound-value').textContent(),'New exact text')
  await page.evaluate(()=>fixture.tablet.online=false)
  await tick()
  assert(await send.isDisabled())
  await page.evaluate(()=>fixture.tablet.online=true)
  await tick()
  assert(await send.isDisabled(),'A stale confirmation must stay disabled')
  await dismiss()

  // Closing the dialog during the fresh read cancels the approval.
  await review.click()
  await page.evaluate(()=>fixture.holdRead=true)
  await send.click()
  await page.waitForFunction(()=>!!fixture.releaseRead)
  await dismiss()
  await page.evaluate(()=>{fixture.holdRead=false;fixture.releaseRead()})
  await tick()
  await review.click()
  await page.evaluate(()=>fixture.failRead=true)
  await send.click()
  await hint.filter({hasText:'Disconnected'}).waitFor()
  assert(await send.isDisabled())
  await dismiss()
  await page.evaluate(()=>fixture.failRead=false)
  await tick()
  assert.deepEqual(await posts(),[])

  await page.keyboard.press('Control+,')
  await page.locator('#settings-links [data-do=activity]').click()
  assert.equal(await page.locator('[data-do=review-outbound]').count(),1)
  assert.equal(await page.locator('.job [data-do=run]').count(),2,'Incoming and local approval remain separate')
  await review.click()
  await page.evaluate(()=>fixture.data.account.id='other')
  await tick()
  assert.equal(await page.locator('#outbound-value').count(),0,'Changing account clears the disclosed text')
  assert.equal(await review.count(),0)
  await page.evaluate(()=>fixture.data.account.id='owner')
  await tick()
  await review.click()
  await page.evaluate(()=>fixture.reject=true)
  await send.click()
  await hint.filter({hasText:'Already handled'}).waitFor()
  assert(await send.isDisabled())
  await dismiss()
  assert.deepEqual(await posts(),[approval])

  // Only the reviewed ID and an empty body travel on approval. The destination
  // receipt, which arrives later, is the first evidence that the action ran.
  await page.evaluate(()=>{fixture.reject=false;fixture.holdApproval=true})
  await review.click()
  await send.evaluate(el=>{el.click();el.click()})
  await hint.filter({hasText:'Sending'}).waitFor()
  assert(await send.isDisabled())
  await tick()
  assert.deepEqual(await posts(),[approval,approval])
  await page.evaluate(()=>fixture.releaseApproval())
  await dialog.waitFor({state:'hidden'})
  assert.match(await card.innerText(),/Approved. Waiting for a receipt/)
  assert.equal(await card.locator('[data-do=review-outbound]').count(),0)
  await page.evaluate(()=>Object.assign(fixture.job,{status:'done',result:'Saved on the tablet'}))
  await tick()
  assert.match(await card.innerText(),/Saved on the tablet/)

  // A lost reply must only trigger a state read, never another approval.
  await page.evaluate(()=>{
    Object.assign(fixture.job,{status:'pending',approvedUntil:undefined,result:'',canReview:true})
    Object.assign(fixture,{holdApproval:false,drop:true})
  })
  await tick()
  await review.click()
  await send.click()
  await hint.filter({hasText:'confirm delivery'}).waitFor()
  await tick()
  assert(await send.isDisabled())
  await dismiss()
  assert.deepEqual(await posts(),[approval,approval,approval])
  assert.match(await card.innerText(),/Waiting for a receipt/)

  await page.evaluate(()=>{
    Object.assign(fixture.job,{approvedUntil:undefined,canReview:true})
    fixture.tablet.name='Studio'+'z'.repeat(50)
    document.documentElement.dataset.theme='dark'
  })
  await tick()
  await page.setViewportSize({width:320,height:680})
  await card.locator('[data-do=review-outbound]').click()
  assert(await page.evaluate(()=>['#content','#dialog','#outbound-review','#outbound-confirm'].every(s=>{
    const el=document.querySelector(s)
    return el.scrollWidth<=el.clientWidth+1
  })))
  await dialog.getByRole('button',{name:'Back'}).click()
  await card.getByRole('button',{name:'Cancel request'}).click()
  await card.getByText('Cancelled').waitFor()
  assert.deepEqual((await posts()).at(-1),['POST','/v1/jobs/'+id+'/resolve','{"status":"cancelled"}'])
  assert.deepEqual(errors,[])
  console.log('PASS Desktop sender review · chat and dashboard, exact payload, stale checks, single approval, receipts, cancellation and mobile width')
}finally{await browser.close()}
