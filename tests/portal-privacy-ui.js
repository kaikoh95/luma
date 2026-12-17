// Static portal pages only. Block all external requests and skip authentication scripts.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {assets} from '../site/server.js'

const site='https://portal.test'
const repo='https://github.com/kaikoh95/luma'
const coffee='https://buymeacoffee.com/kaikoh'
const {pages}=assets(false)
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try {
  const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce',offline:true})
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  const unexpected=[],homeLayout=new Map()
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    const asset=origin===site && pages.get(pathname)
    if(asset){
      const contentType={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',woff2:'font/woff2',webp:'image/webp',png:'image/png'}[asset.type]
      const body=asset.type==='js' && pathname!=='/theme.js'?'':asset.files.identity
      return route.fulfill({contentType,body})
    }
    unexpected.push(pathname)
    return route.abort()
  })
  for(const [file,path] of [['index','/'],['privacy','/privacy#history'],['workspace','/workspace']]){
    await page.goto(site+path)
    if(file!=='workspace') await page.locator('header #signin').evaluate(button=>button.hidden=false)
    if(file==='index'){
      const source=page.locator('#downloads a.mobile-source')
      assert.deepEqual(await source.locator('strong').allTextContents(),['iOS','Android'])
      assert.deepEqual(await source.locator('small').allTextContents(),['Sign with Xcode on a Mac','Build with Android Studio or Gradle'])
      const instructions=await page.locator('#installation .systems').textContent()
      assert.match(instructions,/iOS 17\+.*Xcode 26\.1\+.*Android 8\+.*Android Studio or Gradle/s)
      for(const key of ['ios','android']){
        const guide=page.locator('#install-'+key)
        assert.equal(await page.locator('#installation a[href="#install-'+key+'"]').count(),1)
        assert.equal(await guide.locator('a').getAttribute('href'),repo+'/tree/main/'+key)
        assert.match(await guide.locator('ol').textContent(),key==='ios'?/Personal Team.*7 days/:/Android Studio.*Gradle.*adb/s)
        assert.match(await guide.locator('pre').textContent(),/device trust.*pairing/)
      }
      const downloads=page.locator('#downloads')
      assert.deepEqual(await downloads.locator('a.build').evaluateAll(rows=>rows.map(a=>
        [a.querySelector('strong').textContent,a.getAttribute('href')])),[
        ['macOS','/install/macos'],['Windows','/install/windows'],
        ['Linux x64','/install/linux-x64'],['Linux Arm64','/install/linux-arm64'],
        ['iOS','/install/ios'],['Android','/install/android']
      ])
      assert.equal(await downloads.getByRole('link',{name:'Instructions',exact:true}).getAttribute('href'),'/install')
      assert.match(await page.locator('#public-home p').first().textContent(),
        /Use Luma to take notes, delegate multi-step tasks, schedule recurring work, and share your clipboard across paired machines\. No Luma subscription required\./)
      assert.match(await page.locator('#member-home p').first().textContent(),
        /multi-step tasks.*paired machines.*schedule recurring work.*your own AI.*No Luma subscription required/)
      const providers=page.getByRole('region',{name:'Bring your own AI'})
      assert.match(await providers.innerText(),/Web chats use the AI you choose on your computer.*Luma adds no AI fees.*Your provider’s rates and limits still apply/)
      assert.deepEqual(await providers.locator('li p').allTextContents(),[
        'Codex, Claude Code or Gemini CLI','Ollama, LM Studio or llama.cpp','OpenAI, Anthropic, Google or xAI'
      ])
      await page.locator('#pricing>summary').press('Enter')
      assert.match(await page.locator('#pricing').innerText(),/no subscription or AI fees.*your own AI account, API key or local model.*rates and limits still apply.*estimated costs/s)
      assert.match(await page.locator('#setup').innerText(),/Settings → Luma intelligence.*scan your computer/)
      const question=page.locator('#multiple-agents>summary')
      assert.equal(await question.evaluate(el=>getComputedStyle(el,'::after').content),'"+"')
      await question.press('Enter')
      assert.equal(await question.evaluate(el=>getComputedStyle(el,'::after').content),'"−"')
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
        // Static fixture omits the workspace JS. Expose its ready state.
        document.querySelector('.workspace').removeAttribute('data-luma-pending')
        document.querySelector('.workspace').inert=false
        document.querySelector('#portal-loading').remove()
        document.querySelector('#desk').hidden=false
        for(const el of document.querySelectorAll('[data-page]')) el.hidden=el.dataset.page!=='settings'
      })
    }
    const support=page.getByRole('link',{name:/buy me a coffee/i})
    assert.equal(await page.locator('a[href="'+coffee+'"]').count(),2)
    const guest=page.getByRole('link',{name:'Support Me',exact:true,includeHidden:true})
    assert.equal(await guest.getAttribute('href'),coffee)
    assert.equal(await guest.isVisible(),file!=='workspace')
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
      assert.equal(await page.locator('#auth-dialog').count(),0)
      assert(await page.locator('#history:target').isVisible())
      assert(await page.locator('footer a[href="/privacy"][aria-current=page]').isVisible())
      assert.deepEqual(await page.locator('header nav a').evaluateAll(links=>links.map(a=>a.getAttribute('href'))),
        ['/workspace','/#downloads','/#setup','/#faq'])
      assert.match(body,/Signing out keeps the encrypted key on that browser/)
      assert.match(body,/Supabase access controls use your account ID/)
      assert.match(body,/sends nothing to Buy Me a Coffee until/i)
      assert.doesNotMatch(body,/portal stores recent web conversations/i)
    }
    for(const [width,colorScheme] of [[320,'light'],[390,'dark'],[768,'light'],[831,'dark'],[1160,'dark'],[320,'dark'],[1160,'light']]){
      await page.setViewportSize({width,height:800})
      if(file==='workspace') await page.evaluate(()=>document.querySelector('.workspace').classList.toggle('compact',innerWidth<=800))
      await page.emulateMedia({colorScheme})
      await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,colorScheme)
      await page.evaluate(()=>document.fonts.ready)
      if(file!=='workspace'){
        const appearance=page.locator('header .header-appearance>summary')
        const [workspace,downloads]=await page.locator('header nav a').evaluateAll(links=>
          links.map(link=>({left:link.offsetLeft,top:link.offsetTop,height:link.offsetHeight,path:link.pathname})))
        assert.equal(workspace.path,'/workspace')
        assert.equal(workspace.top,downloads.top)
        assert.ok(workspace.left<downloads.left && workspace.height>=44)
        assert.equal(await page.locator('header .public-actions a[href="/workspace"]').count(),0)
        for(const open of [false,true]){
          if(open) await appearance.press('Enter')
          assert.ok(await appearance.evaluate(el=>{
            const box=el.getBoundingClientRect(),icon=el.querySelector('svg').getBoundingClientRect()
            return getComputedStyle(el,'::after').content==='none' &&
              Math.abs(icon.left+icon.right-box.left-box.right)<1 && Math.abs(icon.top+icon.bottom-box.top-box.bottom)<1
          }),'Centered appearance icon without FAQ markers')
        }
        const palette=await page.locator('header .luma-palette').boundingBox()
        assert.ok(palette && palette.x>=0 && palette.x+palette.width<=width)
        await page.keyboard.press('Escape')
        assert.ok(await appearance.evaluate(el=>el===document.activeElement && !el.parentElement.open))
        // The pages have different lengths. Measure each row relative to its own header or footer.
        const controls=page.locator('header .bar,header .brand,header .brand img,header nav a,#signin,footer,footer a,footer .appearance')
        const layout=await controls.evaluateAll(nodes=>nodes.map(el=>{
          const {x,y,width,height}=el.getBoundingClientRect(),style=getComputedStyle(el)
          const top=el.closest('header,footer').getBoundingClientRect().top
          return [el.innerText,el.href||el.src,x,y-top,width,height,style.font,style.color,style.backgroundColor]
        }))
        const key=width+' '+colorScheme
        if(file==='index') homeLayout.set(key,layout)
        else assert.deepEqual(layout,homeLayout.get(key),'Shared header and footer at '+key)
      }
      if(file==='index'){
        for(const id of ['signin','account-button']){
          const account=await page.evaluate(id=>{
            const button=document.getElementById(id)
            const login=document.getElementById('signin')
            const wasHidden=button.hidden
            login.hidden=id!=='signin'
            button.hidden=false
            const {left,right,top,height}=button.getBoundingClientRect()
            const support=document.querySelector('.header-support').getBoundingClientRect()
            button.hidden=wasHidden
            login.hidden=false
            return {left,right,top,height,supportTop:support.top,supportRight:support.right,supportHeight:support.height}
          },id)
          assert.ok(account.left>=account.supportRight && account.right<=width && account.height>=44)
          assert.equal(account.top,account.supportTop)
          assert.equal(account.height,account.supportHeight)
        }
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
      const scope=file==='workspace'?'[data-page=settings]':file==='privacy'?'header,main,footer':'header,.hero,.providers,#downloads,#setup,#hosting,#pricing,#multiple-agents,#recurring-work,#privacy,#self-hosting,footer'
      const violations=await page.evaluate(async selector=>(await window.axe.run(document.querySelectorAll(selector),{
        runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
      })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),scope)
      assert.deepEqual(violations,[],file+' '+width+' '+colorScheme)
    }
  }
  assert.deepEqual(unexpected,[])
  console.log('PASS Shared home and privacy navigation, workspace support links, storage and hosting guidance, keyboard, phone/desktop, light/dark and axe.')
}finally{await browser.close()}
