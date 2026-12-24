// Drive the installed app's web UI against a temporary coordinator. Only
// model replies are simulated. No paired device or external AI is needed.
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {withKey} from './dashboard-key.js'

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
  const download=async(scope,format)=>{
    const [file]=await Promise.all([page.waitForEvent('download'),button(scope,'Export '+format).press('Enter')])
    assert(file.suggestedFilename().endsWith('.'+format.toLowerCase()))
    if(process.env.LUMA_SHOTS && format==='PNG') await file.saveAs(join(process.env.LUMA_SHOTS,'desktop-workflow-export.png'))
    return readFileSync(await file.path())
  }
  const checkLayout=async(scope,name)=>{
    assert(await scope.evaluate(el=>{
      const rect=el.getBoundingClientRect()
      return rect.left>=-1 && rect.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1
    }),name+' fits the workspace')
    if(process.env.LUMA_SHOTS){
      mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
      await page.screenshot({path:join(process.env.LUMA_SHOTS,'desktop-workflow-'+name+'.png')})
      if(name==='phone'||name==='review'){
        await button(scope,'Export JSON').scrollIntoViewIfNeeded()
        await page.screenshot({path:join(process.env.LUMA_SHOTS,'desktop-workflow-'+name+'-exports.png')})
      }
    }
    assert.deepEqual(await scope.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[],name)
  }
  await withKey(page,app.token)
  await page.goto('http://127.0.0.1:'+app.port+'/workflows')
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
  await editor.getByLabel('Instructions',{exact:true}).fill('Separate decisions from requests.')
  await button(editor,'Add node').click()
  await button(editor,'Phase').click()
  await editor.getByRole('textbox',{name:'Phase 2'}).fill('Summarize the decisions.')
  await button(editor,'Arrow from Phase 1 to Phase 2').press('Enter')
  await page.keyboard.type('Use verified items')
  await editor.getByLabel('Instructions',{exact:true}).fill('Retain the original order.')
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
  const draft=JSON.parse(await download(editor,'JSON'))
  assert.equal(draft.kind,'workflow')
  assert.equal(draft.name,'Weekly report')
  assert.equal(draft.sharedInstructions,'Focus on decisions.')
  for(const row of [...draft.nodes,...draft.edges]){
    assert(row.id)
    assert.equal(typeof row.label,'string')
    assert.equal(typeof row.instructions,'string')
  }
  assert(draft.nodes.some(n=>n.label==='For readers only'))
  assert(draft.nodes.some(n=>n.instructions==='Separate decisions from requests.'))
  assert(draft.edges.some(e=>e.label==='Use verified items' && e.instructions==='Retain the original order.'))
  assert(Array.isArray(draft.steps) && draft.steps.length===2)
  assert.equal(draft.steps[0].target.name,machine.name)
  assert.deepEqual(draft.steps[1].handoffs,['Use verified items','Retain the original order.'])
  assert.equal(hub.data.workflows?.length??0,0)
  assert(await editor.isVisible())
  await button(editor,'Save').click()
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
  const png=await download(card,'PNG')
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  assert(png.readUInt32BE(16)>512 && png.readUInt32BE(20)>128)
  await button(card,'Run workflow').click()
  assert.deepEqual(await review.locator('.wf-route strong').allTextContents(),
    ['Human','Luma intelligence',machine.name,'Phase 1','Phase 2','Result'])
  await review.getByLabel('Input for this run (optional)').fill('Team A.')
  assert.equal(await review.locator('.wf-instructions').textContent(),'Separate decisions from requests.')
  assert.equal(await review.locator('.wf-handoff').textContent(),'Handoff · Retain the original order.')
  await checkLayout(review,'review')
  const reviewed=JSON.parse(await download(review,'JSON'))
  assert.deepEqual(reviewed.nodes,draft.nodes)
  assert.deepEqual(reviewed.edges,draft.edges)
  assert.doesNotMatch(JSON.stringify(reviewed),/Team A\./)
  assert.deepEqual(calls,[])
  await button(review,'Run in chat').click()
  await page.locator('main[data-page=chat] #content').getByText('Review ready.',{exact:true}).first().waitFor()
  const path=(first)=>'Workflow path: #1 human → #2 luma → #3 machine → '+
    (first?'[#4 phase] → #5 phase':'#4 phase → [#5 phase]')+' → #6 result\nComplete only the bracketed step. Luma handles the next handoff.\n\n'
  const shared='Focus on decisions.\nTeam A.\n\n'
  assert.deepEqual(calls,[
    {selectedMachine:'mac',delegated:true,goal:path(true)+shared+'Check the agenda.\nSeparate decisions from requests.',previousMessages:''},
    {selectedMachine:'mac',delegated:true,goal:path(false)+shared+'Use verified items\nRetain the original order.\nSummarize the decisions.',previousMessages:'Previous result: Agenda checked.'}
  ])
  assert.deepEqual(errors,[])
  console.log('Desktop workflow passed. Saved diagram, two ordered phases, label, previous result, chat and narrow layout.')
}finally{
  await browser.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}
