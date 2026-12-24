// The approval page (/approve) and the panel approve of the home page. The test
// serves the files itself and answers the API. All values are synthetic and no
// request leaves the browser.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {after,before,test} from 'node:test'
import {chromium} from 'playwright'
import {assets,origin} from '../site/server.js'

const own = name => readFileSync(new URL('../site/public/' + name, import.meta.url))
const sha = text => createHash('sha256').update(text).digest('hex')
const unknown = 'This request is not open for this account. Start again in Luma.'
const approved = 'Approved. Return to Luma.'
const headings = {grant:'Approve this connection',change:'Approve this change',resume:'Resume this connection',press:'Approve this request'}
const challenge = sha('v'.repeat(43))
const code = challenge.slice(0,8).toUpperCase()
const {pages} = assets()

let browser
before(async () => { browser = await chromium.launch() }, {timeout:30000})
after(async () => { await browser?.close() })

function request(kind = 'grant', lines = [{label:'Access',text:'Ask and look'}], label = 'test-agent') {
  const text = JSON.stringify({code,kind,label,lines,v:1})
  const grant = {kind,grant:sha('grant ' + text),connection:'connection_1',revision:1,shown:sha(text)}
  return {grant,text,path:'/approve#' + challenge + '.' + Buffer.from(text).toString('base64url')}
}
const long = () => request('change',Array.from({length:60},(_, i) => ({label:'Line ' + (i + 1),text:'Synthetic access line number ' + (i + 1)})))

// One browser context with a fake portal behind it.
async function portal({value = request(), fresh = true, user = 'owner@example.invalid', supabase = {passportClientId:'fixture'},
  callback = null, width = 1280, height = 800, scheme = 'light', clock = false, read, claim} = {}) {
  const state = {user,fresh,posted:[],sessions:[],hosts:new Set(),errors:[],value,signedInAs:user}
  const context = await browser.newContext({viewport:{width,height},colorScheme:scheme,reducedMotion:'reduce',serviceWorkers:'block'})
  context.setDefaultTimeout(5000)
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    state.hosts.add(url.origin)
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/approve') return route.fulfill({contentType:'text/html',body:own('approve.html')})
    if (url.pathname === '/approve.js') return route.fulfill({contentType:'text/javascript',body:own('approve.js')})
    if (url.pathname === '/approve.css') return route.fulfill({contentType:'text/css',body:own('approve.css')})
    if (url.pathname === '/api/session') {
      const method = req.method()
      if (method !== 'GET') state.sessions.push({method,body:req.postDataJSON()})
      if (method === 'DELETE') { state.user = null; return route.fulfill({json:{ok:true}}) }
      if (method === 'POST') {
        state.user = req.postDataJSON().accessToken.replace('token:','')
        state.fresh = true
      }
      const session = state.user
        ? {user:{email:state.user,name:'Test owner'},provider:'supabase',supabase,binding:'b'.repeat(43)}
        : {user:null,nonce:'fixture-nonce',supabase}
      return route.fulfill({json:session})
    }
    if (url.pathname === '/api/tasks') {
      const body = req.postDataJSON()
      state.posted.push({body,binding:req.headers()['x-luma-binding']})
      const failure = body.op === 'readGrant' ? read : claim
      // The portal takes the claim and its answer is lost. A claim counts once.
      if (body.op === 'claimGrant' && failure === 'lost') {
        if (state.claimed) return route.fulfill({status:409,json:{error:'Task unavailable.'}})
        state.claimed = true
        return route.abort()
      }
      if (failure) return route.fulfill({status:failure,json:{error:'Task unavailable.'}})
      if (body.op === 'readGrant') return route.fulfill({json:{...state.value.grant,expires:Date.now() + 240000,fresh:state.fresh,claimed:!!state.claimed}})
      return route.fulfill({json:{ok:true}})
    }
    if (url.pathname === '/auth-client.js') return route.fulfill({contentType:'text/javascript',body:`
      export function createAuth(config, returnPanel) {
        return {
          callback: async () => location.search ? ${JSON.stringify(callback)} && {...${JSON.stringify(callback)}} : null,
          emailSignIn: async address => ({accessToken:'token:' + address}),
          passport: async () => { sessionStorage.setItem('returned-panel', returnPanel()) },
          canRegister: () => false, signOut: async () => {}
        }
      }`})
    const asset = pages.get(url.pathname)
    if (!asset) return route.abort()
    const contentType = ({html:'text/html',css:'text/css',js:'text/javascript',woff2:'font/woff2'})[asset.type] || 'image/' + asset.type
    return route.fulfill({contentType,body:asset.files.identity})
  })
  const page = await context.newPage()
  page.on('pageerror', error => state.errors.push(error.message))
  if (clock) await page.clock.install()
  return {page,context,state,claims:() => state.posted.filter(post => post.body.op === 'claimGrant')}
}

