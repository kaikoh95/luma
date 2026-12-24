// One disposable owner notebook seen from a local dashboard and its linked,
// encrypted workspace. No real files, models or network accounts are used.
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

// Exercise the same reader against the local and portal PDF workers. No
// attachment is fetched until it is chosen, even when a writer is available.
async function checkExcerpts(page,pdf){
  const data=await page.evaluate(async pdf=>{
    const {noteAttachments}=await import('/note-attachments.js')
    const host=document.createElement('div')
    document.body.append(host)
    const files=[],reads=[],content=new Map()
    async function fixture(name,mime,bytes){
      const id=crypto.randomUUID(),size=bytes.length
      const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
        n=>n.toString(16).padStart(2,'0')).join('')
      const file={name,id,size,mime,fingerprint}
      files.push(file)
      content.set(id,bytes)
      return file
    }
    const encode=value=>new TextEncoder().encode(value)
    const text=await fixture('Test.md','application/octet-stream',encode('Review only this paragraph.'))
    const paper=await fixture('Test.pdf','application/pdf',Uint8Array.from(atob(pdf),c=>c.charCodeAt(0)))
    const audio=await fixture('Voice.mp3','audio/mpeg',encode('Private recording bytes'))
    const bad=await fixture('Broken.txt','text/plain',Uint8Array.of(0xff))
    let resolve
    const chosen=new Promise(done=>{resolve=done})
    const reader=noteAttachments(host,{list:()=>files,ask:resolve,request:async({action,fileId:id,offset})=>{
      if(action!=='read') throw Error()
      reads.push(id)
      const chunk=content.get(id).slice(offset,offset+2048)
      return {id,offset,bytes:btoa(String.fromCharCode(...chunk))}
    }})
    try{
      const initial=reads.length
      host.querySelector('button.nf-ask').click()
      const selected=await chosen,first=reads.slice()
      const documentText=await reader.excerpt(paper)
      const metadata=await reader.excerpt(audio)
      const invalid=await reader.excerpt(bad).then(()=>false,()=>true)
      const before=selected.valid()
      files.shift()
      paper.fingerprint='0'.repeat(64)
      const modified=await reader.excerpt(paper).then(()=>false,()=>true)
      return {initial,first:first.length===1 && first[0]===text.id,selected:selected.text,before,after:selected.valid(),
        document:documentText.text,metadata:metadata.text,readMedia:reads.includes(audio.id),invalid,modified}
    }finally{reader.dispose();host.remove()}
  },pdf.toString('base64'))
  assert.equal(data.initial,0)
  assert(data.first && data.before && !data.after && data.invalid && data.modified)
  assert.equal(data.selected,'Review only this paragraph.')
  assert.match(data.document,/Field trip agenda/)
  assert.match(data.metadata,/File details only/)
  assert(!data.readMedia && !data.metadata.includes('Private recording bytes'))
}

const picture={name:'Luma.png',mimeType:'image/png',buffer:readFileSync(new URL('../web/favicon.png',import.meta.url))}
const text={name:'Notes.txt',mimeType:'text/plain',buffer:Buffer.from('Do not insert this text into the note.')}
const large={name:'A long file name for a mobile workspace '.repeat(3)+'資料.bin',mimeType:'application/octet-stream',
  buffer:randomBytes(384*1024+100)}
const shot=async(page,name)=>{
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,'note-files-'+name+'.png')})
}
async function choose(page,via,files){
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),via()])
  assert(chooser.isMultiple())
  assert(await chooser.element().evaluate(el=>el.matches('.ne-body > input.ne-attach[type=file]')))
  await chooser.setFiles(files)
}
async function checkLayout(root){
  const files=root.locator('.ne-files')
  assert(await files.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
    [...el.querySelectorAll('.nf-row')].every(row=>row.getBoundingClientRect().right<=innerWidth+1)))
}
async function download(scope,entry,file){
  const row=scope.locator('.nf-row').filter({hasText:file.name})
  const link=row.locator('a[data-note-file][download]')
  if(!await link.isVisible()) await row.locator('button.nf-load').click()
  await link.waitFor()
  assert.equal(await link.getAttribute('data-note-file'),entry.id)
  assert.equal(await link.getAttribute('download'),entry.name)
  assert.match(await link.getAttribute('href'),/^blob:/)
  const [result]=await Promise.all([scope.page().waitForEvent('download'),link.click()])
  assert.equal(result.suggestedFilename(),entry.name)
  assert.deepEqual(readFileSync(await result.path()),file.buffer)
  await result.delete()
}

