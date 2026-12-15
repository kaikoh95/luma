import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {installedBrowser,openReader} from '../hub/agent-browser.js'

const url=new URL('https://example.com/guide')
const controller=new AbortController()
let instance
const launch=async executablePath=>{
  instance=await chromium.launch({executablePath,headless:true})
  return instance
}
const reader=await openReader(installedBrowser(),controller.signal,launch)
try{
  const [context]=instance.contexts()
  const [page]=context.pages()
  const requests=[],front=[]
  context.on('request',request=>requests.push(request.url()))
  // Headless Chromium can report all tabs focused. Observe the real
  // bringToFront call as well as each tab's independent content.
  const observe=tab=>{
    const focus=tab.bringToFront.bind(tab)
    tab.bringToFront=async()=>{await focus();front.push(tab)}
  }
  observe(page)
  context.on('page',observe)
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
  assert.equal(await page.title(),'A public article · Luma')
  assert.ok(front.at(-1)===page)
  assert.equal(await page.locator('h1').textContent(),'A public article')
  assert.deepEqual(await page.locator('li').allTextContents(),['First resource'])
  assert.equal(await page.locator('#tab').textContent(),'Tab t1')
  await reader.show('t1',a.text.indexOf('Hello'),5)
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get('luma')][0].toString()),'Hello')
  await reader.show('t1',0,0,true)
  assert.equal(await page.evaluate(()=>CSS.highlights.size),0)
  assert.equal(await page.locator('a,script,form,img,input,iframe').count(),0)
  assert.deepEqual(requests,[])
  await page.setViewportSize({width:320,height:720})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=320))
  await reader.render(url,'<p>&lt;form&gt;Visible text only</p>')
  assert.equal(await page.title(),'example.com · Luma')
  assert.equal(await page.locator('li,form').count(),0)
  assert.equal(await page.locator('p').textContent(),'<form>Visible text only')
  await assert.rejects(reader.render(url,'<title>No article</title><script>noop()</script>'),{status:409})
  reader.check()
  reader.check('t1')
  const secondURL=new URL('/trail',url)
  const secondArticle='<title>  Trail\n  map 🐚 </title><p>Two</p>'
  await reader.render(secondURL,secondArticle,'t2')
  assert.equal(instance.contexts().length,1)
  assert.equal(context.pages().length,2)
  const second=context.pages()[1]
  assert.ok(front.at(-1)===second)
  assert.equal(await second.title(),'Trail map 🐚 · Luma')
  assert.equal(await page.locator('p').textContent(),'<form>Visible text only')
  await reader.select('t1')
  assert.ok(front.at(-1)===page)
  await reader.render(url,'<title>Revised</title><p>Updated</p>','t1')
  assert.equal(context.pages().length,2)
  assert.equal(await page.title(),'Revised · Luma')
  assert.equal(await second.locator('p').textContent(),'Two')
  await reader.select('t2')
  assert.ok(front.at(-1)===second)

  async function retired(id){
    const before=context.pages(),count=front.length
    assert.throws(()=>reader.check(id),{status:409})
    await assert.rejects(reader.select(id),{status:409})
    await assert.rejects(reader.closeTab(id),{status:409})
    await assert.rejects(reader.render(secondURL,secondArticle,id),{status:409})
    assert.equal(context.pages().length,before.length)
    assert.ok(before.every(page=>context.pages().includes(page)))
    assert.equal(front.length,count)
    reader.check('t1')
  }
  await reader.closeTab('t2')
  assert.ok(second.isClosed())
  await retired('t2')
  // A user-created tab must never be selected or closed by Reader.
  const independent=await context.newPage()
  await assert.rejects(reader.select('t3'),{status:409})
  await assert.rejects(reader.closeTab('t3'),{status:409})
  await reader.render(secondURL,secondArticle,'t3')
  const third=front.at(-1)
  assert.ok(third!==independent)
  assert.equal(await independent.title(),'')
  await third.close()
  await retired('t3')
  // Even a replacement document at the same URL is no longer ours.
  await reader.render(secondURL,secondArticle,'t4')
  const fourth=front.at(-1)
  await fourth.reload()
  assert.equal(fourth.url(),'about:blank')
  await retired('t4')
  assert.ok(!independent.isClosed() && !fourth.isClosed())
  await reader.render(secondURL,secondArticle,'t5')
  const count=context.pages().length
  await assert.rejects(reader.render(secondURL,'<title>No visible text</title>','t6'),{status:409})
  assert.equal(context.pages().length,count)
  await retired('t6')
  reader.check('t5')
  await reader.select('t1')
  assert.ok(front.at(-1)===page)
  assert.deepEqual(requests,[])
  controller.abort()
  await reader.close()
  assert.throws(reader.check,{status:409})
  await assert.rejects(reader.select('t1'),{status:409})
  assert.ok(page.isClosed() && independent.isClosed() && fourth.isClosed())
  assert(!instance.isConnected())
}finally{await reader.close()}

// Opening a new window later in the same turn can start at a higher ID.
const later=await openReader(installedBrowser(),new AbortController().signal,launch,'t7')
try{
  later.check('t7')
  assert.throws(()=>later.check('t1'),{status:409})
  await later.render(url,'<title>Return</title><p>Last page</p>','t7')
  assert.equal(instance.contexts()[0].pages().length,1)
  await later.closeTab('t7')
  assert.throws(()=>later.check('t7'),{status:409})
}finally{await later.close()}
assert(!instance.isConnected())
console.log('PASS Reader · offline tabs, safe text and links, focus, reuse, close, user navigation, narrow layout and shutdown')