const open = async (run, path = run.state.value.path) => {
  await run.page.goto(origin + path)
  await run.page.locator('#approve:not([aria-busy])').waitFor()
}
const stored = page => page.evaluate(() => ({...sessionStorage}))
const buttons = page => page.getByRole('button')
const status = page => page.locator('#status')
const done = async run => {
  assert.deepEqual(run.state.errors,[])
  await run.context.close()
}
const enabled = page => page.locator('#action:enabled').waitFor()

test('the text under the button is the text whose digest was registered: one changed letter gives "Open a fresh link" and no button', {timeout:60000}, async () => {
  for (const [kind,heading] of Object.entries(headings)) {
    const run = await portal({value:request(kind)})
    await open(run)
    assert.equal(await run.page.title(),'Approve access')
    assert.equal(await run.page.locator('h1').textContent(),heading)
    await run.page.getByRole('button',{name:heading,exact:true}).waitFor()
    assert.equal(await run.page.locator('#code').textContent(),code)
    assert.equal(await run.page.locator('#label').textContent(),'test-agent')
    assert.deepEqual(await run.page.locator('#lines dt').allTextContents(),['Access'])
    assert.deepEqual(await run.page.locator('#lines dd').allTextContents(),['Ask and look'])
    assert.equal(run.page.url(),origin + '/approve','the fragment leaves the address')
    assert.deepEqual(run.state.posted.map(post => [post.body,post.binding]),[[{op:'readGrant',challenge},'b'.repeat(43)]])
    await done(run)
  }
  const value = request()
  const changed = value.text.replace('Ask and look','Ask and l0ok')
  const run = await portal({value})
  await open(run,'/approve#' + challenge + '.' + Buffer.from(changed).toString('base64url'))
  assert.equal(await run.page.locator('h1').textContent(),'Open a fresh link')
  assert.equal(await buttons(run.page).count(),0)
  assert.equal(await run.page.getByText('Ask and l0ok').count(),0)
  await done(run)
  // the kind of the text is the registered kind
  const other = await portal({value:{...value,grant:{...value.grant,kind:'resume'}}})
  await open(other)
  assert.equal(await other.page.locator('h1').textContent(),'Open a fresh link')
  assert.equal(await buttons(other.page).count(),0)
  await done(other)
  // a link that is not one
  const broken = await portal()
  await open(broken,'/approve#nothing')
  assert.equal(await broken.page.locator('h1').textContent(),'Open a fresh link')
  assert.equal(await buttons(broken.page).count(),0)
  assert.equal(broken.state.posted.length,0)
  await done(broken)
})

test('no claim before the click, and none before the end of a long text was in view. A click sends exactly the four registered values', {timeout:60000}, async () => {
  const value = long()
  const run = await portal({value,width:390,height:600})
  await open(run)
  const button = run.page.getByRole('button',{name:'Approve this change',exact:true})
  assert(await button.isDisabled())
  await button.click({force:true})
  assert.equal(run.claims().length,0)
  await run.page.getByText('Synthetic access line number 60').scrollIntoViewIfNeeded()
  await run.page.mouse.wheel(0,4000)
  await enabled(run.page)
  assert.equal(run.claims().length,0,'the end in view claims nothing by itself')
  await button.click()
  await status(run.page).getByText(approved).waitFor()
  const {kind,grant,connection,revision} = value.grant
  assert.deepEqual(run.claims().map(post => post.body),[{op:'claimGrant',challenge,kind,grant,connection,revision}])
  assert.equal(await buttons(run.page).count(),0)
  await done(run)
})