await portalFixture(async({page,hub,cloud,local,history,settled})=>{
  const desktop=await page.context().browser().newPage({viewport:{width:1280,height:850},reducedMotion:'reduce'})
  const calls=[],errors=[],revision=history().revision
  cloud.services.metrics.install(async input=>{calls.push(input);throw Error('Unexpected AI request')})
  let uploads=0
  page.on('request',req=>{
    if(req.url()===site+'/api/tasks' && req.method()==='POST' && req.postDataJSON().op==='noteFile') uploads++
  })
  desktop.on('pageerror',error=>errors.push(error.message))
  desktop.setDefaultTimeout(6000)
  await desktop.route('**/*',route=>new URL(route.request().url()).origin===local.origin?route.continue():route.abort())
  const title='Weekend field trip'
  await withKey(desktop,local.token)
  await desktop.goto(local.origin+'/')
  await desktop.waitForSelector('#target svg')
  await desktop.locator('[data-do=notes]:visible').first().click()
  await desktop.locator('[data-do=edit-note]:visible').first().click()
  const editor=desktop.locator('.note-page .note-editor')
  const details='Meet at the trailhead'
  await editor.locator('.ne-rich').fill(title+'\n'+details)
  await editor.locator('.ne-rich').evaluate(el=>{
    const sel=getSelection()
    sel.collapse(el.firstElementChild.firstChild,el.firstElementChild.textContent.length)
  })
  await choose(desktop,()=>editor.locator('.ne-tools [data-ne-attach]').click(),[picture,text])
  await editor.locator('.nf-row .nf-remove').nth(1).waitFor()
  const saved=()=>hub.data.notes[0]
  const stored=file=>saved().attachments.find(row=>row.name===file.name)
  assert.equal(saved().text,title+'\n'+details)
  assert.equal(stored(picture).anchor,title.length)
  const betweenLines=async scope=>scope.evaluate(root=>{
    const lines=root.querySelectorAll('.ne-line')
    const first=lines[0].getBoundingClientRect(),last=lines[1].getBoundingClientRect()
    const files=[...root.querySelectorAll('.nf-row')].map(row=>row.getBoundingClientRect())
    return files.length===2 && first.bottom<=files[0].top && files[0].bottom<=files[1].top && files[1].bottom<=last.top
  })
  await editor.locator('.nf-row').first().evaluate(()=>new Promise(requestAnimationFrame))
  assert(await betweenLines(editor),'Both files sit inside the editor after the chosen line')
  assert.equal(await editor.locator('.ne-rich').textContent(),title+details,'File actions stay out of the editable text')
  assert.equal(saved().attachments.length,2)
  assert.equal(stored(picture).kind,'image')
  assert.equal(stored(text).mime,'text/plain')
  await checkLayout(editor)
  await shot(desktop,'desktop')
  await editor.locator('.ne-save').click()
  await desktop.locator('main .nl-card').waitFor()
  await page.emulateMedia({colorScheme:'dark'})
  await page.setViewportSize({width:375,height:790})
  await page.goto(site+'/workspace/notes')
  await settled()
  await page.locator('#organizer .nl-card .nl-body').click()
  const preview=page.locator('.nl-preview[open]')
  await preview.locator('.nf-row').first().waitFor()
  assert(await betweenLines(preview),'Reading in another workspace preserves placement')
  await preview.locator('.nf-row').filter({hasText:picture.name}).locator('button.nf-load').click()
  await preview.locator('img.nf-preview').evaluate(image=>image.decode())
  await download(preview,stored(text),text)
  await shot(page,'preview')
  await preview.getByRole('button',{name:'Edit note'}).click()
  const remote=page.locator('.note-page .note-editor')
  assert(await betweenLines(remote),'Reopening from the portal keeps each position')
  await remote.locator('.ne-rich').fill(title+' update')
  await page.keyboard.press('End')
  // Arm Chromium's chooser interception before the command starts. Enter
  // synchronously clicks the hidden input while the gesture is still trusted.
  await choose(page,async()=>{
    await page.keyboard.type(' /attach')
    await remote.locator('[data-command=attach][aria-selected=true]').waitFor()
    await page.keyboard.press('Enter')
  },[large])
  await remote.locator('.nf-row .nf-remove').nth(2).waitFor()
  assert.equal(uploads,1)
  assert.equal(saved().attachments.length,3)
  assert.equal(saved().text.trim(),title+' update')
  await page.setViewportSize({width:320,height:740})
  await checkLayout(remote)
  await shot(page,'portal-320')
  await remote.locator('.ne-save').click()
  await page.locator('#organizer .nl-card').waitFor()

  await desktop.reload()
  await desktop.locator('main .nl-card .nl-body').click()
  await desktop.locator('.nl-preview[open]').getByRole('button',{name:'Edit note'}).click()
  const entry=stored(large)
  await download(editor,entry,large)
  const row=editor.locator('.nf-row').filter({hasText:large.name})
  await row.locator('.nf-remove').click()
  assert(existsSync(join(hub.noteFiles.root,entry.id)))
  await row.locator('.nf-confirm').click()
  await row.waitFor({state:'detached'})
  assert(existsSync(join(hub.noteFiles.root,entry.id)),'Keep the published file until publishing the removal')
  assert.equal(saved().attachments.length,2)
  // The last text can be cleared while keeping the note and its files.
  const prior=saved().id
  await editor.locator('.ne-rich').fill('')
  await editor.locator('.ne-save').click()
  await desktop.locator('main .nl-card .nl-body').filter({hasText:'Untitled'}).waitFor()
  assert.equal(saved().text,'')
  assert(!existsSync(join(hub.noteFiles.root,entry.id)),'Release the removed file after publication')
  assert.equal(saved().id,prior)
  assert.equal(saved().attachments.length,2)
  await page.reload()
  await page.locator('#organizer .nl-card .nl-body').filter({hasText:'Untitled'}).click()
  await preview.locator('.nf-row').first().waitFor()
  await preview.getByRole('button',{name:'Edit note'}).click()
  assert.equal(await remote.locator('.ne-draft').inputValue(),'')
  assert(await remote.locator('.ne-save').isEnabled())
  await remote.locator('.ne-rich').fill('Changes')
  await remote.locator('.ne-rich').press('Control+s')
  await remote.locator('.ne-sync').filter({hasText:/^Draft saved$/}).waitFor()
  assert.equal(saved().text,'Changes')
  await remote.locator('.ne-rich').fill('')
  await remote.locator('.ne-sync').filter({hasText:/^Draft saved$/}).waitFor()
  assert.equal(saved().text,'')
  await remote.locator('.ne-save').click()

  // A fresh blank draft cannot be saved by accident. Adding a file is
  // deliberate, and produces a note with empty text and a stable ID.
  await page.locator('#new-note').click()
  await remote.locator('.ne-rich').waitFor()
  assert(await remote.locator('.ne-save').isDisabled())
  await remote.locator('.ne-rich').press('Control+s')
  assert.equal(hub.data.notes.length,1)
  await choose(page,()=>remote.locator('.ne-tools [data-ne-attach]').click(),[picture,text])
  await remote.locator('.nf-row .nf-remove').nth(1).waitFor()
  assert.equal(hub.data.notes.length,2)
  assert.notEqual(saved().id,prior)
  assert.equal(saved().text,'')
  assert.equal(await remote.locator('.ne-draft').inputValue(),'')
  assert.equal(page.url(),site+'/workspace/notes/'+saved().id)
  assert(await remote.locator('.ne-save').isEnabled())
  await remote.locator('.ne-save').click()
  await page.locator('#organizer .nl-card .nl-body').filter({hasText:'Untitled'}).nth(1).waitFor()
  // Once the first text save succeeds, this editor can also save a plain
  // empty note without needing to leave and reopen it.
  await page.locator('#new-note').click()
  await remote.locator('.ne-rich').fill('Temporary title')
  await remote.locator('.ne-rich').press('Control+s')
  await remote.locator('.ne-sync').filter({hasText:/^Draft saved$/}).waitFor()
  const emptyId=saved().id
  await remote.locator('.ne-rich').fill('')
  await remote.locator('.ne-save').click()
  await page.locator('#organizer .nl-card .nl-body').filter({hasText:'Untitled'}).nth(2).waitFor()
  assert.equal(saved().id,emptyId)
  assert.equal(saved().text,'')
  assert.equal(saved().attachments,undefined)
  // Import two recordings on a phone-sized portal, then reopen them on desktop.
  await page.locator('#new-note').click()
  await remote.locator('.ne-rich').fill('Two recordings')
  await choose(page,()=>remote.locator('.ne-tools [data-ne-attach]').click(),[
    {name:'Meeting.m4a',mimeType:'audio/mp4',buffer:Buffer.from('voice')},
    {name:'Screen.mp4',mimeType:'video/mp4',buffer:Buffer.from('display')}
  ])
  await remote.locator('.nf-transcript').nth(1).waitFor()
  for(const [index,text] of ['Meeting words','Screen words'].entries()){
    const block=remote.locator('.nf-row').nth(index)
    await block.locator('summary').click()
    await block.locator('.nf-speech').fill(text)
    await block.locator('.nf-save').click()
    await block.locator('.nf-feedback').filter({hasText:'Saved'}).waitFor()
  }
  await checkLayout(remote)
  await shot(page,'transcripts')
  await remote.locator('.ne-save').click()
  await page.locator('#organizer .nl-card').first().waitFor()
  await desktop.reload()
  await desktop.locator('main .nl-card .nl-body').filter({hasText:'Two recordings'}).click()
  for(const [index,text] of ['Meeting words','Screen words'].entries()){
    const block=desktop.locator('.nl-preview[open] .nf-row').nth(index)
    await block.locator('summary').click()
    await block.locator('.nf-speech:enabled').waitFor()
    assert.equal(await block.locator('.nf-speech').inputValue(),text)
  }
  // Real browser encoder, synthetic microphone. No physical device permissions.
  await page.evaluate(()=>{
    navigator.mediaDevices.getUserMedia=async()=>{
      const context=new AudioContext()
      const tone=context.createOscillator(),out=context.createMediaStreamDestination()
      tone.connect(out)
      tone.start()
      await context.resume()
      return out.stream
    }
  })
  await page.locator('#new-note').click()
  for(let index=0;index<2;index++){
    await remote.locator('.ne-rich').focus()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/record audio')
    await page.getByRole('option',{name:'Record audio',exact:true}).click()
    await remote.locator('[data-nr=consent]').check()
    await remote.locator('[data-nr=start]').click()
    await remote.locator('[data-nr=stop]').waitFor()
    await page.waitForTimeout(400)
    await remote.locator('[data-nr=stop]').click()
    await remote.locator('.nr-transcript textarea').fill('Voice '+index)
    await remote.locator('[data-nr=attach]').click()
    await remote.locator('.nf-row').nth(index).waitFor()
    await remote.locator('.note-recorder').waitFor({state:'hidden'})
  }
  assert.equal(saved().attachments.length,2)
  assert.notEqual(saved().attachments[0].id,saved().attachments[1].id)
  await remote.locator('.ne-save').click()
  const paper=await desktop.context().browser().newPage()
  await paper.setContent('<p>Field trip agenda</p>')
  const pdf=await paper.pdf()
  await paper.close()
  await page.route('**/pdf-*.js',r=>r.fulfill({path:'site/node_modules/pdfjs-dist/build/pdf'+
    (r.request().url().endsWith('worker.js')?'.worker':'')+'.min.mjs',contentType:'text/javascript'}))
  for(const context of [desktop,page]) await checkExcerpts(context,pdf)
  assert.equal(history().revision,revision)
  assert.deepEqual(calls,[])
  assert.deepEqual(errors,[])
  await desktop.close()
})
console.log('Passed note attachments across the desktop and encrypted portal, previews, downloads and confirmed removal.')
