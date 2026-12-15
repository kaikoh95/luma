// This module is loaded only by the local coordinator dashboard. Discovery,
// connector registration and every file read require a separate user action.
import {fileList,previewTable,verifyFile,validFile,prepareImport,importRequest,verifyImport,agentChecks} from './agent-files.js'
import {agentRouting,agentRoutes,orderedProviders,providerLabel} from './agent-routing.js'
const groups={Workspace:'File',Analysis:'LineChart',Machines:'Laptop',Coordinator:'Layers3'}
const connector=tool=>tool.id.startsWith('mcp.')
const welcomeKey='luma.agent.intro.v1'
const count=(n,label)=>n+' '+label+(n===1?'':'s')
const numeric=n=>Number.isSafeInteger(n) && n>=0?n:0
const digits=new Intl.NumberFormat()
const usd=precision=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:precision})
const shortUSD=usd(6),exactUSD=usd(12)
function modelTime(ms){
  if(ms<1000) return ms+' ms'
  if(ms<60000) return (ms/1000).toFixed(1)+' s'
  if(ms>=3600000) return Math.floor(ms/3600000)+' hr '+Math.floor(ms%3600000/60000)+' min'
  return Math.floor(ms/60000)+' min '+Math.floor(ms%60000/1000)+' s'
}
const authorized=tools=>new Set(Array.isArray(tools)?tools.filter(id=>typeof id==='string' && id.startsWith('mcp.')):[])
function agentLabel(a){
  return [a.name||'Agent',a.external?'External':'',a.modelLed || a.autoSteps?'Automatic':''].filter(Boolean).join(' · ')
}
const detectedOnly=p=>p?.kind==='cli' && p.detected && !p.available
const providerStatus=p=>detectedOnly(p)?'Detected only':p?.available?'Available':'Unavailable'
// The model-facing descriptions include argument syntax. Show the person
// granting access what each tool can read or change in their workspace.
const permissions={
  'files.list':'See the names, sizes and checksums of files in this chat.',
  'files.write':'Create or replace .txt, .md, .json and .csv files up to 64 KiB each.',
  'files.edit':'Replace one matching passage in a file.',
  'files.read':'Read the contents of a file one section at a time.',
  'files.search':'Find matching lines across this chat’s files.',
  'files.verify':'Check that a file matches its recorded checksum.',
  'math.calculate':'Calculate with decimals, parentheses, powers and remainders.',
  'data.query':'Read, filter, sort, group and summarize CSV or JSON tables. Can save results as a new table.',
  'machines.act':'Request a supported action on a permitted machine. Review new proposals before they run.'
}
const description=tool=>permissions[tool.id] || (tool.description||'').replace(/^\{[^}]*\}\s*/,'').replace(/\s*\{[^}]*\}$/,'')
function loopback(value){
  const match=/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):([0-9]{4,5})(?:\/[a-z0-9_./-]*)?$/i.exec(value)
  return match && +match[1]>=1024 && +match[1]<=65535 && !value.includes('..')
}
function browserDownload(name,text){
  const href=URL.createObjectURL(new Blob([text],{type:'application/octet-stream'}))
  const link=document.createElement('a')
  link.download=name
  link.href=href
  link.click()
  setTimeout(()=>URL.revokeObjectURL(href),30000)
}

