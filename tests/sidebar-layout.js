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
}
