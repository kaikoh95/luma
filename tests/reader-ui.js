import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {installedBrowser,openReader} from '../hub/agent-browser.js'

const url=new URL('https://example.com/guide')
const controller=new AbortController()
let instance
const reader=await openReader(installedBrowser(),controller.signal,async executablePath=>{
  instance=await chromium.launch({executablePath,headless:true})
  return instance
})
try{
  const page=instance.contexts()[0].pages()[0]
  const requests=[]
  page.on('request',request=>requests.push(request.url()))
  const fixture='<title>A public article</title><main><h1>Introduction</h1><p>Hello 🐚</p>'+
    '<script>document.title="unexpected"</script><img src="https://example.com/unused.jpg">'+
    '<form>Private fields<input type="text" value="sensitive"></form><div hidden>Hidden</div>'+
    '<a href="/article">First resource</a><a href="/article">Same address</a>'+
    '<a href="https://other.example.com/guide">External</a><a href="#onpage">Fragment</a>'+
    '<a href="https://example.com/session">Restricted</a><a href="/results?q=test">Search</a></main>'
  const a=await reader.render(url,fixture)
  assert.equal(a.title,'A public article')
  assert.match(a.text,/Introduction\nHello 🐚/)
  assert.doesNotMatch(a.text,/Hidden|Private fields|sensitive|document.title/)
  assert.equal(a.links.length,1)
  assert.equal(a.links[0].label,'First resource')
  assert.equal(a.links[0].url.href,'https://example.com/article')
  assert.equal(await page.title(),'Luma Reader')
  assert.equal(await page.locator('h1').textContent(),'A public article')
  assert.deepEqual(await page.locator('li').allTextContents(),['First resource'])
  assert.equal(await page.locator('a,script,form,img,input,iframe').count(),0)
  assert.deepEqual(requests,[])
  await page.setViewportSize({width:320,height:720})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=320))
  await reader.render(url,'<p>&lt;form&gt;Visible text only</p>')
  assert.equal(await page.locator('li,form').count(),0)
  assert.equal(await page.locator('p').textContent(),'<form>Visible text only')
  await assert.rejects(reader.render(url,'<title>No article</title><script>noop()</script>'),{status:409})
  controller.abort()
  await reader.close()
  assert.throws(reader.check,{status:409})
  assert(!instance.isConnected())
  console.log('Isolated Chromium reader, no site requests, same-origin references, narrow layout and abort verified.')
}finally{await reader.close()}
