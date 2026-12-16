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
      if(pathname.endsWith('.js') && pathname!=='/theme.js') return route.fulfill({contentType:'text/javascript',body:''})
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
      for(const home of ['#public-home','#member-home']){
        const copy=await page.locator(home+' p').first().textContent()
        assert.match(copy,/paired machines/)
        assert.match(copy,/multi-step task.*schedule recurring work/)
      }
      await page.locator('#multiple-agents>summary').press('Enter')
      const agents=await page.locator('#multiple-agents').innerText()
      assert.match(agents,/delegate independent tasks.*paired machines.*separate chat.*The coordinator.*paired machine in Chat settings/)
      assert.match(agents,/Each sender.*up to six chats running or queued.*one model request at a time/)
      assert.match(await page.locator('#setup').innerText(),/awake with Luma running.*scheduled tasks/)
      assert.match(await page.locator('meta[name=description]').getAttribute('content'),/across paired machines.*schedule recurring work/)
      await page.locator('#recurring-work>summary').press('Enter')
      assert.match(await page.locator('#recurring-work').innerText(),/Keep the coordinator awake with Luma running/)
      const choices=page.getByRole('region',{name:'Who runs your web portal?'})
      assert.ok(await choices.isVisible())
      assert.equal(await page.locator('#setup a[href="#hosting"]').count(),1)
      assert.equal(await choices.getByRole('link',{name:'Open web workspace'}).getAttribute('href'),'/workspace')
      const setup=await choices.innerText()
      assert.match(setup,/Hosted portal.*Pair this workspace/s)
      assert.match(setup,/Self-managed portal.*Rebuild Luma/s)
      assert.match(setup,/portal keeps account, routing and permission records.*network addresses, timing and message sizes/)
      assert.match(setup,/Require a browser key.*on by default for new pairings.*encrypted key file/)
      assert.match(setup,/turn this off, every browser signed in to that account.*standard link.*Screen access requires separate permission/)
      assert.equal(await choices.getByRole('link',{name:'Self-hosting guide'}).getAttribute('href'),repo+'/blob/main/docs/self-hosting.md')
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
    const guides=page.locator('a[href="'+repo+'/blob/main/docs/self-hosting.md"]:visible')
    assert.ok(await guides.count())
    assert.ok(await guides.evaluateAll(links=>links.every(a=>a.target==='_blank'&&a.relList.contains('noopener')&&a.relList.contains('noreferrer'))))
    const body=await page.locator('body').innerText()
    assert.match(body,/coordinator stores new web chats and Constellation access details in encrypted form/i)
    assert.match(body,/older encrypted copies.*expires or is removed/i)
    assert.match(body,/Existing links keep their settings/)
    assert.match(body,/For standard links, the portal operator can decrypt access details and web chats/)
    if(file!=='workspace'){
      assert.match(body,/scripts\/configure-portal\.js/)
      assert.match(body,/Cloudflare Tunnel.*Unix socket.*Never expose.*9043/)
      assert.match(body,/portal sends no pairing data, work content or usage tracking to KaiKoh/)
      assert.match(body,/hosting, DNS/i)
      assert.equal(await page.locator('a[href*=":9043"]').count(),0)
    }
    if(file==='privacy'){
      assert.match(body,/Signing out keeps the encrypted key on that browser/)
      assert.match(body,/Supabase access controls use your account ID/)
      assert.match(body,/sends nothing to Buy Me a Coffee until/i)
      assert.doesNotMatch(body,/portal stores recent web conversations/i)
    }
    for(const [width,colorScheme] of [[320,'light'],[1160,'dark'],[320,'dark'],[1160,'light']]){
      await page.setViewportSize({width,height:800})
      if(file==='workspace') await page.evaluate(()=>document.querySelector('.workspace').classList.toggle('compact',innerWidth<=800))
      await page.emulateMedia({colorScheme})
      await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,colorScheme)
      await page.evaluate(()=>document.fonts.ready)
      if(file==='index'){
        const cards=await page.locator('.portal-options article').evaluateAll(els=>els.map(el=>{
          const r=el.getBoundingClientRect(),a=el.querySelector('.text-link').getBoundingClientRect()
          return {x:r.x,y:r.y,bottom:r.bottom,action:a.height}
        }))
        assert.equal(cards.length,2)
        assert(cards.every(c=>c.action>=44))
        if(width<720) assert(cards[1].y>=cards[0].bottom)
        else assert.equal(cards[1].y,cards[0].y)
      }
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
      const scope=file==='workspace'?'[data-page=settings]':file==='privacy'?'main,footer':'.hero,#setup,#hosting,#multiple-agents,#recurring-work,#privacy,#self-hosting,footer'
      const violations=await page.evaluate(async selector=>(await window.axe.run(document.querySelectorAll(selector),{
        runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
      })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),scope)
      assert.deepEqual(violations,[],file+' '+width+' '+colorScheme)
    }
  }
  assert.deepEqual(unexpected,[])
  console.log('PASS Offline home, privacy and workspace support links, storage and hosting guidance, keyboard, phone/desktop, light/dark and axe.')
}finally{await browser.close()}
