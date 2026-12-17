// Only the temporary encrypted workspace sees these synthetic pages.
// No browser clipboard access escapes this controlled stand-in.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {Problem} from '../hub/core.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,cloud,hub,desk,web,settled,refresh})=>{
  const handle=cloud.handle.bind(cloud),requests=[]
  const cursors=[undefined,randomUUID(),randomUUID()]
  const clips=['Newest item','Last week’s item','Older example'].map((text,i)=>({
    id:randomUUID(),from:desk.id,kind:'text',text,createdAt:new Date(Date.now()-i*9*86400000).toISOString()
  }))
  let retention=90,expired=false,changed=false,hold,legacy=false
  cloud.handle=async(self,request,signal)=>{
    if(request.op!=='clips') return handle(self,request,signal)
    assert.equal(self,web.id)
    const {data}=request
    const page=cursors.indexOf(data.before)
    assert(page>=0)
    assert.deepEqual(data,page?{op:'list',before:cursors[page]}:{op:'list'})
    requests.push(page)
    if(hold){hold.started.resolve();await hold.done.promise}
    if(page && expired) throw new Problem(409,'Cursor expired.')
    const row=clips[page]
    return {enabled:true,clips:[changed?{...row,text:'Not the same item'}:row],
      ...(!legacy?{clipCursor:cursors[page+1],clipRetentionDays:retention}:{})}
  }
  await page.addInitScript(()=>{
    window.reads=0
    window.written=[]
    Object.defineProperty(navigator,'clipboard',{value:{
      read(){window.reads++},readText(){window.reads++},writeText(text){window.written.push(text)}
    }})
  })
  await page.goto(site+'/workspace')
  await settled()
  assert.deepEqual(requests,[])
  await page.click('#rail [data-nav=clips]')
  const root=page.locator('#clips'),pager=root.getByRole('navigation',{name:'Clipboard pages'})
  const button=name=>root.getByRole('button',{name,exact:true})
  const search=root.getByRole('searchbox')
  const row=i=>root.getByText(clips[i].text,{exact:true})
  const older=button('Older'),newer=button('Newer'),latest=button('Back to latest')
  await row(0).waitFor()
  assert(await newer.isDisabled())
  assert.match(await root.innerText(),/3 months.*90 days/)
  await search.fill('week')
  await root.getByText('No matches').waitFor()
  await older.press('Enter')
  await row(1).waitFor()
  await settled()
  assert.equal(await search.inputValue(),'week')
  assert.equal(await row(0).count(),0)
  assert.equal(requests.at(-1),1)
  await button('Copy').click()
  await root.getByText('Text copied.').waitFor()
  assert.equal(requests.at(-1),1)
  assert.deepEqual(await page.evaluate(()=>written),[clips[1].text])
  await search.fill('')
  await refresh()
  await row(1).waitFor()
  assert.equal(requests.at(-1),1)
  retention=0
  await older.press('Enter')
  await row(2).waitFor()
  await settled()
  assert.match(await root.innerText(),/No time limit/)
  assert(await older.isDisabled())
  assert(await latest.isVisible())
  for(const width of [1160,320]){
    await page.setViewportSize({width,height:700})
    assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(await root.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}
    })).violations.map(v=>v.id)),[])
  }
  retention=30
  await newer.click()
  await row(1).waitFor()
  assert.match(await root.innerText(),/1 month.*30 days/)
  expired=true
  await button('Refresh').click()
  await root.getByText(/This page expired/).waitFor()
  assert.equal(await root.locator('.clip-row').count(),0)
  assert(await latest.isVisible())
  expired=false
  retention=7
  await latest.click()
  await row(0).waitFor()
  assert.match(await root.innerText(),/1 week.*7 days/)
  await older.click()
  await row(1).waitFor()
  changed=true
  await button('Copy').click()
  await root.getByText(/This clip is no longer available/).waitFor()
  assert.deepEqual(await page.evaluate(()=>written),[clips[1].text])
  changed=false
  await button('Refresh').click()
  await row(1).waitFor()
  hold={started:Promise.withResolvers(),done:Promise.withResolvers()}
  try{
    await older.click()
    await hold.started.promise
    await page.evaluate(()=>location.hash='activity')
    await root.waitFor({state:'hidden'})
  }finally{hold.done.resolve();hold=null}
  await settled()
  assert.equal(await root.locator('.clip-row').count(),0)
  legacy=true
  await page.evaluate(()=>location.hash='clips')
  await row(0).waitFor()
  assert(await pager.isHidden())
  assert.doesNotMatch(await root.innerText(),/24 hours|Retention/)
  // Exercise the real temporary coordinator, including its 50-item boundary.
  cloud.handle=handle
  hub.clipboard('mac',{enabled:true,retentionDays:30})
  for(let i=1;i<=52;i++) hub.clipboard('mac',{text:'Synthetic clip '+i})
  await button('Refresh').click()
  await root.getByText('Synthetic clip 52',{exact:true}).waitFor()
  assert.equal(await root.locator('.clip-row').count(),50)
  assert.deepEqual(await root.locator('.cl-count').allTextContents(),['50','50','0','0','0','0'])
  assert.equal(await root.locator('.clip-pages [aria-current=page]').textContent(),'Page 1')
  assert.equal(await root.locator('.clip-row').last().evaluate(row=>getComputedStyle(row).contentVisibility),'auto')
  assert.match(await root.innerText(),/30 days/)
  const boundary=hub.data.clips[49].id
  await older.click()
  await root.getByText('Synthetic clip 2',{exact:true}).waitFor()
  assert.equal(await root.locator('.clip-row').count(),2)
  await root.locator('.clip-row').last().getByRole('button',{name:'Copy'}).click()
  await root.getByText('Text copied.').waitFor()
  assert.deepEqual(await page.evaluate(()=>written),[clips[1].text,'Synthetic clip 1'])
  const url=page.url()
  await page.keyboard.press('Alt+Shift+V')
  const quick=page.locator('#la-clipboard')
  await quick.getByText('Synthetic clip 52',{exact:true}).waitFor()
  assert.equal(page.url(),url)
  await quick.getByRole('button',{name:'Images',exact:true}).click()
  await quick.getByText('No matches',{exact:true}).waitFor()
  await quick.getByRole('button',{name:'Text',exact:true}).click()
  await quick.getByRole('searchbox').fill('Synthetic clip 51')
  await quick.getByRole('searchbox').press('Enter')
  await quick.getByText('Text copied.').waitFor()
  assert.equal(await page.evaluate(()=>written.at(-1)),'Synthetic clip 51')
  await page.keyboard.press('Escape')
  assert(await quick.isHidden())
  await page.locator('.la-clipboard-toggle').click()
  await quick.getByText('Synthetic clip 52',{exact:true}).waitFor()
  await quick.getByRole('button',{name:'Open full Clipboard'}).click()
  assert(await quick.isHidden())
  assert(await root.isVisible())
  hub.clipboard('mac',{delete:boundary})
  await button('Refresh').click()
  await latest.waitFor()
  assert.equal(await root.locator('.clip-row').count(),0)
  await latest.click()
  await root.getByText('Synthetic clip 52',{exact:true}).waitFor()
  assert.equal(await page.evaluate(()=>reads),0)
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,history.state]).includes('Older example')))
})
console.log('Portal clipboard passed page navigation, retention, old coordinators, verified copy, expiry, isolation, axe and phone layout.')
