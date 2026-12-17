import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {after,before,test} from 'node:test'
import {chromium} from 'playwright-core'
import {BrowserControls} from '../hub/browser-controls.js'
import {validFrame} from '../hub/browser-frame.js'

// All origins and interaction targets are in-memory fixtures. No profile,
// external resources, downloads, or requests passed through to a server.
const origin='https://task.example'
let browser
before(async()=>{
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
})
after(async()=>browser?.close())
async function fixture(t,markup){
  const context=await browser.newContext({serviceWorkers:'block',offline:true,acceptDownloads:false})
  t.after(()=>context.close())
  await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:markup}))
  const page=await context.newPage()
  await page.goto(origin+'/home')
  const controls=new BrowserControls(page,origin)
  const action=async(label,op='click',value)=>{
    const entry=(await controls.inspect()).controls.find(c=>c.label===label)
    assert.ok(entry,'Missing fixture control '+label)
    return {op,ref:entry.ref,...(value===undefined?{}:{value})}
  }
  return {page,controls,action}
}
const stale={status:409}
const privatePage={private:true,text:'',controls:[]}

test('only a paused owner can request a bounded viewport image, with fields and subframes masked',async t=>{
  const {page,controls}=await fixture(t,'<h1>Garden</h1><label>Flower <input value="A long field value"></label>'+
    '<textarea>Editable</textarea><select aria-label="Size"><option>Small</option><option>Large</option></select>'+
    '<iframe srcdoc="<p>Unrelated frame</p>"></iframe><button>Browse</button>')
  assert.equal((await controls.inspect({frame:true})).frame,undefined)
  assert.equal((await controls.inspect({surface:true})).frame,undefined)
  const inspect=()=>controls.inspect({surface:true,frame:true})
  const first=await inspect()
  assert.ok(validFrame(first.frame))
  await page.locator('input').fill('New contents')
  await page.locator('textarea').fill('Other')
  await page.locator('select').selectOption('Large')
  await page.frameLocator('iframe').locator('p').evaluate(el=>el.textContent='New frame contents')
  await page.locator('select').blur()
  assert.ok((await inspect()).frame===first.frame,'changing masked values must leave the image identical')
  await page.setContent('<h1>Garden</h1><p>user@example.com</p>')
  assert.equal((await inspect()).frame,undefined)
  await page.setContent('<h1>Garden</h1><input type="password">')
  assert.deepEqual(await inspect(),privatePage)
  await page.setContent('<h1>Garden</h1><button>Continue</button>')
  const capture=page.screenshot.bind(page)
  page.screenshot=async options=>{
    const frame=await capture(options)
    await page.setContent('<h1>Sign in</h1>')
    return frame
  }
  assert.deepEqual(await inspect(),privatePage)
})

test('a moving page gets one fresh capture and an oversized frame gets one smaller encode',async t=>{
  const {controls,page}=await fixture(t,'<h1>Garden</h1><button>Choose rose</button>')
  const capture=page.screenshot.bind(page),qualities=[]
  page.screenshot=async options=>{
    qualities.push(options.quality)
    if(qualities.length===2) return Buffer.alloc(110000)
    const image=await capture(options)
    if(qualities.length===1) await page.locator('button').evaluate(b=>b.textContent='Choose lily')
    return image
  }
  const result=await controls.inspect({surface:true,frame:true})
  assert.deepEqual(qualities,[62,62,32])
  assert.ok(validFrame(result.frame))
  assert.deepEqual(result.controls.map(c=>c.label),['Choose lily'])
})

