// Local fake providers only. No tmux, shell, system clipboard, or user account.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='https://sessions.test',errors=[]
const ref='a'.repeat(32),other='b'.repeat(32)
async function exercise(portal){
  const page=await browser.newPage({offline:true,hasTouch:true,serviceWorkers:'block',reducedMotion:'reduce',
    locale:'en-US',timezoneId:'UTC',viewport:{width:1024,height:750}})
  page.setDefaultTimeout(3500)
  page.on('pageerror',e=>errors.push(e.message))
  const styles=portal?['workspace.css']:['app.css','panels.css','appearance.css']
  styles.push('theme.css','session-view.css')
  await page.route('**/*',r=>{
    const url=new URL(r.request().url()),path=url.pathname.slice(1)
    if(url.origin===origin && r.request().method()==='GET'){
      if(!path) return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><meta charset="utf-8">
        <title>Sessions</title>${styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')}
        <body><div id="shell" style="width:100%;padding:12px;overflow:auto;max-height:100dvh"></div></body></html>`})
      if([...styles,'session-view.js','inter.woff2'].includes(path)) return r.fulfill({
        path:fileURLToPath(new URL((path==='workspace.css'?'../site/public/':'../web/')+path,import.meta.url))})
    }
    errors.push('Unexpected network request')
    return r.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async({ref,other,remote})=>{
    Object.defineProperty(navigator,'platform',{value:remote?'Win32':'MacIntel'})
    const {sessionView}=await import('/session-view.js')
    const f=window.f={active:true,calls:[],count:0,closed:0,reads:0,frame:{pane:'%12',lines:['Sample <b> & plain','Ready'],
      cols:80,rows:24,x:4,y:1,clipped:false},rows:[
      {name:'Café notes',windows:1,attached:true,ref},
      {name:'<img src=x> & sample',windows:2,attached:false,ref:other},
      {name:'other '+('x'.repeat(86)),windows:2,attached:false},
      {name:'Review',windows:3,attached:false},
      {name:'Other',windows:2,attached:false}
    ]}
    Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async text=>{f.copied=text},
      readText:async()=>{
        f.reads++
        if(f.denied) throw new DOMException('Not allowed','NotAllowedError')
        return f.read?.promise??f.copied
      }
    }})
    const call=async(op,...args)=>{
      if(f.count++) throw Error('Overlapping operations')
      f.calls.push([op,...args])
      try{
        if(f.hold===op){
          f.hold=null
          f.pending=Promise.withResolvers()
          await f.pending.promise
        }
        if(f.fail===op){f.fail=null;throw Error('Private diagnostic')}
        if(op==='load') return {checkedAt:'2026-07-09T11:27:40Z',total:f.total??f.rows.length,
          attached:f.rows.filter(r=>r.attached).length,partial:f.partial,sessions:f.rows}
        if(op==='attach'){
          f.refs?.push(args[0])
          f.attached=args[0]
        }
        if(op==='detach'){
          f.refs=f.refs?.filter(id=>id!==args[0])
          f.attached=f.refs?.at(-1)
        }
        if(op==='frame') return f.frames?.[args[0]]||f.frame
      }finally{f.count--}
    }
    window.openView=mode=>{
      f.view?.dispose()
      f.view=sessionView({host:document.getElementById('shell'),machine:'Cinema <svg>',platform:remote?'linux':'macos',inline:true,active:()=>f.active,
        close:()=>{f.closed++;f.view.dispose()},load:data=>call('load',data),
        terminal:mode==='access'?{request:()=>call('request'),hint:'Ask for access.',requestLabel:'Request screen'}:
          {attached:()=>f.attached,refs:()=>f.refs,attach:id=>call('attach',id),detach:id=>call('detach',id),remote,
           frame:id=>call('frame',id),input:(id,data)=>call('input',id,data)}})
    }
    openView('access')
  },{ref,other,remote:portal})
  const root=page.locator('.session-view')
  const button=name=>root.getByRole('button',{name,exact:true})
  const list=root.getByRole('listitem'),search=root.getByRole('searchbox',{name:'Search sessions'})
  const pre=root.locator('.sv-terminal pre'),field=root.locator('.sv-type')
  const message=()=>root.locator('.sv-bottom [role=status]').innerText()
  const calls=op=>page.evaluate(op=>f.calls.filter(c=>!op || c[0]===op),op)
  const wait=async(op,n)=>page.waitForFunction(({op,n})=>f.calls.filter(c=>c[0]===op).length>=n,{op,n})
  async function check(width,theme){
    await page.setViewportSize({width,height:760})
    await page.evaluate(value=>document.documentElement.dataset.theme=value,theme)
    const issues=await root.evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
      .violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])]))
    assert.deepEqual(issues,[],(portal?'Portal':'Dashboard')+' · '+width+'px')
    const clipped=await root.evaluate(el=>[el,...el.querySelectorAll('*:not(pre,pre *)')].filter(n=>
      n.clientWidth && (n.getBoundingClientRect().right>innerWidth+1 || n.scrollWidth>n.clientWidth+1))
      .map(n=>n.className||n.tagName))
    assert.deepEqual(clipped,[])
    if(await root.locator('.sv-stack').isVisible()){
      assert(await root.evaluate(el=>{
        const rect=q=>el.querySelector(q).getBoundingClientRect()
        const inventory=rect('.sv-inventory'),stack=rect('.sv-stack'),parent=rect('.sv-panes')
        return stack.top>=inventory.bottom && Math.abs(inventory.width-parent.width)<1 &&
          Math.abs(stack.width-parent.width)<1 && (el.querySelector('.sv-find').hidden ||
            Math.abs(rect('.sv-find').width-parent.width)<1)
      }),'Search and attached terminals each use a full row')
    }
  }
  await list.first().waitFor()
  assert.equal(await page.locator('dialog').count(),0)
  assert.deepEqual(await calls(),[['load',{countOnly:false}]])
  assert.equal(await list.count(),5)
  assert.match(await list.first().innerText(),/Café notes.*1 window.*Attached/s)
  assert.equal(await root.locator('img,script').count(),0)
  assert.match(await list.nth(1).innerText(),/<img src=x> & sample.*2 windows.*Detached/s)
  assert.equal(await button('Attach').count(),0)
  await button('Request screen').press('Enter')
  assert.deepEqual(await calls('request'),[['request']])
  await search.fill('CAFE')
  await search.evaluate(el=>el.setSelectionRange(1,3))
  await page.evaluate(()=>{for(let i=0;i<5;i++) f.view.sync()})
  assert.deepEqual(await search.evaluate(el=>[document.activeElement===el,el.value,el.selectionStart,el.selectionEnd]),[true,'CAFE',1,3])
  assert.equal(await list.count(),1)
  await button('Detached').press('Space')
  assert.match(await message(),/No matching/)
  await search.press('Escape')
  assert.equal(await list.count(),4)
  assert.equal((await calls('load')).length,1)
  await button('All').click()
  await check(320,'dark')
  await page.evaluate(()=>{f.hold='load'})
  await button('Refresh').click()
  await button('Refresh').evaluate(el=>el.click())
  assert.equal((await calls('load')).length,2)
  const skeleton=page.locator('.sv-loading')
  assert(await skeleton.evaluate(el=>{
    const box=el.getBoundingClientRect(),list=el.previousElementSibling
    return box.width===list.getBoundingClientRect().width && box.right<=innerWidth &&
      el.parentElement.getAttribute('aria-busy')==='true' && list.inert
  }))
  await page.evaluate(()=>{
    f.original=f.rows
    f.total=55
    f.rows=Array.from({length:50},(_,i)=>({name:'Session '+i,windows:i+1,attached:false}))
    f.pending.resolve()
  })
  assert.equal(await list.count(),48)
  assert(await skeleton.isHidden())
  assert.match(await message(),/first 48/)
  await page.evaluate(()=>{f.rows=[];f.total=0})
  await button('Refresh').click()
  assert.match(await message(),/No sessions/)
  assert(await button('Request screen').isVisible())
  await page.evaluate(()=>{delete f.total;f.rows=f.original;f.fail='load'})
  await button('Refresh').click()
  assert.match(await message(),/Couldn’t verify/)
  assert.doesNotMatch(await root.innerText(),/Private diagnostic/)
  await page.evaluate(()=>openView())
  await button('Attach').first().waitFor()
  await check(1060,'light')
  await check(320,'dark')
  const lists=(await calls('load')).length
  await page.evaluate(()=>{const clock=Date.now;Date.now=()=>clock()+120000})
  await button('Attach').first().click()
  assert.match(await message(),/expired/)
  assert.equal((await calls('load')).length,lists+1)
  assert.equal((await calls('attach')).length,0)
  await page.evaluate(()=>{f.fail='attach'})
  await button('Attach').first().press('Enter')
  assert.match(await message(),/expired/)
  await page.evaluate(()=>f.view.sync())
  assert.equal((await calls('attach')).length,1)
  assert(await pre.isHidden())
  await button('Refresh').click()
  await page.evaluate(()=>{f.hold='attach'})
  await button('Attach').first().press('Enter')
  await page.evaluate(()=>{document.querySelector('.sv-attach').click();f.view.sync();f.pending.resolve()})
  await root.locator('pre:focus').waitFor()
  assert.equal((await calls('load')).length,lists+3)
  assert.deepEqual(await calls('attach'),[['attach',ref],['attach',ref]])
  assert.equal(await pre.textContent(),'Sample <b> & plain\nReady')
  assert.equal(await pre.locator('b,img,a,script').count(),0)
  assert.equal(await button('Detach').count(),1)
  assert.equal(await button('Attach').count(),0)
  await check(320,'light')
  await check(1100,'dark')
  await button('Collapse terminal Café notes').press('Enter')
  assert(await pre.isHidden())
  assert.equal(await button('Attach').count(),0,'A folded single-client attachment still occupies its slot')
  await button('Show terminal Café notes').press('Space')
  await root.locator('pre:focus').waitFor()
  assert.deepEqual(await calls('detach'),[])
  await page.evaluate(()=>{f.hold='frame'})
  await page.waitForFunction(()=>f.hold===null)
  const frames=(await calls('frame')).length
  await pre.focus()
  assert(await pre.evaluate((el,win)=>el.dispatchEvent(new KeyboardEvent('keydown',{
    key:'r',ctrlKey:win,metaKey:!win,bubbles:true,cancelable:true
  })),portal),'The viewer’s reload shortcut belongs to the browser')
  await page.keyboard.type('abc')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Control+l')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  assert.equal(await pre.evaluate(el=>document.activeElement===el),false)
  assert.deepEqual(await calls('input'),[])
  await page.evaluate(()=>f.pending.resolve())
  await wait('input',5)
  assert.deepEqual(await calls('input'),[{text:'abc'},{key:'Down'},{key:'C-l'},{key:'BSpace'},{key:'Escape'}]
    .map(packet=>['input',ref,{pane:'%12',...packet}]))
  await wait('frame',frames+1)
  await button('Tab').click()
  assert.deepEqual((await calls('input')).at(-1),['input',ref,{pane:'%12',key:'Tab'}])
  assert.equal(await root.locator('.sv-input,.sv-send,.sv-compose').count(),0)
  const toggle=root.locator('.sv-keyboard-toggle'),deck=root.locator('.sv-keyboard')
  const char=value=>deck.locator('[data-char="'+value+'"]')
  const press=async (control)=>control.tap()
  const paste=(text,target=pre)=>target.evaluate((el,text)=>{
    const data=new DataTransfer()
    data.setData('text/plain',text)
    return el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))
  },text)
  assert.equal(await paste('café'),false)
  assert.deepEqual((await calls('input')).at(-1),['input',ref,{pane:'%12',text:'café'}])
  const typed=(await calls('input')).length
  await page.setViewportSize({width:320,height:740})
  await press(button('Show keyboard'))
  assert.equal(await toggle.getAttribute('aria-expanded'),'true')
  const layout=deck.getByLabel('Keyboard layout')
  assert.equal(await layout.locator('option:checked').textContent(),portal?'Linux · Auto':'Mac · Auto')
  const alt=button(portal?'Alt':'Option')
  await check(320,'dark')
  await press(button('Ctrl'))
  assert.equal(await button('Ctrl').getAttribute('aria-pressed'),'true')
  await press(char('a'))
  await press(button('Ctrl'))
  await press(char('r'))
  assert.equal(await button('Ctrl').getAttribute('aria-pressed'),'false')
  await press(alt)
  await press(char('b'))
  await press(button('Shift'))
  assert.equal(await char('z').innerText(),'Z')
  await press(char('z'))
  await press(button('Space'))
  await press(button('123 / #'))
  await press(char('/'))
  await check(320,'light')
  await press(button('Fn'))
  await press(button('F10'))
  await press(button('Shift+Tab'))
  await layout.selectOption('windows')
  assert(await button('Alt').isVisible())
  await press(button('Ctrl'))
  await press(button('ArrowLeft'))
  await press(button('Enter'))
  await check(390,'light')
  await check(1100,'dark')
  await press(button('Hide keyboard'))
  assert.equal(await toggle.getAttribute('aria-expanded'),'false')
  await press(button('Device keyboard'))
  await field.press('Backspace')
  await page.keyboard.insertText('猫')
  await field.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart'))
    el.dispatchEvent(new InputEvent('input',{isComposing:true,data:'n'}))
    el.dispatchEvent(new CompositionEvent('compositionend',{data:'你'}))
  })
  await field.press('Enter')
  await pre.focus()
  assert.equal(await field.inputValue(),'')
  assert.deepEqual((await calls('input')).slice(typed),[
    {key:'C-a'},{key:'C-r'},{key:'M-b'},{text:'Z'},{text:' '},{text:'/'},{key:'F10'},{key:'BTab'},{key:'C-Left'},{key:'Enter'},
    {key:'BSpace'},{text:'猫'},{text:'你'},{key:'Enter'}
  ].map(packet=>['input',ref,{pane:'%12',...packet}]))
  // Neither the viewer OS nor the active chat chooses terminal key behaviour.
  const first=(await calls('input')).length
  await pre.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  assert(await pre.evaluate(el=>document.activeElement===el))
  await page.keyboard.press('Control+Space')
  await page.keyboard.press('Control+BracketRight')
  await page.keyboard.press('Control+Alt+F5')
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('Shift+PageDown')
  await page.keyboard.press('Control+Backspace')
  const expected=[{key:'Tab'},{key:'BTab'},{key:'C-Space'},{key:'C-]'},{key:'C-M-F5'},{key:'C-Home'},{key:'S-PageDown'},{key:'C-BSpace'}]
  await press(button('Show keyboard'))
  assert.equal(await button('Command').count(),0)
  await layout.selectOption('macos')
  const cmd=button('Command')
  assert.equal(await cmd.getAttribute('data-symbol'),'⌘')
  await press(button('ABC'))
  await check(320,'dark')
  await press(cmd)
  await press(button('ArrowLeft'))
  await press(button('Option'))
  await press(button('ArrowRight'))
  await press(cmd)
  await press(button('Backspace'))
  await press(button('Caps'))
  await press(char('b'))
  await press(button('Caps'))
  await press(button('123 / #'))
  await press(button('Shift'))
  await press(char('1'))
  await press(button('Option'))
  await press(char(';'))
  expected.push({key:'C-a'},{key:'M-f'},{key:'C-u'},{text:'B'},{text:'!'},{key:'M-;'})
  for(const [key,packet] of [['Meta+ArrowLeft','C-a'],['Meta+ArrowRight','C-e'],['Meta+ArrowUp','PageUp'],
    ['Meta+ArrowDown','PageDown'],['Meta+Backspace','C-u'],['Meta+Delete','C-k'],['Meta+z','C-_'],
    ['Alt+ArrowLeft','M-b'],['Alt+ArrowRight','M-f'],['Alt+Backspace','M-BSpace'],['Alt+Delete','M-d']]){
    await pre.press(key)
    expected.push({key:packet})
  }
  await wait('input',first+expected.length)
  assert.deepEqual((await calls('input')).slice(first),expected.map(p=>['input',ref,{pane:'%12',...p}]))
  await press(button('ABC'))
  await pre.focus()
  assert.equal(await page.evaluate(()=>f.reads),0,'Attaching and typing must not inspect the device clipboard')
  await press(cmd)
  await press(char('a'))
  await press(cmd)
  await press(char('c'))
  assert.equal(await page.evaluate(()=>f.copied),await pre.textContent())
  await page.evaluate(()=>{f.copied='example';window.getSelection().removeAllRanges()})
  await press(cmd)
  await press(char('v'))
  await wait('input',first+expected.length+1)
  assert.deepEqual((await calls('input')).at(-1),['input',ref,{pane:'%12',text:'example'}])
  await layout.selectOption('')
  await press(button('Hide keyboard'))
  await press(button('Device keyboard'))
  await press(button('Ctrl'))
  assert(await field.evaluate(el=>el===document.activeElement))
  await page.keyboard.insertText('b')
  await wait('input',first+expected.length+2)
  assert.deepEqual((await calls('input')).at(-1),['input',ref,{pane:'%12',key:'C-b'}])
  // Native paste on the device keyboard and the dedicated Paste button both
  // insert on the current pane. Neither should send Enter or need a Mac layout.
  const pasteButton=root.locator('.sv-paste'),review=root.locator('.sv-paste-review')
  const draft=review.locator('.sv-paste-text'),insert=review.locator('.sv-paste-send'),cancel=review.locator('.sv-paste-cancel')
  const start=(await calls('input')).length
  await pasteButton.evaluate(el=>el.click())
  assert.equal(await page.evaluate(()=>f.reads),1,'Synthetic clicks must not read the clipboard')
  assert(await field.evaluate((el,win)=>el.dispatchEvent(new KeyboardEvent('keydown',{
    key:'v',ctrlKey:win,metaKey:!win,bubbles:true,cancelable:true
  })),portal),'Leave the device paste shortcut to the browser')
  assert.equal(await paste('native 🍊',field),false)
  await page.evaluate(()=>{f.copied='controller 猫'})
  await press(pasteButton)
  await wait('input',start+2)
  assert.deepEqual((await calls('input')).slice(start),['native 🍊','controller 猫'].map(text=>['input',ref,{pane:'%12',text}]))
  assert.equal(await page.evaluate(()=>f.reads),2)
  assert(await review.isHidden())
  await page.evaluate(()=>{f.copied='first\r\nsecond\tthird'})
  await press(pasteButton)
  await draft.waitFor()
  assert.equal(await draft.inputValue(),'first second third')
  assert.equal((await calls('input')).length,start+2)
  await draft.fill('edited text')
  await press(insert)
  await wait('input',start+3)
  assert.deepEqual((await calls('input')).slice(start+2),[['input',ref,{pane:'%12',text:'edited text'}]])
  assert(await review.isHidden())
  assert.equal(await draft.inputValue(),'')
  await page.evaluate(()=>{f.denied=true})
  await press(pasteButton)
  await draft.waitFor()
  await check(320,'light')
  assert.equal(await paste('manual paste',draft),true,'Paste into the fallback editor stays local')
  await draft.fill('manual paste')
  assert.equal((await calls('input')).length,start+3)
  await press(insert)
  await wait('input',start+4)
  assert.deepEqual((await calls('input')).slice(start+3),[['input',ref,{pane:'%12',text:'manual paste'}]])
  await page.evaluate(()=>{f.denied=false})
  await press(button('Show keyboard'))
  await toggle.focus()
  assert.equal(await paste('one\ntwo',toggle),false)
  await draft.waitFor()
  assert.equal(await draft.inputValue(),'one two')
  await press(cancel)
  assert(await review.isHidden())
  assert.equal(await draft.inputValue(),'')
  assert.equal((await calls('input')).length,start+4)
  await press(button('Hide keyboard'))
  await pre.focus()
  // Preserve Unicode boundaries and the terminal protocol's per-packet limit.
  const long='é'.repeat(255)+'🎵'.repeat(3872)+'ok'
  assert.equal(Buffer.byteLength(long),16000)
  assert.equal(await paste(long),false)
  await wait('input',start+4+32)
  const packets=(await calls('input')).slice(start+4)
  assert.equal(packets.map(([,id,{pane,text}])=>{
    assert.equal(id,ref)
    assert.equal(pane,'%12')
    assert(text.isWellFormed() && Buffer.byteLength(text)<=512)
    return text
  }).join(''),long)
  const before=(await calls('input')).length
  assert.equal(await paste('x'.repeat(512)+'\u0003'),false)
  assert.match(await root.locator('.sv-feedback').innerText(),/control characters/)
  assert.equal((await calls('input')).length,before,'Reject the complete paste before sending any packet')
  assert.equal(await paste('é'.repeat(8001)),false)
  assert.match(await root.locator('.sv-feedback').innerText(),/16,?000|16\s*k/i)
  assert.equal(await paste('one\ntwo'),false)
  await press(cancel)
  assert.equal((await calls('input')).length,before)
  await press(button('Show keyboard'))
  await press(button('Ctrl'))
  await page.evaluate(()=>{f.hold='frame'})
  await page.waitForFunction(()=>f.hold===null)
  await pre.press('x')
  await page.evaluate(()=>{f.frame.pane='%18';f.pending.resolve()})
  assert.equal((await calls('input')).length,before)
  assert.equal(await field.inputValue(),'')
  assert.match(await root.locator('.sv-feedback').innerText(),/pane changed/)
  await page.evaluate(()=>{f.fail='input'})
  assert(await deck.isHidden())
  assert.equal(await layout.inputValue(),'')
  await pre.evaluate(el=>{
    for(const key of ['x','Enter']) el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
  })
  assert.match(await root.locator('.sv-feedback').innerText(),/interrupted/)
  assert.equal(await pre.textContent(),'')
  assert.equal((await calls('input')).length,before+1,'A failure must discard the queued Enter')
  await page.evaluate(()=>{f.view.sync();f.rows=[]})
  await button('Refresh').click()
  await toggle.waitFor()
  assert.equal(await pre.textContent(),'Sample <b> & plain\nReady')
  assert.equal((await calls('input')).length,before+1)
  await page.evaluate(()=>{f.hold='frame'})
  await page.waitForFunction(()=>f.hold===null)
  const priorDetach=(await calls('load')).length
  // An outstanding permission prompt can resolve long after this session ends.
  await page.evaluate(()=>{f.read=Promise.withResolvers()})
  await press(pasteButton)
  assert.equal(await page.evaluate(()=>f.reads),5)
  await button('Detach Terminal 1').click()
  assert.deepEqual(await calls('detach'),[])
  await page.evaluate(()=>f.pending.resolve())
  await pre.waitFor({state:'hidden'})
  assert.deepEqual(await calls('detach'),[['detach',ref]])
  assert.equal((await calls('load')).length,priorDetach+1)
  assert(await button('Refresh').evaluate(el=>el===document.activeElement))
  await page.evaluate(ref=>{f.attached=ref;f.frame.pane='unsafe';f.view.sync()},other)
  assert.equal(await pre.textContent(),'')
  assert(await field.isDisabled())
  await page.evaluate(()=>{f.frame.pane='%22';f.frame.lines=['\u001b[31m'];f.view.sync()})
  await button('Refresh').click()
  assert.equal(await pre.textContent(),'')
  await page.evaluate(()=>{f.frame.lines=['a'.repeat(320)];f.frame.clipped=true;f.frame.x=f.frame.y=-1})
  await button('Refresh').click()
  assert.match(await root.locator('.sv-grid').innerText(),/Clipped/)
  await page.evaluate(()=>f.read.resolve('stale clipboard'))
  assert.equal((await calls('input')).length,before+1)
  assert(await review.isHidden())
  await check(320,'dark')
  await page.evaluate(()=>{f.hold='frame'})
  await page.waitForFunction(()=>f.hold===null)
  await pre.press('a')
  await page.evaluate(ref=>{f.attached=ref;f.view.sync()},ref)
  assert.equal(await pre.textContent(),'')
  await page.evaluate(()=>{f.frame.lines=['New client'];f.pending.resolve()})
  await page.waitForFunction(()=>document.querySelector('.sv-terminal pre').textContent==='New client')
  assert.equal((await calls('input')).length,before+1)
  await page.evaluate(()=>{f.hold='frame'})
  await page.waitForFunction(()=>f.hold===null)
  await pre.press('a')
  await page.evaluate(()=>{
    f.previous=document.querySelector('.session-view')
    Object.defineProperty(document,'hidden',{configurable:true,value:true})
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
    f.pending.resolve()
  })
  assert.equal(await root.count(),0)
  assert.equal(await page.evaluate(()=>f.previous.textContent),'')
  assert.equal((await calls('input')).length,before+1)
  assert.equal(await page.evaluate(()=>f.closed),1)
  await page.evaluate(()=>{f.attached=undefined;f.hold='load';openView()})
  await page.evaluate(()=>{f.view.dispose();f.view.dispose();f.pending.resolve()})
  assert.equal(await root.count(),0)
  assert.equal(await page.evaluate(()=>f.closed),1)
  await page.evaluate(()=>{f.hold='load';openView()})
  await page.evaluate(()=>{f.active=false;f.pending.resolve()})
  assert.equal(await root.count(),0)
  assert.equal(await page.evaluate(()=>f.closed),2)
  const previous=await calls('load')
  await page.evaluate(()=>openView())
  assert.deepEqual(await calls('load'),previous)
  assert.equal(await page.evaluate(()=>f.closed),3)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,f.count]),[0,0,0])
  assert.equal((await calls('load')).every(c=>JSON.stringify(c[1])==='{"countOnly":false}'),true)
  // One set of controls drives the expanded terminal. Both clients stay
  // attached, even when the inventory is filtered or an old frame is late.
  await page.evaluate(({ref,other})=>{
    Object.assign(f,{calls:[],active:true,attached:undefined,refs:[],frames:{
      [ref]:{...f.frame,pane:'%31',rows:60,lines:Array.from({length:60},(_,i)=>'First session '+i)},
      [other]:{...f.frame,pane:'%51',lines:['Second session']}
    },rows:[
      {ref,name:'First',windows:2,attached:true},
      {ref:other,name:'Second',windows:1,attached:false},...f.original.slice(2)
    ]})
    openView()
  },{ref,other})
  const show=name=>button('Show terminal '+name)
  const collapse=name=>button('Collapse terminal '+name)
  const expanded=root.locator('.sv-expand[aria-expanded=true]')
  const firstRow=list.first(),secondRow=list.nth(1)
  await firstRow.locator('.sv-attach').click()
  await pre.filter({hasText:'First session 59'}).waitFor()
  await pre.evaluate(el=>{el.scrollTop=13})
  await collapse('First').tap()
  assert.equal(await expanded.count(),0)
  assert(await pre.isHidden() && await field.isDisabled())
  assert.equal(await pre.textContent(),'')
  const reads=(await calls('frame')).length
  await page.evaluate(()=>{for(let i=0;i<5;i++) f.view.sync()})
  await button('Refresh').click()
  assert.equal((await calls('frame')).length,reads,'A folded session must stay folded across snapshots')
  assert(await show('First').isVisible())
  await secondRow.locator('.sv-attach').click()
  await pre.filter({hasText:'Second session'}).waitFor()
  assert.equal(await pre.count(),1)
  assert.equal(await pre.textContent(),'Second session')
  assert.deepEqual(await calls('detach'),[])
  assert.deepEqual(await calls('attach'),[['attach',ref],['attach',other]])
  assert(await show('First').isVisible())
  assert.equal(await expanded.count(),1)
  assert.equal(await expanded.getAttribute('aria-label'),'Collapse terminal Second')
  assert.deepEqual(await root.locator('.sv-expand bdi').allTextContents(),['First','Second'])
  await pre.press('x')
  await wait('input',1)
  await check(320,'dark')
  await check(1024,'light')
  await page.evaluate(()=>{f.hold='frame'})
  await page.waitForFunction(()=>f.hold===null)
  await pre.press('y')
  await show('First').click()
  assert.equal(await pre.textContent(),'')
  assert(await field.isDisabled())
  await page.evaluate(()=>f.pending.resolve())
  await pre.filter({hasText:'First session 59'}).waitFor()
  assert.equal(await pre.evaluate(el=>el.scrollTop),13)
  assert(await show('Second').isVisible())
  assert.deepEqual(await root.locator('.sv-expand bdi').allTextContents(),['First','Second'])
  assert.equal(await expanded.count(),1)
  assert.equal(await expanded.getAttribute('aria-label'),'Collapse terminal First')
  await search.fill('No such session')
  assert.equal(await list.count(),0)
  await collapse('First').press('Space')
  assert(await show('First').evaluate(el=>el===document.activeElement))
  assert.equal(await expanded.count(),0)
  await show('First').press('Enter')
  await pre.filter({hasText:'First session 59'}).waitFor()
  assert.equal(await pre.evaluate(el=>el.scrollTop),13)
  assert.deepEqual(await calls('detach'),[])
  await search.fill('')
  await pre.press('z')
  await wait('input',2)
  assert.deepEqual(await calls('input'),[
    ['input',other,{pane:'%51',text:'x'}],['input',ref,{pane:'%31',text:'z'}]
  ])
  await firstRow.locator('.sv-detach').click()
  await pre.filter({hasText:'Second session'}).waitFor()
  assert.deepEqual(await calls('detach'),[['detach',ref]])
  await firstRow.locator('.sv-attach').click()
  await pre.filter({hasText:'First session 59'}).waitFor()
  await secondRow.locator('.sv-detach').click()
  await secondRow.locator('.sv-attach').waitFor()
  assert.deepEqual(await calls('detach'),[['detach',ref],['detach',other]])
  assert.match(await pre.textContent(),/First session/)
  await page.evaluate(()=>{f.refs=[];f.attached=undefined;f.view.sync()})
  await pre.waitFor({state:'hidden'})
  assert.equal(await pre.textContent(),'')
  assert.equal(await root.locator('.sv-expand').count(),0)
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('PASS inline tmux sessions + terminal · access, attach, typing, device paste, stale panes, serialized requests, focus, mobile, accessibility and revocation')
}finally{await browser.close()}
