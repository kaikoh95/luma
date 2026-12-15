import {Problem,requireThat} from './core.js'
import {BrowserControls} from './browser-controls.js'
import {publicPage} from './agent-public-page.js'

export const liveTool={id:'liveBrowser',name:'Live browser',
  description:'For interactive sites use {op:"open",url} with a public HTTPS landing page without parameters. A fresh visible tab opens on the coordinator after review. {op:"inspect"} refreshes visible text and controls, {op:"controls",offset} lists more, {op:"scroll",direction:"up"|"down"}. Use only current refs with {op:"click",ref} or {op:"fill"|"select",ref,value} (visible option label). Each change requires owner review. {op:"handoff"} asks the person to use this exact tab and return. {op:"tabs"}, {op:"switch"|"close",tab}. Use the current page to verify outcomes. Never enter private information or attempt login, payment or verification.'}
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
  version=0
  revision=0
  constructor({start,ask,check,provider,claim}){
    Object.assign(this,{start,ask,check,provider,claim})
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
  #part(tab,offset,limit,detail,reviewed=false){
    this.#ensure(tab)
    const view=tab.view
    requireThat(view && tab.serial===tab.window.serial && tab.window.readable,400,'Inspect the active tab again.')
    requireThat(Number.isSafeInteger(offset) && offset>=0 && (!offset || offset<view.controls.length),400,invalid)
    const data={untrusted:'visible website content',site:tab.origin,tab:tab.id,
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
    return result(data,detail,reviewed)
  }
  async #snapshot(tab,limit,detail,humanFirst=false){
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
          return this.#part(tab,0,limit,reviewed?'You handed back tab '+tab.id:detail,reviewed)
        }
      }
      this.#forget(tab)
      tab.window.setHuman(true)
      try{
        await this.ask({kind:'browser',origin:tab.origin,liveTab:tab.id,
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
        await this.ask({kind:'approval',origin:url.origin,action:'Open '+url.href,
          message:'Open a live Luma Browser tab? This site can run scripts and contact other sites. '+this.provider+
            ' can read visible content, including signed-in pages after handback. Review each click, selection or text entry here. Task tabs close at the end of this turn.'})
        this.claim()
        this.version++
        this.#window??=await this.start()
        this.check()
        const window=await this.#window.create(url)
        const id='b'+(++this.#sequence)
        const tab={window,id,origin:url.origin,controls:new BrowserControls(window.page,url.origin)}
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
      const decision=await this.ask({kind:'approval',origin:tab.origin,liveTab:tab.id,action,
        message:'Review this step on tab '+tab.id+'. It may send data or change your account. Take over to skip this action and work in the same tab yourself.'},tab.window.signal)
      this.#ensure(tab)
      this.revision++
      if(decision.decision==='takeover') return await this.#snapshot(tab,limit,'',true)
      requireThat(decision.decision==='approve' && tab.window.readable && tab.serial===tab.window.serial,409,unavailable)
      await tab.controls.perform(input)
      this.#ensure(tab)
      await tab.window.page.waitForLoadState('domcontentloaded')
      return await this.#snapshot(tab,limit,({click:'Clicked a control',fill:'Filled a field',select:'Selected an option'})[op]+' in '+tab.id)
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
