import assert from 'node:assert/strict'

// A pending handoff can coexist with a machine warning on either chat surface.
export async function checkBannerStack(page){
  const previous=page.viewportSize()
  const alerts=page.locator('#alerts')
  assert.match(await alerts.locator('.pool-warning').innerText(),/Low storage/)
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
  }
  await page.setViewportSize(previous)
}
