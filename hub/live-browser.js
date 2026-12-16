import {Problem,requireThat} from './core.js'
import {BrowserControls} from './browser-controls.js'
import {publicPage} from './agent-public-page.js'

export const liveTool={id:'liveBrowser',name:'Live browser',
  description:'For interactive sites use {op:"open",url} with a public HTTPS landing page without parameters. A fresh isolated tab opens on the coordinator after review, even without a monitor. {op:"inspect"} refreshes visible text and controls, {op:"controls",offset} lists more, {op:"scroll",direction:"up"|"down"}. Use only current refs with {op:"click",ref} or {op:"fill"|"select",ref,value} (visible option label). Each change requires owner review. {op:"handoff"} pauses for the person. {op:"tabs"}, {op:"switch"|"close",tab}. Use the current page to verify outcomes. Never enter private information or attempt login, payment or verification.'}
const invalid='Choose a valid live browser operation for the active tab.'
const missing='Choose an open live tab from this task.'
const unavailable='The page changed or could not be opened. Check the live browser on the coordinator before trying again.'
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
  constructor({start,ask,check,provider,claim,canOpenWindow}){
    Object.assign(this,{start,ask,check,provider,claim,canOpenWindow})
  }
  get activeId(){
    if(this.#active && !this.#active.window.signal.aborted) return this.#active.id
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
      ...(reviewed?{handoff:'Control returned. No private step was observed or verified.'}:{}),controls:[]}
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
  async #personal(tab){
    // Playwright cannot switch a headless tab onto the desktop. Offer only
    // the approved landing URL. Never export state or replay past actions.
    await this.ask({kind:'browser',browserMode:'background',origin:tab.origin,website:tab.start,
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
      if(this.mode==='background') return await this.#personal(tab)
      tab.window.setHuman(true)
      try{
        await this.ask({kind:'browser',browserMode:'visible',origin:tab.origin,liveTab:tab.id,
          ...(allowed && !reviewed?{screenCheck:()=>!tab.window.signal.aborted && tab.window.serial===before}:{}),
          action:'Use tab '+tab.id+' on the coordinator',
          message:(reviewed?'This tab is still outside the approved site or needs your attention. ':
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
        const url=publicPage(input.url)
        requireThat(this.#tabs.size<8,400,'Close a finished live tab first.')
        requireThat(!this.#retired.has(url.origin),409,'This site was handed over for a private step. It cannot be reopened during this turn.')
        const canOpenWindow=!this.mode && !!this.canOpenWindow?.()
        const response=await this.ask({kind:'approval',origin:url.origin,action:'Open '+url.href,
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
        const window=await this.#window.create(url)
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
      keys(input,op==='click'?['ref']:['ref','value'])
      requireThat(tab.view && tab.window.readable && tab.serial===tab.window.serial,400,'Inspect the active tab again.')
      const {role,label}=await tab.controls.describe(input)
      const action=(op==='click'?'Click ':op==='select'?'Select in ':'Fill ')+role+' “'+label+'”'+
        (op==='click'?'':' with “'+input.value+'”')
      requireThat(action.length<=500,400,'Shorten the proposed value so it fits in the review.')
      await tab.window.page.bringToFront()
      this.#ensure(tab)
      const background=this.mode==='background'
      const preview=async()=>{
        this.#ensure(tab)
        requireThat(tab.view && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
        const contents=await tab.controls.preview(input)
        this.#ensure(tab)
        requireThat(tab.view && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
        return contents
      }
      const decision=await this.ask({kind:'approval',origin:tab.origin,liveTab:tab.id,action,browserMode:this.mode,
        ...(background?{preview}:{}),
        message:'Review this step on tab '+tab.id+'. It may send data or change your account. '+
          (background?'Taking over skips this action and offers a separate browser for private steps.':
            'Take over to skip this action and work in the same tab yourself.')},tab.window.signal)
      this.#ensure(tab)
      this.revision++
      if(decision.decision==='takeover') return await this.#snapshot(tab,limit,'',true)
      const manual=background && decision.decision==='click'
      requireThat((decision.decision==='approve'||manual) && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
      if(manual) await tab.controls.manual(decision.ref)
      else await tab.controls.perform(input)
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
