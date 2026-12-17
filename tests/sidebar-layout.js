import assert from 'node:assert/strict'

export async function checkMachineRail(page,{canPair=true}={}){
  const aligned=await page.locator('aside .devices').evaluate((el,canPair)=>{
    const box=(node,selector)=>node.querySelector(selector).getBoundingClientRect()
    const center=rect=>rect.left+rect.width/2
    const add=box(el,'.side-heading button svg')
    if(canPair && !add.width) return false
    const label=document.createRange()
    label.selectNodeContents(el.querySelector('.machine-heading').lastChild)
    const start=label.getBoundingClientRect().left
    const machines=[...el.querySelectorAll('.machine-choice')]
    return start>0 && machines.length>0 && machines.every(row=>
      Math.abs(start-box(row,'svg').left)<=1 && (!add.width || Math.abs(center(add)-center(box(row,'.dot')))<=1))
  },canPair)
  assert(aligned,'Machine icons align under the Machines label and status dots under the add button')
  const modifier=await page.evaluate(()=>/Mac|iPhone|iPad/.test(navigator.platform)?'Meta':'Control')
  await page.keyboard.down(modifier)
  try{
    const views=page.locator('aside .machine-links button')
    assert.deepEqual(await views.allTextContents(),['Universes','Constellation'])
    assert.equal(await views.nth(0).getAttribute('aria-keyshortcuts'),'Meta+9 Control+9 Alt+Shift+9')
    assert.equal(await views.nth(1).getAttribute('aria-keyshortcuts'),'Meta+Shift+C Control+Shift+C Alt+Shift+C')
    const columns=await page.locator('aside').evaluate(rail=>{
      const rows=rail.querySelectorAll('[data-do=overview],#workspace-home,nav button,.machine-heading,.machine-links button,.rail-bottom button.settings')
      return [...rows].map(row=>{
        const icon=row.querySelector('img,svg,#profile-avatar').getBoundingClientRect()
        const text=document.createRange()
        text.selectNodeContents(row.querySelector('bdi') || [...row.childNodes].find(node=>node.nodeType===3 && node.textContent.trim()))
        // The home shortcut lives beside the workspace brand, outside the numbered rail.
        const hint=row.matches('[data-do=overview],#workspace-home')?null:row.querySelector('kbd')?.getBoundingClientRect()
        return {labelText:row.textContent.trim(),icon:icon.x+icon.width/2,label:text.getBoundingClientRect().x,shortcut:hint?.right}
      })
    })
    assert.equal(columns.filter(row=>row.shortcut).length,11)
    for(const column of ['icon','label','shortcut']){
      const values=columns.map(row=>row[column]).filter(n=>n!=null)
      assert(Math.max(...values)-Math.min(...values)<=1,column+' column should align across the whole sidebar '+JSON.stringify(columns))
    }
  }finally{await page.keyboard.up(modifier)}
}
