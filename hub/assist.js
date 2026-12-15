import {baseId} from './coordinator.js'
import {randomUUID} from 'node:crypto'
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
  expire(){
    const s=this.session
    if(!s) return
    const now=this.now()
    if(s.until<=now || !this.allowed(s.sender) || (s.active && (now-s.host>9000 || now-s.viewer>15000))) this.session=null
  }
  status(self){
    this.expire()
    const owner=self===baseId
    const s=this.session
    const visible=s && (owner || self===s.sender)
    return {
      available:!!this.adapter,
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
    if(owner && op==='stop' && !id){this.session=null;return {ok:true}}
    if(op==='request'){
      requireThat(data.target===baseId && this.allowed(self),403,'The Mac owner must allow this account to request screen control.')
      requireThat(!s,409,'The Mac is already reviewing or sharing a screen.')
      const d=hub.device(self,self)
      this.session={id:randomUUID(),sender:self,account:d.accountName,name:d.name,active:false,agent:false,until:this.now()+60000}
      return this.status(self)
    }
    requireThat(s && s.id===id && (owner || s.sender===self),403,'Screen session unavailable.')
    if(op==='stop'){this.session=null;return {ok:true}}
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
    if(op==='plan'){
      requireThat(s.agent,403,'The Mac owner has not enabled agent steps in this session.')
      const text=data.text
      requireThat(typeof text==='string' && text.trim() && text.length<=1000,400,'Describe a short sequence.')
      const lines=text.split(/\n|,?\s+then\s+/i).map(t=>t.trim()).filter(Boolean)
      let commands=lines.map(interpret)
      if(commands.some(c=>!c)){
        requireThat(hub.think && hub.data.profile.intelligence,400,'Use one step per line, for example “Scroll down” or “Press tab”.')
        requireThat(!hub.thinking,429,'The Mac model is already working.')
        hub.thinking=true
        try{
          const result=await hub.think({text,capabilities:[],context:'Only propose explicit instructions. Formats are Scroll up, Scroll down, Type [exact requested text], Press [tab, escape, return, left, right, up, down or backspace]. Never infer coordinates or invent content. Return an empty array if unsure.'},['--outline'])
          recheck()
          commands=Array.isArray(result?.commands)?result.commands.map(x=>typeof x==='string'&&interpret(x)):[]
        }finally{hub.thinking=false}
      }
      requireThat(commands.length>0 && commands.length<=6 && commands.every(Boolean),422,'Use up to six explicit scroll, key or typing steps.')
      s.plan={id:randomUUID(),commands}
      return {plan:s.plan.id,steps:commands.map(display)}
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
        controls=s.plan.commands
      } else {
        requireThat(op==='input',400,'Unknown screen operation.')
        controls=[control(data.input)]
      }
      s.plan=null
    }
    this.busy=true
    try{
      for(const command of controls){
        recheck()
        const result=await this.adapter(command,['--assist'])
        recheck()
        requireThat(result?.ok,409,result?.error||'Check Screen Recording and Accessibility permissions at the Mac.')
        if(op==='frame'){
          requireThat(typeof result.image==='string' && result.image.length<650000 && result.image.startsWith('data:image/jpeg;base64,'),502,'Screen image unavailable.')
          s.frameAt=this.now()
          return {image:result.image}
        }
        if(controls.length>1) await new Promise(done=>setTimeout(done,350))
      }
      return {ok:true}
    } catch(error){
      if(this.session===s) this.session=null
      throw error
    } finally{this.busy=false}
  }
}
