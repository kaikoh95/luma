import assert from 'node:assert/strict'

export async function checkMachineRail(page,{canPair=true}={}){
  const aligned=await page.locator('aside .devices').evaluate((el,canPair)=>{
    const box=(node,selector)=>node.querySelector(selector).getBoundingClientRect()
    const center=rect=>rect.left+rect.width/2
    const add=box(el,'.side-heading button svg'),icon=center(box(el,'.machine-heading svg'))
    if(canPair && !add.width) return false
    const label=document.createRange()
    label.selectNodeContents(el.querySelector('.machine-heading').lastChild)
    const start=label.getBoundingClientRect().left
    const machines=[...el.querySelectorAll('.machine-choice')]
    return start>0 && machines.length>0 && machines.every(row=>
      Math.abs(icon-center(box(row,'svg')))<=1 && (!add.width || Math.abs(center(add)-center(box(row,'.dot')))<=1) &&
      Math.abs(start-box(row,'.cut').left)<=1)
  },canPair)
  assert(aligned,'The Machines heading, icon and add button line up with machine names, icons and status dots')
  const modifier=await page.evaluate(()=>/Mac|iPhone|iPad/.test(navigator.platform)?'Meta':'Control')
  await page.keyboard.down(modifier)
  try{
    const columns=await page.locator('aside').evaluate(rail=>{
      const rows=rail.querySelectorAll('[data-do=overview],#workspace-home,nav button,.machine-heading,.machine-choice,.machine-links button,.rail-bottom button.settings')
      return [...rows].map(row=>{
        const icon=row.querySelector('img,svg,#profile-avatar').getBoundingClientRect()
        const text=document.createRange()
        text.selectNodeContents(row.querySelector('bdi') || [...row.childNodes].find(node=>node.nodeType===3 && node.textContent.trim()))
        // The home shortcut lives beside the workspace brand, outside the numbered rail.
        const hint=row.matches('[data-do=overview],#workspace-home')?null:row.querySelector('kbd')?.getBoundingClientRect()
        return {icon:icon.x+icon.width/2,label:text.getBoundingClientRect().x,shortcut:hint?.right}
      })
    })
    assert.equal(columns.filter(row=>row.shortcut).length,10)
    for(const column of ['icon','label','shortcut']){
      const values=columns.map(row=>row[column]).filter(n=>n!=null)
      assert(Math.max(...values)-Math.min(...values)<=1,column+' column should align across the whole sidebar')
    }
  }finally{await page.keyboard.up(modifier)}
}