test('visible text, named controls and selection labels never expose field values, destinations or hidden content',async t=>{
  const {controls}=await fixture(t,[
    '<h1>Flowers</h1><p>Choose a colour</p><p>Contact https://fixture.example</p>',
    '<a href="/some-address">Browse</a><a href="https://other.example">Other site</a>',
    '<div><label for=q>Find plants</label><input type="search" id=q value="FIELD"></div>',
    '<div><label>Memo<textarea>RAW</textarea></label></div>',
    '<select aria-label="Colour"><option value="S1">Red</option><option value="S2">Blue</option><option disabled>Gray</option></select>',
    '<input type="checkbox" checked aria-label="In stock"><label><input type="radio">Potted</label>',
    '<button><span>Apply</span></button><input type="submit" value="SUBMIT" aria-label="Search">',
    '<input type="hidden" value="HIDDEN"><output>EDITED</output><div contenteditable>VALUE</div>',
    '<div hidden>HIDDEN</div><div style="opacity:0"><button>INVISIBLE</button></div>',
    '<button aria-hidden="true">HIDDEN</button><button disabled>Unavailable</button>',
    '<div style="position:absolute;top:1800px"><button>OFFSCREEN</button></div>'
  ].join(''))
  const result=await controls.inspect()
  assert.equal(result.private,false)
  assert.match(result.text,/Flowers\nChoose a colour/)
  assert.doesNotMatch(JSON.stringify(result,(key,value)=>key==='ref'?undefined:value),/FIELD|RAW|S1|S2|Gray|HIDDEN|INVISIBLE|OFFSCREEN|EDITED|VALUE|SUBMIT|https:|\.example|some-address/)
  assert.deepEqual(result.controls.map(({ref,...control})=>control),[
    {role:'link',label:'Browse'},{role:'searchbox',label:'Find plants'},{role:'textbox',label:'Memo'},
    {role:'combobox',label:'Colour',options:['Red','Blue']},{role:'checkbox',label:'In stock',checked:true},
    {role:'radio',label:'Potted',checked:false},{role:'button',label:'Apply'},{role:'button',label:'Search'}
  ])
  assert.ok(result.controls.every(item=>item.ref.length<25))
})

test('background layout exposes a manual alternative only for a unique ordinary non-submitting button',async t=>{
  const {controls,action}=await fixture(t,[
    '<button>Original</button><button type=button>Gallery</button><button>Settings</button>',
    '<a href="/test">Explore</a><form><button type=button>Inline</button><button>Proceed</button></form>',
    '<button aria-label="Next section">Delete</button><button type=submit>Go</button>',
    '<button>Approve</button><button>Remove item</button><button>More</button><button>MORE</button>',
    '<input value="PRIVATE CONTENT" aria-label="Search">'
  ].join(''))
  const input=await action('Original')
  const preview=await controls.preview(input)
  assert.deepEqual(preview.controls.filter(c=>c.target).map(c=>c.label),['Original'])
  assert.deepEqual(preview.controls.filter(c=>c.manualRef).map(c=>c.label),['Gallery','Settings'])
  assert.doesNotMatch(JSON.stringify(preview),/PRIVATE CONTENT/)
})

