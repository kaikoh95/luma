// All requests intercepted. Exercise both preview paths with synthetic
// files and an encrypted chat receipt, without a model or real devices.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({hub,cloud,web,page,chats,chatId,turnId,open,refresh,settled,history})=>{
  const fixture=(name,text)=>({name,text,size:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex')})
  const text=fixture('Café notes.md','Private raw text <script>only in preview</script>')
  const table=fixture('Weekly update.csv','Who,Value\nMira,401\nOmar,202\n')
  const files=[text,table].map(({text,...meta})=>meta)
  await chats.append(chatId,{role:'assistant',turnId,text:'Files ready.'})
  const calls=[],state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  let changed=false,hold,member=false,screen=false
  const agent={name:'Model',enabled:true,provider:'current',external:true,canConfigure:true,revision:randomUUID()}
  const turn={chatId,turnId,target:'mac',state:'complete',updatedAt:new Date().toISOString(),hadAgent:true,
    agent:{provider:'Model',steps:[],files}}
  cloud.services.assistance.status=()=>screen?{available:true,session:{id:'fixture',sender:web.id}}:{available:false}
  hub.ai.info=()=>({name:'Screen model',enabled:true,local:false})
  hub.state=id=>{
    const s=state(id)
    if(id===web.id){
      if(member) s.account={...s.account,role:'member'}
      s.agent={...agent}
      s.canThink=true
      s.chatSessions=[turn]
    }
    return s
  }
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op!=='state') calls.push([op,data])
    if(op==='agent'){
      assert.equal(self,web.id)
      if(data.op==='read') return [text,table].find(f=>f.name===data.name)
      if(data.op==='files'){
        if(hold) await hold.promise
        return {files:changed?files.map(f=>({...f,sha256:'0'.repeat(64)})):files}
      }
    }
    if(op==='ask') throw Error('No file question should be sent.')
    return handle(self,request,signal)
  }
  const editor=page.locator('#text'),preview=page.locator('#agent-preview'),hint=page.locator('#agent-file-hint')
  const ask=preview.getByRole('button',{name:'Ask Agent',exact:true})
  const inline=page.locator('#agent-log .agent-file').filter({hasText:text.name})
  const selection=()=>editor.evaluate(e=>[e.value,e.value.slice(e.selectionStart,e.selectionEnd),e.selectionDirection])
  const summary='Summarize its main points in this chat.'
  const prompt=file=>'Read the chat file "'+file.name+'" as data. '+summary
  const noDisclosure=async()=>{
    assert(await page.isHidden('#external-model'))
    assert.equal(await page.textContent('#external-model'),'')
    assert.doesNotMatch(await editor.getAttribute('aria-describedby')||'',/external-model/)
  }
  const checkDraft=async file=>{
    await page.locator('#text:focus').waitFor()
    assert.equal(await page.locator('#agent-mode').count(),0)
    assert.equal(await page.locator('dialog[open]').count(),0)
    assert.deepEqual((await selection()).slice(0,2),[prompt(file),summary])
    await noDisclosure()
    assert.equal(await page.inputValue('#target'),'mac')
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const saved=history().revision
  await noDisclosure()
  await editor.fill('Control Mac: next')
  assert(await page.isVisible('#external-model'))
  assert.match(await page.textContent('#external-model'),/Screen model can receive screen instructions/)
  assert.match(await editor.getAttribute('aria-describedby'),/external-model/)
  await editor.fill('Keep this draft')
  await noDisclosure()
  await editor.evaluate(el=>el.setSelectionRange(0,4,'backward'))
  await inline.click()
  await hint.filter({hasText:'composer'}).waitFor()
  assert(await ask.isDisabled())
  await ask.press('Enter')
  assert.deepEqual(await selection(),['Keep this draft','Keep','backward'])
  await noDisclosure()
  assert.equal(calls.length,1)
  await page.keyboard.press('Escape')
  await editor.fill('')
  await inline.click()
  changed=true
  await ask.press('Enter')
  await hint.filter({hasText:'file changed'}).waitFor()
  assert.equal(await editor.inputValue(),'')
  await noDisclosure()
  changed=false
  hold=Promise.withResolvers()
  await ask.click()
  await page.waitForSelector('#agent-ask-file[aria-busy=true]')
  await page.keyboard.press('Escape')
  hold.resolve()
  hold=null
  await preview.waitFor({state:'hidden'})
  await inline.click()
  // A turn can become active in another tab between preview and Ask.
  turn.state='running'
  await ask.click()
  await hint.filter({hasText:'completed reply'}).waitFor()
  assert.equal(await editor.inputValue(),'')
  await noDisclosure()
  await page.keyboard.press('Escape')
  turn.state='complete'
  turn.agent.resume=true
  await refresh()
  await inline.click()
  await hint.filter({hasText:'follow-up'}).waitFor()
  assert(await ask.isDisabled())
  await page.keyboard.press('Escape')
  delete turn.agent.resume
  screen=true
  await refresh()
  await inline.click()
  await hint.filter({hasText:'screen assistance'}).waitFor()
  assert(await ask.isDisabled())
  await page.keyboard.press('Escape')
  screen=false
  await refresh()
  await inline.click()
  await ask.press('Enter')
  await checkDraft(text)
  await page.keyboard.type('What are the key decisions?')
  assert.equal(await editor.inputValue(),prompt(text).replace(summary,'What are the key decisions?'))
  await editor.fill('')

  // A subsequent ordinary Chat reply keeps files available. The question
  // refers to the whole original file regardless of the table view.
  delete turn.agent
  await refresh()
  await page.setViewportSize({width:320,height:630})
  const library=async()=>{
    await page.click('#ask .la-more[aria-haspopup=menu]')
    await page.click('#chat-files')
    await page.locator('#chat-file-list button').filter({hasText:table.name}).click()
    await preview.locator('table tbody tr').first().waitFor()
  }
  await library()
  await preview.getByRole('searchbox',{name:'Search rows'}).fill('Mira')
  assert.equal(await preview.locator('tbody tr').count(),1)
  assert(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  assert.deepEqual(await preview.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  await ask.click()
  await checkDraft(table)
  await editor.fill('')
  await library()
  member=true
  await ask.click()
  await preview.waitFor({state:'hidden'})
  assert(await page.locator('#chat-file-dialog').isHidden())
  assert.equal(await editor.inputValue(),'')
  assert.equal(await page.textContent('#agent-text'),'')
  assert.equal(history().revision,saved)
  for(const [op,data] of calls){
    assert.equal(op,'agent')
    assert(['files','read'].includes(data.op))
    assert.deepEqual(data,{chatId,op:data.op,...(data.op==='read'?{name:data.name}:{})})
  }
  console.log('Portal Ask Agent passed text, table, draft, active turn, changed file, access, cancellation, 320px and keyboard checks.')
})
