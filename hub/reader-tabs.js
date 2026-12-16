import {Problem,requireThat} from './core.js'

// Tab identifiers are local to this turn. Page numbers never repeat, even
// after Back. A reference from a different document cannot select a link.
const missing='Choose an open tab from the current tabs list.'
const unavailable='This Luma Browser window is no longer available.'
const maxTabs=8
const chars=(s,n)=>s.slice(0,n).toWellFormed()
const action=(text,detail)=>({text,detail})
const atBoundary=(text,index)=>Number.isSafeInteger(index) && index>=0 && index<text.length &&
  !/[\uDC00-\uDFFF]/.test(text.charAt(index))

export class ReaderTabs {
  #track=new Map()
  #sequence=0
  #active=null
  #reader
  version=0
  revision=0
  get current(){return this.#track.get(this.#active)}
  constructor(support,path,signal,check){
    Object.assign(this,{support,path,signal,check})
  }
  #forget(id){
    this.#track.delete(id)
    if(id===this.#active) this.#active=null
    this.revision++
  }
  // Changes made in the visible window retire stale references. Never
  // enumerate user tabs, read a replacement document, or recreate its id.
  sync(){
    if(!this.#reader) return
    this.#reader.check()
    for(const id of this.#track.keys()){
      try{this.#reader.check(id)}
      catch(error){
        if(!(error instanceof Problem)) throw error
        this.#forget(id)
      }
    }
  }
  room(){
    this.sync()
    requireThat(this.#track.size<maxTabs,400,'Close a finished task tab before opening another.')
  }
  #get(tab){
    const item=this.#track.get(tab)
    requireThat(item,400,missing)
    return item
  }
  async visit(url,{newTab=false,back=false}={}){
    this.check()
    if(newTab) this.room()
    const prior=newTab?null:this.#get(this.#active)
    const id=prior?.id||'t'+(++this.#sequence)
    this.#reader??=await this.support.open(this.path,this.signal,id,this.mode)
    this.check()
    this.#reader.check(prior?.id)
    const html=await this.support.fetch(url,this.signal)
    this.check()
    const {title,text,links}=await this.#reader.render(url,html,id)
    this.check()
    this.#reader.check(id)
    const page=++this.version
    const refs=new Map()
    const labels=links.map(({url,label},i)=>{
      const ref='p'+page+'-'+(i+1)
      refs.set(ref,url)
      return ref+' '+label
    })
    const history=!prior?[]:back?prior.history.slice(0,-1):[...prior.history.slice(-63),prior.url]
    this.#track.set(id,{id,page,url,title,text,refs,labels,history})
    this.#active=id
    this.revision++
  }
  list(){
    const tabs=Array.from(this.#track.values(),({id,title,url,history})=>({
      tab:id,site:chars(url.hostname,36),title:chars(title.replace(/["\\]/g,''),38),back:!!history.length
    }))
    return action(JSON.stringify({active:this.#active,tabs}),tabs.length+' open task tab'+(tabs.length===1?'':'s'))
  }
  async select(id,limit){
    const tab=this.#get(id)
    await this.#reader.select(tab.id)
    this.check()
    this.#reader.check(tab.id)
    if(id!==this.#active) this.revision++
    this.#active=id
    return this.part('read',0,limit,'Switched to tab '+id)
  }
  async remove(id){
    const tab=this.#get(id)
    await this.#reader.closeTab(tab.id)
    this.check()
    this.#forget(tab.id)
    if(!this.#track.size) await this.close()
    else if(!this.current){
      const next=Array.from(this.#track.keys()).at(-1)
      await this.#reader.select(next)
      this.check()
      this.#reader.check(next)
      this.#active=next
    }
    return {...this.list(),detail:'Closed tab '+tab.id}
  }
  async read(op,offset,limit){
    const result=this.part(op,offset,limit)
    await this.#reader.show(this.#active,offset,0,op==='links')
    this.check()
    return result
  }
  async find(query,offset,limit){
    const {id,text}=this.#get(this.#active)
    requireThat(typeof query==='string' && query.trim() && query.length<=160 && query.isWellFormed() &&
      !/[\p{C}]/u.test(query) && atBoundary(text,offset),400,'Use a short search phrase and a valid text offset.')
    const literal=query.trim().replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')
    const pattern=new RegExp(literal,'iu')
    const match=pattern.exec(text.slice(offset))
    if(!match) return action(JSON.stringify({tab:id,found:false}),'No match in tab '+id)
    const position=match.index+offset
    await this.#reader.show(id,position,match[0].length)
    this.check()
    let start=Math.max(0,position-110)
    if(!atBoundary(text,start)) start--
    return this.part('find',start,limit,'Found text in tab '+id,position)
  }
  part(op,offset,limit,detail,position){
    const {id,page,title,text,labels,url,history}=this.#get(this.#active)
    const links=op==='links'
    if(links) requireThat(Number.isSafeInteger(offset) && offset>=0 && (offset===0 || offset<labels.length),400,'Use a valid link offset.')
    else requireThat(atBoundary(text,offset),400,'Use the nextOffset from the previous result.')
    const meta={untrusted:'public web text',site:url.origin,tab:id,page,title:chars(title,120),
      links:labels.length,back:!!history.length,op,offset,position}
    const size=limit-JSON.stringify(meta).length-32
    requireThat(size>160,409,unavailable)
    let end=offset,excerpt=''
    if(links){
      while(end<labels.length && excerpt.length+labels[end].length+1<=size) excerpt+=labels[end++]+'\n'
    }else{
      end=Math.min(offset+size,text.length)
      if(/[\uD800-\uDBFF]/.test(text[end-1])) end--
      excerpt=text.slice(offset,end)
    }
    if(end<(links?labels.length:text.length)) meta.nextOffset=end
    return action(JSON.stringify(meta)+'\n'+excerpt,detail||(links?'Listed links in tab ':'Read public text in tab ')+id)
  }
  async close(){
    const reader=this.#reader
    this.#reader=undefined
    this.#active=null
    this.#track.clear()
    await reader?.close()
  }
}
