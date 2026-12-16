import {Problem,requireThat} from './core.js'
import {BrowserControls} from './browser-controls.js'
import {browserPage,publicPage} from './agent-public-page.js'
import {wwwAlternative} from './agent-handoffs.js'
import {sensitive} from './agent-handoffs.js'

export const liveTool={id:'liveBrowser',name:'Live browser',
  description:'For interactive sites use {op:"open",url} with a public HTTPS landing page without parameters. A fresh isolated tab opens on the computer running this agent after review, even without a monitor. {op:"inspect"} refreshes visible text and controls, {op:"controls",offset} lists more, {op:"scroll",direction:"up"|"down"}. Use only current refs with {op:"click",ref} or {op:"fill"|"select",ref,value} (visible option label). Each change requires owner review. For consequential click, fill and select actions, include both impact (what could change) and alternative (a safer option), in plain text up to 180 characters each. {op:"handoff"} pauses for the person. {op:"tabs"}, {op:"switch"|"close",tab}. Use the current page to verify outcomes. Never enter private information or attempt login, payment or verification.'}
const invalid='Choose a valid live browser operation for the active tab.'
const missing='Choose an open live tab from this task.'
const unavailable='The page changed or could not be opened. Check the live browser on the selected computer before trying again.'
const keys=(input,fields)=>requireThat(Object.keys(input).every(key=>key==='op'||fields.includes(key)),400,invalid)
const clip=(s,n)=>s.slice(0,n).toWellFormed()
const result=(data,detail,reviewed=false)=>({text:JSON.stringify(data),detail,reviewed})

