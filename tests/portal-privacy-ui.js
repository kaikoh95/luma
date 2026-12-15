// Static portal pages only. Block all external requests and skip authentication scripts.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const site='https://portal.test'
const repo='https://github.com/kaikoh95/luma'
const coffee='https://buymeacoffee.com/kaikoh'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try {
  const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce',offline:true})
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  const unexpected=[]
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    if(origin===site && /^\/[\w.-]+$/.test(pathname)){
      if(pathname.endsWith('.js')) return route.fulfill({contentType:'text/javascript',body:''})
      for(const dir of ['site/public','web']){
        const path=fileURLToPath(new URL('../'+dir+pathname,import.meta.url))
        if(existsSync(path)) return route.fulfill({path})
      }
    }
    unexpected.push(pathname)
    return route.abort()
  })
  for(const file of ['index','privacy','workspace']){
    await page.goto(site+'/'+file+'.html')
    if(file==='index'){
      for(const id of ['privacy','self-hosting']) await page.locator('#'+id+'>summary').press('Enter')
    }else if(file==='workspace'){
      await page.evaluate(()=>{
        document.querySelector('#desk').hidden=false
        for(const el of document.querySelectorAll('[data-page]')) el.hidden=el.dataset.page!=='settings'
      })
    }
    const support=page.getByRole('link',{name:/buy me a coffee/i})
    assert.equal(await page.locator('a[href="'+coffee+'"]').count(),1)
    assert.equal(await support.getAttribute('href'),coffee)
    assert.equal(await support.getAttribute('target'),'_blank')
    assert.equal(await support.getAttribute('referrerpolicy'),'no-referrer')
    assert.ok(await support.evaluate(a=>a.relList.contains('noopener')&&a.relList.contains('noreferrer')))
    assert.ok(await page.locator('a[href="'+repo+'"]:visible').count())
    assert.ok(await page.locator('a[href="'+repo+'/blob/main/docs/self-hosting.md"]').isVisible())
    const body=await page.locator('body').innerText()
    assert.match(body,/coordinator stores new web chats and pool access details in encrypted form/i)
    assert.match(body,/older encrypted copies.*expires or is removed/i)
    assert.match(body,/can derive your (?:account )?key at sign-in/i)
    if(file==='privacy'){
      assert.match(body,/Supabase access controls use your account ID/)
      assert.match(body,/sends nothing to Buy Me a Coffee until/i)
      assert.doesNotMatch(body,/portal stores recent web conversations/i)
    }
    for(const [width,colorScheme] of [[320,'light'],[1160,'dark'],[320,'dark'],[1160,'light']]){
      await page.setViewportSize({width,height:800})
      if(file==='workspace') await page.evaluate(()=>document.querySelector('.workspace').classList.toggle('compact',innerWidth<=800))
      await page.emulateMedia({colorScheme})
      await page.evaluate(()=>document.fonts.ready)
      await support.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      assert.ok(await support.evaluate(a=>{
        const r=a.getBoundingClientRect()
        return a.matches(':focus-visible') && getComputedStyle(a).outlineStyle!=='none' &&
          a.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
      }))
      const rect=await support.boundingBox()
      assert.ok(rect.x>=0&&rect.x+rect.width<=width&&rect.height>=44&&rect.y>=0&&rect.y+rect.height<=801)
      assert.ok(await page.evaluate(()=>[document.documentElement,document.querySelector('.stage')].every(el=>!el||el.scrollWidth<=el.clientWidth)))
      const scope=file==='workspace'?'[data-page=settings]':file==='privacy'?'main,footer':'#privacy,#self-hosting,footer'
      const violations=await page.evaluate(async selector=>(await window.axe.run(document.querySelectorAll(selector),{
        runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
      })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),scope)
      assert.deepEqual(violations,[],file+' '+width+' '+colorScheme)
    }
  }
  assert.deepEqual(unexpected,[])
  console.log('PASS Offline home, privacy and workspace support links, storage and hosting guidance, keyboard, phone/desktop, light/dark and axe.')
}finally{await browser.close()}
