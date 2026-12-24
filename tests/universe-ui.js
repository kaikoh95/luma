// Both application shells use synthetic ciphertext and a disposable coordinator.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {universeClient,newUniverse} from '../web/universe-client.js'
import {createUniverseRecovery,sealUniverseGraph,universeKey,universeEncode,universeKeyBytes} from '../web/universe-crypto.js'

const sample=Buffer.from([0,255,204,141,66,9,71])
const title='Fixture document'
const fixtureScope='https://universe-fixture.supabase.co/auth/v1/00000000-0000-4000-8000-000000000501'

await portalFixture(async({page,local,hub,web,desk,cloud,settled})=>{
  let hold,fail=false,writes=0
  let row=null,recovery,expires
  const enrolled=Promise.withResolvers()
  hub.universe.enrollment=async(_self,input)=>{
    if(input.op==='status') return {expires}
    if(input.op==='start'){
      assert.equal(input.automatic,true)
      return {challenge:'fixture'}
    }
    assert.equal(input.op,'finish')
    assert.equal(input.dataKey,universeEncode(await universeKeyBytes(recovery,fixtureScope)))
    expires=Date.now()+3600000
    enrolled.resolve()
    return {expires}
  }
  await page.route(site+'/api/tasks',route=>route.request().method()==='POST' && route.request().postDataJSON()?.op==='authorizeUniverse'?
    route.fulfill({json:{key:'fixture',box:'fixture'}}):route.fallback())
  const scriptErrors=[]
  page.on('pageerror',error=>scriptErrors.push(error.message))
  const objects=new Map()
  async function storage(route){
    const req=route.request(),id=new URL(route.request().url()).pathname.split('/').at(-1)
    const method=req.method()
    if(id==='universe-unlock')
      return route.fulfill({json:{dataKey:universeEncode(await universeKeyBytes(recovery,fixtureScope))}})
    if(id==='universe'){
      if(hold) await hold.promise
      if(fail && method!=='GET'){
        fail=false
        return route.fulfill({status:409,json:{error:'Move conflict'}})
      }
      if(method==='GET') return route.fulfill({json:{scope:fixtureScope,row}})
      const value=req.postDataJSON()
      assert.equal(value.expected,row?.version??null)
      assert.equal(JSON.stringify(value).includes(title),false)
      writes++
      row={version:value.version,ciphertext:value.ciphertext}
      return route.fulfill({status:204})
    }
    if(method==='PUT'){
      objects.set(id,req.postDataBuffer())
      assert.equal(objects.get(id).length,sample.length+28)
      return route.fulfill({status:204})
    }
    if(method==='GET') return route.fulfill({body:objects.get(id),contentType:'application/octet-stream'})
    objects.delete(id)
    return route.fulfill({status:204})
  }
  for(const path of [site+'/api/universe**',local.origin+'/v1/universe**']) await page.route(path,storage)
  const checkShortcuts=async(prefix,constellationPath)=>{
    const universe=page.locator('aside .machine-links button').first()
    await universe.waitFor()
    await page.keyboard.press('Control+Shift+C')
    await page.waitForURL('**'+prefix+constellationPath)
    await page.keyboard.press('Control+9')
    await page.waitForURL('**'+prefix+'universes')
    await page.getByRole('heading',{name:'Universes',exact:true}).waitFor()
  }
  const button=(name)=>page.getByRole('button',{name,exact:true})
  recovery=createUniverseRecovery()
  const version=crypto.randomUUID()
  row={version,ciphertext:await sealUniverseGraph(await universeKey(recovery,fixtureScope),version,newUniverse())}
  await page.goto(site+'/workspace/universes')
  await settled()
  await page.getByLabel('Recovery key',{exact:true}).fill(recovery)
  await button('Unlock').click()
  await Promise.race([enrolled.promise,delay(6000,undefined,{ref:false}).then(()=>{throw Error('Automatic sync did not run')})])
  await button('Add node').click()
  await button('Add theme').click()
  await page.getByRole('dialog',{name:'Add theme'}).getByLabel('Name').fill('Engineering')
  await button('Save').click()
  await page.getByRole('button',{name:'Manage theme Engineering'}).waitFor()
  await button('Add node').click()
  await button('Add entry').click()
  await page.getByLabel('Title',{exact:true}).fill(title)
  await page.getByText('Themes',{exact:true}).waitFor()
  await button('Engineering').click()
  assert.equal(await page.getByLabel('Tags',{exact:true}).count(),0)
  await page.getByLabel('Attach a file or recording').setInputFiles({name:'sample.bin',mimeType:'application/octet-stream',buffer:sample})
  await button('Save').click()
  await page.getByRole('link',{name:title,exact:true}).waitFor()
  await button('Add node').click()
  await button('Add entry').click()
  const related=page.getByRole('dialog',{name:'Add entry'})
  await related.getByLabel('Title',{exact:true}).fill('Related fixture')
  await button('Save').click()
  const map=page.locator('.universe-graph')
  await button('Arrow').click()
  await map.getByRole('link',{name:title,exact:true}).click()
  await map.getByRole('link',{name:'Related fixture',exact:true}).click()
  await map.locator('[data-edge=arrow]').waitFor({state:'attached'})
  await map.locator('[data-edge=guidance]').waitFor({state:'attached'})
  const arrow=map.getByRole('button',{name:'Edit arrow',exact:true})
  await arrow.click({timeout:4000})
  await page.getByLabel('Label',{exact:true}).fill('Informs')
  await button('Save').click()
  await map.getByText('Informs').waitFor()
  await button('Line').click()
  await button('Luma Intelligence').click()
  await button('Manage theme Engineering').click()
  await map.getByRole('button',{name:'Edit line',exact:true}).press('Enter')
  await page.getByLabel('Label',{exact:true}).fill('Context')
  await button('Save').click()
  await map.getByText('Context').waitFor()
  const canvas=map.locator('.universe-viewport')
  await canvas.focus()
  await canvas.press('ArrowRight')
  assert.equal(await map.locator('.universe-canvas').evaluate(el=>el.style.translate),'-24px')
  await button('Reset view').click()
  const planet=map.getByRole('link',{name:title,exact:true})
  const location=await planet.boundingBox()
  await page.mouse.move(location.x+location.width/2,location.y+13)
  await page.mouse.down()
  await page.mouse.move(location.x+location.width/2+30,location.y+30,{steps:5})
  await page.mouse.up()
  assert.notEqual(await planet.evaluate(el=>el.style.translate),'')
  await button('Reset view').click()
  assert.notEqual(await planet.evaluate(el=>el.style.translate),'')
  assert.equal(await map.getByRole('link',{name:title,exact:true}).count(),1)
  assert.equal(await map.getByRole('button',{name:'Luma Intelligence'}).getAttribute('href'),null)
  await map.getByRole('link',{name:'Related fixture',exact:true}).waitFor()
  const cluster=map.locator('.universe-cluster')
  const count=cluster.locator('.universe-cluster-count')
  const loose=map.getByRole('link',{name:'Related fixture',exact:true})
  async function drop(){
    const a=await loose.boundingBox(),b=await cluster.boundingBox()
    await page.mouse.move(a.x+a.width/2,a.y+16)
    await page.mouse.down()
    await page.mouse.move(b.x+b.width/2,b.y+30,{steps:5})
    const start=performance.now()
    await page.mouse.up()
    await count.getByText('2',{exact:true}).waitFor({timeout:3000})
    console.log('Theme drop to visible membership (ms)',Math.round(performance.now()-start))
  }
  assert.equal(await button('Arrange').count(),0)
  const graphRead=universeClient({read:async()=>({scope:fixtureScope,row})})
  await graphRead.unlock(recovery)
  await page.locator('.universe-graph[aria-busy=false]').waitFor()
  const initial=writes
  hold=Promise.withResolvers()
  await drop()
  assert.equal(await map.getAttribute('aria-busy'),'true')
  const box=await cluster.boundingBox()
  await page.mouse.move(box.x+7,box.y+box.height/2)
  await page.mouse.down()
  await page.mouse.move(box.x+39,box.y+box.height/2+12,{steps:4})
  await page.mouse.up()
  assert.equal(await cluster.evaluate(el=>el.style.translate),'32px 12px')
  assert.equal(await map.locator('.universe-canvas').evaluate(el=>el.style.translate),'')
  assert.equal(await cluster.getByRole('link').count(),2)
  await button('Undo').click()
  assert.equal(await cluster.evaluate(el=>el.style.translate),'')
  await button('Redo').click()
  assert.equal(writes,initial)
  hold.resolve()
  hold=null
  const settledMap=()=>page.locator('.universe-graph[aria-busy=false]').waitFor()
  await settledMap()
  assert.equal(writes,initial+1)
  const stored=await graphRead.snapshot()
  assert.deepEqual(stored.layout['theme:'+stored.themes[0].id],[32,12])
  assert.equal(stored.entries.filter(e=>e.themes.includes(stored.themes[0].id)).length,2)
  await button('Undo').click()
  await button('Undo').click()
  await settledMap()
  assert.equal(await count.innerText(),'1')
  fail=true
  hold=Promise.withResolvers()
  await drop()
  hold.resolve()
  hold=null
  await page.getByText(/Could not save the map/).waitFor()
  await count.getByText('1',{exact:true}).waitFor()
  const grip=button('Resize theme Engineering')
  const width=await cluster.evaluate(n=>n.offsetWidth)
  await grip.press('ArrowRight')
  await settledMap()
  assert.equal(await cluster.evaluate(n=>n.offsetWidth),width+20)
  await button('Manage theme Engineering').click()
  assert.equal(await button('Collapse theme').count(),0)
  if(process.env.LUMA_SHOTS) await page.getByRole('dialog').screenshot({path:process.env.LUMA_SHOTS+'/theme.png'})
  await button('Cancel').click()
  await button('Add node').click()
  await button('Add theme').click()
  await page.getByLabel('Name',{exact:true}).fill('Research')
  await button('Save').click()
  await button('Manage theme Research').waitFor()
  await planet.click()
  await button('Edit').click()
  await button('Research').click()
  if(process.env.LUMA_SHOTS) await page.getByRole('dialog').screenshot({path:process.env.LUMA_SHOTS+'/edit.png'})
  await button('Save').click()
  await map.locator('.universe-shared').getByRole('link',{name:title,exact:true}).waitFor({timeout:5000})
  await button('Close').click()
  assert.deepEqual(await count.allTextContents(),['1','1'])
  assert.equal(await map.locator('[data-edge=membership]').count(),2)
  assert.equal(await planet.count(),1)
  if(process.env.LUMA_SHOTS) await page.locator('.universe-surface').screenshot({path:process.env.LUMA_SHOTS+'/multi.png'})
  await button('Manage theme Research').click()
  await button('Delete theme').click()
  await button('Delete theme').click()
  await cluster.getByRole('link',{name:title,exact:true}).waitFor()
  assert.equal(await cluster.count(),1)
  if(process.env.LUMA_SHOTS){
    await page.locator('.universe-surface').screenshot({path:process.env.LUMA_SHOTS+'/universes-wide.png'})
    await button('Settings').click()
    await page.getByRole('dialog',{name:'Universe settings'}).screenshot({path:process.env.LUMA_SHOTS+'/universe-settings.png'})
    await button('Close').click()
  }
  await page.setViewportSize({width:360,height:720})
  assert(await map.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  if(process.env.LUMA_SHOTS){
    await page.emulateMedia({colorScheme:'dark'})
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    await page.locator('.universe-surface').screenshot({path:process.env.LUMA_SHOTS+'/universes-phone.png'})
  }
  await page.setViewportSize({width:1160,height:820})
  assert.equal(await button('List view').count(),0)
  const entry=page.getByRole('link',{name:title,exact:true})
  const deep=await entry.getAttribute('href')
  await entry.click()
  const sheet=page.getByRole('dialog',{name:title})
  await sheet.waitFor()
  if(process.env.LUMA_SHOTS) await sheet.screenshot({path:process.env.LUMA_SHOTS+'/detail.png'})
  assert.equal(await sheet.getByText('Engineering',{exact:true}).count(),1)
  const download=page.waitForEvent('download')
  await button('Download original').click()
  assert.equal((await download).suggestedFilename(),'sample.bin')
  const contents=await (await download).path()
  assert.deepEqual(await import('node:fs/promises').then(fs=>fs.readFile(contents)),sample)
  await button('Close').click()
  await page.getByRole('button',{name:'System',exact:true}).click()
  const system=page.getByRole('dialog',{name:'System'})
  await system.getByText(/Luma Intelligence guidance/).waitFor()
  assert.equal(await system.getByRole('button').count(),1)
  await button('Close').click()
  await page.waitForURL('**/workspace/universes')
  await checkShortcuts('/workspace/','constellation')
  hub.unpair(desk.id)
  await page.reload()
  await settled()
  try{await page.getByLabel('Recovery key',{exact:true}).fill(recovery)}
  catch(error){
    throw Error('Universe unlock was unavailable at '+new URL(page.url()).pathname+' · '+
      JSON.stringify(await page.evaluate(()=>({universe:document.getElementById('universes')?.textContent,
        hidden:document.getElementById('desk')?.hidden,stage:document.getElementById('page')?.textContent})))+scriptErrors.join(' · '),{cause:error})
  }
  await button('Unlock').click()
  await page.getByRole('link',{name:title,exact:true}).click()
  await page.getByRole('dialog',{name:title}).getByText('Engineering',{exact:true}).waitFor()
  await button('Close').click()
  await page.setViewportSize({width:360,height:720})
  await page.route(local.origin+'/**',route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/v1/dashboard-key') return route.fulfill({json:{key:local.token}})
    if(path==='/v1/universe-spaces') return route.fulfill({json:{id:'local001',linkedId:'linked01',ready:true}})
    return path.startsWith('/v1/universe')?storage(route):route.continue()
  })
  await page.goto(local.origin+deep.replace('/workspace','')+'#code=test')
  await page.getByRole('dialog',{name:title}).waitFor()
  assert.equal(await page.getByLabel('Recovery key',{exact:true}).count(),0)
  await button('Delete').click()
  const deletion=page.getByRole('dialog',{name:'Delete '+title+'?'})
  await deletion.waitFor()
  await deletion.getByRole('listitem').filter({hasText:'Related fixture'}).waitFor()
  await button('Delete entry').click()
  await page.waitForURL('**/universes')
  assert.equal(await page.getByRole('link',{name:title}).count(),0)
  await page.setViewportSize({width:1180,height:760})
  await checkShortcuts('/','pool')

  // Create locally, then open that same node through a paired owner relay.
  hub.data.cloud.machineId='fixture-owner'
  cloud.pairingOwner=id=>id===web.id
  const localGraph=await hub.universe.local.connection()
  const native=universeClient(localGraph.store)
  await native.unlockWithDataKey(()=>localGraph)
  const saved=await native.add({title:'Coordinator knowledge',kind:'Note',text:'Only in the local Universe',
    tags:[],themes:[],related:[],source:'',use:'reference',apply:'mention',scope:''})
  row=null
  await page.goto(site+'/workspace/universes')
  await settled()
  await page.getByRole('link',{name:'Coordinator knowledge',exact:true}).click()
  const localEntry=page.getByRole('dialog',{name:'Coordinator knowledge'})
  await localEntry.getByText('Only in the local Universe').waitFor()
  assert.equal(await page.locator('.universe-switch').count(),0)
  await button('Close').click()
  await button('Create Universe').click()
  const creation=page.getByRole('dialog',{name:'Create Universe'})
  await creation.getByLabel('Universe name').fill('Design studio')
  if(process.env.LUMA_SHOTS) await creation.screenshot({path:process.env.LUMA_SHOTS+'/create.png'})
  await creation.getByRole('button',{name:'Create Universe'}).click()
  await creation.waitFor({state:'hidden'})
  await page.getByLabel('Active Universe').waitFor()
  if(process.env.LUMA_SHOTS) await page.locator('.universe-page').screenshot({path:process.env.LUMA_SHOTS+'/created.png'})
  const created=(await native.snapshot()).universes[0]
  assert.equal(created.name,'Design studio')
  assert(created.members.length)
  assert.equal(await page.getByLabel('Recovery key',{exact:true}).count(),0)
  assert.equal(await page.getByRole('link',{name:'Coordinator knowledge',exact:true}).count(),0)
  await page.getByLabel('Active Universe').getByRole('button',{name:/My Universe/}).click()
  await page.getByRole('link',{name:'Coordinator knowledge',exact:true}).waitFor()
  assert.equal(await page.getByRole('link',{name:'Related fixture',exact:true}).count(),0)
})
console.log('PASS Universe portal and desktop · byte-exact encrypted upload, node deep link, retained machine and private System')