export function agentPanel({state,api,esc,icon,button,small,deviceName,modal,dialog,close,refresh,copy,toast,$,chat,scope,online,fileDraft}){
  async function download(name,text,valid){
    const bridge=window.webkit?.messageHandlers?.lumaMedia
    if(!bridge) return browserDownload(name,text)
    try{
      if(await bridge.postMessage({op:'saveArtifact',name,text}) && valid()){
        toast('File saved')
        if(dialog.open) $('#modal-error').classList.add('copy-ok')
      }
    }catch{if(valid()) toast('Couldn’t save this file. Open the preview to copy its text.')}
  }
  const mayConfigure=()=>{
    const s=state()
    return s.self==='mac' && s.account?.id==='owner' && (!s.account.role || s.account.role==='owner') &&
      !!s.agent && s.agent.canConfigure!==false
  }
  let dismissed=false,settingsScope
  try{dismissed=localStorage.getItem(welcomeKey)==='1'}catch{}
  function dismiss(){
    dismissed=true
    $('#agent-intro').hidden=true
    try{localStorage.setItem(welcomeKey,'1')}catch{}
  }
  function controls(mode,home){
    const a=state().agent
    const toggle=$('#agent-toggle')
    toggle.hidden=!a
    toggle.setAttribute('aria-pressed',String(mode))
    toggle.title=!a?.enabled?'Set up Agent':mode?'Return to regular chat':'Use Agent in this chat'
    $('#agent-intro').hidden=!a || dismissed || !home || mode
    $('#agent-context').hidden=!mode
    if(mode){
      const label=agentLabel(a)
      if($('#agent-config-label').textContent!==label){
        $('#agent-config-label').textContent=label
        $('#agent-context').title='Agent settings · '+label
      }
    }
  }
  function settingsEntry(){
    const a=state().agent
    if(!mayConfigure()) return ''
    const label='Models by feature · '+(a.enabled?agentLabel(a):'Discover the AI on this computer')
    return `<button data-do="agent-setup" class="agent-settings">${icon('Layers3')}<span>Agent settings<small>${esc(label)}</small></span>${icon('ChevronRight')}</button>`
  }
  function usageInfo(m){
    if(!m || !Number.isSafeInteger(m.calls) || m.calls<0) return null
    const n=key=>numeric(m[key]),format=value=>digits.format(value)
    const total=n('input')+n('output'),missing=n('missingUsage'),unknown=n('unpriced')
    const estimated=Math.max(0,m.calls+n('unavailable')-n('measured')-missing)
    const tokens=missing && !total?'Tokens unknown':
      (estimated?'~':'')+format(total)+(total===1?' token':' tokens')+(missing?' + unknown':'')
    const cost=Number.isFinite(m.cost) && m.cost>=0?m.cost:null
    const priced=cost!==null && (!unknown || n('external')>unknown)
    const shortCost=!priced?'Cost unknown':(cost>0 && cost<1e-6?'Under $0.000001':
      (n('external')>unknown+n('reportedCosts')?'~':'')+shortUSD.format(cost))+(unknown?' + unknown':'')
    const noCalls=!m.calls && !missing && !n('failed') && !unknown
    return {n,format,total,missing,unknown,estimated,tokens,cost,priced,shortCost,noCalls}
  }
  // This is the turn's own snapshot. A chat can contain several unrelated runs.
  function runUsage(msg,index){
    const a=msg.agent,m=a.usage
    const usage=usageInfo(m)
    if(!usage) return ''
    const {n,format,total,missing,unknown,estimated,tokens,cost,priced,shortCost,noCalls}=usage
    const live=['sending','checking','queued','running','waiting'].includes(msg.phase)
    const rounds=numeric(a.rounds)
    const interrupted=['stopped','failed'].includes(msg.phase)
    const summary=noCalls?(live?'No completed calls yet':interrupted?'No completed calls recorded':'No model calls'):
      tokens+' · '+shortCost+' · '+modelTime(n('ms'))+' model time'
    const metric=(title,value)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`
    const source=[n('measured') && format(n('measured'))+' reported',estimated && format(estimated)+' estimated',
      missing && format(missing)+' missing'].filter(Boolean).join(' · ')
    const price=noCalls && (live || interrupted)?(live?'Pending':'Unknown'):
      priced?(cost>0 && cost<1e-12?'Under $0.000000000001':exactUSD.format(cost)):'Unknown'
    return `<details class="agent-usage" data-key="run-usage-${esc(msg.turnId||index)}">
      <summary><span>${live?'Usage so far':'Run usage'}</span><span>${summary}</span>${icon('ChevronDown')}</summary>
      <dl>
        ${metric('Model calls',format(m.calls))}${metric('External attempts',format(n('external')))}${metric('Failed attempts',format(n('failed')))}
        ${n('unavailable')?metric('Unavailable',format(n('unavailable'))):''}
        ${metric('Input tokens',missing && !total?'Unknown':format(n('input')))}${metric('Output tokens',missing && !total?'Unknown':format(n('output')))}
        ${metric('Model time',format(n('ms'))+' ms')}
        ${!live && Number.isSafeInteger(a.elapsedMs) && a.elapsedMs>=0?metric('Total run time',modelTime(a.elapsedMs)):''}
        ${!live && Number.isSafeInteger(a.inputWaitMs) && a.inputWaitMs>0 && Number.isSafeInteger(a.elapsedMs) &&
          a.inputWaitMs<=a.elapsedMs?metric('Waiting for your input',modelTime(a.inputWaitMs)):''}
        ${metric('Cached input',format(n('cached')))}${metric('Cache-write tokens',format(n('cacheWrite')))}
        ${n('reportedCosts') && Number.isFinite(m.reportedUSD)?metric('Provider-reported USD · included',exactUSD.format(m.reportedUSD)):''}
        ${metric(unknown && priced?'Subtotal · USD':'API cost · USD',price)}
      </dl>
      ${rounds?`<p>${count(rounds,'planning round')}</p>`:''}
      ${source?`<p>Token counts by call · ${source}</p>`:''}
      ${n('cached') || n('cacheWrite')?'<p>Input includes cache reads and writes.</p>':''}
      ${unknown?`<p>Cost unknown for ${count(unknown,'external attempt')}.</p>`:''}
      ${interrupted?'<p>Only recorded usage is shown. A provider may still report or bill for interrupted work.</p>':''}
      ${n('external') && priced?'<p>Reported costs and estimates may differ from your bill.</p>':''}
    </details>`
  }
  function trace(msg,index,latestFiles,outputs){
    const a=msg.agent
    if(!a) return ''
    // The receipt keeps recent activity, including any pending approval.
    const steps=(Array.isArray(a.steps)?a.steps:[]).slice(-32)
    const files=(Array.isArray(a.files)?a.files:[]).slice(0,16)
    const usage=runUsage(msg,index)
    const checks=agentChecks(a.checks)?.outerHTML||''
    if(!steps.length && !files.length && !usage) return checks
    const total=Math.max(numeric(a.stepCount),steps.length)
    const progress=total?count(total,'step'):count(numeric(a.rounds),'round')
    const badges={done:['CircleCheck','Done'],failed:['CircleAlert','Failed'],running:['RefreshCw','Running']}
    const step=s=>{
      const phase=Object.hasOwn(badges,s?.state)?s.state:'running'
      const [symbol,label]=badges[phase]
      return `<li class="${phase}">${icon(symbol,phase==='running'?'spin':'')}<div>
        <div class="agent-line"><span class="sr-agent">${label} · </span><span dir="auto">${esc(s?.title||label)}</span>${s?.target?`<span class="agent-machine">${icon('Monitor')}${deviceName(s.target)}</span>`:''}</div>
        ${s?.detail?`<p dir="auto">${esc(s.detail)}</p>`:''}</div></li>`
    }
    const file=(f,n)=>{
      if(!validFile(f)) return ''
      if(outputs===false || latestFiles.get(f.name)>index || outputs?.shown.has(f.name)) return ''
      const id=index+'/'+n
      return `<div class="agent-file">
        <button data-do="agent-open" data-id="${id}" title="Open file">${icon('File')}<span class="cut">${esc(f.name)}</span><small>${f.size<1024?f.size+' B':(f.size/1024).toFixed(1)+' KB'}</small></button>
        ${f.size?small('agent-copy','Copy','Copy file text',id):''}${small('agent-download','Download','Download file',id)}</div>`
    }
    const compact=outputs && msg.phase==='complete' && steps.every(s=>s?.state==='done')
    const earlier=compact?steps.length:steps.length>5?steps.length-3:0
    return `<section class="agent-trace" aria-label="Agent progress">
      <div class="agent-line">${icon('Layers3')}<strong>Agent</strong><span class="cut">${esc(a.provider)}</span><span class="flex"></span>${progress}</div>
      ${total>steps.length?`<p class="meta">Showing the latest ${count(steps.length,'step')} of ${total}.</p>`:''}
      ${earlier?`<details data-key="agent-${esc(msg.turnId)}"><summary>${compact?'Review steps':'Show '+earlier+' earlier steps'}</summary><ol>${steps.slice(0,earlier).map(step).join('')}</ol></details>`:''}
      ${earlier<steps.length?'<ol>'+steps.slice(earlier).map(step).join('')+'</ol>':''}
      ${files.map(file).join('')}${usage}</section>${checks}`
  }
  // Only an explicit click starts a list or read. A retained Agent turn keeps
  // the chat's files reachable after a normal reply or disabling Agent mode.
  let viewer
  function fileChat(){
    const thread=chat(),s=state()
    if(!thread?.items?.length || !s.self || !s.account?.id || !s.agent || s.agent.canConfigure===false ||
      (s.account.role && s.account.role!=='owner') || (thread.self && thread.self!==s.self)) return
    const self=s.devices?.find(d=>d.id===s.self)
    const row=s.chatSessions?.find(r=>r.chatId===thread.id)
    if(!self || self.shared || (self.accountId && self.accountId!==s.account.id) ||
      !row || (row.self && row.self!==s.self) || (row.accountId && row.accountId!==s.account.id)) return
    if(row.hadAgent || row.agent || thread.items.some(m=>m.agent)) return thread
  }
  function importTurn(thread){
    const s=state(),latest=thread.items.at(-1)
    if(s.agent?.canImport!==true || !s.agent.revision || s.agent.enabled!==true || s.account?.role!=='owner') return
    const row=s.chatSessions?.find(r=>r.chatId===thread.id)
    if(row?.state==='complete' && (row.agent || row.hadAgent) && row.turnId && row.turnId===latest?.turnId)
      return row.turnId
  }
  function releaseFiles(){
    viewer?.releaseTable?.()
    viewer?.root?.remove()
    viewer=null
  }
  function syncFiles(){
    if(settingsScope && dialog.open && $('#agent-config') && (scope()!==settingsScope || !mayConfigure())){
      close(false)
      $('#agent-config')?.remove()
      settingsScope=undefined
    }
    const button=$('#chat-files'),thread=fileChat()
    if(button.hidden===!!thread) button.hidden=!thread
    if(button.disabled===online()) button.disabled=!online()
    if(viewer && !viewer.live()){
      const showing=viewer.root?.isConnected && dialog.open
      const importing=viewer.importing
      releaseFiles()
      if(showing) close(false)
      if(showing && importing) toast('The chat or file access changed. Reopen Chat files to check the latest list.')
    }else{
      viewer?.syncImport?.()
      viewer?.syncQuestion?.()
    }
  }
  function startView(root,guard){
    const thread=fileChat(),binding=scope()
    if(!thread || !online()) throw Error('Reconnect and open this chat again.')
    const chatId=thread.id
    const view={thread,root,version:0,live:(version=view.version)=>viewer===view && version===view.version &&
      online() && binding===scope() && thread.id===chatId && fileChat()===thread && (!guard || guard()) &&
      (!view.importing || (view.importing===importTurn(thread) && view.revision===state().agent.revision)) &&
      (root?root.isConnected && dialog.open:!dialog.open)}
    viewer=view
    return view
  }
  // Only the filename goes into an ordinary, editable draft. The selected
  // task or an unsent message always wins over this convenience action.
  async function askAbout(view,file,button,valid,turnId,revision){
    const changed='This file or chat changed. Reopen Chat files and review the latest copy.'
    const fresh=()=>valid() && importTurn(view.thread)===turnId && state().agent?.revision===revision
    const status=$('#modal-error')
    if(!fresh()) return status.textContent=changed
    const reason=fileDraft(view.thread)
    if(reason) return status.textContent=reason
    button.disabled=true
    button.setAttribute('aria-busy','true')
    status.textContent='Checking the saved file…'
    try{
      await refresh(true)
      if(!fresh()) throw Error(changed)
      const result=await api('agent',{op:'files',chatId:view.thread.id},AbortSignal.timeout(15000))
      if(!fresh() || !fileList(result.files).some(f=>f.name===file.name && f.sha256===file.sha256 && f.size===file.size))
        throw Error(changed)
      const reason=fileDraft(view.thread,file.name)
      if(reason) status.textContent=reason
    }catch{
      if(valid()) status.textContent=changed
    }finally{
      if(valid()){
        button.removeAttribute('aria-busy')
        button.disabled=false
      }
    }
  }
  function preview(view,host,file,text,back){
    const revision=state().agent?.revision
    const turnId=text && revision && state().agent.enabled && view.thread.items.at(-1)?.turnId
    host.hidden=false
    host.innerHTML=`<section class="agent-preview">
      ${back?'<button class="file-back" type="button">'+icon('ChevronRight')+'Back to files</button>':''}
      <div class="agent-line">${icon('File')}<bdi>${esc(file.name)}</bdi></div>
      ${text?'<pre tabindex="0" dir="auto" aria-label="File contents"></pre>':'<p class="file-empty" tabindex="0">This file is empty.</p>'}
      <div class="row">
        <button class="btn" id="agent-copy-preview" ${text?'':'disabled'}>${icon('Copy')}Copy text</button>
        <button class="btn ${turnId?'':'primary'}" id="agent-download-preview">${icon('Download')}Download</button>
        ${turnId?'<button type="button" class="btn primary" id="agent-ask-preview" aria-describedby="agent-ask-hint">'+icon('Layers3')+'Ask Agent</button>':''}
      </div>
      ${turnId?'<p id="agent-ask-hint" class="meta">Prepare a question about the whole file. Review it before sending.</p>':''}</section>`
    const version=view.version,valid=()=>view.live(version) && !host.hidden
    const body=host.querySelector('pre,.file-empty')
    if(text){
      body.textContent=text
      view.releaseTable=previewTable(body,file.name)
    }
    if(back) host.querySelector('.file-back').onclick=()=>{
      if(!valid()) return
      view.version++
      view.syncQuestion=null
      view.releaseTable?.()
      view.releaseTable=null
      host.hidden=true
      host.replaceChildren()
      $('#modal-error').textContent=''
      back()
    }
    $('#agent-copy-preview').onclick=()=>copy(text,valid).catch(()=>{if(valid()) toast('Couldn’t copy the text.')})
    $('#agent-download-preview').onclick=()=>{if(valid()) download(file.name,text,valid)}
    if(turnId){
      const ask=$('#agent-ask-preview'),hint=$('#agent-ask-hint'),download=$('#agent-download-preview')
      // The user may start reading the file while the turn is still
      // running. Offer the action when this exact turn finishes.
      view.syncQuestion=()=>{
        if(!valid()) return
        const available=revision===state().agent?.revision && importTurn(view.thread)===turnId
        if(ask.hidden===available){
          ask.hidden=hint.hidden=!available
          download.classList.toggle('primary',!available)
        }
      }
      view.syncQuestion()
      ask.onclick=()=>{if(valid() && !ask.hidden && !ask.disabled) void askAbout(view,file,ask,valid,turnId,revision)}
    }
    dialog.scrollTop=0
    body.focus({preventScroll:true})
  }
  // Inline previews, the file viewer and exports use the same receipt check.
  // A new version with the same name never substitutes for these bytes.
  async function verifiedText(thread,file,signal){
    const deadline=AbortSignal.timeout(15000)
    const result=await api('agent',{op:'read',chatId:thread.id,name:file.name},signal?AbortSignal.any([deadline,signal]):deadline)
    return verifyFile(file,result)
  }
  function fileActions(file,index,n){
    const id=index+'/'+n,buttons=document.createElement('div')
    buttons.className='agent-file'
    buttons.innerHTML=`<button type="button" data-do="agent-open" data-id="${id}" aria-haspopup="dialog">${icon('File')}Open file</button>
      ${file.size?small('agent-copy','Copy','Copy file text',id):''}${small('agent-download','Download','Download file',id)}`
    return buttons
  }
  async function readFile(view,file,action,show){
    const version=++view.version,valid=()=>view.live(version)
    if(!valid() || !validFile(file)) return
    try{
      const text=await verifiedText(view.thread,file)
      if(!valid()) return
      if(action==='copy') await copy(text,valid)
      else if(action==='download') await download(file.name,text,valid)
      else show(text)
    }catch(error){
      if(valid()) toast(error.message||'Couldn’t open this file. Refresh Chat files and try again.')
    }
  }
  async function artifact(action,id){
    if(dialog.open) return
    const [i,n]=id.split('/').map(Number),thread=fileChat()
    const item=thread?.items[i],file=item?.agent?.files?.[n]
    if(!validFile(file)) throw Error('This file is no longer available.')
    const exact=()=>{
      const entry=item?.agent?.files?.[n]
      return item===thread.items[i] && entry?.name===file.name && entry.sha256===file.sha256 && entry.size===file.size &&
        !thread.items.slice(i+1).some(m=>Array.isArray(m.agent?.files) && m.agent.files.some(f=>f?.name===file.name))
    }
    const view=startView(null,exact)
    try{
      await readFile(view,file,action.slice(6),text=>{
        modal('File preview','<div id="inline-preview"></div>')
        const root=$('#inline-preview')
        preview(startView(root,exact),root,file,text)
      })
    }finally{if(viewer===view) releaseFiles()}
  }
  function chatFiles(){
    if(dialog.open || !online() || !fileChat()) return
    modal('Chat files',`<section id="chat-library" aria-label="Chat files">
      <div id="file-browser">
        <div class="file-filter">
          <input type="search" id="file-search" maxlength="96" autocomplete="off" spellcheck="false"
            placeholder="Search filenames" aria-label="Search filenames" aria-controls="file-list">
          <button type="button" class="btn" id="file-refresh">${icon('RefreshCw')}Refresh</button>
        </div>
        <div id="file-import" hidden>
          <button type="button" class="btn" id="file-add" aria-describedby="file-limits">${icon('Plus')}Add file</button>
          <span id="file-limits">UTF-8 text up to 16 KiB · TXT, MD, JSON or CSV.</span>
        </div>
        <div id="file-status" role="status" aria-atomic="true"></div>
        <ul id="file-list" aria-label="Files in this chat"></ul>
      </div>
      <div id="file-preview" hidden></div>
    </section>`)
    const view=startView($('#chat-library')),search=$('#file-search'),refresh=$('#file-refresh')
    const browser=$('#file-browser'),list=$('#file-list'),status=$('#file-status'),host=$('#file-preview')
    const add=$('#file-add'),entry=$('#file-import')
    let files,loading=false
    view.syncImport=()=>{
      const hidden=!files || !importTurn(view.thread)
      if(entry.hidden!==hidden) entry.hidden=hidden
    }
    async function manifest(){
      const result=await api('agent',{op:'files',chatId:view.thread.id},AbortSignal.timeout(15000))
      return fileList(result.files)
    }
    add.onclick=()=>{
      if(!view.live() || browser.hidden || !files || loading) return
      const turnId=importTurn(view.thread),chatId=view.thread.id
      if(!turnId) return
      const version=++view.version,valid=()=>view.live(version)
      view.importing=turnId
      view.revision=state().agent.revision
      entry.querySelector('input')?.remove()
      const input=document.createElement('input')
      input.type='file'
      input.accept='.txt,.md,.json,.csv'
      input.hidden=true
      entry.append(input)
      const back=()=>{
        view.version++
        view.importing=null
        host.replaceChildren()
        host.hidden=true
        browser.hidden=false
        view.syncImport()
        ;(entry.hidden?refresh:add).focus()
      }
      input.oncancel=()=>{
        input.remove()
        if(valid()) back()
      }
      input.onchange=async()=>{
        const selected=input.files[0]
        input.value=''
        input.remove()
        if(!valid()) return
        if(!selected) return back()
        $('#modal-error').textContent=''
        browser.hidden=true
        host.hidden=false
        host.innerHTML='<div role="status">Checking file…</div>'
        let prepared
        try{
          prepared=await prepareImport(selected)
        }catch(error){
          if(valid()){back();toast(error.message)}
          return
        }
        if(!valid()) return
        if(files.some(f=>f.name.toLowerCase()===prepared.name.toLowerCase())){
          back()
          return toast('This filename is already in use. Rename the file before adding it.')
        }
        if(files.length>=16 || files.reduce((total,file)=>total+file.size,prepared.size)>256*1024){
          back()
          return toast('This chat can hold up to 16 files and 256 KiB in total.')
        }
        host.innerHTML=`<section id="file-review" aria-labelledby="file-heading">
          <h3 id="file-heading" tabindex="-1">Add this file?</h3>
          <div class="file-summary">${icon('File')}<span><bdi>${esc(prepared.name)}</bdi><small>${count(prepared.size,'byte')}</small></span></div>
          <p id="file-warning">This saves a copy on the coordinator for this chat’s Agent. Future Agent tasks may send the contents to external providers. Avoid secrets.</p>
          <div class="row"><button class="btn" type="button" id="file-cancel">Cancel</button>
            <button class="btn primary" type="button" id="file-confirm" aria-describedby="file-warning">Add to chat</button></div>
          <div role="status" id="file-progress"></div>
        </section>`
        const confirm=$('#file-confirm'),cancel=$('#file-cancel'),progress=$('#file-progress')
        dialog.scrollTop=0
        $('#file-heading').focus({preventScroll:true})
        cancel.onclick=()=>{if(valid() && !cancel.disabled) back()}
        confirm.onclick=async()=>{
          if(!valid() || confirm.disabled) return
          cancel.disabled=confirm.disabled=true
          progress.textContent='Adding file…'
          try{
            const result=await api('agent',importRequest(prepared,chatId,turnId,view.revision),AbortSignal.timeout(15000))
            if(!valid()) return
            const receipt=verifyImport(prepared,result)
            const updated=await manifest()
            if(!valid()) return
            verifyImport(receipt,{file:updated.find(f=>f.name===receipt.name)})
            files=updated
            search.value=''
            draw()
            back()
            status.textContent='File added. '+status.textContent
          }catch(error){
            if(!valid()) return
            // The coordinator may already have the bytes. Never resubmit on a lost receipt.
            files=null
            list.replaceChildren()
            back()
            status.textContent=error.status===409?'The chat or file list changed. Refresh to check the latest files.':
              'Couldn’t confirm the copy. Refresh Chat files to check what was saved.'
          }
        }
      }
      input.click()
    }
    function draw(){
      const visible=fileList(files,search.value)
      status.textContent=!files.length?'No files in this chat yet.':!visible.length?'No filenames match this search.':
        (search.value.trim()?visible.length+' of ':'')+count(files.length,'file')+' · Saved on the coordinator'
      list.replaceChildren()
      for(const file of visible){
        const size=file.size<1024?count(file.size,'byte'):(file.size/1024).toFixed(1)+' KB'
        const row=document.createElement('li')
        const name=esc(file.name)
        row.innerHTML=`<button type="button" data-file="open" aria-label="Open ${name}, ${size}">${icon('File')}
            <span><bdi>${name}</bdi><small>${size}</small></span></button>
          <button type="button" class="icon" data-file="copy" aria-label="Copy text from ${name}" title="Copy text" ${file.size?'':'disabled'}>${icon('Copy')}</button>
          <button type="button" class="icon" data-file="download" aria-label="Download ${name}" title="Download">${icon('Download')}</button>`
        row.onclick=async e=>{
          const button=e.target.closest('button')
          if(!button || button.disabled || !row.isConnected || browser.hidden || !view.live()) return
          $('#modal-error').textContent=''
          row.setAttribute('aria-busy','true')
          await readFile(view,file,button.dataset.file,text=>{
            browser.hidden=true
            preview(view,host,file,text,()=>{browser.hidden=false;button.focus()})
          })
          row.removeAttribute('aria-busy')
        }
        list.append(row)
      }
    }
    async function load(){
      if(!view.live() || loading || browser.hidden) return
      const version=++view.version
      loading=true
      refresh.setAttribute('aria-disabled','true')
      $('#modal-error').textContent=''
      status.textContent='Loading files…'
      list.replaceChildren()
      files=null
      view.syncImport()
      try{
        const result=await manifest()
        if(!view.live(version)) return
        files=result
        draw()
        view.syncImport()
      }catch{
        if(view.live(version)) status.textContent='Couldn’t load a verified file list. Check the connection and refresh.'
      }finally{
        loading=false
        refresh.removeAttribute('aria-disabled')
      }
    }
    search.oninput=()=>{if(!browser.hidden && files && view.live()){view.version++;draw()}}
    search.onkeydown=e=>{
      if(e.key==='Escape' && search.value && !e.isComposing){
        e.preventDefault()
        search.value=''
        search.oninput()
      }
    }
    refresh.onclick=load
    search.focus()
    return load()
  }

  let checkPending=false
  async function setup(){
    if(!mayConfigure()) return toast('Open Agent settings on the owner’s coordinator.')
    dismiss()
    modal('Agent settings',`<section id="agent-config" aria-label="Agent setup"><p role="status">Loading tools…</p></section>`)
    const root=$('#agent-config')
    const binding=settingsScope=scope()
    const live=()=>dialog.open && root.isConnected && mayConfigure() && binding===scope()
    const get=id=>root.querySelector('#'+id)
    const all=selector=>Array.from(root.querySelectorAll(selector))
    let descriptor,checkVersion=0
    const selected=()=>all('[data-tool]:checked:not(:disabled)').map(el=>el.value)
    const provider=()=>descriptor.providers.find(c=>c.id===get('agent-provider').value)
    function options(){
      const enabled=get('agent-enabled').checked
      const allowed=new Set(selected())
      const tools=descriptor.catalog.filter(t=>t.available && (!connector(t) || allowed.has(t.id))).map(t=>t.id)
      return {enabled,provider:get('agent-provider').value,
        ...(enabled?{startInAgent:get('agent-start').checked}:{}),
        // Older coordinators require this unused compatibility field in automatic mode.
        tools,autoSteps:true,...(descriptor.modelLed===true?{}:{maxSteps:8})}
    }
    function counts(){
      const total=get('agent-connector-count')
      if(!total) return
      const saved=authorized(descriptor.tools)
      const changed=all('[data-tool]:not(:disabled)').some(el=>el.checked!==saved.has(el.value))
      const label=selected().length+' selected'+(changed?' · unsaved':'')
      if(total.textContent!==label) total.textContent=label
    }
    function checkReady(){
      const p=provider()
      return descriptor.canCheck===true && !!descriptor.revision && descriptor.enabled===true &&
        get('agent-enabled').checked && p?.available===true && p.id===descriptor.provider
    }
    function refreshCheck(){
      const button=get('agent-check')
      if(!button) return
      const ready=checkReady()
      button.hidden=get('agent-check-note').hidden=!ready
      get('agent-check-first').hidden=ready || !get('agent-enabled').checked || !provider()?.available
    }
    function forgetCheck(){
      checkVersion++
      get('agent-check-status')?.replaceChildren()
    }
    async function checkConnection(){
      if(!live() || root.inert || !checkReady()) return
      const button=get('agent-check'),status=get('agent-check-status')
      const show=(message,problem=false)=>{
        status.classList.toggle('problem',problem)
        status.textContent=message
      }
      if(checkPending) return show('A connection check is already running.',true)
      const revision=descriptor.revision,id=descriptor.provider,version=++checkVersion
      const current=()=>live() && version===checkVersion && button.isConnected && checkReady()
      checkPending=true
      button.disabled=true
      button.setAttribute('aria-busy','true')
      show('Checking the saved provider…')
      try{
        const result=await api('agent',{op:'check',provider:id,revision,consent:true},AbortSignal.timeout(25000))
        if(!current()) return
        if(result?.revision!==revision || result.provider!==id)
          return show('Agent settings changed. Scan this computer again before checking.',true)
        if(typeof result.ok!=='boolean' || typeof result.message!=='string' || !result.message.trim())
          return show('The coordinator returned an incomplete result.',true)
        show(result.message,!result.ok)
        const usage=usageInfo(result.usage),parts=[]
        if(Number.isSafeInteger(result.elapsedMs) && result.elapsedMs>=0)
          parts.push(digits.format(result.elapsedMs)+' ms')
        if(usage && !usage.noCalls) parts.push(usage.tokens,usage.shortCost)
        if(parts.length){
          const metrics=document.createElement('small')
          metrics.textContent=parts.join(' · ')
          status.append(metrics)
        }
      }catch(error){
        if(current()) show(error.status===429?'The provider is busy. Try again when it’s free.':
          error.status===409?'Agent settings changed. Scan this computer again before checking.':
          error.status===408 || error.name==='TimeoutError'?'The check timed out. The provider may still charge for the request.':
          'Couldn’t confirm the connection. Check the saved provider and its availability.',true)
      }finally{
        checkPending=false
        button.disabled=false
        button.removeAttribute('aria-busy')
      }
    }
    function explain(){
      const p=provider()
      const available=p?.available
      const worker=p?.kind==='worker'
      const enabled=get('agent-enabled').checked
      const heading=available?'Default Agent · '+p.name:'Choose an available model'
      if(get('agent-plan-heading').textContent!==heading) get('agent-plan-heading').textContent=heading
      get('agent-start').disabled=!enabled
      refreshCheck()
      const detail=get('agent-provider-info')
      detail.textContent=providerStatus(p)+(p?.detail?' · '+p.detail:'')
      detail.classList.toggle('problem',!available)
      get('agent-ai-link').hidden=worker || !!available && p?.id!=='current'
      get('agent-ai-link').textContent='Manual provider setup in Settings'
      get('agent-worker-info').hidden=!worker
      get('agent-worker-permission').hidden=!worker || !available
      get('agent-worker-consent').disabled=!worker || !enabled || !available
      if(worker) get('agent-worker-name').textContent=p.name
      for(const btn of all('[data-choose-model]')){
        const selected=btn.dataset.chooseModel===p?.id
        btn.disabled=selected
        btn.textContent=selected?'Selected':'Choose'
      }
      get('agent-permission').hidden=!enabled
      get('agent-save').textContent=enabled?'Save Agent settings':'Disable Agent'
      counts()
    }
    function toolInfo(t){
      const detail=t.available?t.detail:['Unavailable',t.detail].filter(Boolean).join(' · ')
      return `<span><bdi>${esc(t.name)}</bdi><small>${esc(description(t))}</small>${detail?`<small class="${t.available?'':'problem'}">${esc(detail)}</small>`:''}</span>`
    }
    function toolGroups(expanded){
      const rows=new Map()
      for(const t of descriptor.catalog){
        if(connector(t)) continue
        const group=t.group==='Connectors'?'Coordinator':t.group||'Other'
        if(!rows.has(group)) rows.set(group,[])
        rows.get(group).push(t)
      }
      return Array.from(rows,([name,tools],i)=>{
        const unavailable=tools.filter(t=>!t.available).length
        return `<details class="agent-group" data-group="${esc(name)}" ${expanded?expanded.has(name)?'open':'':i===0?'open':''}>
          <summary>${icon(groups[name]||'Layers3')}${esc(name)}<small>${unavailable?unavailable+' unavailable':'Available'}</small></summary>
          <ul>${tools.map(t=>`<li class="agent-tool" data-builtin="${esc(t.id)}">
            ${icon(t.available?'CircleCheck':'CircleAlert',t.available?'':'problem')}${toolInfo(t)}
          </li>`).join('')}</ul></details>`
      }).join('')||'<p>Scan this computer to check available tools.</p>'
    }
    function connectorTools(checked=[],expanded){
      const tools=descriptor.catalog.filter(connector)
      if(!tools.length) return ''
      return `<details class="agent-group agent-connectors" data-group="Connectors" ${expanded?.has('Connectors')?'open':''}>
        <summary>${icon('Link2')}Optional MCP tools<small id="agent-connector-count" role="status" aria-atomic="true"></small>${icon('ChevronDown')}</summary>
        <p>Allow only the read-only tools you trust. Each tool receives the arguments Agent sends to it.</p>
        ${tools.map(t=>`<label class="agent-tool">
          <input type="checkbox" data-tool value="${esc(t.id)}" ${t.available && checked.includes(t.id)?'checked':''} ${t.available?'':'disabled'}>
          ${toolInfo(t)}
        </label>`).join('')}</details>`
    }
    function connectorList(){
      return (descriptor.connectors||[]).map((c,i)=>`<div class="agent-server">
        <div>${esc(c.name)}<small>${esc(c.endpoint)}</small><small>${esc(c.detail)}</small></div>
        <button class="model-link" type="button" data-remove="${i}">Remove</button>
      </div>`).join('')
    }
    function discoveryPanel(data,keepOpen){
      if(!data.discovery) return ''
      const {apps=[],servers=[],scannedAt}=data.discovery
      const providers=orderedProviders(data.providers)
      const models=providers.filter(p=>p.kind==='model' && p.available)
      const clients=providers.filter(p=>p.kind==='cli')
      const workers=providers.filter(p=>p.kind==='worker')
      const detected=clients.filter(p=>p.detected)
      const installed=apps.filter(a=>a.detected)
      const time=new Date(scannedAt)
      const recent=Number.isFinite(time.getTime())?'Last checked '+time.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''
      const summary=[count(installed.length,'app'),count(detected.length,'CLI'),count(models.length,'model'),
        workers.length?count(workers.filter(p=>p.available).length,'native agent')+' available':''].filter(Boolean).join(' · ')
      function item({name,detail,id,available,detected},status,kind){
        return `<li><span class="scan-dot ${available?'ready':detected?'present':''}" aria-hidden="true"></span>
          <div><b>${esc(name)}</b> <span>${esc(status)}</span>
          ${detail?`<small>${esc(detail)}</small>`:''}</div>
          ${available && kind==='provider'?`<button class="model-link" type="button" data-choose-model="${esc(id)}" aria-label="Choose ${esc(name)}">Choose</button>`:''}</li>`
      }
      const group=(name,list)=>list.length?`<h3>${esc(name)}</h3><ul>${list.join('')}</ul>`:''
      return `<details id="agent-discovery" ${keepOpen?'open':''}>
        <summary>${icon('Laptop')}<span>On this computer<small>${esc(summary)}</small></span>${icon('ChevronDown')}</summary>
        <div class="scan-results">
          <p>${esc(recent)}. Scanning checks apps, assistants, model servers and registered connectors.</p>
          ${group('Models on this computer',models.map(p=>item(p,p.external?'Check routing':'Available','provider')))}
          ${group('Native agents',workers.map(p=>item(p,p.available?'Available · External':'Unavailable','provider')))}
          ${group('Command-line tools',clients.map(p=>item(p,p.available?'Available':p.detected?'Detected only':'Not found','provider')))}
          ${group('Desktop apps',installed.map(a=>item(a,'Detected only')))}
          ${group('Local servers',servers.map(s=>item(s,(s.detected?'Listening':'Not detected')+' · Port '+s.port,'server')))}
          <p>Only available providers can run tasks. To refresh the list, start your assistant or model server and scan again.</p>
        </div>
      </details>`
    }
    function draw(data,draft=data,expanded,keepServers=false,keepDiscovery=false,chatSaved=false){
      const routingOpen=get('agent-routing')?.open
      const routesOpen=get('agent-routes')?.open,accessOpen=get('agent-access')?.open
      descriptor=data
      const interactive=new Set(Array.isArray(data.interactive)?data.interactive.filter(id=>id==='askUser'||id==='browser'||id==='liveBrowser'):[])
      const saved=authorized(data.tools)
      const unavailable=saved.size-data.catalog.filter(t=>t.available && saved.has(t.id)).length
      const version=typeof data.coordinatorVersion==='string'?data.coordinatorVersion.trim():''
      const host=data.routing?.host||state().devices?.find(d=>d.id===state().self)?.name||'This computer'
      root.innerHTML=`<section class="agent-automatic" aria-labelledby="agent-plan-heading">
          <div class="agent-line">${icon('Sparkles')}<b id="agent-plan-heading"></b>
            ${version?`<small id="agent-version">Coordinator ${esc(version)}</small>`:''}</div>
          <p><bdi>${esc(host)}</bdi> coordinates the work. Actions run on your selected machine. Stop or steer in chat.</p>
        </section>
        <div class="agent-switch">
          <label class="toggle"><input id="agent-enabled" type="checkbox" ${draft.enabled?'checked':''}>Allow Agent for the owner account</label>
          <p>Includes your linked devices.</p>
          <label class="toggle"><input id="agent-start" type="checkbox" aria-describedby="agent-start-hint" ${draft.startInAgent!==false?'checked':''}>Start new chats in Agent mode</label>
          <p id="agent-start-hint">Existing chats and drafts keep their mode.</p>
        </div>
        <div class="agent-line agent-heading"><label for="agent-provider">Model or assistant</label><span class="flex"></span>
          <button class="model-link" id="agent-scan" type="button">${icon('RefreshCw')}Scan this computer</button>
        </div>
        <select id="agent-provider" aria-describedby="agent-provider-info">
          ${orderedProviders(data.providers).map(p=>`<option value="${esc(p.id)}" ${p.id===draft.provider?'selected':''}>${esc(providerLabel(p))}</option>`).join('')}
        </select>
        <p id="agent-provider-info" role="status"></p>
        <div id="agent-worker-info" hidden>
          <b>Native agent · External</b>
          <p>This agent can use its native tools in a dedicated workspace under this machine’s policy. It gains no additional machine access. If unavailable, the task stops.</p>
        </div>
        <button class="model-link" id="agent-ai-link" type="button" data-do="settings">Change the current model in Settings ${icon('ArrowUpRight')}</button>
        ${data.canCheck===true && data.revision?`<div class="agent-check">
          <p id="agent-check-first" hidden>Save this provider first to check its connection.</p>
          <p id="agent-check-note" hidden>Sends one synthetic prompt to the saved provider. Uses no chats, files or Luma tools. Allow up to 20 seconds. External charges may apply.</p>
          <button type="button" class="btn" id="agent-check" aria-describedby="agent-check-note" hidden>Check connection</button>
          <div id="agent-check-status" role="status" aria-atomic="true"></div>
        </div>`:''}
        ${discoveryPanel(data,keepDiscovery)}
        <details class="agent-groups" id="agent-access" ${accessOpen?'open':''}>
          <summary>${icon('ShieldCheck')}<span class="flex">Tools and permissions</span>${icon('ChevronDown')}</summary>
          <div class="agent-tool"><div>
            <p>The model chooses its approach${data.modelLed===true?' with no fixed step cap':''}. Agent can use authorized tools automatically. Protected requests need your approval in chat or on the target device.</p>
            <p>Tools depend on your provider and each machine’s permissions. External charges may continue while chat is closed.</p>
            ${interactive.has('askUser')?'<p>Agent can ask follow-up questions. Your answers go to the provider.</p>':''}
            ${interactive.has('liveBrowser')?'<p><strong>Live browser available</strong> · Ask Agent to use a live tab. Review clicks and text in chat or take over the tab on this computer. When you hand back, the model can see what’s on the page.</p>':''}
            ${interactive.has('browser')?'<p>With your approval, Agent can compare public pages in Luma Browser tabs on this computer. Personal tabs stay private.</p>':''}
            <p>Each chat holds up to 16 files and 256 KiB in total.</p>
          </div></div>
          ${toolGroups(expanded)}
        </details>
        ${Array.isArray(data.tools) && (saved.size || data.catalog.some(connector))?`<div id="agent-count">${count(saved.size,'MCP tool')} authorized${unavailable>0?' ('+unavailable+' unavailable)':''}</div>`:''}
        ${connectorTools(draft.tools,expanded)}
        <details id="agent-servers" ${keepServers?'open':''}><summary>${icon('Link2')}Local MCP servers ${icon('ChevronDown')}</summary>
          <p>Register a trusted HTTP server on this computer, then choose which tools to allow under Optional MCP tools. Removing a server revokes its tools.</p>
          ${connectorList()}
          <label for="agent-server-name">Server name</label>
          <input id="agent-server-name" maxlength="40" autocomplete="off" placeholder="Project index">
          <label for="agent-endpoint">Loopback URL</label>
          <input type="url" id="agent-endpoint" placeholder="http://127.0.0.1:8200/mcp" maxlength="300" autocapitalize="off" autocomplete="off" spellcheck="false">
          <label class="toggle"><input type="checkbox" id="agent-trust">I trust this server to list tools and honor its read-only declarations.</label>
          <button class="btn" id="agent-add" type="button">${icon('Plus')}Register server</button>
        </details>
        <div id="agent-permission">
          <label class="toggle"><input type="checkbox" id="agent-consent">I allow the selected provider to receive chat context and tool results. Provider charges may apply.</label>
          <label class="toggle" id="agent-worker-permission" hidden><input type="checkbox" id="agent-worker-consent" aria-describedby="agent-worker-info"><span>I allow <b id="agent-worker-name"></b> to use its native tools in the dedicated workspace.</span></label>
        </div>
        <p>Saving settings or changing registered servers stops running Agent tasks.</p>
        <div class="agent-footer"><p id="agent-feedback" role="status"></p><div class="row"><button class="btn primary" id="agent-save" type="button">Save Agent settings</button>
        <button class="btn" data-do="close" type="button">Close</button></div></div>`
      const anchor=root.firstElementChild
      agentRouting(anchor,data,change,routingOpen,chatSaved)
      agentRoutes(anchor,data,change,routesOpen)
      if(!data.providers.some(p=>p.id===draft.provider)) get('agent-provider').selectedIndex=-1
      explain()
      root.oninput=e=>{
        if(e.target.id==='agent-provider' || e.target.id==='agent-enabled') forgetCheck()
        if(!e.target.closest('#agent-permission,#agent-servers')){
          get('agent-consent').checked=get('agent-worker-consent').checked=false
        }
        get('agent-feedback').textContent=''
        if(e.target.id==='agent-endpoint' || e.target.id==='agent-server-name') get('agent-trust').checked=false
        explain()
      }
      for(const btn of all('[data-choose-model]')) btn.onclick=()=>{
        const select=get('agent-provider')
        select.value=btn.dataset.chooseModel
        select.dispatchEvent(new Event('input',{bubbles:true}))
        select.focus()
      }
      if(get('agent-check')) get('agent-check').onclick=checkConnection
      get('agent-scan').onclick=()=>change({op:'scan'})
      get('agent-save').onclick=()=>{
        const fields=options()
        const worker=provider()?.kind==='worker'
        if(fields.enabled){
          if(!provider()?.available) return issue('Choose an available provider or scan this computer.',get('agent-provider'))
          if(descriptor.modelLed!==true && fields.tools.length>32)
            return issue('This older coordinator supports fewer tools. Deselect some optional MCP tools or update the coordinator.',root.querySelector('.agent-connectors summary'))
          if(!get('agent-consent').checked) return issue('Confirm model access and possible charges to continue.',get('agent-consent'))
          if(worker && !get('agent-worker-consent').checked)
            return issue('Confirm native tool access for this agent.',get('agent-worker-consent'))
        }
        change({op:'set',...fields,revision:descriptor.revision,consent:fields.enabled,
          ...(worker && fields.enabled?{workerConsent:true}:{})})
      }
      get('agent-add').onclick=()=>{
        const name=get('agent-server-name').value.trim(),endpoint=get('agent-endpoint').value.trim()
        if(!name || /[\p{C}]/u.test(name)) return issue('Enter a server name.',get('agent-server-name'))
        if(!loopback(endpoint)) return issue('Use HTTP on 127.0.0.1, localhost or [::1] with a port from 1024 to 65535 and no credentials, query or fragment.',get('agent-endpoint'))
        if(!get('agent-trust').checked) return issue('Confirm that you trust this local server.',get('agent-trust'))
        change({op:'add',name,endpoint,consent:true})
      }
      for(const remove of all('[data-remove]')){
        remove.onclick=()=>{
          if(!remove.dataset.confirm){
            remove.textContent='Confirm removal'
            remove.dataset.confirm='1'
            return
          }
          change({op:'remove',id:descriptor.connectors[Number(remove.dataset.remove)].id})
        }
      }
    }
    function issue(text,field){
      const feedback=get('agent-feedback')
      feedback.classList.add('problem')
      feedback.textContent=text
      field?.focus()
    }
    async function change(data){
      if(!live() || root.inert) return
      const routes=data.op==='routes'
      const routeTitle=()=>get('agent-routes')?.querySelector('summary')
      if(routes && online && !online()) return issue('Reconnect to save routing changes.',routeTitle())
      forgetCheck()
      const before={...options(),startInAgent:get('agent-start').checked}
      const expanded=new Set(all('.agent-group[open]').map(el=>el.dataset.group))
      const servers=get('agent-servers').open
      const chatScan=data.op==='scan' && document.activeElement===get('agent-chat-scan')
      const showDiscovery=data.op==='scan' && !chatScan || !!get('agent-discovery')?.open
      const feedback=get('agent-feedback')
      feedback.classList.remove('problem')
      feedback.textContent=data.op==='scan'?'Scanning this computer…':'Saving…'
      root.inert=true
      try{
        const next=await api('agent',data)
        if(!live()) return
        if(data.op==='set'){
          await refresh(true)
          if(live()){
            close()
            toast(!data.enabled?'Agent disabled.':data.startInAgent?'New chats will start in Agent mode.':'Agent ready. Choose Agent in a chat to use it.')
          }
          return
        }
        if(data.op==='add') expanded.add('Connectors')
        const chatSaved=data.op==='setChat'
        if(chatSaved && next?.routing?.chatProvider!==data.provider)
          throw new Error()
        if(routes && (!next?.revision || !Array.isArray(next.routes?.items) || !next.routes.revision)) throw new Error()
        draw(next,before,expanded,servers,showDiscovery,chatSaved)
        get('agent-feedback').textContent=routes?'Routing saved.':chatSaved?'Chat model saved. Agent settings are unchanged.':
          data.op==='scan'?'Scan complete. Review available tools.':data.op==='add'?'Server registered. Choose its optional tools above and save.':'Server removed.'
        root.inert=false
        const focus=routes?routeTitle():chatSaved?get('agent-chat-provider'):chatScan?get('agent-chat-scan'):null
        const fallback=get(data.op==='scan' || chatSaved?'agent-scan':'agent-server-name')
        ;(focus||fallback).focus({preventScroll:true})
        await refresh(true)
      }catch(err){
        if(!live()) return
        if(routes){
          root.inert=false
          return issue(err.status===409?'Settings changed. Scan this computer again before saving routes.':
            'Routing changes weren’t confirmed. Scan again to check the saved routes.',routeTitle())
        }
        if(data.op==='setChat'){
          const report=get('agent-chat-saved')
          if(report) report.textContent='Rescan to check the saved model.'
          root.inert=false
          return issue(err.status===409?'Settings changed. Rescan before saving the Chat model.':
            'Chat model not confirmed. Rescan and check the saved setting.',get('agent-chat-scan'))
        }
        issue(err.status && err.status<500?err.message:'Couldn’t update Agent. Check the coordinator and try again.')
      }finally{root.inert=false}
    }
    try{
      const data=await api('agent',{op:'scan'})
      if(live()) draw(data)
    }catch{
      if(live()) root.innerHTML='<p>Couldn’t load Agent settings. Check the coordinator and try again.</p>'+button('agent-setup','Try again')
    }
  }
  function command(action,id){
    if(action==='agent-dismiss') return dismiss()
    if(action==='agent-setup') return setup()
    if(action==='agent-files') return chatFiles()
    return artifact(action,id)
  }
  return {controls,settingsEntry,trace,command,syncFiles,releaseFiles,hasFilesOpen:()=>!!viewer,
    fileChat,validFile,verifiedText,fileActions}
}
