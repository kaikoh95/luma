// Both main composers talk to temporary real coordinators. Model decisions,
// attachment bytes and the portal account exist only inside this fixture.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {start} from './apple-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'

const decide=(tool,input={},answer='')=>({text:JSON.stringify({tool,input:JSON.stringify(input),answer}),usage:{input:10,output:6}})
const first='Start a project brief',other='Plan the launch',follow='Read my attachment and save its contents in a note.'
const name='Minutes.md',text='Review the mockups on Thursday 🌿'
async function check({page,hub,settled,url}){
  const portal=!!settled,calls=[],errors=[]
  const decisions=[decide('finish',{},'Brief started.'),decide('finish',{},'Launch planned.'),
    decide('files.read',{name}),decide('notes.create',{text})]
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture assistant',enabled:true,local:true})
  hub.data.agentSettings={...hub.agent.settings(),enabled:true}
  hub.agent.browser.detect=()=>false
  hub.ai.agentCompletion=async(id,prompt)=>{
    calls.push({...JSON.parse(prompt.user),system:prompt.system})
    assert(decisions.length,'Unexpected model request')
    return decisions.shift()
  }
  page.setDefaultTimeout(9000)
  page.on('pageerror',e=>errors.push(e.message))
  const input=page.getByRole('textbox',{name:'Message Luma',exact:true})
  const form=page.locator(portal?'#ask':'#composer')
  const transcript=page.locator(portal?'#transcript':'#content')
  const newChat=page.locator('aside .new')
  const recents=page.locator(portal?'#recent-chats':'#recents')
  const switchTo=title=>recents.getByRole('button').filter({hasText:title}).click()
  const remove=form.getByRole('button',{name:'Remove '+name})
  try{
    await page.goto(portal?site+'/workspace':url)
    if(portal){
      await settled()
      await newChat.click()
    }
    await form.locator('.la-attach').waitFor()
    await form.locator('.la-options').waitFor()
    await input.fill(first)
    await input.press('Enter')
    await transcript.getByText('Brief started.',{exact:true}).waitFor()
    assert.equal(calls[0].goal,first)
    assert.match(calls[0].system,/You are Luma Agent/)

    const picking=page.waitForEvent('filechooser')
    await form.getByRole('button',{name:'Attach files'}).click()
    await (await picking).setFiles({name,mimeType:'text/markdown',buffer:Buffer.from(text)})
    await remove.waitFor()
    await input.fill(follow)
    await newChat.click()
    assert.equal(await input.inputValue(),'')
    assert.equal(await remove.count(),0)
    assert.equal(calls.length,1)
    await input.fill(other)
    await form.locator('#send').click()
    await transcript.getByText('Launch planned.',{exact:true}).waitFor()
    assert.equal(calls[1].goal,other)
    assert(!calls[1].attachments && !calls[1].previousMessages)
    await switchTo(first)
    await remove.waitFor()
    assert.equal(await input.inputValue(),follow)
    await input.press('Enter')
    await remove.waitFor({state:'detached'})
    const open=page.locator('.la-results button').filter({hasText:'Open note'})
    await open.waitFor()
    assert.equal(calls.length,4)
    assert.deepEqual(calls[2].attachments,[name])
    assert.equal(calls[2].goal,follow)
    assert(calls[2].previousMessages.includes(first))
    assert(!calls[2].previousMessages.includes(other))
    assert(calls[3].observations.includes(text))
    assert.deepEqual(hub.data.notes.map(n=>n.text),[text])
    const note=hub.data.notes[0].id
    // A result belongs to a specific turn. Switching conversations must
    // neither expose its action elsewhere nor replay the note creation.
    await switchTo(other)
    await transcript.getByText('Launch planned.',{exact:true}).waitFor()
    await open.waitFor({state:'hidden'})
    await switchTo(first)
    await open.click()
    await page.waitForFunction(({portal,note})=>location.hash===(portal?'#organizer/note/':'#note/')+note,{portal,note})
    assert.deepEqual(hub.data.notes.map(n=>n.id),[note])
    assert.equal(calls.length,4)
    assert.deepEqual(errors,[])
    console.log('PASS '+(portal?'Portal':'Desktop')+' main Luma chat · model orchestration, independent chats, draft files and note navigation')
  }catch(error){
    console.error('Synthetic chat state',portal?'portal':'desktop',calls.length,errors,await page.evaluate(()=>
      ['#status','#toast','#session-detail','#transcript','#content'].map(s=>document.querySelector(s)?.innerText.slice(-240))))
    throw error
  }
}

await portalFixture(check)
const none=async()=>[],dir=mkdtempSync(join(tmpdir(),'luma-unified-chat-'))
let app,browser
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:false}),
    providerFetch:async()=>Response.json({models:[]}),
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  const base='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
  await check({page,hub:app.hub,url:base+'/#token='+app.token})
}finally{
  await browser?.close()
  await app?.close()
  rmSync(dir,{recursive:true,force:true})
}
