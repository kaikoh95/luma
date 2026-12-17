import assert from 'node:assert/strict'

// Exercise the shared component in isolation with real DOM mutation delivery.
// No account, handler or live request in the loaded workspace is changed.
async function checkNotificationLifetime(page){
  const result=await page.evaluate(async()=>{
    const src=document.querySelector('script[src*="/sidebar.js"]')?.src||'/sidebar.js'
    const {bannerStack,inputQueue}=await import(src)
    const host=document.createElement('div'),stack=bannerStack(host)
    const add=id=>{
      const row=document.createElement('div')
      row.className='alert'
      row.dataset.bannerKey=id
      host.append(row)
      return row
    }
    const first=add('one'),second=add('two')
    add('three')
    add('four')
    const state=()=>host.dataset.bannerStack
    stack.sync('owner')
    const depth=host.dataset.bannerDepth
    const mutations=new MutationObserver(()=>{})
    mutations.observe(host,{childList:true,subtree:true,attributes:true})
    stack.sync('owner')
    const writes=mutations.takeRecords().length
    mutations.disconnect()
    host.querySelector('.banner-toggle').click()
    host.querySelector('.banner-clear').click()
    const cleared=state()
    first.replaceWith(first.cloneNode(true))
    await Promise.resolve()
    const replaced=state()
    second.hidden=true
    await Promise.resolve()
    second.hidden=false
    await Promise.resolve()
    const returned=state()
    host.querySelector('.banner-dismiss').click()
    second.dataset.bannerKey='new'
    await Promise.resolve()
    const retriggered=state()
    stack.sync('another owner')
    const reset=state()
    const button=document.createElement('button')
    button.innerHTML='<span></span><strong></strong>'
    const update=inputQueue(button)
    const a={key:'private request A',kind:'question'},b={key:'private request B',kind:'device'}
    update([a,b])
    const original=button.dataset.bannerKey
    update([b,{...a,title:'Updated title'}])
    const reordered=button.dataset.bannerKey===original
    update([a])
    const reduced=button.dataset.bannerKey===original
    update([{...a,key:'private request C'}])
    const refreshed=button.dataset.bannerKey!==original && !button.dataset.bannerKey.includes('private')
    return {depth,writes,cleared,replaced,returned,retriggered,reset,reordered,reduced,refreshed}
  })
  assert.deepEqual(result,{depth:'3',writes:0,cleared:'empty',replaced:'empty',returned:'single',
    retriggered:'single',reset:'collapsed',reordered:true,reduced:true,refreshed:true})
}

export async function checkCompactWarning(warning,name){
  const action=warning.getByRole('button',{name})
  assert(await action.isVisible())
  assert(await action.locator('svg').isVisible())
  assert(await warning.evaluate(el=>{
    const {left,top,width,height}=el.getBoundingClientRect()
    const target=document.elementFromPoint(left+width/2,top+height/2)
    return height>=44 && height<=52 && el.scrollWidth<=el.clientWidth+1 &&
      el.querySelector('small').offsetHeight<=1 && target.closest('button')===el.querySelector('button')
  }),name+' should have a compact, tappable row')
}

// A pending handoff can coexist with a machine warning on either chat surface.
export async function checkBannerStack(page){
  await checkNotificationLifetime(page)
  const previous=page.viewportSize()
  const alerts=page.locator('#alerts')
  const toggle=alerts.getByRole('button',{name:'Show all 2 notifications'})
  await toggle.waitFor()
  assert.match(await alerts.locator('.pool-warning').textContent(),/Low storage/)
  assert.equal(await alerts.locator('.alert:visible').count(),1)
  assert(await alerts.locator('.handoff-jump').isVisible())
  assert.equal(await alerts.locator('.pool-warning').getAttribute('hidden'),null)
  assert.equal(await alerts.locator('.banner-dismiss').count(),1)
  assert.equal(await alerts.getAttribute('data-banner-depth'),'2')
  const collapsed=await alerts.boundingBox()
  await alerts.click({position:{x:collapsed.width/2,y:collapsed.height-3}})
  await alerts.getByRole('button',{name:'Collapse notifications'}).click()
  await toggle.press('Enter')
  assert(await alerts.getByRole('button',{name:'Collapse notifications',expanded:true}).isVisible())
  assert(await alerts.getByRole('button',{name:'Clear all notifications'}).isVisible())
  assert.equal(await alerts.locator('.banner-dismiss').count(),2)
  for(const width of [1160,320]){
    await page.setViewportSize({width,height:width===320?640:820})
    const rows=await alerts.locator('.alert:visible').evaluateAll(els=>els.map(el=>{
      const {left,width,top,bottom}=el.getBoundingClientRect()
      return {left,width,top,bottom,overflow:el.scrollWidth-el.clientWidth}
    }))
    const box=await alerts.boundingBox()
    const composer=await page.locator('#controls').boundingBox()
    assert.ok(Math.abs(box.x-composer.x)<1 && Math.abs(box.width-composer.width)<1)
    assert.equal(rows.length,2)
    for(const row of rows){
      assert.ok(Math.abs(row.left-box.x)<1 && Math.abs(row.width-box.width)<1)
      assert.ok(row.overflow<=1 && row.bottom<=box.y+box.height+1)
    }
    assert.equal(rows[1].top-rows[0].bottom,10)
    if(width===320){
      assert.equal(rows[0].bottom-rows[0].top,44)
      await checkCompactWarning(alerts.locator('.pool-warning'),'Constellation')
    }else{
      assert(await alerts.locator('.pool-warning small').evaluate(el=>el.offsetHeight>1))
    }
  }
  await page.setViewportSize(previous)
}
