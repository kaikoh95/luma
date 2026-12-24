// Both clients, local fixtures and a fake clipboard only. A request for
// anything mentioned by a message would fail this test.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const origin='https://chat.test',errors=[]
const tick=String.fromCharCode(96),fence=tick.repeat(3)
const literal='<img src="https://external.invalid/pixel" onerror="window.injected=true"> <button data-do="pair">Pair</button>'
const code='const rows = [1, 2, 3]\r\n  // '+literal
const folder='/Users/example/Downloads',archive=folder+'/Archive.zip',wide='Quarterly'.repeat(22)+'.zip'
const paths='[Downloads]('+folder+') | [Archive.zip]('+archive+') | ['+wide+']('+folder+'/'+wide+')'
const sample=['# Design review','','Start with **the summary** and '+tick+'source.csv'+tick+'.',
  '- Keep the label','  * Nested **item**','- Check '+tick+'**literal**'+tick,'',
  '### Results','Label | Count | Score',':----|:---:|---:','A \\| B | 1 | **8**','🎨 | 2 | 13',paths,'',
  '3. Check the source','4. Compare the totals','',fence+'js',code,fence,'',
  literal,'[More](https://external.invalid) ![image](https://external.invalid/img)',
  '~~~text','Do not copy this one.','~~~'].join('\r\n')
