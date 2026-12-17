// Drive the installed app's web UI against a temporary coordinator. Only
// model replies are simulated. No paired device or external AI is needed.
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'

const dir=mkdtempSync(join(tmpdir(),'luma-workflow-'))
const app=await start({dir,port:0,lanPort:0,hosts:()=>[],providerKey:null,execute:null,
  think:async()=>({available:false}),catalog:{apps:[],browsers:[]}})
const {hub}=app,none=async()=>[],calls=[],errors=[]
Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
hub.ai.agentModel=()=>({name:'Test assistant',provider:'ollama',enabled:true,local:true})
hub.ai.agentCompletion=async(_,input)=>{
  const {goal,previousMessages,selectedMachine,delegated}=JSON.parse(input.user)
  calls.push({goal,previousMessages,selectedMachine,delegated})
  const answer=calls.length===1?'Agenda checked.':'Review ready.'
  return {text:JSON.stringify({tool:'finish',input:{},answer}),usage:{input:11,output:4}}
}
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({viewport:{width:1220,height:850},reducedMotion:'reduce'})
  page.setDefaultTimeout(7000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
  const editor=page.locator('dialog.wf-builder[open]'),review=page.locator('dialog.wf-review[open]')
  const library=page.locator('.wf-library'),card=library.locator('article')
  const machine=hub.state('mac').devices.find(d=>d.id==='mac')
  const checkLayout=async(scope,name)=>{
    assert(await scope.evaluate(el=>{
      const rect=el.getBoundingClientRect()
      return rect.left>=-1 && rect.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1
    }),name+' fits the workspace')
    if(process.env.LUMA_SHOTS){
      mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
      await page.screenshot({path:join(process.env.LUMA_SHOTS,'desktop-workflow-'+name+'.png')})
    }
    assert.deepEqual(await scope.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[],name)
  }
  await page.goto('http://127.0.0.1:'+app.port+'/workflows#token='+app.token)
  await button(library,'New workflow').waitFor()
  await page.keyboard.press('Control+,')
  await page.click('#settings-links [data-do=account-page]')
  const account=page.locator('#workspace-account')
  await account.locator('#account-actions #privacy').waitFor()
  assert.equal(new URL(page.url()).pathname,'/account')
  await checkLayout(account,'account')
  await page.setViewportSize({width:320,height:680})
  await page.reload()
  await account.locator('#account-actions #privacy').waitFor()
  await checkLayout(account,'account-phone')
  await account.locator('[data-do=settings]').click()
  await page.locator('#settings-links [data-do=account-page]').waitFor()
  assert.equal(new URL(page.url()).pathname,'/settings')
  await page.setViewportSize({width:1220,height:850})
  await page.click('aside nav [data-do=workflows]')
  await button(library,'New workflow').click()
  await editor.locator('.wc-editor').waitFor()
  await editor.getByLabel('Name',{exact:true}).fill('Weekly report')
  await button(editor,'Add node').press('Enter')
  await page.keyboard.press('Escape')
  assert(await editor.isVisible())
  assert(await editor.locator('.wc-palette').isHidden())
  await page.keyboard.press('Escape')
  await editor.waitFor({state:'detached'})
  await button(library,'New workflow').click()
  assert.equal(await editor.getByLabel('Name',{exact:true}).inputValue(),'Weekly report')
  await editor.getByLabel('Instructions for all phases (optional)').fill('Focus on decisions.')
  await editor.getByRole('textbox',{name:'Phase 1'}).fill('Check the agenda.')
  await button(editor,'Add node').click()
  await button(editor,'Phase').click()
  await editor.getByRole('textbox',{name:'Phase 2'}).fill('Summarize the decisions.')
  await button(editor,'Arrow from Phase 1 to Phase 2').press('Enter')
  await page.keyboard.type('Use verified items')
  await page.mouse.click(3,3)
  await editor.waitFor({state:'detached'})
  assert.equal(hub.data.workflows?.length??0,0)
  await button(library,'New workflow').click()
  await button(editor,'Arrow from Phase 1 to Phase 2 · Use verified items').click()
  assert(await editor.locator('.wc-field input:focus').count())
  await button(editor,'Add node').click()
  await button(editor,'Text box').click()
  await editor.getByLabel('Annotation').fill('For readers only')
  await checkLayout(editor,'builder')
  await button(editor,'Save workflow').click()
  await card.getByRole('heading',{name:'Weekly report'}).waitFor()
  assert.equal(hub.data.workflows.length,1)
  const [saved]=hub.data.workflows
  assert.equal(saved.graph.nodes.find(n=>n.kind==='machine').machineId,'mac')
  await page.reload()
  await button(card,'Edit').click()
  await button(editor,'Text box · For readers only').waitFor()
  await button(editor,'Arrow from Phase 1 to Phase 2 · Use verified items').waitFor()
  await editor.getByLabel('Name',{exact:true}).fill('Unsaved changes')
  await page.keyboard.press('Escape')
  await editor.waitFor({state:'detached'})
  await button(library,'New workflow').click()
  assert.equal(await editor.getByLabel('Name',{exact:true}).inputValue(),'')
  await button(editor,'Cancel').click()
  await button(card,'Edit').click()
  assert.equal(await editor.getByLabel('Name',{exact:true}).inputValue(),'Unsaved changes')
  await button(editor,'Cancel').click()
  await button(card,'Edit').click()
  assert.equal(await editor.getByLabel('Name',{exact:true}).inputValue(),'Weekly report')
  await page.setViewportSize({width:320,height:680})
  await checkLayout(editor,'phone')
  await button(editor,'Cancel').click()
  await checkLayout(card,'card')
  await button(card,'Run workflow').click()
  assert.deepEqual(await review.locator('.wf-route strong').allTextContents(),
    ['Human','Luma intelligence',machine.name,'Phase 1','Phase 2','Result'])
  await review.getByLabel('Input for this run (optional)').fill('Team A.')
  await checkLayout(review,'review')
  assert.deepEqual(calls,[])
  await button(review,'Run in chat').click()
  await page.locator('main[data-page=chat] #content').getByText('Review ready.',{exact:true}).first().waitFor()
  const shared='Focus on decisions.\nTeam A.\n\n'
  assert.deepEqual(calls,[
    {selectedMachine:'mac',delegated:true,goal:shared+'Check the agenda.',previousMessages:''},
    {selectedMachine:'mac',delegated:true,goal:shared+'Use verified items\nSummarize the decisions.',previousMessages:'Previous result: Agenda checked.'}
  ])
  assert.deepEqual(errors,[])
  console.log('Desktop workflow passed. Saved diagram, two ordered phases, label, previous result, chat and narrow layout.')
}finally{
  await browser.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}