test('fresh false: one button. After the round trip of the sign-in the same request is there again, and sessionStorage is empty after it is shown and after 5 minutes', {timeout:60000}, async () => {
  const value = request('resume')
  const run = await portal({value,fresh:false,supabase:{email:true}})
  await open(run)
  assert.deepEqual(await buttons(run.page).allTextContents(),['Sign in again'])
  assert.deepEqual(await stored(run.page),{},'nothing is kept before the press')
  await buttons(run.page).click()
  await run.page.waitForURL(origin + '/#signin-workspace-approve')
  await run.page.locator('#auth-dialog[open]').waitFor()
  assert.deepEqual(Object.keys(await stored(run.page)),['luma-approve'])
  await run.page.fill('#auth-email','owner@example.invalid')
  await run.page.fill('#auth-password','synthetic password')
  await run.page.click('#auth-submit')
  await run.page.waitForURL(origin + '/approve')
  await run.page.getByRole('button',{name:'Resume this connection'}).waitFor()
  assert.deepEqual(await run.page.locator('#lines dd').allTextContents(),['Ask and look'])
  assert.deepEqual(await stored(run.page),{})
  assert.equal(run.claims().length,0)
  await done(run)
  // left alone on the home page, the link goes after five minutes
  const left = await portal({value,fresh:false,clock:true})
  await open(left)
  await buttons(left.page).click()
  await left.page.locator('#auth-dialog[open]').waitFor()
  assert.deepEqual(Object.keys(await stored(left.page)),['luma-approve'])
  await left.page.clock.fastForward(300001)
  assert.deepEqual(await stored(left.page),{})
  await done(left)
  // and a late return finds nothing
  const late = await portal({value})
  await late.page.goto(origin + '/approve')
  await late.page.evaluate(path => sessionStorage.setItem('luma-approve',JSON.stringify({link:path.split('#')[1],until:Date.now() - 1})),value.path)
  await open(late,'/approve')
  assert.equal(await late.page.locator('h1').textContent(),'Open a fresh link')
  assert.equal(await buttons(late.page).count(),0)
  assert.deepEqual(await stored(late.page),{})
  await done(late)
  // signed out: one button too
  const out = await portal({value,user:null})
  await open(out)
  assert.deepEqual(await buttons(out.page).allTextContents(),['Sign in again'])
  assert.equal(out.state.posted.length,0)
  await done(out)
})

test('an agent\'s name with markup, a link and 8,000 bytes of text show as plain text, with no request to another host', {timeout:60000}, async () => {
  const label = '<img src=https://elsewhere.invalid/a.png onerror=alert(1)>'
  const link = '<a href="https://elsewhere.invalid/">open</a> https://elsewhere.invalid/path [x](javascript:alert(1))'
  const lines = [{label:'<b>Link</b>',text:link},{label:'Text',text:''}]
  lines[1].text = 'x'.repeat(8000 - Buffer.byteLength(JSON.stringify({code,kind:'grant',label,lines,v:1})))
  const value = request('grant',lines,label)
  assert.equal(Buffer.byteLength(value.text),8000)
  const run = await portal({value,width:320,height:700})
  await open(run)
  assert.equal(await run.page.locator('#label').textContent(),label)
  assert.deepEqual(await run.page.locator('#lines dt').allTextContents(),['<b>Link</b>','Text'])
  assert.deepEqual(await run.page.locator('#lines dd').allTextContents(),[link,lines[1].text])
  assert.equal(await run.page.locator('#approve :is(img,a,b,iframe)').count(),0)
  assert(await run.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),'nothing runs off the side')
  await run.page.keyboard.press('End')
  await enabled(run.page)
  assert.deepEqual([...run.state.hosts],[origin])
  await done(run)
})

test('keyboard alone, 320 px and 1280 px wide, light and dark', {timeout:90000}, async () => {
  const backgrounds = new Set()
  for (const width of [320,1280]) for (const scheme of ['light','dark']) {
    const run = await portal({value:long(),width,height:640,scheme})
    await open(run)
    assert(await run.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    backgrounds.add(scheme + ' ' + await run.page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor))
    await run.page.keyboard.press('End')
    await enabled(run.page)
    await run.page.keyboard.press('Tab')
    const focused = await run.page.evaluate(() => [document.activeElement.id,getComputedStyle(document.activeElement).outlineStyle])
    assert.deepEqual(focused,['action','solid'],'the focus can be seen')
    await run.page.keyboard.press('Enter')
    await status(run.page).getByText(approved).waitFor()
    assert.equal(run.claims().length,1)
    await done(run)
  }
  assert.deepEqual([...backgrounds].sort(),['dark rgb(17, 28, 26)','light rgb(251, 252, 250)'])
})

