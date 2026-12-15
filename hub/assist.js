import {baseId} from './coordinator.js'
import {randomUUID,createHash} from 'node:crypto'
import {requireThat} from './core.js'

const point=n=>Number.isFinite(n) && n>=0 && n<=1
const keys=['return','escape','tab','backspace','left','right','up','down']
function control(input){
  const {op,x,y,dy,text,key}=input||{}
  if(op==='click' && point(x)&&point(y)) return {op,x,y}
  if(op==='scroll' && Number.isInteger(dy) && dy!==0 && Math.abs(dy)<=1200 && point(x) && point(y)) return {op,x,y,dy}
  if(op==='type' && typeof text==='string' && text.length>0 && text.length<=500 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return {op,text}
  if(op==='key' && keys.includes(key)) return {op,key}
  requireThat(false,400,'Choose a single click, scroll, text or supported key.')
}
function interpret(line){
  const m=/^(?:please )?(?:press (return|escape|tab|backspace|left|right|up|down)|scroll (up|down)(?: (\d{1,4})(?: pixels)?)?|type (.+))$/i.exec(line.trim())
  if(!m) return
  if(m[1]) return control({op:'key',key:m[1].toLowerCase()})
  if(m[2]) return control({op:'scroll',x:.5,y:.5,dy:(m[2].toLowerCase()==='down'?1:-1)*Number(m[3]||400)})
  return control({op:'type',text:m[4]})
}
// Resolve only a title the person actually supplied. Screen pixels and
// accessible names on the machine never enter a provider prompt.
function requestedButton(line){
  const intent=/^(?:please\s+)?(?:click|tap)\s+(.+)$/iu.exec(line.trim())
  if(!intent) return
  const raw=intent[1].replace(/^(?:the\s+)?button\s+/i,'').trim()
  const quoted=/^(?:"([^"]+)"|“([^”]+)”|'([^']+)')(?:\s+button)?[.!]?$/.exec(raw)
  const label=(quoted?quoted[1]||quoted[2]||quoted[3]:raw).normalize('NFC')
  requireThat(label && label.trim()===label && label.length<=96 && !/[\p{C}\p{Zl}\p{Zp}\uF700-\uF8FF]/u.test(label) &&
    (quoted || !/["“”]|\s+then\s+/i.test(raw)),400,'Ask for one visible button by title, such as Click “Compose”.')
  return label
}
function display(c){
  if(c.op==='scroll') return 'Scroll '+(c.dy>0?'down ':'up ')+Math.abs(c.dy)+' pixels'
  if(c.op==='key') return 'Press '+c.key
  return 'Type “'+c.text+'”'
}
// Only the grants persist. A live session, frames, control events and plans
// never enter a job, receipt, history file, scheduler or model context.
export class Assistance {
  constructor(hub,adapter,now=Date.now){
    this.hub=hub
    this.adapter=adapter
    this.now=now
    this.session=null
    this.busy=false
    hub.data.assistAccounts??=[]
  }
  allowed(self){
    const d=this.hub.data.devices.find(d=>d.id===self)
    return !!this.adapter && !!d && this.hub.data.accounts.some(a=>a.id===d.accountId) &&
      this.hub.data.assistAccounts.includes(d.accountId) &&
      (d.platform!=='web'||Date.parse(d.expiresAt)>this.now())
  }
  stop(){
    const s=this.session
    this.session=null
    s?.cancel?.abort()
  }
  expire(){
    const s=this.session
    if(!s) return
    const now=this.now()
    if(s.until<=now || !this.allowed(s.sender) || (s.active && (now-s.host>9000 || now-s.viewer>15000))) this.stop()
  }
  status(self){
    this.expire()
    const owner=self===baseId
    const s=this.session
    const visible=s && (owner || self===s.sender)
    return {
      available:!!this.adapter,namedButtons:!!this.adapter,
      ...(owner?{accounts:this.hub.data.assistAccounts}:{canRequest:this.allowed(self)}),
      session:visible?{id:s.id,sender:s.sender,name:s.name,account:s.account,until:s.until,active:s.active,agent:s.agent}:null
    }
  }
  async handle(self,data){
    const {op,id}=data
    this.expire()
    const owner=self===baseId
    const hub=this.hub
    const s=this.session
    if(op==='access'){
      requireThat(owner && typeof data.allow==='boolean',403,'Only this Mac can change its screen access.')
      const account=hub.account(data.accountId)
      const grants=new Set(hub.data.assistAccounts)
      if(data.allow) grants.add(account.id)
      else grants.delete(account.id)
      hub.data.assistAccounts=[...grants]
      hub.save()
      return this.status(self)
    }
    if(owner && op==='stop' && !id){this.stop();return {ok:true}}
    if(op==='request'){
      requireThat(data.target===baseId && this.allowed(self),403,'The Mac owner must allow this account to request screen control.')
      requireThat(!s,409,'The Mac is already reviewing or sharing a screen.')
      const d=hub.device(self,self)
      this.session={id:randomUUID(),cancel:new AbortController(),sender:self,account:d.accountName,name:d.name,active:false,agent:false,until:this.now()+60000}
      return this.status(self)
    }
    requireThat(s && s.id===id && (owner || s.sender===self),403,'Screen session unavailable.')
    if(op==='stop'){this.stop();return {ok:true}}
    requireThat(data.target===undefined || data.target===baseId,403,'The selected screen changed.')
    if(op==='approve'){
      requireThat(owner && !s.active,403,'Approve only at the receiving Mac.')
      s.active=true
      s.agent=data.agent===true
      s.host=s.viewer=this.now()
      s.until=s.host+300000
      return this.status(self)
    }
    requireThat(s.active,403,'Wait for approval on the receiving Mac.')
    if(owner && op==='heartbeat'){s.host=this.now();return {ok:true}}
    requireThat(!owner,403,'Only the approved requester can control this session.')
    s.viewer=this.now()
    const recheck=()=>{
      this.expire()
      requireThat(this.session===s,403,'Screen session ended.')
    }
    if(op==='discard'){
      if(s.plan?.id===data.plan && s.plan?.chatId===data.chatId) s.review=s.plan=null
      return {ok:true}
    }
    if(op==='plan'){
      requireThat(s.agent,403,'The Mac owner has not enabled agent steps in this session.')
      // Replacing a review invalidates it even if lookup or planning fails.
      const ticket=s.review=randomUUID()
      s.plan=null
      const text=data.text
      requireThat(typeof text==='string' && text.trim() && text.length<=1000,400,'Describe a short sequence.')
      requireThat(data.chatId===undefined || typeof data.chatId==='string' && data.chatId.length>0 && data.chatId.length<=96,400,'Invalid screen conversation.')
      const title=requestedButton(text)
      const reviewed=(commands,steps,extra={})=>{
        recheck()
        requireThat(ticket===s.review,409,'This screen review was replaced.')
        const expires=Math.min(s.until,this.now()+30000)
        s.plan={id:ticket,commands,expires,chatId:data.chatId}
        return {plan:ticket,steps,expires,...extra}
      }
      if(title){
        requireThat(s.frameAt && this.now()-s.frameAt<6000,409,'Wait for a current frame before choosing a button.')
        requireThat(!this.locating,409,'Wait for the previous button check to finish.')
        this.locating=true
        try{
          const match=await this.adapter({op:'locate',label:title},['--assist'],s.cancel.signal)
          recheck()
          requireThat(match?.ok && point(match.x) && point(match.y) &&
            typeof match.signature==='string' && /^[0-9a-f]{64}$/.test(match.signature) &&
            typeof match.application==='string' && match.application.trim() && match.application.length<=128 &&
            !/[\p{C}\p{Zl}\p{Zp}]/u.test(match.application),409,
            'Could not identify one visible button. Check the foreground app and exact button title, or click the preview yourself.')
          const command={op:'pressLabel',label:title,signature:match.signature}
          return reviewed([command],['Click “'+title+'” in '+match.application],{marker:{x:match.x,y:match.y}})
        }finally{this.locating=false}
      }
      requireThat(!/(?:^|\n\s*|,\s*|\s+then\s+)(?:please\s+)?(?:click|tap)\b/i.test(text.trim()),400,
        'Review one named button at a time. Send typing or key steps separately.')
      const lines=text.split(/\n|,?\s+then\s+/i).map(t=>t.trim()).filter(Boolean)
      let commands=lines.map(interpret)
      if(commands.some(c=>!c)){
        requireThat(hub.hasAI(self),400,'Use one step per line, for example “Scroll down” or “Press tab”.')
        requireThat(!hub.thinking,429,'The selected model is already working.')
        const result=await hub.withModel(()=>hub.think({text,capabilities:[],context:'Only propose explicit instructions. Formats are Scroll up, Scroll down, Type [exact requested text], Press [tab, escape, return, left, right, up, down or backspace]. Never infer coordinates or invent content. Return an empty array if unsure.'},['--outline'],s.cancel.signal,self))
        recheck()
        commands=Array.isArray(result?.commands)?result.commands.map(x=>typeof x==='string'&&interpret(x)):[]
      }
      requireThat(commands.length>0 && commands.length<=6 && commands.every(Boolean),422,'Use up to six explicit scroll, key or typing steps.')
      return reviewed(commands,commands.map(display))
    }
    requireThat(!this.busy,409,'Wait for the current screen update.')
    let controls
    if(op==='frame'){
      requireThat(!s.lastFrame || this.now()-s.lastFrame>=400,429,'Wait for the next frame.')
      s.lastFrame=this.now()
      controls=[{op:'frame'}]
    } else {
      requireThat(s.frameAt && this.now()-s.frameAt<6000,409,'Wait for a fresh screen before sending input.')
      if(op==='run'){
        requireThat(s.agent && s.plan && s.plan.id===data.plan,403,'Review a current plan first.')
        requireThat(s.plan.expires>this.now() && s.plan.chatId===data.chatId,409,'This review expired or the chat changed. Ask again.')
        controls=s.plan.commands
      } else {
        requireThat(op==='input',400,'Unknown screen operation.')
        controls=[control(data.input)]
      }
      s.review=null
      s.plan=null
    }
    this.busy=true
    try{
      for(const command of controls){
        recheck()
        const result=await this.adapter(command,['--assist'],s.cancel.signal)
        recheck()
        requireThat(result?.ok,409,result?.error||'Check Screen Recording and Accessibility permissions at the Mac.')
        if(op==='frame'){
          requireThat(typeof result.image==='string' && result.image.length<650000 && result.image.startsWith('data:image/jpeg;base64,'),502,'Screen image unavailable.')
          s.frameAt=this.now()
          // Keep a private fingerprint for one live session only. Return a
          // random tag so viewers cannot compare screens across sessions.
          if(data.frameTag!==undefined){
            const fingerprint=createHash('sha256').update(result.image).digest('hex')
            const same=fingerprint===s.fingerprint
            if(!same){
              s.fingerprint=fingerprint
              s.frameTag=randomUUID()
            }
            if(same && s.frameTag===data.frameTag) return {unchanged:true,frameTag:s.frameTag}
            return {image:result.image,frameTag:s.frameTag}
          }
          return {image:result.image}
        }
        if(controls.length>1) await new Promise(done=>setTimeout(done,350))
      }
      return {ok:true}
    } catch(error){
      if(this.session===s) this.stop()
      throw error
    } finally{this.busy=false}
  }
}
