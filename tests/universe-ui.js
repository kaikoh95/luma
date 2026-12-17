// Both application shells use synthetic ciphertext and a disposable coordinator.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

const sample=Buffer.from([0,255,204,141,66,9,71])
const title='Fixture document'
const fixtureScope='https://universe-fixture.supabase.co/auth/v1/00000000-0000-4000-8000-000000000501'

await portalFixture(async({page,local,hub,desk,settled})=>{
  let row=null
  const objects=new Map()
  async function storage(route){
    const req=route.request(),id=new URL(route.request().url()).pathname.split('/').at(-1)
    const method=req.method()
    if(id==='universe'){
      if(method==='GET') return route.fulfill({json:{scope:fixtureScope,row}})
      const value=req.postDataJSON()
      assert.equal(value.expected,row?.version??null)
      assert.equal(JSON.stringify(value).includes(title),false)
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
  const button=(name)=>page.getByRole('button',{name,exact:true})
  await page.goto(site+'/workspace/universe')
  await settled()
  await button('Create Universe').click()
  const recovery=await page.getByRole('textbox',{name:'Universe recovery key'}).inputValue()
  await button('I saved the key').click()
  await button('Add entry').click()
  await page.getByLabel('Title',{exact:true}).fill(title)
  await page.getByLabel('Type',{exact:true}).selectOption('File')
  await page.getByRole('dialog',{name:'Add entry'}).getByLabel('Machine',{exact:true}).selectOption(desk.id)
  await page.getByLabel('Tags (comma separated)').fill('user-applied')
  await page.getByLabel(/Original file or recording/).setInputFiles({name:'sample.bin',mimeType:'application/octet-stream',buffer:sample})
  await button('Save').click()
  await button('List view').click()
  const entry=page.getByRole('link',{name:title,exact:true})
  const deep=await entry.getAttribute('href')
  await entry.click()
  const sheet=page.getByRole('dialog',{name:title})
  await sheet.waitFor()
  assert.equal(await sheet.getByText('Tags · user-applied').count(),1)
  const download=page.waitForEvent('download')
  await button('Download original').click()
  assert.equal((await download).suggestedFilename(),'sample.bin')
  await button('Close').click()
  await page.getByRole('link',{name:'System',exact:true}).click()
  assert.equal(await page.getByRole('dialog',{name:'System'}).getByRole('button',{name:'Delete'}).count(),0)
  await button('Close').click()
  hub.unpair(desk.id)
  await page.reload()
  await settled()
  await page.getByLabel('Universe recovery key').fill(recovery)
  await button('Unlock').click()
  await page.getByText(/Formerly paired/).waitFor()
  await page.setViewportSize({width:360,height:720})
  await page.goto(local.origin+deep.replace('/workspace','')+'#token='+local.token)
  await page.getByLabel('Universe recovery key').fill(recovery)
  await button('Unlock').click()
  await page.getByRole('dialog',{name:title}).waitFor()
  await button('Delete').click()
  await page.getByRole('dialog',{name:'Delete '+title+'?'}).waitFor()
  await button('Delete entry').click()
  await page.waitForURL('**/universe')
  assert.equal(await page.getByRole('link',{name:title}).count(),0)
})
console.log('PASS Universe portal and desktop · byte-exact encrypted upload, node deep link, retained machine and private System')
