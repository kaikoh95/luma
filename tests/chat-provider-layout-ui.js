// Include both complete shells and their real discovery paths. A dialog action
// row once claimed the popup as its last child and put the options side by side.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

async function check(page,shell){
  const form=page.locator(shell==='portal'?'#ask':'#composer')
  const dialog=page.getByRole('dialog',{name:'Chat settings'})
  const menu=dialog.getByRole('listbox')
  await page.locator('aside .new').click()
  for(const [width,height] of [[1440,900],[360,720]]){
    const name=shell+'-'+width
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme:width===360?'dark':'light'})
    // A narrow window with a mouse uses the custom menu. Touch keeps the OS picker.
    assert(await page.evaluate(()=>matchMedia('(pointer:fine)').matches))
    await form.locator('.la-more').click()
    await form.locator('.la-options').click()
    await dialog.getByRole('combobox',{name:'Permissions'}).waitFor()
    assert.doesNotMatch(await dialog.textContent(),/CLI only|Full access|Bypass approvals/i)
    for(const label of ['Provider','Model','Reasoning effort','Permissions']){
      const field=dialog.getByRole('combobox',{name:label,exact:true})
      await field.click()
      await menu.waitFor()
      const rows=await menu.evaluate(list=>{
        const box=list.getBoundingClientRect()
        const rects=[...list.querySelectorAll('[role=option]')].map(row=>row.getBoundingClientRect())
        return box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth &&
          list.scrollWidth<=list.clientWidth && rects.length>1 && rects.every((rect,i)=>
            rect.width>=list.clientWidth-16 && (!i || rect.top>=rects[i-1].bottom))
      })
      assert(rows,name+' '+label+' options must fill separate rows inside the viewport')
      if(process.env.LUMA_SHOTS && label==='Permissions')
        await page.screenshot({path:join(process.env.LUMA_SHOTS,'permissions-'+name+'.png')})
      await page.keyboard.press('Escape')
      await menu.waitFor({state:'hidden'})
    }
    await dialog.getByRole('button',{name:'Apply'}).click()
    await dialog.waitFor({state:'hidden'})
  }
  console.log('PASS',shell,'chat settings stack options in wide and narrow windows')
}

await portalFixture(async({hub,page,local,settled})=>{
  const desktop=await page.context().browser().newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  desktop.setDefaultTimeout(6000)
  const errors=[]
  desktop.on('pageerror',error=>errors.push(error.message))
  await desktop.route('**/*',route=>new URL(route.request().url()).origin===local.origin?route.continue():route.abort())
  const provider={id:'worker:a',name:'Codex agent',kind:'worker',external:true,options:{
    models:['small','large'],model:'small',efforts:['low','medium','high'],effort:'medium',
    permissionModes:[{id:'read',label:'Read only'},{id:'review',label:'Ask before making changes'},{id:'auto',label:'Automatic'}],
    permissions:{chat:'review'},cliOnlyPermissions:['Full access','Bypass approvals and sandbox']}}
  hub.agent.state=()=>({enabled:true,lumaAgent:true,canConfigure:true,chatProviders:true,provider:provider.id,
    name:provider.name,revision:'fixture',permissionModes:provider.options.permissionModes})
  hub.agent.chatProviders=async()=>({host:'mac',revision:'fixture',defaultProvider:provider.id,providers:[
    provider,{id:'worker:b',name:'Claude Code agent',kind:'worker',external:true}]})
  await withKey(desktop,local.token)
  await desktop.goto(local.origin+'/')
  await desktop.waitForSelector('#target svg')
  await page.goto(site+'/workspace')
  await settled()
  await check(desktop,'app')
  await check(page,'portal')
  await desktop.close()
  assert.deepEqual(errors,[])
})
