// Exercise both shells with an offline browser. Never navigate to a submitted address.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch(),origin='https://browser-library.invalid'
const machines=[{id:'studio',name:'Studio',online:true},{id:'desk',name:'Work <desk>',online:true}]
const rows=['manual','opening','review','working','complete','stopped'].map((stage,i)=>({
  chatId:'chat-'+i,turnId:'turn-'+i,stage,time:'2026-01-20T02:00:00.000Z',
  title:i?'Task '+i:'<b>example.org</b>',machine:machines[1].name
}))
try{
  for(const portal of [false,true]){
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:portal?320:1080,height:820},
      hasTouch:portal,isMobile:portal,colorScheme:portal?'dark':'light',reducedMotion:'reduce'})
    page.setDefaultTimeout(3000)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    const styles=portal?['workspace.css']:['app.css','panels.css','appearance.css']
    styles.push('theme.css','browser-review.css')
    const allowed=new Set([...styles,'theme.js','icons.js','sidebar.js','browser-review.js','browser-surface.js','browser-surface.css','inter.woff2'])
    await page.route('**/*',r=>{
      const {pathname,origin:source}=new URL(r.request().url())
      if(source===origin && pathname==='/') return r.fulfill({contentType:'text/html',body:`<!doctype html>
        <html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Browsers</title>
        ${styles.map(path=>'<link rel="stylesheet" href="/'+path+'">').join('')}
        <script src="/theme.js"></script>
        <main data-page="browsers"><div ${portal?'class="page" data-page="browsers"':'id="content"'}></div></main></html>`})
      if(source===origin && allowed.has(pathname.slice(1)))
        return r.fulfill({path:(pathname==='/workspace.css'?'site/public':'web')+pathname})
      errors.push('Unexpected request')
      return r.abort()
    })
    await page.goto(origin)
    await page.evaluate(async machines=>{
      const {browserLibrary}=await import('/browser-review.js')
      const {libraryHeader,libraryBlank}=await import('/sidebar.js')
      window.events=[]
      window.mount=rows=>{
        window.library=browserLibrary(document.querySelector('main>div'),{machines,rows,libraryHeader,libraryBlank,
          settings:()=>events.push('settings'),open:event=>events.push(event),
          start:event=>new Promise((resolve,reject)=>{
            events.push(event)
            window.respond=ok=>ok?resolve():reject(Error('The machine is asleep.'))
          })})
      }
      mount([])
    },machines)
    await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
    const url=page.getByRole('textbox',{name:'Website'}),picker=page.getByRole('combobox',{name:'Machine'})
    const add=page.getByRole('button',{name:'New browser'}),submit=page.locator('.bl-start [type=submit]')
    const alert=page.getByRole('alert'),root=page.locator('.browser-library')
    const check=async()=>{
      assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth))
      assert.deepEqual(await root.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
    }
    const update=data=>page.evaluate(data=>library.update(data),data)
    const actions=()=>page.evaluate(()=>events)
    assert.equal(await picker.inputValue(),'studio')
    await check()
    const launcher=page.locator('.bl-launcher')
    const card=await launcher.boundingBox(),bounds=await root.boundingBox()
    assert(Math.abs(card.x-bounds.x)<2 && Math.abs(card.width-bounds.width)<2)
    assert((await launcher.locator('h2').boundingBox()).y-card.y<28)
    if(process.env.LUMA_SHOTS) await root.screenshot({path:process.env.LUMA_SHOTS+'/browsers-'+(portal?'phone':'desktop')+'.png'})
    assert.equal(await add.count(),0)
    assert(await url.isVisible())
    for(const address of ['http://example.org','https://example.org?code=example','example.org#access_token=example','example.org?%74oken=test','https://user@example.org',
      'example.org:443','example.org/../info','localhost','127.0.0.1','example.org/%61ccount','example.org/%2f']){
      await url.fill(address)
      await url.press('Enter')
      assert.equal(await url.getAttribute('aria-invalid'),'true')
      assert(await alert.isVisible())
    }
    assert.deepEqual(await actions(),[])
    await url.fill('EXAMPLE.org')
    await picker.selectOption('desk')
    await submit.click()
    await page.evaluate(()=>document.querySelector('.bl-start').requestSubmit())
    await update({machines,rows})
    assert(await submit.isDisabled())
    assert.deepEqual(await actions(),[{target:'desk',url:'https://example.org/'}])
    await page.evaluate(()=>respond(false))
    await update({machines:[...machines].reverse(),rows})
    assert.equal(await alert.textContent(),'The machine is asleep.')
    assert.equal(await url.inputValue(),'EXAMPLE.org')
    assert.equal(await picker.inputValue(),'desk')
    const sessions=page.getByRole('list',{name:'Browser sessions'})
    assert.equal(await sessions.getByRole('button').count(),rows.length)
    assert.equal(await sessions.locator('bdi').first().textContent(),rows[0].title)
    assert.equal(await sessions.locator('b').count(),0)
    await check()
    await update({machines:machines.slice(0,1),rows})
    assert(await submit.isDisabled())
    await picker.selectOption('studio')
    await submit.click()
    await page.evaluate(()=>respond(true))
    assert.equal(await url.inputValue(),'')
    await sessions.getByRole('button',{name:/Your turn/}).click()
    assert.deepEqual((await actions()).at(-1),{chatId:'chat-0',turnId:'turn-0'})
    await page.evaluate(rows=>{library.dispose();mount(rows)},rows)
    assert(await url.isVisible())
    await url.fill('https://example.org/news')
    await update({machines:[],rows:[],disabledReason:'Reconnect to start a browser.'})
    assert(await submit.isHidden())
    assert.equal(await page.locator('.bl-status').textContent(),'Reconnect to start a browser.')
    await page.getByRole('button',{name:'Open Settings'}).click()
    assert.equal((await actions()).at(-1),'settings')
    await update({machines,rows})
    await submit.click()
    await page.evaluate(()=>{library.dispose();respond(false)})
    assert.equal(await root.count(),0)
    await page.evaluate(async machines=>{
      const {mountBrowsers}=await import('/browser-review.js')
      const {libraryHeader,libraryBlank}=await import('/sidebar.js')
      window.events=[]
      window.library=mountBrowsers(document.querySelector('main>div'),{machines,rows:[]},{
        libraryHeader,libraryBlank,settings(){},open(){events.push('opened')},
        discover:({target})=>new Promise(resolve=>{
          events.push(target)
          window.finishScan=patch=>resolve({host:target,browserStart:true,browserInline:true,revision:'rev',
            providers:[{id:'test'}],defaultProvider:'test',...patch})
        }),
        call:async()=>events.push('sent')
      })
    },machines)
    await url.fill('example.org')
    for(const [patch,text] of [[{browserStart:undefined},/Update Luma/],[{host:'other'},/AI sharing/],
                              [{defaultProvider:''},/default AI/]]){
      await submit.click()
      await page.evaluate(patch=>finishScan(patch),patch)
      await alert.filter({hasText:text}).waitFor()
    }
    await submit.click()
    await update({machines:[{...machines[0],online:false}],rows:[]})
    await page.evaluate(()=>finishScan({}))
    await alert.filter({hasText:/unavailable/}).waitFor()
    await update({machines,rows:[]})
    await submit.click()
    await page.evaluate(()=>{library.dispose();finishScan({})})
    assert.deepEqual(await actions(),Array(5).fill('studio'))
    // Discovery may check capabilities, but must neither send the address
    // nor start a job when the selected computer drops offline.
    await page.evaluate(async machines=>{
      const {mountBrowsers}=await import('/browser-review.js')
      const {libraryHeader,libraryBlank}=await import('/sidebar.js')
      window.events=[]
      window.scans=[]
      window.library=mountBrowsers(document.querySelector('main>div'),{machines,rows:[]},{
        libraryHeader,libraryBlank,settings(){},open(){events.push('opened')},
        discover:(request,signal)=>new Promise(resolve=>{
          scans.push({request,signal,finish:patch=>resolve({host:request.target,browserStart:true,browserInline:true,
            revision:'rev',providers:[{id:'test'}],defaultProvider:'test',...patch})})
        }),
        refresh(){},call:async(op,{target,browserStart,browserOnly,agentChoice})=>{
          if(op==='ask') events.push({target,browserStart,browserOnly,agentChoice})
          throw Error('offline')
        }
      })
    },machines)
    const suggestion=page.locator('.bl-suggest')
    const offline=[{...machines[0],online:false},machines[1]]
    const old={id:'old',name:'Laptop',online:true}
    let next=0
    const finish=async (target='desk',patch={})=>{
      const index=next++
      await page.waitForFunction(index=>!!scans[index],index)
      assert.deepEqual(await page.evaluate(index=>scans[index].request,index),{op:'chatProviders',target})
      await page.evaluate(({index,patch})=>scans[index].finish(patch),{index,patch})
    }
    await url.fill('example.org/guide?x=1#old')
    await update({machines:offline,rows:[]})
    await page.waitForFunction(()=>scans.length===1)
    await update({machines,rows:[]})
    assert(await page.evaluate(()=>scans[0].signal.aborted))
    await finish()
    assert(await suggestion.isHidden())
    assert.equal(await picker.inputValue(),'studio')
    await update({machines:offline,rows:[]})
    await finish('desk',{defaultProvider:''})
    assert(await suggestion.isHidden())
    assert(await submit.isDisabled())
    await update({machines:offline,rows:[]})
    assert.equal(await page.evaluate(()=>scans.length),next)
    await update({machines:[offline[0],old,offline[1]],rows:[]})
    await finish('old',{browserStart:false})
    await finish()
    await suggestion.waitFor()
    assert.equal(await suggestion.textContent(),'Use Work <desk>')
    assert(await submit.isDisabled())
    await check()
    await picker.selectOption('desk')
    assert(await suggestion.isHidden())
    await update({machines,rows:[]})
    await picker.selectOption('studio')
    await update({machines:machines.slice(1),rows:[]})
    await finish()
    await suggestion.click()
    assert(await suggestion.isHidden())
    assert.equal(await picker.inputValue(),'desk')
    assert.equal(await url.inputValue(),'example.org/guide?x=1#old')
    assert.deepEqual(await actions(),[])
    await submit.click()
    await finish()
    assert.deepEqual(await actions(),[{target:'desk',browserStart:'https://example.org/guide?x=1#old',
      browserOnly:true,agentChoice:{id:'test',revision:'rev'}}])
    await page.evaluate(()=>library.dispose())
    // A site may need approval before redirecting to its www host.
    // All requests here end at the fixture, including the new tab's first view.
    await page.evaluate(async machines=>{
      const {mountBrowsers}=await import('/browser-review.js')
      const {libraryHeader,libraryBlank}=await import('/sidebar.js')
      const canvas=document.createElement('canvas')
      const frame=canvas.toDataURL('image/jpeg').split(',')[1]
      const site='https://www.example.org'
      let session,approval
      window.events=[]
      Object.defineProperty(navigator,'clipboard',{value:{writeText:value=>{window.copied=value}}})
      window.library=mountBrowsers(document.querySelector('main>div'),{machines,rows:[]},{
        libraryHeader,libraryBlank,refresh(){},
        discover:async({target})=>({host:target,browserStart:true,browserInline:true,revision:'rev',
          providers:[{id:'test'}],defaultProvider:'test'}),
        async call(path,request){
          const {chatId,turnId,op}=request
          events.push(request)
          if(path==='ask'){
            approval={id:crypto.randomUUID(),kind:'approval',origin:site,action:'Open '+site,
              message:'The website redirects to '+site,browserMode:'background'}
            session={chatId,turnId,browserOnly:true,browserStart:true,browserOrigin:'https://example.org',
              state:'waiting',agent:{handoff:approval}}
          }else if(chatId!==session.chatId || turnId!==session.turnId) throw Error('Wrong tab')
          if(op==='respond'){
            if(request.handoffId!==approval.id || request.decision!=='approve') throw Error('Wrong decision')
            session.browserOrigin=window.changedOrigin||site
            if(window.refused){
              session.agent.handoff={id:crypto.randomUUID(),kind:'browser',origin:session.browserOrigin,
                website:site+'/never-display-this-path',browserMode:'background',browserStatus:window.refused}
            }else if(window.land){
              session.agent.handoff={id:crypto.randomUUID(),kind:'browser',origin:site,liveTab:'b2',
                browserMode:'background',canControl:true}
            }else{
              session.state='failed'
              session.detail='The page or control changed. Inspect the current tab again.'
            }
            return {ok:true}
          }
          if(op==='stop') return {ok:true}
          if(op==='browserSurface') return {handoffId:session.agent.handoff.id,liveTab:'b2',
            viewId:crypto.randomUUID(),view:window.blocked?{private:true,browserStatus:403,text:'',controls:[]}:
              {frame,text:'A new page',controls:[]}}
          return {session}
        }
      })
    },machines)
    const panel=root.locator('.bl-tab'),approve=panel.getByRole('button',{name:'Open https://www.example.org'})
    await picker.selectOption('desk')
    for(const draft of ['example.org','example.org/news','example.org?q=garden','example.org#section']){
      await url.fill(draft)
      await submit.click()
      await approve.click()
      await panel.getByText('Browser closed').waitFor()
      assert.doesNotMatch(await panel.innerText(),/Inspect the current tab/)
      assert(await panel.getByRole('button',{name:'Close tab'}).isHidden())
      const requests=await actions()
      assert.deepEqual(requests.slice(-4).map(r=>r.op||'ask'),['ask','status','respond','status'])
      await panel.getByRole('button',{name:'Edit address'}).press('Enter')
      assert(await url.evaluate(el=>el===document.activeElement))
      assert.equal(await url.inputValue(),draft==='example.org'?'https://example.org/':'')
      assert.equal(await picker.inputValue(),'desk')
      assert.deepEqual(await actions(),requests,'Editing cannot replay an approval or send the address')
    }
    await page.evaluate(()=>window.land=true)
    await url.fill('example.org')
    await submit.click()
    await approve.click()
    await panel.locator('.bs-photo img').evaluate(el=>el.decode())
    assert.equal(await panel.locator('.br-mode').innerText(),'https://www.example.org')
    assert.match(await panel.locator('.bs-status').innerText(),/No available controls/)
    assert.equal(await panel.locator('.bs-text').textContent(),'A new page')
    assert.deepEqual((await actions()).at(-1).input,{op:'inspect'})
    // A refusal can replace an already visible frame or arrive on the
    // initial handoff. Neither path may expose site content or start a chat.
    await page.evaluate(()=>window.blocked=true)
    await panel.getByRole('button',{name:'Refresh browser controls'}).click()
    const copy=panel.getByRole('button',{name:'Copy site address'})
    for(const [status,reason] of [[403,'refused access'],[429,'Site temporarily limited access'],[404,'Page not found'],[500,'having trouble']]){
      if(status!==403){
        await page.evaluate(status=>window.refused=status,status)
        await submit.click()
        await approve.click()
      }
      await panel.getByText('HTTP '+status).waitFor()
      assert((await panel.innerText()).includes(reason))
      assert.doesNotMatch(await panel.innerText(),/never-display|A new page/)
      assert.equal(await panel.locator('img').count(),0)
      assert(await panel.getByRole('button',{name:'Hand to Luma'}).isHidden())
      await check()
      const sent=(await actions()).length
      await copy.click()
      assert.equal(await page.evaluate(()=>window.copied),'https://www.example.org')
      await panel.getByRole('button',{name:'Edit address'}).click()
      await url.waitFor()
      assert.equal(await url.inputValue(),'https://example.org/')
      assert.deepEqual((await actions()).slice(sent).map(r=>r.op),['stop'])
    }
    await page.evaluate(()=>window.changedOrigin='https://www.example.org/never-display-this-path')
    await submit.click()
    await approve.click()
    await panel.getByText('HTTP 500').waitFor()
    assert.doesNotMatch(await panel.innerText(),/never-display/)
    assert(await copy.isHidden())
    await page.evaluate(()=>library.dispose())
    assert.deepEqual(errors,[])
    await page.close()
  }
  console.log('PASS Browser library · desktop, phone portal, public starts, handoff links, stale machines and draft recovery')
}finally{await browser.close()}
