// Presentation only. The original reply stays in the caller's transcript.
// No HTML parser, links, external resources or model-selected attributes.
const heading=/^ {0,3}(#{1,6})[ \t]+(\S.*)$/
const bullet=/^([ \t]{0,12})([-+*]|\d{1,6}[.)])[ \t]+(\S.*)$/
const fence=/^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/
const closing=/^ {0,3}(`{3,}|~{3,})[ \t]*$/
const alignment=/^:?-{1,}:?$/
const hasMarkup=/(?:`|\*\*|__|\||\]\()|^ {0,3}(?:~{3}|#{1,6}[ \t]|(?:[-+*]|\d{1,6}[.)])[ \t])/m
// Absolute POSIX and drive paths are text disclosures. Leave URLs, images,
// network shares and ambiguous Markdown literal. Allow spaces and a pair
// of parentheses in filenames without scanning across another link.
const pathSpan=/(?<![!\\])\[([^\[\]\x00-\x1f]+)\]\(((?:\/|[A-Za-z]:[\\/])(?![\\/])(?:[^()\[\]\x00-\x1f]|\([^()\[\]\x00-\x1f]*\))*)\)/
const spans=new RegExp(/(?<!`)`([^`\n]+)`(?!`)/.source+'|'+pathSpan.source,'g')
const tokens=new RegExp(spans.source+'|'+/\*\*|__|\n/.source,'g')
export const MAX_BLOCK_LINES=5000
const MAX_TEXT=160000,MAX_ELEMENTS=3600

// A pipe preceded by an unpaired backslash belongs to the cell.
function columns(line){
  if(!line?.includes('|')) return
  const cells=[]
  let value=''
  for(let i=0;i<line.length;i++){
    const c=line[i]
    if(c==='\\' && ['|','\\'].includes(line[i+1])) value+=line[++i]
    else if(c==='|'){
      if(cells.length>64) return
      cells.push(value.trim())
      value=''
    }else value+=c
  }
  if(!cells.length) return
  if(!cells[0]) cells.shift()
  if(value.trim()) cells.push(value.trim())
  return cells.length && cells.length<=64?cells:null
}

function copyControl(button,status,code){
  let busy=false,timeout
  button.addEventListener('click',async event=>{
    if(!event.isTrusted || busy || !button.isConnected || document.hidden) return
    busy=true
    clearTimeout(timeout)
    const value=code.textContent
    try{
      if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(value)
      else{
        // Local HTTP views can lack the Clipboard API. Select just this
        // block, never any text from the surrounding chat or composer.
        const selection=window.getSelection()
        selection.selectAllChildren(code)
        if(!document.execCommand('copy')) throw Error()
        selection.removeAllRanges()
      }
      if(!button.isConnected) return
      button.textContent='Copied'
      status.textContent='Code copied.'
      status.classList.add('chat-copy-ok')
    }catch{
      if(!button.isConnected) return
      status.classList.remove('chat-copy-ok')
      status.textContent='Copy unavailable. Select the code and copy it manually.'
    }finally{
      busy=false
      if(button.isConnected) timeout=setTimeout(()=>{
        button.textContent='Copy code'
        status.textContent=''
      },status.classList.contains('chat-copy-ok')?2000:6000)
    }
  })
}

function format(text,part){
  const source=text.split(/(\r\n?|\n)/)
  if(source.length>MAX_BLOCK_LINES*2) return
  const lines=source.filter((_,i)=>i%2===0)
  const fragment=document.createDocumentFragment()
  let elements=part?.elements||0,rich=false,depth=part?.depth||1
  function node(tag,parent,label){
    if(++elements>MAX_ELEMENTS) throw RangeError('Large document')
    const item=document.createElement(tag)
    if(label!==undefined) item.textContent=label
    parent.append(item)
    return item
  }
  function content(parent,raw){
    let at=0
    for(const part of raw.matchAll(spans)){
      const [,code,label,path]=part
      if(label && !label.trim()) continue
      if(part.index>at) parent.append(raw.slice(at,part.index))
      if(code) node('code',parent,code)
      else{
        const details=node('details',parent)
        details.className='chat-path'
        const summary=node('summary',details)
        summary.title='Show or hide local path'
        node('bdi',summary,label.replace(/^`([^`]+)`$/,'$1'))
        const value=node('code',details)
        value.dir='ltr'
        // Prefer wrapping at folder boundaries without altering copied text.
        let start=0
        for(const {index} of path.matchAll(/[\\/](?=[^\\/])/g)){
          if(!index) continue
          value.append(path.slice(start,index+1))
          node('wbr',value)
          start=index+1
        }
        value.append(path.slice(start))
      }
      at=part.index+part[0].length
      rich=true
    }
    if(at<raw.length) parent.append(raw.slice(at))
  }
  function inline(parent,raw){
    // A single open emphasis marker bounds work even on long runs of
    // unmatched punctuation. Code and paths protect their literal contents.
    let open,at=0
    for(const part of raw.matchAll(tokens)){
      const [mark]=part,i=part.index
      if(mark[0]==='`' || mark[0]==='[') continue
      if(mark==='\n'){open=null;continue}
      const solid=mark==='__'?/[\p{L}\p{N}]/u:null
      if(open && open[0]===mark && i>open.index+2 && !/\s/.test(raw[i-1]) && !solid?.test(raw[i+2]||'')){
        content(parent,raw.slice(at,open.index))
        content(node('strong',parent),raw.slice(open.index+2,i))
        at=i+2
        open=null
        rich=true
      }else if(!/\s/.test(raw[i+2]) && !solid?.test(raw[i-1]||'')) open=part
    }
    content(parent,raw.slice(at))
  }
  function block(start,finish,info){
    const panel=node('div',fragment)
    panel.className='chat-code'
    const bar=node('div',panel)
    bar.className='chat-code-bar'
    const lang=/^([a-z0-9+#._-]{1,32})(?:\s|$)/i.exec(info)?.[1]||'Code'
    node('span',bar,lang)
    const copy=node('button',bar,'Copy code')
    copy.type='button'
    copy.dataset.copyCode=''
    const pre=node('pre',panel)
    pre.tabIndex=0
    pre.setAttribute('role','region')
    pre.setAttribute('aria-label',lang==='Code'?'Code block':lang+' code')
    const content=source.slice(start*2,finish*2-1).join('')
    const code=node('code',pre,content)
    if(lang==='luma-diagram' && content.length<8000){
      void import('/diagram.js').then(({diagramPreview,diagramReader})=>{
        const drawing=diagramPreview('```luma-diagram\n'+content+'\n```')
        if(!drawing) return
        const details=node('details',panel)
        node('summary',details,'Diagram source')
        details.append(pre)
        panel.insertBefore(diagramReader(drawing),details)
      }).catch(()=>{}) // Keep the source if the renderer is unavailable.
    }
    const status=node('span',panel)
    status.setAttribute('role','status')
    status.className='chat-copy-status'
    copyControl(copy,status,code)
    rich=true
    if(lang==='luma-view') return content
  }
  function table(header,layout,start){
    const wrap=node('div',fragment)
    wrap.className='chat-table'
    wrap.tabIndex=0
    wrap.setAttribute('role','region')
    wrap.setAttribute('aria-label','Data table')
    const grid=node('table',wrap)
    function row(parent,items,tag){
      const tr=node('tr',parent)
      layout.forEach((style,i)=>{
        const cell=node(tag,tr)
        if(tag==='th') cell.scope='col'
        if(style.endsWith(':')) cell.className=style.startsWith(':')?'chat-center':'chat-right'
        inline(cell,items[i]||'')
      })
    }
    row(node('thead',grid),header,'th')
    const body=node('tbody',grid)
    let i=start
    while(i<lines.length){
      const items=columns(lines[i])
      if(!items || items.length!==header.length) break
      row(body,items,'td')
      i++
    }
    rich=true
    return i
  }
  function list(i){
    const levels=[]
    let item
    while((item=bullet.exec(lines[i]||''))){
      const indent=item[1].replaceAll('\t','    ').length,ordered=item[2].length>1
      while(levels.length && levels.at(-1).indent>indent) levels.pop()
      if(levels.at(-1)?.indent===indent && levels.at(-1).ordered!==ordered) levels.pop()
      if(!levels.length || levels.at(-1).indent!==indent){
        const list=node(ordered?'ol':'ul',levels.at(-1)?.last||fragment)
        if(ordered) list.start=parseInt(item[2],10)
        levels.push({indent,ordered,list})
      }
      const level=levels.at(-1)
      level.last=node('li',level.list)
      inline(level.last,item[3])
      i++
    }
    rich=true
    return i
  }
  let pending=[],first=0,last=null
  // What one block appended, for a caller that draws the text in parts.
  function mark(kind,start,end,view){
    if(!part) return
    const nodes=[]
    for(let n=last?last.nextSibling:fragment.firstChild;n;n=n.nextSibling) nodes.push(n)
    last=nodes.at(-1)||last
    part.blocks.push({kind,start,end,nodes,rich,depth,elements,view})
    rich=false
  }
  function flush(end){
    if(!pending.length) return
    inline(node('p',fragment),pending.join('\n'))
    pending=[]
    mark('p',first,end)
  }
  for(let i=0;i<lines.length;){
    const line=lines[i]
    if(!line.trim()){flush(i);i++;continue}
    const open=fence.exec(line)
    if(open){
      flush(i)
      let end=i+1
      while(end<lines.length){
        const close=closing.exec(lines[end])?.[1]
        if(close && close[0]===open[1][0] && close.length>=open[1].length) break
        end++
      }
      if(end===lines.length){
        node('p',fragment,source.slice(i*2).join(''))
        mark('open',i,end)
        break
      }
      const view=block(i+1,end,open[2])
      mark('fence',i,end+1,view)
      i=end+1
      continue
    }
    const title=heading.exec(line)
    if(title){
      flush(i)
      depth=Math.min(depth+1,6,Math.max(2,title[1].length))
      inline(node('h'+depth,fragment),title[2])
      rich=true
      mark('heading',i,i+1)
      i++
      continue
    }
    if(line.includes('|') && lines[i+1]?.includes('-')){
      const layout=columns(lines[i+1])
      if(layout?.every(value=>alignment.test(value))){
        const header=columns(line)
        if(header?.length===layout.length && header.every(Boolean)){
          flush(i)
          const end=table(header,layout,i+2)
          mark('table',i,end)
          i=end
          continue
        }
      }
    }
    if(bullet.test(line)){
      flush(i)
      const end=list(i)
      mark('list',i,end)
      i=end
      continue
    }
    if(!pending.length) first=i
    pending.push(line)
    i++
  }
  flush(lines.length)
  if(part) return Object.assign(part,{source,lines})
  if(rich) return fragment
}

// Expects an empty, dedicated content container. The raw source stays with
// the caller, including for Copy answer, note creation and history sync.
export const chatAvatar='<div class="luma-chat-avatar" aria-hidden="true"><img src="/orb.png" alt=""><div class="luma-chat-face"><span></span><em></em><span></span></div></div>'

// For web/chat-text.js, which draws an answer while it arrives. richCandidate is the test of the whole text.
// richBlocks gives the blocks of the text from one block start on, with the heading depth and the element count
// that the blocks before it left, and nothing where the text is too large to format.
export function richCandidate(text){
  return text.length<=MAX_TEXT && hasMarkup.test(text)
}

export function richBlocks(text,{depth,elements}){
  try{return format(text,{depth,elements,blocks:[]})}catch(error){
    if(!(error instanceof RangeError)) throw error
  }
}

export function renderRich(host,text){
  let formatted
  if(typeof text==='string' && richCandidate(text)){
    try{formatted=format(text)}catch(error){
      if(!(error instanceof RangeError)) throw error
    }
  }
  host.classList.toggle('chat-rich',!!formatted)
  if(formatted) host.replaceChildren(formatted)
  else host.textContent=text??''
  return !!formatted
}

// Only typed receipts from the active conversation are eligible. This never
// parses the answer for URLs, tool calls, paths or executable UI elements.
const controllers=new WeakMap()
function part(tag,cls,text){
  const node=document.createElement(tag)
  node.className=cls
  if(text!=null) node.textContent=text
  return node
}

function fileDisclosure(card,file,read,valid,owner){
  const toggle=part('button','output-toggle','Show contents')
  toggle.type='button'
  toggle.setAttribute('aria-expanded','false')
  const region=part('div','output-contents')
  region.hidden=true
  const status=part('span','output-status')
  status.setAttribute('role','status')
  let request
  function clear(){
    request?.abort()
    request=null
    region.replaceChildren()
    region.hidden=true
    status.textContent=''
    toggle.textContent='Show contents'
    toggle.setAttribute('aria-expanded','false')
  }
  owner.signal.addEventListener('abort',clear,{once:true})
  toggle.onclick=async event=>{
    if(!event.isTrusted || !card.isConnected || owner.signal.aborted) return
    if(request || !region.hidden) return clear()
    if(!valid() || document.hidden) return
    const ctrl=request=new AbortController()
    const current=()=>request===ctrl && card.isConnected && !owner.signal.aborted && valid()
    status.textContent='Verifying file…'
    toggle.textContent='Cancel'
    try{
      // The caller verifies size and digest against the current chat manifest.
      const text=await read(file,ctrl.signal)
      if(!current() || document.hidden) return
      if(typeof text!=='string' || text.length>65536) throw Error()
      const body=part('div','output-text')
      if(/\.md$/i.test(file.name)) renderRich(body,text)
      else if(/\.json$/i.test(file.name)){
        try{body.textContent=JSON.stringify(JSON.parse(text),null,2)}
        catch{body.textContent=text}
      }else body.textContent=text
      if(!text) body.textContent='Empty file'
      region.replaceChildren(body)
      region.tabIndex=0
      region.setAttribute('role','region')
      region.setAttribute('aria-label',file.name)
      region.hidden=false
      status.textContent=''
      toggle.textContent='Hide contents'
      toggle.setAttribute('aria-expanded','true')
      request=null
    }catch{
      if(!current()) return
      request=null
      status.textContent='Couldn’t verify this file. Check Chat files for the latest version.'
      toggle.textContent='Retry'
    }finally{if(request===ctrl) clear()}
  }
  card.append(toggle,status,region)
  return clear
}

// The coordinator decides whether a grant is available and describes its
// exact scope. Never infer it from the model's text or the action name.
export function chatApprovalScope(job){
  return job?.canApproveChat===true && typeof job.approvalScope==='string'?job.approvalScope.trim():''
}

let outputNumber=0
export function renderOutputs(host,{agent,fileActions,read,valid=()=>true,machine,actions}={}){
  controllers.get(host)?.abort()
  host.replaceChildren()
  host.classList.add('chat-outputs')
  host.hidden=true
  if(!Array.isArray(agent?.steps) || !valid()) return false
  const owner=new AbortController()
  controllers.set(host,owner)
  const seen=new Set(),results=[]
  for(const step of agent.steps.slice(-32).reverse()){
    if(step?.state!=='done') continue
    if(step.kind==='file'){
      if(!Array.isArray(agent.files) || seen.has(step.saved)) continue
      const file=agent.files.find(f=>f?.name===step.saved && f?.sha256===step.sha256)
      if(!file || typeof file.name!=='string' || !/^[^/\\\p{C}]{1,96}\.(txt|md|csv|json)$/iu.test(file.name) ||
        !Number.isInteger(file.size) || file.size<0 || file.size>65536 || !/^[a-f0-9]{64}$/i.test(file.sha256)) continue
      seen.add(file.name)
      results.push({step,file})
    }else if(step.kind==='action' && step.jobId && step.target && !seen.has('job:'+step.jobId)){
      seen.add('job:'+step.jobId)
      results.push({step})
    }else if(step.kind==='browser' && !seen.has('browser')){
      seen.add('browser')
      results.push({step})
    }
  }
  if(!results.length) return false
  const nodes=document.createDocumentFragment()
  for(const {step,file} of results.reverse()){
    const card=part('section','chat-output')
    card.dataset.kind=step.kind
    const heading=file?'File saved':step.kind==='browser'?'Browser activity':'Action completed'
    const tag=part('button','output-tag')
    tag.type='button'
    tag.append(part('span','output-kind',heading))
    const body=part('div','output-body')
    body.id='chat-output-'+(++outputNumber)
    body.hidden=true
    tag.setAttribute('aria-controls',body.id)
    tag.setAttribute('aria-expanded','false')
    const dest=step.target && machine?.(step.target)
    const meta=file?(file.size<1024?file.size+' B':(file.size/1024).toFixed(1)+' KB'):dest
    const brief=file?.name||dest||step.title
    if(brief && brief!==heading) tag.append(part('bdi','output-meta',brief))
    card.append(tag,body)
    const title=part('strong','output-title',file?.name||step.title||heading)
    title.dir='auto'
    body.append(title)
    if(meta) body.append(part('bdi','output-meta',meta))
    if(!file && step.detail && step.detail!==step.title){
      const detail=part('p','output-detail',step.detail)
      detail.dir='auto'
      body.append(detail)
    }
    const buttons=file?fileActions?.(file):actions?.(step)
    if(buttons) body.append(buttons)
    const clear=file && read?fileDisclosure(body,file,read,valid,owner):null
    tag.onclick=()=>{
      if(owner.signal.aborted || !valid()) return
      body.hidden=!body.hidden
      tag.setAttribute('aria-expanded',String(!body.hidden))
      if(body.hidden) clear?.()
    }
    nodes.append(card)
  }
  host.append(nodes)
  host.hidden=false
  return true
}

// The coordinator supplies only the child turn, its provider and safe progress.
// The destination can be different from the machine supplying the AI.
export function delegatedTasks(open,issue){
  const group=part('details','la-children'),heading=part('summary',''),list=part('div','la-task-list')
  const count=part('strong',''),attention=part('span','la-task-review')
  heading.append(count,attention)
  group.append(heading,list)
  group.hidden=true
  let parent,keys=''
  function sync(row,devices=[]){
    const tasks=row?.luma?row.delegates||[]:[]
    if(!tasks.length){
      if(keys) list.replaceChildren()
      keys=''
      parent=undefined
      group.hidden=true
      return
    }
    const turn=JSON.stringify([row.chatId,row.turnId])
    const identity=JSON.stringify([turn,tasks.map(t=>[t.chatId,t.turnId])])
    if(parent!==turn){
      parent=turn
      group.open=true
      list.scrollTop=0
    }
    if(keys!==identity){
      keys=identity
      list.replaceChildren(...tasks.map(task=>{
        const link=part('button','la-task')
        link.type='button'
        link.innerHTML='<span class="la-task-info"><bdi></bdi><small dir="auto"></small></span><span class="la-task-status"></span>'
        link.onclick=async()=>{
          if(link.disabled || keys!==identity || !list.contains(link)) return
          link.disabled=true
          try{await open(task.chatId,task.turnId)}
          catch(error){if(keys===identity) issue?.(error?.message||'Open the latest chat to continue.')}
          finally{link.disabled=false}
        }
        return link
      }))
    }
    // Keep focus, scroll position and the user's open/closed choice on refresh.
    const set=(el,text)=>{if(el.textContent!==text) el.textContent=text}
    const machine=id=>devices.find(d=>d.id===id)?.name
    let pending=0,working=false
    tasks.forEach((task,index)=>{
      const link=list.children[index],info=link.firstElementChild
      const review=task.needsInput || task.state==='review'
      if(review) pending++
      if(review || ['running','queued','waiting'].includes(task.state)) working=true
      const state=review?'review':task.state
      const status=review?'Needs you':task.activity||task.detail||'View task'
      const via=task.host && task.host!==task.target && machine(task.host)
      const provider=task.provider && via?task.provider+' via '+via:task.provider
      set(info.firstElementChild,machine(task.target)||'Task '+(index+1))
      set(info.lastElementChild,provider||'')
      set(link.lastElementChild,status)
      if(link.dataset.state!==state) link.dataset.state=state
    })
    const total=tasks.length+' task'+(tasks.length===1?'':'s')
    set(count,working?'Luma is coordinating '+total:tasks.length+' delegated task'+(tasks.length===1?'':'s'))
    set(attention,pending?pending+' '+(pending===1?'needs':'need')+' you':'')
    group.hidden=false
  }
  return {group,sync}
}

// A model reply is untrusted text. Only the matching coordinator turn may
// supply a page or a delegated chat to open, never a URL in the transcript.
const resultPages=new Map(Object.entries({chats:'Chats',browsers:'Browsers',desktops:'Desktops',organizer:'Notes',goals:'Goals',schedules:'Schedules',
  workflows:'Workflows',clips:'Clipboard',machines:'Constellation',universes:'Universes',advanced:'Advanced',
  activity:'History',settings:'Settings',account:'Account',usage:'Usage'}))
export function hasRemoteShortcut(host,page){
  return (page==='desktops' || page==='browsers') && !!host?.querySelector(
    '#chat-remote-tools:not([hidden]) [data-chat-remote="'+page+'"]:enabled:not([hidden])')
}
export function chatResults(field,{open,navigate,issue}){
  const host=document.createElement('div')
  host.className='la-results'
  host.hidden=true
  host.setAttribute('role','group')
  host.setAttribute('aria-label','Luma results')
  const tasks=delegatedTasks(open,issue)
  host.append(tasks.group)
  field.form.before(host)
  let pending,rendered
  function request(chatId,turnId){pending={chatId,turnId}}
  function sync(session,devices=[]){
    const row=session?.luma?session:undefined
    const receipt=row?.state==='complete' && row.lumaAction
    const page=resultPages.get(receipt?.page)
    const shortcut=hasRemoteShortcut(field.form.parentElement,receipt?.page)
    tasks.sync(row,devices)
    host.hidden=(!page || shortcut) && tasks.group.hidden
    const key=page?JSON.stringify([row.chatId,row.turnId,receipt,shortcut]):''
    if(rendered!==key){
      rendered=key
      host.querySelector('.la-receipt')?.remove()
      if(page && !shortcut){
        const label=receipt.noteId?'Open note':receipt.workflowId?'Open workflow':'Open '+page
        const button=part('button','la-receipt',label+' ↗')
        button.type='button'
        button.onclick=async()=>{
          if(button.disabled || key!==rendered) return
          button.disabled=true
          try{await navigate(receipt)}catch(error){issue(error.message)}
          finally{button.disabled=false}
        }
        host.append(button)
      }
    }
    // A live "show me" request may move the foreground page once. Never
    // replay navigation on reload, on another device, or over a new draft.
    if(!pending || pending.chatId!==row?.chatId || pending.turnId!==row.turnId ||
       !['failed','stopped','complete'].includes(row.state)) return
    pending=undefined
    if(page && !receipt.noteId && !receipt.workflowId) queueMicrotask(()=>{
      if(key===rendered && field.getClientRects().length && !field.value && !document.hidden &&
          !document.querySelector('dialog[open]') && !field.form.querySelector('.la-attachments button'))
        Promise.resolve(navigate(receipt)).catch(error=>issue(error.message))
    })
  }
  return {request,sync,cancel(){pending=undefined}}
}
