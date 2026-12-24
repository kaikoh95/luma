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

// Expects an empty, dedicated content container. The raw source stays with
// the caller, including for Copy answer, note creation and history sync.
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