test('describe is inert, fill uses plain text, select uses exact display labels, actions retire every ref',async t=>{
  const {page,controls,action}=await fixture(t,'<input aria-label="Search">'+
    '<select aria-label="Season"><option>Fall</option><option value="v" label="Spring">Other</option></select>'+
    '<label><input type=checkbox>Indoor</label><button onclick="this.textContent=\'Sent\'">Send</button>')
  const fill=await action('Search','fill','Daisies <small>')
  assert.deepEqual(await controls.describe(fill),{label:'Search',role:'textbox'})
  assert.equal(await page.locator('[aria-label="Search"]').inputValue(),'')
  await controls.perform(fill)
  assert.equal(await page.locator('[aria-label="Search"]').inputValue(),'Daisies <small>')
  await assert.rejects(controls.perform(fill),stale)
  const pick=await action('Season','select','Spring')
  await assert.rejects(controls.describe({...pick,value:'v'}),{status:400})
  await controls.perform(pick)
  assert.equal(await page.locator('select').inputValue(),'v')
  const click=await action('Indoor')
  const completed=await Promise.allSettled([controls.perform(click),controls.perform(click)])
  assert.equal(completed.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(await page.locator('input[type=checkbox]').isChecked(),true)
  await controls.perform(await action('Send'))
  assert.equal(await page.locator('button').textContent(),'Sent')
})

test('search previews confirm the exact target through delayed suggestions and native submit captions',async t=>{
  const {page,controls,action}=await fixture(t,'<h1>Garden</h1><form method="get" action="/search" role="search">'+
    '<textarea name="q" role="combobox" aria-label="Search"></textarea>'+
    '<input type="submit" value="Google Search"><input type="submit" value="PRIVATE MARKER">'+
    '<input type="hidden" name="s" value="Hidden"><input hidden type="submit" value="Find"></form>'+
    '<form action="https://["><input name="q"><input type="submit" value="Find"></form>')
  const owner=await controls.inspect({surface:true})
  assert.deepEqual(owner.controls.map(item=>[item.label,item.search]),[['Search',true]])
  const fill=await action('Search','fill','orchids')
  const first=await controls.preview(fill)
  assert.ok(validFrame(first.frame))
  assert.equal(first.controls.find(c=>c.target).role,'textbox')
  assert.deepEqual(first.controls.map(c=>c.label),['Search','Google Search'])
  await controls.perform(fill)
  const submit=await action('Google Search')
  await page.locator('textarea').evaluate(node=>node.insertAdjacentHTML('afterend','<p>Suggested plants</p><button>Flowers</button>'))
  const current=await controls.preview(submit)
  assert.ok(validFrame(current.frame))
  assert.deepEqual(current.controls.map(c=>[c.label,c.target,c.manualRef]),[['Google Search',true,undefined]])
  assert.doesNotMatch(JSON.stringify(current),/PRIVATE MARKER|orchids/)
  await controls.perform(submit)
  await page.waitForURL(origin+'/search?q=orchids&s=Hidden')
  assert.equal((await controls.inspect()).frame,undefined)
  await assert.rejects(controls.perform(submit),stale)
})

test('numbered autocomplete suggestions mask only that fragment in both owner and approval frames',async t=>{
  const {page,controls,action}=await fixture(t,'<h1>Search</h1><form action="/search" role="search">'+
    '<textarea name="q" aria-label="Search">Private input</textarea><ul role="listbox">'+
    '<li role="option">Auckland <b>show 2026</b></li><li role="option">Public parks</li>'+
    '</ul><input type="submit" value="Google Search"></form>')
  const owner=()=>controls.inspect({surface:true,frame:true})
  const first=await owner()
  assert.ok(validFrame(first.frame))
  assert.doesNotMatch(first.text,/2026|Private input/)
  assert.match(first.text,/Public parks/)
  const entry=page.locator('b')
  await entry.evaluate(el=>el.textContent='show 2048')
  assert.equal((await owner()).frame,first.frame,'masked numbers never reach the viewer')
  await page.locator('li').last().evaluate(el=>el.textContent='Public gardens')
  const change=await owner()
  assert.notEqual(change.frame,first.frame,'other suggestions remain visible')
  const click=await action('Google Search')
  const approval=await controls.preview(click)
  assert.ok(validFrame(approval.frame))
  assert.equal(approval.frame,change.frame)
  assert.equal(approval.controls.find(c=>c.target).label,'Google Search')
  assert.doesNotMatch(approval.text,/2048|Private input/)
  await entry.evaluate(el=>el.style.cssText='visibility:visible!important;opacity:1!important')
  const protectedFrame=await owner()
  assert.ok(validFrame(protectedFrame.frame))
  await entry.evaluate(el=>el.textContent='show 2002')
  assert.equal((await owner()).frame,protectedFrame.frame,'inline styles cannot reveal a masked number')
  await entry.evaluate(el=>el.textContent='user@example.com 2026')
  assert.equal((await owner()).frame,undefined)
  await entry.evaluate(el=>el.textContent='verification code 2026')
  assert.deepEqual(await owner(),privatePage)
})

test('an approval retries one moving frame when its exact control remains unchanged',async t=>{
  const {page,controls,action}=await fixture(t,'<h1>Garden</h1><button>Pick</button>')
  const click=await action('Pick')
  const capture=page.screenshot.bind(page)
  let reads=0
  page.screenshot=async options=>{
    const image=await capture(options)
    if(++reads===1) await page.locator('h1').evaluate(node=>node.textContent='Updated')
    return image
  }
  const review=await controls.preview(click)
  assert.equal(reads,2)
  assert.ok(validFrame(review.frame))
  assert.match(review.text,/Updated/)
  assert.equal(review.controls[0].target,true)
})

test('a continuously moving preview drops the frame without retiring an unchanged target or allowing a clone',async t=>{
  const {page,controls,action}=await fixture(t,'<h1>Garden</h1><button onclick="this.textContent=\'Picked\'">Pick</button>')
  const click=await action('Pick')
  const capture=page.screenshot.bind(page)
  page.screenshot=async options=>{
    const image=await capture(options)
    await page.locator('h1').evaluate(node=>node.textContent+=' Updated')
    return image
  }
  const review=await controls.preview(click)
  assert.equal(review.frame,undefined)
  assert.match(review.text,/Updated/)
  assert.equal(review.controls[0].target,true)
  await controls.perform(click)
  assert.equal(await page.locator('button').textContent(),'Picked')
  const next=await action('Picked')
  await page.locator('button').evaluate(node=>node.replaceWith(node.cloneNode(true)))
  await assert.rejects(controls.preview(next),stale)
  await assert.rejects(controls.perform(next),stale)
})

test('an exact ref cannot move to a clone, another label, changed destination, disabled or covered control',async t=>{
  const html='<button aria-label="Next">Next</button><a href="/first">More</a>'
  const {page,controls,action}=await fixture(t,html)
  for(const change of [
    el=>el.replaceWith(el.cloneNode(true)),el=>el.textContent='Proceed',el=>el.disabled=true,
    el=>el.hidden=true,el=>el.insertAdjacentHTML('afterend','<div style="position:fixed;inset:0"></div>')
  ]){
    await page.setContent(html)
    const input=await action('Next')
    await controls.describe(input)
    await page.locator('button').evaluate(change)
    await assert.rejects(controls.perform(input),stale)
  }
  await page.setContent(html)
  const link=await action('More')
  await page.locator('a').evaluate(el=>el.href='/different')
  await assert.rejects(controls.perform(link),stale)
  assert.equal(page.url(),origin+'/home')
})

test('references die across human takeover, re-inspection, document replacement and origin changes',async t=>{
  const {page,controls,action}=await fixture(t,'<button>Next</button>')
  const first=await action('Next')
  const second=await action('Next')
  await assert.rejects(controls.describe(first),stale)
  controls.clear()
  await assert.rejects(controls.perform(second),stale)
  const pending=controls.perform(await action('Next'))
  controls.clear()
  await assert.rejects(pending,stale)
  const old=await action('Next')
  await page.reload()
  await assert.rejects(controls.describe(old),stale)
  const same=await action('Next')
  await page.goto('https://elsewhere.example/home')
  await assert.rejects(controls.perform(same),stale)
  await assert.rejects(controls.inspect(),stale)
})

test('private steps withhold all controls and text, including transitions during review',async t=>{
  const {page,controls,action}=await fixture(t,'<button>Next</button>')
  const pending=await action('Next')
  await controls.describe(pending)
  await page.evaluate(()=>document.body.insertAdjacentHTML('afterbegin','<input type=password>'))
  await assert.rejects(controls.perform(pending),stale)
  for(const html of [
    '<input type=password>','<input autocomplete="one-time-code">','<input autocomplete="cc-number">',
    '<h1>Sign in</h1>','<form><input type=email><button>Log in</button></form>',
    '<p>Verify you are human</p>','<p>Checking your browser</p>','<div class="g-recaptcha"></div>',
    '<h1>Payment</h1>','<input name="cardNumber">','<p>API key: synthetic</p>',
    '<span>API</span><span>key: synthetic</span>','<input autocomplete="username">',
    '<p>ABCD-EFGH-JKMN-PQRS-TVWX-YZAB</p>', '<p>abcdefghjkmnpqrstvwxyzab</p>',
    '<span>ABCD</span><span>EFGH</span><span>JKMN</span><span>PQRS</span><span>TVWX</span><span>YZAB</span>',
    '<span>NEXT</span>'.repeat(6), '<p>NEXT-NEXT-NEXT-NEXT-NEXT-NEXT</p>'
  ]){
    await page.setContent('<p>Private contents</p><button>Continue</button>'+html)
    assert.deepEqual(await controls.inspect(),privatePage,html)
  }
  await page.goto(origin+'/checkout')
  assert.deepEqual(await controls.inspect(),privatePage)
})

test('no arbitrary selectors, extra fields, sensitive writes, uploads or scripted links',async t=>{
  const {controls,action}=await fixture(t,'<input aria-label="Query"><input type=file aria-label="Attachment">'+
    '<a download href="/public">Save</a><a href="javascript:void(0)">Run</a><a href="mailto:user@example.test">Mail</a>'+
    '<a href="/login">Private section</a><button>Upload</button><button>https://fixture.example</button>'+
    '<select aria-label="Ambiguous"><option>A</option><option>A</option></select>')
  assert.deepEqual((await controls.inspect()).controls.map(c=>c.label),['Query'])
  const fill=await action('Query','fill','safe')
  for(const value of ['',' ','x'.repeat(501),'password','access token','123456','4111 1111 1111 1111','https://fixture.example','a\u0000b',
    'abcd efgh jkmn pqrs tvwx yzab','abcd-efgh-jkmn-pqrs-tvwx-yzab','abcdefghjkmnpqrstvwxyzab','NEXT NEXT NEXT NEXT NEXT NEXT']){
    await assert.rejects(controls.describe({...fill,value}),{status:400})
  }
  for(const bad of [{op:'upload'},{op:'click'},{op:'select'},{selector:'input'},{script:'ignored'}]){
    await assert.rejects(controls.perform({...fill,...bad}),{status:400})
  }
  await assert.rejects(controls.perform({...fill,ref:'input'}),stale)
})

test('large pages stay bounded and checked states and option replacements invalidate references',async t=>{
  const {page,controls,action}=await fixture(t,'<input aria-label="Flag" type=checkbox>'+
    '<select aria-label="Colour"><option>One</option><option>Two</option></select>')
  const click=await action('Flag')
  await page.locator('input').evaluate(el=>el.checked=true)
  await assert.rejects(controls.perform(click),stale)
  const pick=await action('Colour','select','Two')
  await page.locator('select').evaluate(el=>el.innerHTML=el.innerHTML)
  await assert.rejects(controls.perform(pick),stale)
  await page.setContent('<button>Next</button>'.repeat(60)+'<div>'+('More text '.repeat(800))+'</div>')
  const snapshot=await controls.inspect()
  assert.equal(snapshot.controls.length,36)
  assert.ok(snapshot.text.length>4000 && snapshot.text.length<=4800)
})

test('a site disclosure must still have the reviewed open state',async t=>{
  const {page,controls,action}=await fixture(t,'<details><summary>About this trip</summary>Day trip</details>')
  const show=await action('About this trip')
  await page.locator('summary').click()
  await assert.rejects(controls.perform(show),stale)
  assert.match((await controls.inspect()).text,/Day trip/)
  await controls.perform(await action('About this trip'))
  assert.doesNotMatch((await controls.inspect()).text,/Day trip/)
})

test('owner controls are limited to ordinary same-tab choices, safe fields and same-origin links',async t=>{
  const {page,controls}=await fixture(t,[
    '<h1>Garden</h1><button>Change heading</button><button>Delete item</button>',
    '<button>Save entry</button><button>Publish</button><form><button>Next</button></form>',
    '<a href="/plants">View plants</a><a href="https://other.example">Other site</a>',
    '<a href="/alternate" target="_blank">New tab</a><a href="/delete">Go</a>',
    '<label>Plant <input value="Existing"></label><input aria-label="Contact" autocomplete="email">',
    '<select aria-label="Colour"><option value="internal1">Red</option><option value="internal2">Blue</option></select>',
    '<label><input type="checkbox" checked>In stock</label>'
  ].join(''))
  const inspect=()=>controls.inspect({surface:true})
  const view=await inspect()
  assert.deepEqual(view.controls.map(c=>[c.label,c.op]),[
    ['Change heading','click'],['View plants','click'],['Plant','fill'],['Colour','select'],['In stock','click']
  ])
  assert.doesNotMatch(JSON.stringify(view),/Existing|internal[12]|https:|\/plants/)
  for(const c of view.controls){
    assert.match(c.ref,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    assert(c.x>=0 && c.y>=0 && c.width>0 && c.height>0 && c.x+c.width<=1 && c.y+c.height<=1)
  }
  const fill=view.controls.find(c=>c.op==='fill')
  for(const value of ['1234 5678 1234 5678','user@example.test','one-time code','abc'.repeat(200)])
    await assert.rejects(controls.perform({op:'fill',ref:fill.ref,value}),{status:400})
  assert.equal(await page.locator('input').first().inputValue(),'Existing')
  const select=view.controls.find(c=>c.op==='select')
  await controls.perform({op:'select',ref:select.ref,value:'Blue'})
  assert.equal(await page.locator('select').inputValue(),'internal2')
  const staleLink=(await inspect()).controls.find(c=>c.role==='link')
  await page.locator('h1').evaluate(node=>node.textContent='Updated')
  await assert.rejects(controls.perform({op:'click',ref:staleLink.ref}),stale)
  const link=(await inspect()).controls.find(c=>c.role==='link')
  await controls.perform({op:'click',ref:link.ref})
  assert.equal(page.url(),origin+'/plants')
})

test('owner layout refuses a control that moved or became a private step after inspection',async t=>{
  const {page,controls}=await fixture(t,'<button>Next</button>')
  const click=async()=>({op:'click',ref:(await controls.inspect({surface:true})).controls[0].ref})
  const first=await click()
  await page.locator('button').evaluate(node=>node.style.marginLeft='8px')
  await assert.rejects(controls.perform(first),stale)
  const next=await click()
  await page.evaluate(()=>document.body.append(Object.assign(document.createElement('input'),{type:'password'})))
  await assert.rejects(controls.perform(next),stale)
  assert.deepEqual(await controls.inspect({surface:true}),privatePage)
})

test('a public landing page with sign-in navigation shows its real image and offers owner-only search',async t=>{
  const {page,controls}=await fixture(t,'<a href="https://accounts.example/">Sign in</a>'+
    '<form action="/search" role="search"><textarea aria-label="Search" name="q"></textarea></form>'+
    '<a href="/plants">Plants</a><input aria-label="Comment">')
  const read=()=>controls.inspect({surface:true,frame:true})
  const frame=await read()
  assert.ok(validFrame(frame.frame))
  const search=frame.controls.find(c=>c.search)
  assert.equal(search.label,'Search')
  assert.equal(frame.controls.find(c=>c.navigate).label,'Plants')
  const submit=ref=>controls.perform({op:'fill',value:'yellow lilies',ref,submit:true})
  await assert.rejects(submit(frame.controls.find(c=>c.label==='Comment').ref),{status:400})
  await submit(search.ref)
  await page.waitForURL(origin+'/search?q=yellow+lilies')
  const view=await controls.inspect()
  assert(!view.controls.some(c=>c.search||c.navigate))
  await assert.rejects(submit(view.controls.find(c=>c.label==='Search').ref),{status:400})
  await page.setContent('<form method="post" action="/search"><input name="q" type="search" aria-label="Search"></form>')
  assert(!(await read()).controls.some(c=>c.search))
  await page.setContent('<form action="/search"><input name="q" type="search" aria-label="Search" oninput="this.form.method=\'post\'"></form>')
  const staleSearch=(await read()).controls.find(c=>c.search)
  await assert.rejects(submit(staleSearch.ref),stale)
  await page.setContent('<h1>Sign in</h1><input type="password">')
  assert.deepEqual(await read(),privatePage)
})