test('signed in and not fresh: the dialog opens and nobody is sent on. A callback asks as today, for the same account and for another one, and goes to /approve after the press. Every 404 shows the one constant', {timeout:90000}, async () => {
  const standing = await portal({fresh:false})
  await standing.page.goto(origin + '/#signin-workspace-approve')
  await standing.page.locator('#auth-dialog[open]').waitFor()
  assert.equal(await standing.page.locator('#auth-title').textContent(),'Sign in to Luma')
  await standing.page.waitForTimeout(300)
  assert.equal(standing.page.url(),origin + '/#signin-workspace-approve')
  assert.equal(standing.state.sessions.length,0,'the session stands until a sign-in')
  await standing.page.click('#auth-passport')
  await standing.page.waitForFunction(() => sessionStorage.getItem('returned-panel') === 'approve')
  await done(standing)

  for (const account of ['owner@example.invalid','other@example.invalid']) {
    const run = await portal({fresh:false,callback:{accessToken:'token:' + account,workspace:true,panel:'approve'}})
    await run.page.goto(origin + '/?code=fixture')
    await run.page.locator('#auth-dialog[open]').waitFor()
    assert.equal(await run.page.locator('#auth-title').textContent(),'Continue signing in?')
    assert.equal(run.state.sessions.length,0,'no session is replaced without a word')
    await run.page.click('#auth-submit')
    await run.page.waitForURL(origin + '/approve')
    assert.deepEqual(run.state.sessions.map(call => call.method),['DELETE','POST'])
    assert.equal(run.state.user,account)
    await done(run)
  }

  const email = await portal({fresh:false,supabase:{email:true}})
  await email.page.goto(origin + '/#signin-workspace-approve')
  await email.page.fill('#auth-email','owner@example.invalid')
  await email.page.fill('#auth-password','synthetic password')
  await email.page.click('#auth-submit')
  await email.page.waitForURL(origin + '/approve')
  assert.deepEqual(email.state.sessions.map(call => call.method),['DELETE','POST'])
  await done(email)

  // signed out, the same panel: sign in, then /approve
  const out = await portal({user:null,supabase:{email:true}})
  await out.page.goto(origin + '/#signin-workspace-approve')
  await out.page.fill('#auth-email','owner@example.invalid')
  await out.page.fill('#auth-password','synthetic password')
  await out.page.click('#auth-submit')
  await out.page.waitForURL(origin + '/approve')
  assert.deepEqual(out.state.sessions.map(call => call.method),['POST'])
  await done(out)

  for (const fail of [{read:404},{claim:404}]) {
    const run = await portal(fail)
    await open(run)
    if (fail.claim) {
      await enabled(run.page)
      await buttons(run.page).click()
    }
    await status(run.page).getByText(unknown,{exact:true}).waitFor()
    assert.equal(await buttons(run.page).count(),0)
    await done(run)
  }
})

test('on a portal with direct Google sign-in a standing session that is not fresh is kept, and the panel says to sign out and sign in again', {timeout:60000}, async () => {
  const run = await portal({fresh:false,supabase:null})
  await run.page.goto(origin + '/#signin-workspace-approve')
  await run.page.getByText('Sign out, sign in again, then open the link from Luma once more.',{exact:true}).waitFor()
  const signout = run.page.getByRole('button',{name:'Sign out',exact:true})
  await signout.waitFor()
  assert(await signout.evaluate(el => el === document.activeElement),'the keyboard is on it')
  assert.equal(await run.page.getByRole('button',{name:'Try again'}).count(),0)
  assert.equal(run.page.url(),origin + '/#signin-workspace-approve')
  assert.equal(run.state.sessions.length,0,'no session ends without the press')
  await signout.click()
  await run.page.waitForURL(origin + '/')
  assert.deepEqual(run.state.sessions.map(call => call.method),['DELETE'])
  await done(run)
})

test('a claim whose answer was lost says approved at the second press, and one that was refused does not', {timeout:60000}, async () => {
  const run = await portal({claim:'lost'})
  await open(run)
  await enabled(run.page)
  await buttons(run.page).click()
  await status(run.page).getByText('Could not approve. Try again.').waitFor()
  await buttons(run.page).click()
  await status(run.page).getByText(approved,{exact:true}).waitFor()
  assert.equal(await buttons(run.page).count(),0)
  assert.deepEqual(run.state.posted.map(post => post.body.op),['readGrant','claimGrant','claimGrant','readGrant'])
  await done(run)
  const refused = await portal({claim:409})
  await open(refused)
  await enabled(refused.page)
  await buttons(refused.page).click()
  await status(refused.page).getByText('This request can no longer be approved. Start again in Luma.').waitFor()
  assert.equal(await buttons(refused.page).count(),0)
  await done(refused)
})
