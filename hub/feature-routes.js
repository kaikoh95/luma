// Keep labels local until the owner enables one. A provider's settings
// are discovery hints, never a live grant or a source of credentials.
import {createHash,randomUUID} from 'node:crypto'
import {requireThat} from './core.js'
import {sensitive} from './agent-handoffs.js'

const label=s=>typeof s==='string' && s.trim()===s && /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u.test(s) &&
  !s.includes('..') && !sensitive(s) && !/\b(?:com|org|net|io|dev)\b$/i.test(s.split('.').length>1?s:'')
const normalize=value=>value.normalize('NFKC').toLowerCase().trim()
const key=({kind,name,via})=>JSON.stringify([kind,normalize(name),normalize(via)])
const identifier=row=>'installed-'+createHash('sha256').update(key(row)).digest('hex').slice(0,24)
const clear='Refresh Luma intelligence before changing skills or connectors.'
const kinds=new Set(['skill','connector','mcp'])
const direct=item=>item.kind==='skill' && item.via==='Luma' && item.origin==='custom'
const visible=({id,kind,name,via,enabled,origin})=>({id,kind,name,via,enabled,origin})
const plain=(text,max)=>typeof text==='string' && text.length<=max && text.isWellFormed() &&
  !/[\p{C}]/u.test(text.replace(/[\r\n\t]/g,'')) && !sensitive(text)
const capacity=24
const title=item=>item.name+' · '+(direct(item)?'Luma skill':'via '+item.via)

export class FeatureRoutes{
  constructor(hub){
    this.hub=hub
    this.revision=randomUUID()
    this.detected=[]
  }
  get config(){return this.hub.data.featureRoutes||{custom:[],enabled:[]}}
  discover(items){
    const seen=new Map()
    for(const value of items||[]){
      const {kind,name,via}=value||{}
      if(!kinds.has(kind) || !label(name) || !label(via) || normalize(via)==='luma') continue
      const row={kind,name,via,origin:'installed'}
      row.id=identifier(row)
      seen.set(row.id,row)
      if(seen.size>=160) break
    }
    const next=[...seen.values()].sort((a,b)=>a.id.localeCompare(b.id))
    if(JSON.stringify(next)!==JSON.stringify(this.detected)) this.revision=randomUUID()
    this.detected=next
  }
  get rows(){
    const {custom,enabled}=this.config
    const saved=new Set(custom.map(key))
    return [...custom,...this.detected.filter(row=>!saved.has(key(row))).map(row=>({...row,enabled:enabled.includes(row.id)}))]
  }
  view(){
    const items=this.rows.map(visible).sort((a,b)=>Number(b.enabled)-Number(a.enabled)||a.name.localeCompare(b.name))
    return {items,canManage:true,revision:this.revision}
  }
  update(input){
    const {action,kind,via,name,detail='',id,consent}=input
    const fields=action==='add'?['name','kind','via','detail','consent']:action==='enable'?['id','consent']:['id']
    requireThat(Object.keys(input).every(k=>['op','action','revision','routeRevision',...fields].includes(k)),400,'Use the settings form to manage this route.')
    requireThat(input.routeRevision===this.revision,409,clear)
    const current=this.rows
    const config=structuredClone(this.config)
    if(action==='add' || action==='enable'){
      requireThat(consent===true,400,'Review this route before sharing it with Agent.')
      requireThat(current.filter(x=>x.enabled).length<capacity,409,'Disable an unused route before enabling another.')
    }
    if(action==='add'){
      const own=via==='Luma'
      requireThat(['skill','connector'].includes(kind) && label(name) && label(via) &&
        (own?kind==='skill':normalize(via)!=='luma'),400,'Use a short name and the AI that provides this connection.')
      requireThat(plain(detail,own?1500:200) && (!own || detail.trim()),400,'Use plain instructions without private keys, login details or codes.')
      requireThat(config.custom.length<48,409,'Remove an unused custom route first.')
      const row={id:randomUUID(),kind,name,via,detail:detail.trim(),origin:'custom',enabled:true}
      requireThat(!current.some(item=>key(item)===key(row)),409,'That route already exists. Choose it in the list.')
      config.custom.push(row)
    }else{
      requireThat(['enable','disable','remove'].includes(action),400,'Choose a route action.')
      const item=current.find(row=>row.id===id)
      requireThat(item,409,clear)
      if(action==='remove'){
        requireThat(item.origin==='custom',400,'Manage this installation in its original app.')
        config.custom=config.custom.filter(row=>row.id!==id)
      }else{
        const on=action==='enable'
        requireThat(item.enabled!==on,409,clear)
        if(item.origin==='custom') config.custom.find(row=>row.id===id).enabled=on
        else config.enabled=on?[...config.enabled,id]:config.enabled.filter(value=>value!==id)
      }
    }
    this.hub.data.featureRoutes=config
    this.revision=randomUUID()
  }
  // Restrict expansion of stored instructions to interactive owner turns.
  // Giving the model a label never gives it permission to run shell code.
  turn(goal){
    const active=this.rows.filter(row=>row.enabled)
    if(!active.length) return
    const phrase=' '+normalize(goal).replace(/[^\p{L}\p{N}]+/gu,' ')+' '
    const mentioned=name=>phrase.includes(' '+normalize(name).replace(/[^\p{L}\p{N}]+/gu,' ')+' ')
    const matches=active.filter(row=>mentioned(row.name))
    const explicit=matches.filter(row=>mentioned(row.via))
    const ranked=explicit.length?explicit:matches
    const ordered=[...new Set([...ranked,...active])].slice(0,capacity)
    const items=ordered.map((row,index)=>({row,ref:'r'+(index+1)}))
    const revision=this.revision
    const options=[{id:'route',name:'Use a skill or connector',
      description:'{ref,request?} Load one named Luma skill, or prepare a short request for the owner to use through the named AI. Only use a provider the person intends. Clarify ambiguous names. Never request login details or report an unverified result.'}]
    const list=items.map(({row,ref})=>[ref,row.kind,row.name,row.via,...(direct(row)?[]:row.detail?[row.detail]:[])])
    const context={routes:list,...(ranked.length===1?{preferredRoute:'r1'}:{})}
    return {options,context,run:async(live,input,limit)=>{
      requireThat(revision===this.revision,409,'The available skills changed. Refresh and ask again.')
      const item=items.find(({ref})=>ref===input.ref)?.row
      requireThat(item && Object.keys(input).every(k=>['ref','request'].includes(k)),400,'Choose an enabled route from this task.')
      live.check()
      if(direct(item)){
        requireThat(!input.request,400,'Load a Luma skill using only its reference.')
        return {text:JSON.stringify({skill:item.name,guidance:item.detail}).slice(0,limit),detail:title(item)}
      }
      const request=input.request
      requireThat(plain(request,580) && request.trim(),400,'Prepare a short request without credentials or private codes.')
      const message='Use '+item.name+' through '+item.via+'. Review this request before sharing it.\n\n'+request.trim()+
        '\n\nReturn a short, non-sensitive result here, or decline. Luma has not sent anything to '+item.via+'.'
      const answer=await live.ask({kind:'question',message})
      requireThat(revision===this.revision,409,'The route changed. Review the task before continuing.')
      return {text:JSON.stringify({via:item.via,name:item.name,ownerReported:answer.answer,verified:false}).slice(0,limit),
        detail:title(item)+' · Owner replied'}
    }}
  }
}
