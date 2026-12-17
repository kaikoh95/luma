import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {request} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {origin,portal} from '../site/server.js'
import {filePublicNotes,publicNotePath} from '../site/lib/public-notes.js'

const dir=await mkdtemp(join(tmpdir(),'luma-public-notes-ui-'))
const text='# A shared long note\n'+Array.from({length:2400},(_,i)=>'Paragraph '+i+' with **emphasis**.').join('\n')
const {slug}=filePublicNotes(dir).manage('sharePublicNote','a'.repeat(64),text)
const app=portal({dir,secret:randomBytes(32).toString('base64url')})
let browser
try{
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:390,height:780},reducedMotion:'reduce'})
  const errors=[],parts=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin) return route.abort()
    if(url.pathname==='/api/session') return route.fulfill({json:{clientId:'fixture',user:null}})
    if(url.pathname.includes('/part/')) parts.push(url.pathname)
    const result=await new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:app.address().port,path:url.pathname+url.search,headers:{Host:url.host}},res=>{
        const chunks=[]
        res.on('data',chunk=>chunks.push(chunk))
        res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks),headers:res.headers}))
      })
      req.on('error',reject)
      req.end()
    })
    return route.fulfill(result)
  })
  await page.goto(origin+publicNotePath+slug)
  await page.getByRole('heading',{name:'A shared long note'}).waitFor()
  await page.getByRole('button',{name:'Login',exact:true}).waitFor()
  await page.getByText('Paragraph 0 with').waitFor()
  assert(parts.length<=2)
  assert(await page.locator('#public-note-content .ne-line').count()<90)
  for(let n=0;n<5;n++){
    const count=await page.locator('#public-note-content>section').count()
    await page.getByRole('button',{name:'Load more'}).click()
    await page.waitForFunction(before=>document.querySelectorAll('#public-note-content>section').length>before,count)
  }
  await page.evaluate(()=>window.scrollTo(0,0))
  await page.waitForFunction(()=>document.querySelectorAll('#public-note-content>section:empty').length>0)
  await page.getByText('Paragraph 0 with').waitFor()
  assert(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(errors,[])
}finally{
  await browser?.close()
  app.close()
  app.closeAllConnections()
  await rm(dir,{recursive:true,force:true})
}
console.log('PASS Public note · signed-out header, initial section only, incremental reads, viewport window and 390px fit')