const plain='  Ordinary reply\nwith a | character & <plain text>.'
const user='## **User message**'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
async function pathTable(page,host){
  const value='/Users/example/Documents/Archive/reports/2026/Archive.zip'
  const table=['Rank | Item | Type | Disk usage','--- | --- | --- | ---','1 | [Archive]('+value+') | Folder | 5.5 GB'].join('\n')
  await host.evaluate(async(el,table)=>(await import('/chat-rich.js')).renderRich(el,table),table)
  assert.deepEqual(await host.locator('th').allTextContents(),['Rank','Item','Type','Disk usage'])
  const summary=host.locator('.chat-path summary')
  for(const colorScheme of ['dark','light']){
    await page.emulateMedia({colorScheme})
    await page.waitForSelector('html[data-theme='+colorScheme+']')
    await summary.press('Enter')
    const path=host.locator('.chat-path code:visible')
    assert.equal(await path.innerText(),value)
    assert.equal(await path.evaluate(el=>el.lastChild.textContent),'Archive.zip')
    const state=await host.evaluate(el=>{
      const wrapper=el.querySelector('.chat-table'),path=el.querySelector('details'),summary=path.querySelector('summary')
      const code=path.querySelector('code'),heading=el.querySelector('th'),style=getComputedStyle(summary)
      const luminance=rgb=>{
        const [r,g,b]=rgb.match(/\d+/g).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
        return .2126*r+.7152*g+.0722*b
      }
      const ratio=(ink,surface)=>{
        const a=luminance(ink),b=luminance(getComputedStyle(surface).backgroundColor)
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
      }
      return {
        ratios:[ratio(getComputedStyle(heading).color,heading),ratio(getComputedStyle(summary.querySelector('bdi')).color,path),
          ratio(getComputedStyle(code).color,path),ratio(getComputedStyle(summary,'::after').borderRightColor,path)],
        focus:summary.matches(':focus-visible') && style.outlineStyle==='solid' && parseFloat(style.borderRadius)>0 &&
          style.borderRadius===getComputedStyle(path).borderRadius && ratio(style.outlineColor,path)>=3,
        width:code.clientWidth,lines:code.clientHeight/parseFloat(getComputedStyle(code).lineHeight),
        contained:wrapper.scrollWidth>wrapper.clientWidth && el.scrollWidth<=el.clientWidth+1 &&
          document.documentElement.scrollWidth<=innerWidth+1
      }
    })
    assert(state.ratios.every(value=>value>=4.5),JSON.stringify(state))
    assert(state.focus && state.contained && state.width>=150 && state.lines<=5,JSON.stringify(state))
    await summary.press('Space')
    assert(await summary.locator('bdi').evaluate(el=>el.clientHeight<=parseFloat(getComputedStyle(el).lineHeight)+1),
      'Archive stays on one line when collapsed')
  }
}
async function check(portal){
  const page=await browser.newPage({offline:true,hasTouch:portal,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:320,height:790}})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname.slice(1)||(portal?'workspace.html':'index.html')
    if(url.origin===origin && /^[a-z0-9.-]+\.(?:html|css|js|woff2|webp|png)$/.test(path)){
      if(portal && path==='workspace.js') return route.fulfill({contentType:'text/javascript',body:
        "import {view} from '/workspace-view.js'; import {wakeLuma} from '/conductor.js'; wakeLuma(); document.getElementById('desk').hidden=false; view.link(false); window.paint=()=>view.chat(window.messages); window.paint()"})
      const folder=portal && existsSync('site/public/'+path)?'site/public':'web'
      return route.fulfill({path:folder+'/'+path})
    }
    errors.push('Unexpected request')
    return route.abort()
  })
  await page.addInitScript(({portal,user,sample,plain})=>{
    window.writes=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
      if(window.fail) throw Error('Denied')
      window.writes.push(value)
    }}})
    if(portal){
      window.messages=[{role:'user',text:user},{role:'assistant',text:sample},{role:'assistant',text:plain},
        {role:'assistant',text:'## Receipt',jobId:'job'}]
      return
    }
    history.replaceState({chat:'test'},'',location.pathname)
    localStorage.chats=JSON.stringify([{id:'test',title:'Fixture',target:'mac',items:[
      {text:user,reply:sample,phase:'complete',received:true},
      {text:'Follow up',reply:plain},{reply:'## Receipt',phase:'stopped'}]}])
    window.fetch=async path=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'fixture'})
      if(path!=='/v1/state') throw Error('Unexpected request')
      return Response.json({self:'mac',account:{id:'owner',role:'owner'},profile:{},jobs:[],timers:[],goals:[],schedules:[],
        notes:[],clips:[],accounts:[],managedDevices:[],shares:[],addresses:[],chatSessions:[],pool:{machines:[],offers:[],reserve:{}},
        devices:[{id:'mac',name:'Studio',platform:'macos',accountId:'owner',online:true,capabilities:['note']}]})
    }
  },{portal,user,sample,plain})
  if(!portal) await withKey(page,'fixture')
  await page.goto(origin)
  const receipts=await page.evaluate(async()=>{
    const {chatResults}=await import('/chat-rich.js')
    const host=document.createElement('section')
    host.innerHTML='<div id="chat-remote-tools"><button data-chat-remote="desktops">Use desktops</button></div><form><textarea></textarea></form>'
    document.body.append(host)
    const results=chatResults(host.querySelector('textarea'),{open(){},navigate(){},issue(){}})
    const row={luma:true,state:'complete',chatId:'chat',turnId:'turn',lumaAction:{page:'desktops'}}
    results.sync(row)
    const duplicate=!!host.querySelector('.la-receipt')
    host.querySelector('[data-chat-remote]').disabled=true
    results.sync(row)
    const fallback=host.querySelector('.la-receipt')?.textContent
    results.sync({...row,lumaAction:{page:'organizer',noteId:'fixture'}})
    const detail=host.querySelector('.la-receipt')?.textContent
    host.remove()
    return {duplicate,fallback,detail}
  })
  assert.deepEqual(receipts,{duplicate:false,fallback:'Open Desktops ↗',detail:'Open note ↗'})
  const rich=page.locator('.chat-rich'),replies=page.locator(portal?'.assistant .body':'.answer .bubble')
  const copy=rich.locator('[data-copy-code]').first()
  await copy.waitFor()
  assert.equal(await rich.count(),1)
  assert.equal(await replies.nth(1).textContent(),plain)
  assert.equal(await replies.nth(2).textContent(),'## Receipt')
  assert.equal(await page.locator(portal?'.user .body':'.user.bubble').first().textContent(),user)
  assert.equal(await rich.locator('h2').innerText(),'Design review')
  assert.equal(await rich.locator('h3').innerText(),'Results')
  assert.equal(await rich.locator('li li strong').textContent(),'item')
  assert.equal(await rich.locator('li code').textContent(),'**literal**')
  assert.equal(await rich.locator('ol').getAttribute('start'),'3')
  assert.equal(await rich.locator('.chat-table th[scope=col]').count(),3)
  assert.deepEqual(await rich.locator('.chat-table tbody tr:first-child td').allTextContents(),['A | B','1','8'])
  assert.equal(await rich.locator('.chat-table tbody td').nth(2).evaluate(el=>getComputedStyle(el).textAlign),'right')
  assert.equal(await rich.locator('.chat-code-bar>span').first().textContent(),'js')
  assert.equal(await rich.locator('pre code').first().textContent(),code)
  assert.equal(await rich.locator('a,img,script,iframe,[data-do],button:not([data-copy-code])').count(),0)
  assert((await rich.innerText()).includes(literal))
  const local=rich.locator('td .chat-path')
  assert.deepEqual(await local.locator('summary').allTextContents(),['Downloads','Archive.zip',wide])
  assert.equal(await local.locator('code:visible').count(),0)
  const path=local.nth(1),toggle=path.locator('summary')
  await toggle.press('Enter')
  assert.equal(await path.locator('code:visible').innerText(),archive)
  await toggle.press('Space')
  assert(await path.locator('code').isHidden())
  await local.first().locator('summary').click()
  assert.equal(await local.first().locator('code:visible').innerText(),folder)
  await local.last().locator('summary').click()
  assert.equal(await local.last().locator('code:visible').innerText(),folder+'/'+wide)
  assert.equal(page.url(),origin+'/')
  assert(!await page.evaluate(()=>window.injected))
  await copy.evaluate(el=>el.click())
  assert.deepEqual(await page.evaluate(()=>window.writes),[])
  await copy.press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.writes),[code])
  assert.equal(await copy.innerText(),'Copied')
  if(portal){
    assert(await page.evaluate(()=>{
      const focus=document.activeElement
      window.paint()
      return focus===document.activeElement
    }))
    assert.equal(await page.evaluate(()=>window.messages[1].text),sample)
  }else{
    await page.getByRole('button',{name:'Copy answer',exact:true}).first().click()
    assert.equal(await page.evaluate(()=>window.writes.at(-1)),sample)
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.chats)[0].items[0].reply),sample)
  }
  await page.evaluate(()=>{window.fail=true})
  await rich.locator('[data-copy-code]').last().press('Space')
  await rich.getByText(/Copy unavailable/).waitFor()
  for(const size of [320,1040]){
    await page.setViewportSize({width:size,height:780})
    const fit=await rich.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1 &&
      el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1)
    assert.ok(fit,'Rich replies stay within '+size+' px')
  }
  assert.deepEqual(await rich.evaluate(async el=>(await axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  await page.evaluate(async({fence,literal})=>{
    const {renderRich}=await import('/chat-rich.js')
    const host=document.createElement('div')
    for(const text of ['a | b\n--- | not a delimiter\n1 | 2',fence+'html\n'+literal,
      '[Web](https://site.invalid)','[Network](//server/file)','[File](file:///tmp/x)','[Relative](../file)',
      '![Image](/tmp/image)','[path](/bad\nline)','[path](/'+'('.repeat(25000),'[missing](/x'.repeat(12000),
      'A_B__C_D','**a '.repeat(31000),'- many\n'.repeat(5100),'## '+('x'.repeat(160000))]){
      if(renderRich(host,text) || host.textContent!==text || host.childElementCount) throw Error('Unexpected Markdown '+text.slice(0,40))
    }
    if(!renderRich(host,'**bold** and __bold__') || host.querySelectorAll('strong').length!==2)
      throw Error('Missing strong text')
    const windows='C:\\Work\\First pass (1)\\Archive.zip'
    if(!renderRich(host,'[Archive.zip]('+windows+')') || host.querySelector('.chat-path code')?.textContent!==windows)
      throw Error('Missing drive path')
    renderRich(host,'**[Report](/tmp/__draft__/file)** and `[literal](/tmp/file)`')
    if(host.querySelector('strong .chat-path code')?.textContent!=='/tmp/__draft__/file' || host.querySelectorAll('.chat-path').length!==1)
      throw Error('Literal path formatting')
    renderRich(host,'[<img src="x">](/tmp/<script>test</script>)')
    if(host.querySelector('img,script,a,[href],[src]') || host.querySelector('.chat-path code')?.textContent!=='/tmp/<script>test</script>')
      throw Error('Expected literal path text')
    if(renderRich(host,'Plain again') || host.classList.contains('chat-rich')) throw Error('Stale content')
  },{fence,literal})
  await page.setViewportSize({width:320,height:780})
  await pathTable(page,rich)
  await page.evaluate(async()=>{
    if(!document.getElementById('la-panel')) (await import('/conductor.js')).mountConductor({})
    const panel=document.getElementById('la-panel')
    panel.hidden=false
    panel.classList.add('la-used','la-floating')
    const reply=document.createElement('div')
    reply.className='la-reply'
    panel.querySelector('.la-log').replaceChildren(reply)
  })
  await pathTable(page,page.locator('#la-panel .la-log .la-reply'))
  await page.close()
}
try{
  await check(false)
  await check(true)
  assert.deepEqual(errors,[])
  console.log('PASS Safe rich replies · desktop and portal, inert text, fenced code, copy, 320px floating and main tables, light/dark contrast and keyboard focus')
}finally{await browser.close()}
