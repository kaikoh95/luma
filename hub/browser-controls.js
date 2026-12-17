import {randomBytes,randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {sensitive} from './agent-handoffs.js'
import {permittedLabel} from './desktop-task.js'
import {publicFrame} from './browser-frame.js'

const changed='The page or control changed. Inspect the current tab again.'
class MovingFrame extends Problem{}
const invalid='Choose a listed control and a non-sensitive value for that action.'
const hidden=()=>({private:true,text:'',controls:[]})
const dispose=handle=>handle?.dispose().catch(()=>{})
const unsafe=value=>sensitive(value) ||
  /(?::\/\/|(?:data|javascript|mailto|tel|file):|www\.|@\w|[\p{L}\d-]\.[\p{L}]{2,}\b|\b(?:\d[ -]?){9,}\b|\b\d{4,8}\b)/iu.test(value.normalize('NFKC'))
// DOM labels are joined with newlines. Longer runs of identical words (for
// example a column of Next buttons) can resemble six groups of a pairing code.
// Fold only those runs for inspection. Preserve real codes, including codes
// split into six separate elements, and never normalize a typed value here.
const hasSecret=text=>sensitive(text.replace(/^([a-zA-Z]{4})(?:\n\1){6,}$/gm,'$1').replace(/\s+/g,' '))
const plain=(value,max)=>typeof value==='string' && value.length<=max && value.trim() &&
  value.isWellFormed() && !/[\p{C}\u2028\u2029]/u.test(value) && !unsafe(value)

const surfaceLabel=value=>permittedLabel(value) &&
  !/\b(?:cancel|unsubscribe|purchase|order|book now|donate|checkout|charge|archive|block|report|reject|decline|enroll|reset|uninstall|overwrite|discard|clear|log out|sign out|join|consent|upgrade|disable|enable|message|email|telephone|phone|address|bank|payment|card|profile|account|personal)\b/i.test(value.normalize('NFKC'))
const boxValid=box=>box && [box.x,box.y,box.width,box.height].every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
  box.width && box.height && box.x+box.width<=1.000001 && box.y+box.height<=1.000001

// Static, main-document-only pass. Keep nodes, destination guards and option
// identities in the document. Never read input values, editable text, selected
// values, URLs as page content, or page-provided code.
function snapshot({origin,frame}){
  const blocked={private:true}
  if(!document.body || location.origin!==origin) return blocked
  const clean=s=>s.replace(/[\s\p{C}]+/gu,' ').trim()
  const words=s=>s.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_\W]+/g,' ')
  const restricted=s=>/\b(?:log ?(?:in|on|out)|sign ?(?:in|out|up)|auth(?:enticate|entication|orize)?|sso|oauth2?|register|user ?name|pass(?:word|code|key|phrase|wd)|otp|pin|2fa|mfa|verification|verify|one time|security code|(?:h|re)?captcha|challenge|turnstile|payment|billing|checkout|card ?(?:number|holder)|(?:credit|debit) card|cvv|cvc|cc (?:name|number|exp|csc)|api key|token|secret)\b/i.test(words(s))
  const task=s=>restricted(s) || /\b(?:upload|download|choose file|attach file|pay now|place order|confirm purchase)\b/i.test(words(s))
  if(restricted(decodeURIComponent(location.pathname)) || restricted(document.title)) return blocked
  const omitted='script,style,template,noscript,svg,canvas,object,embed,output,datalist,[hidden],[inert],[aria-hidden="true"]'
  const field='input,textarea,select,[contenteditable],[role="textbox"],[role="searchbox"],[role="combobox"]'
  const candidates=[],names=new Map(),parts=[],painted=[],suggestions=[]
  let count=0,chars=0,paintedLength=0,privatePage=false,visual=!!frame
  const viewport=r=>r.width>0 && r.height>0 && r.right>0 && r.bottom>0 && r.left<innerWidth && r.top<innerHeight
  const visible=(el,r)=>{
    if(!viewport(r)) return false
    const hit=document.elementFromPoint((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,
      (Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2)
    return hit && el.contains(hit)
  }
  const range=document.createRange()
  function walk(node,depth){
    if(++count>16000 || depth>96){privatePage=true;return ''}
    if(node.nodeType===Node.TEXT_NODE){
      if(!node.length) return ''
      const value=clean(node.data.slice(0,8192))
      if(!value) return ''
      if(chars<8192 || visual){
        range.selectNodeContents(node)
        const rect=range.getBoundingClientRect()
        if(chars<8192 && visible(node.parentElement,rect)){
          parts.push(value)
          chars+=value.length
        }
        // A partially obscured line may fail the control hit test. Still
        // inspect every visible fragment before releasing the image.
        if(visual && viewport(rect)){
          paintedLength+=value.length
          if(node.length>8192 || paintedLength>16384) visual=false
          else {
            // Search autocomplete can show dates and numbers while a
            // submission awaits approval. Keep only structural paths, never
            // page-provided selectors, for hiding these fragments in place.
            let el=node.parentElement
            if(suggestions.length<32 && /[0-9]{4}/.test(value) && el.closest('[role="listbox"] [role="option"]')){
              const path=[]
              while(el!==document.body && el.parentElement && path.length<32){
                path.unshift(Array.prototype.indexOf.call(el.parentElement.children,el)+1)
                el=el.parentElement
              }
              if(el===document.body && path.length) suggestions.push({index:painted.length,path})
            }
            painted.push(value)
          }
        }
      }
      return value.slice(0,256)
    }
    if(node.nodeType!==Node.ELEMENT_NODE || node.matches(omitted)) return ''
    const style=getComputedStyle(node)
    if(style.display==='none' || style.visibility!=='visible' || style.opacity==='0' || style.contentVisibility==='hidden') return ''
    const rect=node.getBoundingClientRect()
    const isField=node.matches(field)
    const hint=['aria-label','title','placeholder','autocomplete','id','name','type'].map(a=>node.getAttribute(a)||'').join(' ')
    if(visual && (node.shadowRoot || node.matches('img') && restricted(node.alt) ||
      isField && /\b(?:email|tel|address|birth|cc|name|bank|account|passport)\b/i.test(words(hint)))) visual=false
    if((isField && node.type!=='hidden' && restricted(hint)) ||
      (node.matches('iframe') && restricted(hint+' '+node.getAttribute('src'))) ||
      /\b(?:(?:h|re|g re)?captcha|turnstile)\b/i.test(words(node.getAttribute('class')||''))){
      privatePage=true
      return ''
    }
    if(node.matches('button,summary,a[href],input,textarea,select,[role="button"]') && visible(node,rect) &&
      !node.closest('[aria-disabled="true"],[aria-readonly="true"]') && !node.matches(':disabled,[readonly],[download]') &&
      !node.isContentEditable && style.pointerEvents!=='none') candidates.push(node)
    let name=''
    if(!isField) for(const child of node.childNodes){
      const text=walk(child,depth+1)
      if(privatePage) return ''
      if(text && name.length<256) name+=(name?' ':'')+text
    }
    if(node.matches('h1,h2,[role="heading"],legend,form,dialog,[role="dialog"]') && restricted(name+' '+hint)) privatePage=true
    if(node.id || node.matches('label,button,summary,a,[role="button"]')) names.set(node,name)
    return name
  }
  walk(document.body,0)
  const text=parts.join('\n')
  if(privatePage || /\b(?:verify (?:that )?you|are you (?:a )?human|not a robot|checking your browser|security check|verification code|enter (?:the |your )?code|confirm your identity|(?:log|sign) in to continue|payment (?:details|method)|card number|(?:h|re)?captcha)\b/i.test(words(text))) return blocked
  // A malformed action on an unrelated form must not invalidate the page.
  const searchForm=form=>{
    if(form.getAttribute('role')==='search') return true
    try{return /(?:^|\/)search\/?$/i.test(new URL(form.action).pathname)}catch{return false}
  }
  const entries=[]
  for(const node of candidates){
    const attr=a=>node.getAttribute(a)||''
    const type=node.type
    let role
    if(node.matches('a[href]')) role='link'
    else if(node.matches('button,summary,input[type="button"],input[type="submit"]') ||
      (!node.matches('label,input,textarea,select') && attr('role')==='button')) role='button'
    else if(node.matches('textarea') || node.matches('input') && ['search','text'].includes(type)) role=type==='search'?'searchbox':'textbox'
    else if(node.matches('select') && !node.multiple) role='combobox'
    else if(node.matches('input') && ['radio','checkbox'].includes(type)) role=type
    else continue
    const labelled=attr('aria-labelledby').split(/\s+/).map(id=>names.get(document.getElementById(id))).join(' ').trim()
    const printed=Array.from(node.labels||[],el=>names.get(el)).join(' ').trim() || names.get(node) || ''
    // A native search submit often has no text node or ARIA name. Its
    // printed caption is a static HTML attribute. Recognize only these
    // literal search labels, never a user's typed value or a hidden field.
    const form=node.form
    const searchSubmit=node.matches('input[type="submit"]') && form?.method==='get' &&
      !form.target && !node.matches('[formaction],[formmethod],[formtarget]') &&
      !document.querySelector('base[target]') && !form.querySelector('[formaction],[formmethod],[formtarget]') &&
      searchForm(form) &&
      form.querySelector('input[type="search"],textarea[name="q"],input[name="q"]') &&
      /^(?:Google Search|Search|Search Google|Find)$/i.test(attr('value'))
    const label=clean(labelled || attr('aria-label') || printed || attr('placeholder') || attr('title') ||
      (searchSubmit?attr('value'):''))
    if(node.matches(field) && restricted(label+' '+printed)) return blocked
    if(!label || label.length>110 || task(label+' '+printed) || node.closest('label')?.control?.type==='file' ||
      node.querySelector('input[type="file"]')) continue
    if(form?.querySelector('input[type="file"],input[type="password"]')) continue
    const destination=role==='link'?node.href:node.hasAttribute('formaction')?node.formAction:form?.action
    let path=''
    if(destination){
      try{
        const url=new URL(destination)
        path=decodeURIComponent(url.pathname+url.search+url.hash)
        if(!/^https?:$/.test(url.protocol) || url.origin!==origin || url.username || url.password || task(path)) continue
      }catch{continue}
    }
    const meta={label,role}
    let options
    if(role==='checkbox' || role==='radio') meta.checked=node.checked
    if(role==='combobox'){
      if(node.options.length>40) continue
      options=Array.from(node.options).filter(o=>!o.matches(':disabled,[hidden]') && !o.closest('optgroup[hidden]'))
      meta.options=options.map(o=>clean(o.label))
      if(!options.length || new Set(meta.options).size!==options.length || meta.options.some(s=>!s || s.length>110 || task(s))) continue
    }
    const expanded=node.matches('summary')?node.parentElement?.open:attr('aria-expanded')
    const ordinary=node.tagName==='BUTTON' && !form && !destination && printed===label &&
      (type==='button'||!node.hasAttribute('type')) &&
      !node.matches('[form],[formaction],[formmethod],[popovertarget],[commandfor]') && !node.closest('form')
    // The paused owner can act on ordinary controls, never implicit submits,
    // new windows or fields marked for personal information.
    const hint=words([attr('id'),attr('name'),attr('placeholder'),attr('autocomplete'),attr('title'),printed,path].join(' '))
    const local=!task(hint) && !/\b(?:email|e mail|given name|family name|full name|tel|phone|address|postal|birth|cc|bank|account|social security|passport|delete|remove|submit|pay|buy|order|confirm|approve|transfer|send|destroy|erase|revoke|grant|subscribe|unsubscribe|publish|share|reset|purchase|checkout|charge|install|save|accept|allow|sign out|log out|run|execute|export|cancel|discard|unlock|terminate)\b/i.test(hint)
    const owner=local && (role==='button'?ordinary:role==='link'?
      printed===label && (!node.target || node.target==='_self') && !node.hasAttribute('ping') && !document.querySelector('base[target]'):
      !node.matches('[formaction],[formtarget],[list]') && !node.closest('label')?.querySelector('a,button'))
    if(owner && role==='link' && !node.hasAttribute('onclick') && !node.hasAttribute('role') &&
       !node.hasAttribute('download') && !node.closest('form') && !node.hasAttribute('data-method')) meta.navigate=true
    // Only an ordinary same-site GET search can be submitted from the
    // owner view. A generic editable field always remains fill-only.
    if(owner && form && (role==='searchbox'||role==='textbox') && form.method==='get' &&
      (!form.target || form.target==='_self') && !document.querySelector('base[target]') &&
      /^(?:q|s|query|search|keywords)$/i.test(node.name) &&
      (role==='searchbox' || searchForm(form)) &&
      !form.querySelector('[formaction],[formmethod],[formtarget]') &&
      Array.from(form.elements).every(el=>el===node || el.type==='hidden' || el.type==='submit')) meta.search=true
    const signature=JSON.stringify([meta,expanded,printed,type,attr('name'),destination,form?.method,attr('formmethod'),attr('target'),attr('formtarget'),ordinary,owner,searchSubmit])
    entries.push({node,meta,signature,form,options,ordinary,owner})
    if(entries.length===36) break
  }
  // A navigation label on a landing page isn't a sign-in form. The
  // document, headings, fields and verification checks above still apply.
  if(visual && restricted(painted.filter(line=>!/^(?:sign (?:in|up)|log in|register)$/i.test(line)).join(' '))) visual=false
  return {text,entries,document,url:location.href,visual,painted,suggestions,viewport:[scrollX,scrollY,innerWidth,innerHeight]}
}

// A second scan must identify the same live DOM node with the same meaning,
// form, destination, checkbox state and options. Never re-resolve by label.
function exact({before,after,index,option}){
  if(before.document!==document || before.url!==after.url || after.private) return null
  const old=before.entries[index]
  const next=after.entries.find(e=>e.node===old.node)
  if(!next || !next.node.isConnected || next.form!==old.form || next.signature!==old.signature ||
    old.options?.some((item,i)=>item!==next.options[i])) return null
  return option===undefined?next.node:next.options[option]
}

// Use the same approved main-document controls and clipped viewport as the
// planner. A picture never supplies input coordinates.
function layout({before,after}){
  if(before.document!==document || before.url!==after.url || before.text!==after.text ||
      before.entries.length!==after.entries.length || after.private) return null
  const boxes=[]
  for(const [i,entry] of before.entries.entries()){
    const next=after.entries[i]
    if(entry.node!==next.node || !entry.node.isConnected || entry.signature!==next.signature ||
       entry.form!==next.form) return null
    const box=entry.node.getBoundingClientRect()
    const x=Math.max(0,box.left/innerWidth),y=Math.max(0,box.top/innerHeight)
    boxes.push({x,y,width:Math.min(1,box.right/innerWidth)-x,height:Math.min(1,box.bottom/innerHeight)-y,
      ordinary:entry.ordinary && next.ordinary,owner:entry.owner && next.owner})
  }
  return boxes
}

export class BrowserControls {
  #page
  #origin
  #generation=0
  #snapshot
  #refs=new Map()
  constructor(page,expectedOrigin=new URL(page.url()).origin){
    this.#page=page
    this.#origin=expectedOrigin
  }
  clear(){
    this.#generation++
    this.#refs.clear()
    dispose(this.#snapshot)
    this.#snapshot=undefined
  }
  #current(generation){
    requireThat(generation===this.#generation && !this.#page.isClosed() &&
      new URL(this.#page.url()).origin===this.#origin,409,changed)
  }
  // Both kinds of owner views use identical privacy and layout checks.
  // Frames never become planner observations or reusable action inputs.
  async #capture(handle,view,boxes,generation){
    if(!boxes || !view.visual || hasSecret(view.painted.join('\n'))) return
    const masks=[]
    for(const [index,line] of view.painted.entries()){
      if(!unsafe(line) || /^(?:©\s*)?(?:19|20)\d{2}(?:\s+[\p{L} ]+)?$/u.test(line)) continue
      // Only ordinary numbered suggestions qualify for masking. Codes,
      // addresses and sensitive lines still withhold the entire image.
      const suggestion=view.suggestions.find(item=>item.index===index)
      if(!suggestion || sensitive(line) || !/\p{L}/u.test(line) || unsafe(line.replace(/\b[0-9]{4}\b/g,''))) return
      masks.push(suggestion.path)
    }
    const image=await publicFrame(this.#page,masks).catch(()=>undefined)
    this.#current(generation)
    const after=await this.#page.evaluateHandle(snapshot,{origin:this.#origin,frame:true})
    try{
      if(await after.evaluate(s=>s.private)) return null
      const current=await this.#page.evaluate(layout,{before:handle,after})
      if(!current || JSON.stringify(current)!==JSON.stringify(boxes) ||
        !await after.evaluate((s,prior)=>s.visual && JSON.stringify(s.painted)===JSON.stringify(prior.painted) &&
          JSON.stringify(s.suggestions)===JSON.stringify(prior.suggestions) && s.viewport.every((v,i)=>v===prior.viewport[i]),handle))
        throw new MovingFrame(409,changed)
      this.#current(generation)
      return image
    }finally{dispose(after)}
  }
  async inspect({surface=false,frame=false}={}){
    if(!surface || !frame) return this.#inspect(surface,frame)
    // Incoming fonts and page transitions can move controls between the
    // before/after checks. Discard the whole image and all of its references.
    // Retry only a read, and only while nobody has retired the original scan.
    const generation=this.#generation+1
    try{return await this.#inspect(true,true)}
    catch(error){
      if(!(error instanceof Problem && error.status===409)) throw error
      this.#current(generation)
      await this.#page.waitForTimeout(180)
      this.#current(generation)
      return this.#inspect(true,true)
    }
  }
  async #inspect(surface,frame){
    this.clear()
    const generation=this.#generation
    let handle
    try{
      this.#current(generation)
      const scan={origin:this.#origin,frame:surface && frame}
      handle=await this.#page.evaluateHandle(snapshot,scan)
      const view=await handle.evaluate(s=>s.private?null:{text:s.text,visual:s.visual,painted:s.painted,suggestions:s.suggestions,
        back:window.navigation?.canGoBack===true,forward:window.navigation?.canGoForward===true,controls:s.entries.map(e=>e.meta)})
      this.#current(generation)
      if(!view || hasSecret(view.text)) return hidden()
      const boxes=surface && await this.#page.evaluate(layout,{before:handle,after:handle})
      this.#current(generation)
      const image=await this.#capture(handle,view,boxes,generation)
      this.#current(generation)
      if(image===null) return hidden()
      let bytes=0
      const controls=[]
      for(const [index,{label,role,options,checked,navigate,search}] of view.controls.entries()){
        const max=surface?96:110
        if(!plain(label,max) || options?.some(o=>!plain(o,max))) continue
        const ref=surface?randomUUID():'c'+randomBytes(9).toString('base64url')
        const item={ref,role,label,...(options?{options:[...options]}:{}),...(typeof checked==='boolean'?{checked}:{})}
        const rect=boxes?.[index]
        if(surface){
          if(!rect?.owner || !boxValid(rect) || !surfaceLabel(label) || options?.some(o=>!surfaceLabel(o))) continue
          const {x,y,width,height}=rect
          const op=role==='combobox'?'select':['textbox','searchbox'].includes(role)?'fill':'click'
          Object.assign(item,{op,x,y,width,height,...(navigate?{navigate:true}:{}),...(search?{search:true}:{})})
          const size=Buffer.byteLength(JSON.stringify(item))+1
          if(bytes+size>18*1024) continue
          bytes+=size
        }
        this.#refs.set(ref,{index,role,label,options,rect,search:surface && search})
        controls.push(item)
      }
      const text=view.text.split('\n').filter(line=>!unsafe(line)).join('\n').slice(0,surface?1200:4800).toWellFormed()
      this.#snapshot=handle
      handle=undefined
      return {text,controls,private:false,...(surface && frame?{navigation:{back:view.back,forward:view.forward}}:{}),...(image?{frame:image}:{})}
    }catch{throw new Problem(409,changed)}
    finally{dispose(handle)}
  }
  describe(input){return this.#check(input,false)}
  async preview(input){
    const generation=this.#generation
    // Let late autocomplete results settle, then recheck the exact same
    // target. Only retry a read. A continuously moving page gets text only.
    for(let attempt=0;;attempt++){
      try{return await this.#check(input,false,'preview')}
      catch(error){
        if(!(error instanceof MovingFrame)) throw error
        this.#current(generation)
        if(attempt) return this.#check(input,false,'layout')
        await this.#page.waitForTimeout(180)
        this.#current(generation)
      }
    }
  }
  manual(ref){return this.#check({op:'click',ref},true,'manual')}
  perform(input){return this.#check(input,true)}
  async #check(input,perform,mode){
    const {op,ref,value}=input||{}
    requireThat(typeof ref==='string' && ['click','fill','select'].includes(op) &&
      Object.keys(input).every(key=>key==='op'||key==='ref'||key==='value' && op!=='click'||key==='submit' && op==='fill' && input.submit===true),400,invalid)
    const record=this.#refs.get(ref)
    requireThat(record,409,changed)
    requireThat(!input.submit || record.search,400,invalid)
    const {role,label,options,index}=record
    requireThat(op==='fill'?['textbox','searchbox'].includes(role) && plain(value,500):
      op==='select'?role==='combobox' && options.includes(value):
      ['button','link','checkbox','radio'].includes(role),400,invalid)
    if(record.rect && op==='fill') requireThat(!/(?:\d[ ().+-]*){9}/u.test(value.normalize('NFKC')),400,invalid)
    const generation=this.#generation
    let after,node,choice,dispatched=false
    try{
      this.#current(generation)
      const before=this.#snapshot
      after=await this.#page.evaluateHandle(snapshot,{origin:this.#origin,frame:mode==='preview'})
      const text=await after.evaluate(s=>s.private?null:s.text)
      requireThat(text!==null && !hasSecret(text),409,changed)
      node=await this.#page.evaluateHandle(exact,{before,after,index})
      const element=node.asElement()
      requireThat(element,409,changed)
      if(op==='select') choice=await this.#page.evaluateHandle(exact,{before,after,index,option:options.indexOf(value)})
      this.#current(generation)
      if(record.rect){
        const boxes=await this.#page.evaluate(layout,{before,after})
        this.#current(generation)
        requireThat(boxes?.[index]?.owner && JSON.stringify(boxes[index])===JSON.stringify(record.rect),409,changed)
      }
      if(mode){
        const unchanged=await this.#page.evaluate(layout,{before,after})
        // A dynamic counter or search suggestion may have changed the
        // surrounding layout. Keep only the exact, already-verified target
        // in that case. Alternative clicks still require the full old layout.
        const boxes=unchanged || mode!=='manual' && await this.#page.evaluate(layout,{before:after,after})
        this.#current(generation)
        requireThat(Array.isArray(boxes) && boxes.length<=36,409,changed)
        const controls=[],names=new Map()
        const key=label=>label.normalize('NFKC').toLowerCase()
        for(const {label} of this.#refs.values()) names.set(key(label),(names.get(key(label))||0)+1)
        const target=unchanged?index:await after.evaluate((s,node)=>s.entries.findIndex(e=>e.node===node),node)
        for(const [token,item] of this.#refs){
          if(!unchanged && token!==ref) continue
          const rect=boxes[unchanged?item.index:target]
          requireThat(boxValid(rect),409,changed)
          const {x,y,width,height}=rect
          const manual=rect.ordinary===true && item.role==='button' && names.get(key(item.label))===1 && permittedLabel(item.label)
          if(mode==='manual' && token===ref) requireThat(manual,409,changed)
          controls.push({role:item.role,label:item.label,x,y,width,height,target:token===ref,
            ...(manual && token!==ref?{manualRef:token}:{})})
        }
        if(mode!=='manual'){
          const frame=mode==='preview'?await this.#capture(after,await after.evaluate(s=>({visual:s.visual,painted:s.painted,suggestions:s.suggestions})),boxes,generation):undefined
          this.#current(generation)
          requireThat(frame!==null && controls.some(item=>item.target),409,changed)
          return {text:text.split('\n').filter(line=>!unsafe(line)).join('\n').slice(0,1200).toWellFormed(),controls,...(frame?{frame}:{})}
        }
      }
      if(!perform) return {role,label}
      // Retire the entire snapshot before dispatch, even if the outcome is
      // uncertain. Use Playwright's actionability checks with no force.
      this.clear()
      const timeout=2000
      dispatched=true
      if(op==='click') await element.click({timeout})
      else if(op==='fill'){
        await element.fill(value,{timeout})
        if(input.submit){
          // Input handlers can replace the search field or change a form
          // destination. Revalidate after filling, before any submission.
          const latest=await this.#page.evaluateHandle(snapshot,{origin:this.#origin})
          try{
            const matched=await this.#page.evaluateHandle(exact,{before:after,after:latest,index})
            const same=matched.asElement()
            await dispose(matched)
            requireThat(same,409,changed)
            await element.evaluate(node=>{
              if(!node.isConnected || node.form?.method!=='get' || new URL(node.form.action).origin!==location.origin)
                throw Error()
              HTMLFormElement.prototype.requestSubmit.call(node.form)
            })
            await this.#page.waitForTimeout(140)
          }finally{dispose(latest)}
        }
      }
      else {
        requireThat(choice.asElement(),409,changed)
        await element.selectOption(choice.asElement(),{timeout})
      }
    }catch(error){
      if(error instanceof MovingFrame && mode==='preview') throw error
      if(generation===this.#generation) this.clear()
      const problem=new Problem(409,changed)
      if(dispatched) problem.dispatched=true
      throw problem
    }finally{dispose(node);dispose(choice);dispose(after)}
  }
}