// The owner authorizes one origin and one turn. A prompt can change who
// holds the tab, never the origin, the provider or the scope of that grant.
export class LiveBrowser{
  #window
  #tabs=new Map()
  #active
  #sequence=0
  #retired=new Set()
  version=0
  revision=0
  constructor({start,ask,check,provider,claim,canOpenWindow,manualStart}){
    Object.assign(this,{start,ask,check,provider,claim,canOpenWindow,manualStart})
  }
  get activeId(){
    if(this.#active && !this.#active.window.signal.aborted) return this.#active.id
  }
  get activeSignal(){return this.#active?.window.signal}
  get canControl(){
    const tab=this.#active
    return !!(this.mode==='background' && this.activeId && tab.view && !tab.view.private &&
      tab.window.readable && tab.serial===tab.window.serial)
  }
  #ensure(tab){
    this.check()
    tab.window.check()
    requireThat(this.#active===tab && this.#tabs.get(tab.id)===tab,409,unavailable)
  }
  #forget(tab){
    tab.controls.clear()
    tab.view=undefined
  }
  #select(tab){
    if(this.#active) this.#forget(this.#active)
    this.#active=tab
    this.revision++
  }
  #list(detail){
    const tabs=[...this.#tabs.values()].map(({id,origin})=>({tab:id,site:origin}))
    return result({active:this.#active?.id||null,tabs},detail||'Listed live tabs')
  }
  #part(tab,offset,limit,detail,reviewed=false,manual=false){
    this.#ensure(tab)
    const view=tab.view
    requireThat(view && tab.serial===tab.window.serial && tab.window.readable,400,'Inspect the active tab again.')
    requireThat(Number.isSafeInteger(offset) && offset>=0 && (!offset || offset<view.controls.length),400,invalid)
    const data={untrusted:'visible website content',site:tab.origin,tab:tab.id,
      ...(manual?{ownerChoice:'The owner replaced your proposed action with a different click. Verify the resulting page. Never repeat your proposed action.'}:{}),
      ...(reviewed?{handoff:this.mode==='background'?
        'The owner may have acted in this tab. Inspect the current public result. Any prior proposal was skipped. Do not repeat it.':
        'Control returned. No private step was observed or verified.'}:{}),controls:[]}
    let size=JSON.stringify(data).length+55
    let at=offset
    // Always include at least one short control reference if available.
    while(at<view.controls.length){
      const item={...view.controls[at]}
      if(JSON.stringify(item).length>limit-size && item.options && !data.controls.length){
        delete item.options
        item.optionsOmitted=true
      }
      const additional=JSON.stringify(item).length+1
      if(size+additional>limit-(offset?0:Math.min(420,Math.floor(limit/4)))) break
      data.controls.push(item)
      at++
      size+=additional
    }
    if(at<view.controls.length && at>offset) data.nextOffset=at
    if(!offset){
      let text=clip(view.text,Math.max(0,limit-size))
      while(text && JSON.stringify(text).length>limit-size) text=clip(text,Math.floor(text.length*.85))
      data.text=text
    }
    const observation=result(data,detail,reviewed)
    if(manual) observation.manualChoice=true
    return observation
  }
  async #control(tab){
    // The paused owner gets a separate set of one-use references in the same
    // tab. No actor can reuse the planner's old snapshot after handback.
    const {window,controls}=tab,{page}=window
    let open=true,pending,serial,privatePage=false
    const guard=()=>{
      this.#ensure(tab)
      requireThat(open,409,unavailable)
    }
    async function inspect(frame=false){
      guard()
      const before=window.serial
      if(!privatePage && window.readable){
        const view=await controls.inspect({surface:true,frame})
        guard()
        if(!view.private && window.readable && before===window.serial){
          serial=before
          return view
        }
      }
      privatePage=true
      controls.clear()
      return {private:true,text:'',controls:[]}
    }
    async function act(input){
      guard()
      requireThat(input && typeof input==='object' && !Array.isArray(input),400,invalid)
      const {op}=input
      if(op==='inspect'){
        keys(input,[])
        return inspect(true)
      }
      requireThat(!privatePage && serial===window.serial && window.readable,409,unavailable)
      if(op==='scroll'){
        keys(input,['direction'])
        requireThat(input.direction==='up' || input.direction==='down',400,invalid)
        const view=await inspect()
        if(view.private) return view
        guard()
        controls.clear()
        await page.mouse.wheel(0,input.direction==='up'?-480:480)
        await page.waitForTimeout(140)
      }else{
        await controls.perform(input)
        guard()
        await page.waitForLoadState('domcontentloaded')
      }
      return inspect(true)
    }
    const surface=async input=>{
      guard()
      requireThat(!pending,409,'Wait for the current browser step to finish.')
      pending=act(input)
      try{return await pending}
      catch(error){
        if(error instanceof Problem) throw error
        throw new Problem(409,unavailable)
      }finally{pending=undefined}
    }
    try{
      if((await inspect()).private) return false
      await this.ask({kind:'browser',browserMode:'background',origin:tab.origin,liveTab:tab.id,surface,
        action:'Use tab '+tab.id,
        message:'The agent is paused. Use the public controls here. Keep private information out of this tab. When you hand back, visible public content is shared with '+this.provider+'.'},window.signal)
      return !privatePage
    }finally{
      open=false
      controls.clear()
      // An already-dispatched click must settle before the agent can inspect.
      await pending?.catch(()=>{})
      controls.clear()
    }
  }
  async #personal(tab){
    // Playwright cannot switch a headless tab onto the desktop. Offer only
    // the approved public path. Never export state or replay past actions.
    const path=tab.start.split(/[?#]/,1)[0]
    await this.ask({kind:'browser',browserMode:'background',origin:tab.origin,website:path,
      action:'Review the original page in your own browser',
      message:'The agent is paused. The link opens the original page separately. Progress and sign-in stay in their respective tabs. Handing back closes the background tabs for this site and only tells the agent you returned.'},tab.window.signal)
    this.#ensure(tab)
    this.#retired.add(tab.origin)
    this.#select(undefined)
    for(const [id,item] of this.#tabs){
      if(item.origin!==tab.origin) continue
      this.#tabs.delete(id)
      this.#forget(item)
      await item.window.close()
    }
    return result({site:tab.origin,handoff:'The owner returned from a separate browser. No action, private content or outcome was observed. Task tabs for this site closed. Do not repeat the step or reopen this site.'},'You handed back to Agent',true)
  }
  async #snapshot(tab,limit,detail,humanFirst=false,manual=false){
    this.#ensure(tab)
    // An explicit takeover of a previously inspected public page may
    // offer attended assistance. Private page transitions never do.
    const allowed=humanFirst && tab.view && !tab.view.private && tab.window.readable && tab.serial===tab.window.serial
    const before=tab.window.serial
    this.#forget(tab)
    await tab.window.page.bringToFront()
    let reviewed=false
    for(;;){
      this.#ensure(tab)
      if(!humanFirst && tab.window.readable){
        const serial=tab.window.serial
        const view=await tab.controls.inspect()
        this.#ensure(tab)
        if(!view.private && serial===tab.window.serial && tab.window.readable){
          tab.view=view
          tab.serial=serial
          return this.#part(tab,0,limit,reviewed?'You handed back tab '+tab.id:detail,reviewed,manual)
        }
      }
      this.#forget(tab)
      if(this.mode==='background'){
        if(allowed && !reviewed && await this.#control(tab)){
          humanFirst=false
          reviewed=true
          this.revision++
          continue
        }
        return await this.#personal(tab)
      }
      tab.window.setHuman(true)
      try{
        await this.ask({kind:'browser',browserMode:'visible',origin:tab.origin,liveTab:tab.id,
          ...(allowed && !reviewed?{screenCheck:()=>!tab.window.signal.aborted && tab.window.serial===before}:{}),
          action:'Use tab '+tab.id,
          message:(reviewed?'Handback received. Luma is still paused because the page is private, unavailable or outside '+tab.origin+'. ':
            'The agent is paused. ')+
            'Complete the step in the live window. Check the address before entering anything. Return to a regular page on '+tab.origin+' before handing back. Visible content will be shared with '+this.provider+'.'},tab.window.signal)
      }finally{tab.window.setHuman(false)}
      humanFirst=false
      reviewed=true
      this.revision++
    }
  }
  async run(input,limit){
    this.check()
    const {op}=input
    try{
      for(const [id,tab] of this.#tabs) if(tab.window.signal.aborted){
        this.#forget(tab)
        this.#tabs.delete(id)
        if(tab===this.#active) this.#select(undefined)
        await tab.window.close()
      }
      if(op==='open'){
        keys(input,['url'])
        // The owner submitted this exact address in Browsers. No other
        // navigation, including a later agent open, inherits that decision.
        const manual=this.version===0 && this.manualStart!==undefined && input.url===this.manualStart
        let url=manual?browserPage(input.url):publicPage(input.url)
        requireThat(this.#tabs.size<8,400,'Close a finished live tab first.')
        requireThat(!this.#retired.has(url.origin),409,'This site was handed over for a private step. It cannot be reopened during this turn.')
        const canOpenWindow=!this.mode && !!this.canOpenWindow?.()
        const response=manual?{browserMode:'background'}:await this.ask({kind:'approval',origin:url.origin,action:'Open '+url.href,
          browserMode:this.mode||'background',...(!this.mode?{canOpenWindow}:{}),
          message:'This site can run scripts and contact other sites. '+this.provider+
            ' can read visible content. Review each change here. Task tabs close when the turn ends. '+
            (this.mode==='visible'?'The agent may see signed-in pages after handback.':
              'Private steps require a separate browser in background mode.'+(canOpenWindow?' Choose a window for same-tab takeover, which can share signed-in content after handback.':''))})
        this.mode??=response.browserMode||'background'
        this.claim(this.mode)
        this.version++
        this.#window??=await this.start(this.mode)
        this.check()
        let window=await this.#window.create(url)
        this.check()
        const alternative=wwwAlternative(url.href,window.page.url?.())
        if(alternative && !this.#retired.has(alternative.origin)){
          await this.ask({kind:'approval',origin:alternative.origin,action:'Open '+alternative.href,
            browserMode:this.mode,message:'This site redirected to '+alternative.origin+
              '. Open a fresh tab there? The original tab will close. No cookies, search parameters or private steps will carry over.'},
            window.signal)
          await window.close()
          this.check()
          url=alternative
          window=await this.#window.create(url)
        }
        const id='b'+(++this.#sequence)
        const tab={window,id,origin:url.origin,start:url.href,controls:new BrowserControls(window.page,url.origin)}
        this.#tabs.set(id,tab)
        this.#select(tab)
        return await this.#snapshot(tab,limit,'Opened live tab '+id)
      }
      if(op==='tabs'){
        keys(input,[])
        return this.#list()
      }
      if(op==='switch'||op==='close'){
        keys(input,['tab'])
        const tab=this.#tabs.get(input.tab)
        requireThat(tab,400,missing)
        if(op==='switch'){
          this.#select(tab)
          return await this.#snapshot(tab,limit,'Switched to live tab '+tab.id)
        }
        this.#forget(tab)
        this.#tabs.delete(tab.id)
        await tab.window.close()
        if(this.#active===tab) this.#select(undefined)
        return this.#list('Closed live tab '+tab.id)
      }
      const tab=this.#active
      requireThat(tab,400,missing)
      this.#ensure(tab)
      if(op==='controls'){
        keys(input,['offset'])
        return this.#part(tab,input.offset??0,limit,'Listed visible controls')
      }
      if(op==='handoff'||op==='inspect'){
        keys(input,[])
        return await this.#snapshot(tab,limit,'Checked live tab '+tab.id,op==='handoff')
      }
      if(op==='scroll'){
        keys(input,['direction'])
        requireThat(['up','down'].includes(input.direction),400,invalid)
        if(!tab.window.readable) return await this.#snapshot(tab,limit,'',true)
        this.#forget(tab)
        const page=tab.window.page
        await page.bringToFront()
        this.#ensure(tab)
        await page.mouse.wheel(0,input.direction==='up'?-480:480)
        await page.waitForTimeout(140)
        this.revision++
        return await this.#snapshot(tab,limit,'Scrolled live tab '+tab.id)
      }
      requireThat(['click','fill','select'].includes(op),400,invalid)
      keys(input,['ref','impact','alternative',...(op==='click'?[]:['value'])])
      const {impact,alternative,...command}=input
      for(const text of [impact,alternative]) if(text!==undefined)
        requireThat(typeof text==='string' && text.length<=180 && text.trim() && text.isWellFormed() &&
          !/[\p{C}\u2028\u2029]/u.test(text) && !sensitive(text) &&
          !/(?:\d[ ().+-]*){9}|@\w|:\/\//u.test(text.normalize('NFKC')),400,invalid)
      requireThat(tab.view && tab.window.readable && tab.serial===tab.window.serial,400,'Inspect the active tab again.')
      const {role,label}=await tab.controls.describe(command)
      const action=(op==='click'?'Click ':op==='select'?'Select in ':'Fill ')+role+' “'+label+'”'+
        (op==='click'?'':' with “'+input.value+'”')
      requireThat(action.length<=500,400,'Shorten the proposed value so it fits in the review.')
      await tab.window.page.bringToFront()
      this.#ensure(tab)
      const background=this.mode==='background'
      const preview=async()=>{
        this.#ensure(tab)
        requireThat(tab.view && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
        const contents=await tab.controls.preview(command)
        this.#ensure(tab)
        requireThat(tab.view && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
        return contents
      }
      const decision=await this.ask({kind:'approval',origin:tab.origin,liveTab:tab.id,action,browserMode:this.mode,
        ...(background?{preview}:{}),...(this.canControl?{canControl:true}:{}),
        ...(impact?{impact}:{}),...(alternative?{alternative}:{}),
        message:'Review this step on tab '+tab.id+'. It may send data or change your account. '+
          (background?'Taking over skips this action and lets you use the public controls in this tab.':
            'Take over to skip this action and work in the same tab yourself.')},tab.window.signal)
      this.#ensure(tab)
      this.revision++
      if(decision.decision==='takeover') return await this.#snapshot(tab,limit,'',true)
      const manual=background && decision.decision==='click'
      requireThat((decision.decision==='approve'||manual) && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
      if(manual) await tab.controls.manual(decision.ref)
      else await tab.controls.perform(command)
      this.#ensure(tab)
      await tab.window.page.waitForLoadState('domcontentloaded')
      return await this.#snapshot(tab,limit,manual?'You chose a different button in '+tab.id:
        ({click:'Clicked a control',fill:'Filled a field',select:'Selected an option'})[op]+' in '+tab.id,false,manual)
    }catch(error){
      this.check()
      if(error instanceof Problem) throw error
      throw new Problem(409,unavailable)
    }
  }
  async close(){
    for(const tab of this.#tabs.values()) this.#forget(tab)
    this.#tabs.clear()
    this.#active=undefined
    const window=this.#window
    this.#window=undefined
    await window?.close()
  }
}
