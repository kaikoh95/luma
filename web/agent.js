// This module is loaded only by the local coordinator dashboard. Discovery,
// connector registration and every file read require a separate user action.
const groups={Workspace:'File',Analysis:'LineChart',Machines:'Laptop',Connectors:'Link2'}
const welcomeKey='luma.agent.intro.v1'
const count=(n,label)=>n+' '+label+(n===1?'':'s')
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
  'data.query':'Read, filter, sort and summarize CSV or JSON tables. Can save results as a new table.',
  'machines.act':'Request a supported action on a permitted machine. Review new proposals before they run.'
}
const description=tool=>permissions[tool.id] || tool.description.replace(/^\{[^}]*\}\s*/,'').replace(/\s*\{[^}]*\}$/,'')
const validFile=file=>typeof file?.name==='string' && file.name.length<=96 && !file.name.includes('..') &&
  /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(?:txt|md|csv|json)$/iu.test(file.name) && /^[a-f0-9]{64}$/i.test(file.sha256) &&
  Number.isInteger(file.size) && file.size>=0 && file.size<=65536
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

export function agentPanel({state,api,esc,icon,button,small,deviceName,modal,dialog,close,refresh,copy,toast,$,chat}){
  async function download(name,text){
    const bridge=window.webkit?.messageHandlers?.lumaMedia
    if(!bridge) return browserDownload(name,text)
    try{
      if(await bridge.postMessage({op:'saveArtifact',name,text})) toast('File saved')
    }catch{toast('Couldn’t save this file. Open the preview to copy its text.')}
  }
  let dismissed=false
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
      const label=(a.name||'Agent')+(a.external?' · External':'')+' · '+count(a.tools?.length||0,'tool')+' · Up to '+count(a.maxSteps,'step')
      if($('#agent-config-label').textContent!==label) $('#agent-config-label').textContent=label
    }
  }
  function settingsEntry(){
    const a=state().agent
    if(!a) return ''
    const label=a.enabled?(a.name||'Enabled')+' · '+count(a.tools?.length||0,'tool')+' · '+count(a.maxSteps,'step')+' max':'Choose a model and tools'
    return `<button data-do="agent-setup" class="agent-settings">${icon('Layers3')}<span>Agent settings<small>${esc(label)}</small></span>${icon('ChevronRight')}</button>`
  }
  function trace(msg,index){
    const a=msg.agent
    if(!a) return ''
    const steps=(Array.isArray(a.steps)?a.steps:[]).slice(0,20)
    const files=(Array.isArray(a.files)?a.files:[]).slice(0,16)
    if(!steps.length && !files.length) return ''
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
      if(chat().items.slice(index+1).some(m=>m.agent?.files?.some(later=>later.name===f.name))) return ''
      const id=index+'/'+n
      return `<div class="agent-file">
        <button data-do="agent-open" data-id="${id}" title="Open file">${icon('File')}<span class="cut">${esc(f.name)}</span><small>${f.size<1024?f.size+' B':(f.size/1024).toFixed(1)+' KB'}</small></button>
        ${f.size?small('agent-copy','Copy','Copy file text',id):''}${small('agent-download','Download','Download file',id)}</div>`
    }
    const earlier=steps.length>5?steps.length-3:0
    return `<section class="agent-trace" aria-label="Agent progress">
      <div class="agent-line">${icon('Layers3')}<strong>Agent</strong><span class="cut">${esc(a.provider)}</span><span class="flex"></span>${count(steps.length,'step')}</div>
      ${earlier?`<details data-key="agent-${esc(msg.turnId)}"><summary>Show ${earlier} earlier steps</summary><ol>${steps.slice(0,earlier).map(step).join('')}</ol></details>`:''}
      <ol>${steps.slice(earlier).map(step).join('')}</ol>
      ${files.map(file).join('')}</section>`
  }
  async function artifact(action,id){
    const [i,n]=id.split('/').map(Number),thread=chat()
    const file=thread?.items[i]?.agent?.files?.[n]
    if(!validFile(file)) throw Error('This file is no longer available.')
    const {name,text,sha256}=await api('agent',{op:'read',chatId:thread.id,name:file.name})
    const mismatch='This file changed. Open the latest version from this chat.'
    if(file.name!==name || file.sha256!==sha256 || typeof text!=='string' || text.length>65536) throw Error(mismatch)
    const bytes=new TextEncoder().encode(text)
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
    if(bytes.length!==file.size || digest!==file.sha256.toLowerCase()) throw Error(mismatch)
    if(thread!==chat() || dialog.open) return
    if(action==='agent-copy') return copy(text)
    if(action==='agent-download') return download(name,text)
    modal('File preview',`<section class="agent-preview"><div class="agent-line">${icon('File')}${esc(name)}</div>
      <pre tabindex="0" dir="auto"></pre><div class="row">
        <button class="btn" id="agent-copy-preview" ${text?'':'disabled'}>${icon('Copy')}Copy text</button>
        <button class="btn primary" id="agent-download-preview">${icon('Download')}Download</button></div></section>`)
    $('.agent-preview pre').textContent=text
    $('#agent-copy-preview').onclick=()=>copy(text).catch(()=>toast('Couldn’t copy the text.'))
    $('#agent-download-preview').onclick=()=>download(name,text)
  }

  async function setup(){
    dismiss()
    modal('Agent settings',`<section id="agent-config" aria-label="Agent setup"><p role="status">Loading tools…</p></section>`)
    const root=$('#agent-config')
    const live=()=>dialog.open && root.isConnected
    const get=id=>root.querySelector('#'+id)
    const all=selector=>Array.from(root.querySelectorAll(selector))
    let descriptor
    const selected=()=>all('[data-tool]:checked:not(:disabled)').map(el=>el.value)
    const provider=()=>descriptor.providers.find(c=>c.id===get('agent-provider').value)
    function options(){
      return {enabled:get('agent-enabled').checked,provider:get('agent-provider').value,
        tools:selected(),maxSteps:Number(get('agent-limit').value)}
    }
    function counts(){
      get('agent-count').textContent=selected().length+' selected'
      for(const part of all('.agent-group')){
        const fields=part.querySelectorAll('[data-tool]')
        part.querySelector('small').textContent=part.querySelectorAll('[data-tool]:checked:not(:disabled)').length+' / '+fields.length
      }
    }
    function explain(){
      const p=provider()
      const available=p?.available
      const detail=get('agent-provider-info')
      detail.textContent=(available?'Available':'Unavailable')+(p?.detail?' · '+p.detail:'')
      detail.classList.toggle('problem',!available)
      get('agent-ai-link').hidden=!!available && p?.id!=='current'
      get('agent-ai-link').textContent=available?'Change the current model in Settings':'Set up an AI provider in Settings'
      for(const btn of all('[data-choose-model]')){
        const selected=btn.dataset.chooseModel===p?.id
        btn.disabled=selected
        btn.textContent=selected?'Selected':'Choose'
      }
      get('agent-permission').hidden=!get('agent-enabled').checked
      get('agent-save').textContent=get('agent-enabled').checked?'Save Agent settings':'Disable Agent'
      counts()
    }
    function toolGroups(checked,expanded){
      const rows=new Map()
      for(const t of descriptor.catalog){
        if(!rows.has(t.group)) rows.set(t.group,[])
        rows.get(t.group).push(t)
      }
      return Array.from(rows,([name,tools],i)=>`<details class="agent-group" data-group="${esc(name)}" ${expanded?expanded.has(name)?'open':'':i===0?'open':''}>
        <summary>${icon(groups[name]||'Layers3')}${esc(name)}<small></small>${icon('ChevronDown')}</summary>
        ${tools.map(t=>`<label class="agent-tool">
          <input type="checkbox" data-tool value="${esc(t.id)}" ${t.available && checked.includes(t.id)?'checked':''} ${t.available?'':'disabled'}>
          <span>${esc(t.name)}<small>${esc(description(t))}</small>${!t.available||t.detail?`<small class="${!t.available?'problem':''}">${esc(t.detail||'Unavailable')}</small>`:''}</span>
        </label>`).join('')}</details>`).join('')||'<p>Scan for tools to get started.</p>'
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
      const models=data.providers.filter(p=>p.kind==='model' && p.available)
      const clients=data.providers.filter(p=>p.kind==='cli')
      const detected=clients.filter(p=>p.detected)
      const installed=apps.filter(a=>a.detected)
      const time=new Date(scannedAt)
      const recent=Number.isFinite(time.getTime())?'Last checked '+time.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''
      const summary=[count(installed.length,'app'),count(detected.length,'CLI'),count(models.length,'model')].join(' · ')
      function item({name,detail,id,available,detected},status,kind){
        return `<li><span class="scan-dot ${available?'ready':detected?'present':''}" aria-hidden="true"></span>
          <div><b>${esc(name)}</b> <span>${esc(status)}</span>
          ${detail?`<small>${esc(detail)}</small>`:''}</div>
          ${available && kind!=='server'?`<button class="model-link" type="button" data-choose-model="${esc(id)}" aria-label="Choose ${esc(name)}">Choose</button>`:''}</li>`
      }
      const group=(name,list)=>list.length?`<h3>${esc(name)}</h3><ul>${list.join('')}</ul>`:''
      return `<details id="agent-discovery" ${keepOpen?'open':''}>
        <summary>${icon('Laptop')}<span>On this computer<small>${esc(summary)}</small></span>${icon('ChevronDown')}</summary>
        <div class="scan-results">
          <p>${esc(recent)}. Detection checks supported apps, command-line tools and local model servers. It never signs you in or starts a chat.</p>
          ${group('Models on this computer',models.map(p=>item(p,p.external?'Check routing':'Available')))}
          ${group('Command-line tools',clients.map(p=>item(p,p.available?'Available':p.detected?'Detected only':'Not found')))}
          ${group('Desktop apps',installed.map(a=>item(a,'Installed')))}
          ${group('Local servers',servers.map(s=>item(s,(s.detected?'Listening':'Not detected')+' · Port '+s.port,'server')))}
          <p>Installing an app doesn’t grant access to its account. For a missing model, start the local server and scan again. For other services, add a connection in AI settings.</p>
        </div>
      </details>`
    }
    function draw(data,draft=data,expanded,keepServers=false,keepDiscovery=false){
      descriptor=data
      root.innerHTML=`<div class="agent-switch">
          <label class="toggle"><input id="agent-enabled" type="checkbox" ${draft.enabled?'checked':''}>Allow Agent for the owner account</label>
          <p>Available here and on the owner’s linked clients. Each new chat starts in regular mode.</p>
        </div>
        <div class="agent-line agent-heading"><label for="agent-provider">Model or assistant</label><span class="flex"></span>
          <button class="model-link" id="agent-scan" type="button">${icon('RefreshCw')}Scan this computer</button>
        </div>
        <div class="agent-grid"><select id="agent-provider" aria-describedby="agent-provider-info">
          ${data.providers.map(p=>`<option value="${esc(p.id)}" ${p.id===draft.provider?'selected':''}>${esc(p.name)}${p.available?'':' · Unavailable'}</option>`).join('')}
          </select>
          <label class="agent-limit">Step limit<input id="agent-limit" type="number" inputmode="numeric" min="2" max="20" step="1" value="${esc(draft.maxSteps)}"></label>
        </div>
        <p id="agent-provider-info"></p>
        <button class="model-link" id="agent-ai-link" type="button" data-do="settings">Change the current model in Settings ${icon('ArrowUpRight')}</button>
        ${discoveryPanel(data,keepDiscovery)}
        <p>Scan checks this computer and registered MCP servers. Select a model and its tools, then review access before saving.</p>
        <div class="agent-line agent-heading"><b>Allowed tools</b><span class="flex"></span><span id="agent-count"></span></div>
        <div class="agent-groups">${toolGroups(draft.tools,expanded)}</div>
        <p>Each chat holds up to 16 files and 256 KiB in total. Review proposed device actions in chat or on the Dashboard. Explicit commands on your own machines can run automatically.</p>
        <details id="agent-servers" ${keepServers?'open':''}><summary>${icon('Link2')}Local MCP servers ${icon('ChevronDown')}</summary>
          <p>Register a trusted HTTP server on this computer. Choose each read-only tool above after registration. Removing a server revokes its tools.</p>
          ${connectorList()}
          <label for="agent-server-name">Server name</label>
          <input id="agent-server-name" maxlength="40" autocomplete="off" placeholder="Project index">
          <label for="agent-endpoint">Loopback URL</label>
          <input type="url" id="agent-endpoint" placeholder="http://127.0.0.1:8200/mcp" maxlength="300" autocapitalize="off" autocomplete="off" spellcheck="false">
          <label class="toggle"><input type="checkbox" id="agent-trust">I trust this server to list tools and honor its read-only declarations.</label>
          <button class="btn" id="agent-add" type="button">${icon('Plus')}Register server</button>
        </details>
        <label class="toggle" id="agent-permission"><input type="checkbox" id="agent-consent">I allow the selected model to receive chat context and tool results. Provider charges may apply.</label>
        <p>Saving settings or changing registered servers stops running Agent tasks.</p>
        <div class="agent-footer"><p id="agent-feedback" role="status"></p><div class="row"><button class="btn primary" id="agent-save" type="button">Save Agent settings</button>
        <button class="btn" data-do="close" type="button">Close</button></div></div>`
      if(!data.providers.some(p=>p.id===draft.provider)) get('agent-provider').selectedIndex=-1
      explain()
      root.oninput=e=>{
        if(e.target.id!=='agent-consent' && !e.target.closest('#agent-servers')) get('agent-consent').checked=false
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
      get('agent-scan').onclick=()=>change({op:'scan'})
      get('agent-save').onclick=()=>{
        const fields=options()
        if(fields.enabled){
          if(!provider()?.available) return issue('Choose an available provider or scan this computer.',get('agent-provider'))
          if(!fields.tools.length) return issue('Select at least one available tool.',root.querySelector('.agent-group summary'))
          if(fields.tools.length>32) return issue('Choose up to 32 tools.',root.querySelector('.agent-group summary'))
          if(!get('agent-consent').checked) return issue('Confirm model access and possible charges to continue.',get('agent-consent'))
        }
        if(!Number.isInteger(fields.maxSteps) || fields.maxSteps<2 || fields.maxSteps>20)
          return issue('Choose a step limit between 2 and 20.',get('agent-limit'))
        change({op:'set',...fields,consent:fields.enabled})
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
      const before=options()
      const expanded=new Set(all('.agent-group[open]').map(el=>el.dataset.group))
      const servers=get('agent-servers').open
      const showDiscovery=data.op==='scan' || !!get('agent-discovery')?.open
      const feedback=get('agent-feedback')
      feedback.classList.remove('problem')
      feedback.textContent=data.op==='scan'?'Scanning this computer…':'Saving…'
      root.inert=true
      try{
        const next=await api('agent',data)
        if(!live()) return
        if(data.op==='set'){
          await refresh(true)
          if(live()){close();toast(data.enabled?'Agent ready. Choose Agent in a chat to use it.':'Agent disabled.')}
          return
        }
        if(data.op==='add') expanded.add('Connectors')
        draw(next,before,expanded,servers,showDiscovery)
        get('agent-feedback').textContent=data.op==='scan'?'Scan complete. Review available tools.':data.op==='add'?'Server registered. Select its tools above and save.':'Server removed.'
        root.inert=false
        get(data.op==='scan'?'agent-scan':'agent-server-name').focus({preventScroll:true})
        await refresh(true)
      }catch(err){
        if(live()) issue(err.status && err.status<500?err.message:'Couldn’t update Agent. Check the coordinator and try again.')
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
    return artifact(action,id)
  }
  return {controls,settingsEntry,trace,command}
}
