// Ephemeral browser messages ride the existing authenticated task channel.
// Only the hosting AgentHandoffs instance knows a tab, window or page.
import {createHash,randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {publicPage} from './agent-public-page.js'
import {sensitive} from './agent-handoffs.js'
import {browserErrorStatus,frameLimit,validFrame} from './browser-frame.js'

const stale='The paired tab changed. Refresh the tab on the selected computer.'
const uuid=id=>typeof id==='string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const plain=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && s.isWellFormed() &&
  !/[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(s) && !sensitive(s)

// Apply the same boundary in both directions. Do not transmit machine
// labels, desktop grants, arbitrary links, browser profiles or preview refs.
export function browserReview(h,previews=false){
  if(!uuid(h?.id) || !['browser','approval'].includes(h.kind) ||
    !plain(h.action,500) || !plain(h.message,1000)) return
  try{
    if(publicPage(h.origin).origin!==h.origin) return
    if(h.liveTab!==undefined){
      if(typeof h.liveTab!=='string' || !/^b[1-9]\d{0,7}$/.test(h.liveTab) || h.website!==undefined) return
    }else if(h.kind==='approval'){
      const url=/^(?:Open|Read) (.+)$/.exec(h.action)?.[1]
      if(publicPage(url).origin!==h.origin) return
    }else if(publicPage(h.website).origin!==h.origin || sensitive(decodeURIComponent(h.website))) return
    if(!h.website && !['background','visible'].includes(h.browserMode)) return
    const prompt={id:h.id,kind:h.kind,origin:h.origin,action:h.action,message:h.message}
    if(h.website) prompt.website=h.website
    if(h.website && h.kind==='browser' && h.browserMode==='background' && browserErrorStatus(h.browserStatus))
      prompt.browserStatus=h.browserStatus
    if(h.liveTab) prompt.liveTab=h.liveTab
    if(h.browserMode) prompt.browserMode=h.browserMode
    if(typeof h.canOpenWindow==='boolean' && !h.liveTab && h.kind==='approval') prompt.canOpenWindow=h.canOpenWindow
    if(previews && h.kind==='approval' && h.liveTab && h.browserMode==='background' && h.canPreview===true) prompt.canPreview=true
    if(h.canControl===true && h.liveTab && h.browserMode==='background') prompt.canControl=true
    for(const key of ['impact','alternative']) if(h[key]!==undefined){
      if(!plain(h[key],180)) return
      prompt[key]=h[key]
    }
    return prompt
  }catch{return}
}
// Planning frames and approval previews travel over the same bounded
// transport with distinct proofs. A frame never grants a viewer control.
export function planningPreview(tab){
  if(uuid(tab?.id) && tab.browserMode==='background' && tab.canControl===true && tab.canPreview===true &&
    typeof tab.tab==='string' && /^b[1-9]\d{0,7}$/.test(tab.tab)) return {id:tab.id,kind:'frame',liveTab:tab.tab}
}

export function currentSurface(handoffs,entry){
  const handoff=handoffs.view(entry.row,true)
  if(handoff) return browserReview(handoff,entry.browserPreview)
  if(entry.browserPreview) return planningPreview(handoffs.browserControl(entry.row))
}

export const reviewProof=(job,prompt)=>createHash('sha256')
  .update(JSON.stringify([job,Object.entries(prompt).sort(([a],[b])=>a<b?-1:a>b?1:0)])).digest('base64url')

// Never forward a raw page. Keep a complete control or omit it. The optional
// JPEG travels separately from this allowlist, scoped to one owner read.
// Reserve space for IDs, revision and envelope in the 16 KiB machine poll.
function publicView(view){
  if(view?.private===true) return {private:true,text:'',controls:[],
    ...(browserErrorStatus(view.browserStatus)?{browserStatus:view.browserStatus}:{})}
  requireThat(view && typeof view.text==='string' && Array.isArray(view.controls) && view.controls.length<=36,409,stale)
  const text=view.text.split('\n').filter(line=>!sensitive(line)).join('\n').slice(0,800).toWellFormed()
  const controls=[],seen=new Set()
  let size=Buffer.byteLength(JSON.stringify(text))
  for(const c of view.controls){
    const {ref,op,role,label,x,y,width,height,options,checked}=c
    if(!uuid(ref) || seen.has(ref) || !plain(label,96) ||
      ![x,y,width,height].every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
      !width || !height || x+width>1.000001 || y+height>1.000001) continue
    const item={ref,op,role,label,x,y,width,height}
    if(op==='select'){
      if(role!=='combobox' || !Array.isArray(options) || !options.length || options.length>40 || !options.every(o=>plain(o,96))) continue
      item.options=options
    }else if(op==='fill'){
      if(!['textbox','searchbox'].includes(role)) continue
    }else if(op!=='click' || !['button','link','checkbox','radio'].includes(role)) continue
    if(c.navigate===true && role==='link') item.navigate=true
    if(c.search===true && op==='fill') item.search=true
    if(typeof checked==='boolean') item.checked=checked
    const bytes=Buffer.byteLength(JSON.stringify(item))+1
    if(size+bytes>12000) continue
    size+=bytes
    seen.add(ref)
    controls.push(item)
  }
  const {address,back,forward}=view.navigation||{}
  let navigation
  if(typeof address==='string'){
    try{
      const url=publicPage(address)
      navigation={address:url.href,back:back===true,forward:forward===true}
    }catch{}
  }
  return {text,controls,...(navigation?{navigation}:{})}
}

// A paired approval is read-only. Send only the proposed target. Never
// accept a remote click token or turn a preview into an interactive view.
function publicPreview(view){
  const item=Array.isArray(view?.controls) && view.controls.find(c=>c?.target===true)
  requireThat(item && plain(item.label,110) && typeof view.text==='string' &&
    ['button','link','textbox','searchbox','radio','checkbox','combobox'].includes(item.role),409,stale)
  const {x,y,width,height,role,label}=item
  requireThat([x,y,width,height].every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
    width && height && x+width<=1.000001 && y+height<=1.000001,409,stale)
  const text=view.text.split('\n').filter(line=>!sensitive(line)).join('\n').slice(0,800).toWellFormed()
  return {text,controls:[{x,y,width,height,role,label,target:true}]}
}

// Coordinator side. One outstanding command, with two independent layout
// IDs. A timeout invalidates the last layout, never resends a mutation.
export class PairedSurface {
  constructor(id,handoff,signal,wake){
    this.wake=wake
    this.id=id
    this.handoff=handoff
    this.proof=reviewProof(id,handoff)
    this.signal=signal
    this.sequence=0
    signal.addEventListener('abort',()=>this.finish(),{once:true})
  }
  read(input){
    requireThat(!this.pending && !this.signal.aborted && (input.op==='inspect'||this.viewId),409,stale)
    const command=input.op==='inspect'?{op:'inspect'}:{...input,viewId:this.viewId}
    delete this.viewId
    const {promise,resolve,reject}=Promise.withResolvers()
    this.pending={resolve,reject,timer:setTimeout(()=>this.finish(),9000)}
    this.pending.timer.unref()
    this.query={id:this.id,handoffId:this.handoff.id,proof:this.proof,sequence:++this.sequence,request:randomUUID(),command,frameV1:true}
    this.wake?.()
    return promise
  }
  take(){
    if(!this.query?.command) return
    const query=this.query
    // Keep only the matching request ID while the host reads the result.
    this.query={request:query.request}
    return query
  }
  finish(reply){
    if(!this.pending) return
    if(reply && (reply.request!==this.query.request || reply.id!==this.id || reply.proof!==this.proof ||
      reply.handoffId!==this.handoff.id)) return
    if(reply?.fragment!==undefined){
      const prior=this.pending.frame||''
      const {fragment,offset}=reply
      if(offset===prior.length && typeof fragment==='string' && fragment.length>0 && fragment.length<=14400 &&
        prior.length+fragment.length<=frameLimit && /^[A-Za-z0-9+/]+={0,2}$/.test(fragment))
        this.pending.frame=prior+fragment
      return
    }
    const {timer,resolve,reject,frame}=this.pending
    clearTimeout(timer)
    delete this.pending
    delete this.query
    try{
      requireThat(reply && reply.liveTab===this.handoff.liveTab,409,stale)
      const image=validFrame(reply.image)?reply.image:frame && reply.length===frame.length && validFrame(frame)?frame:undefined
      if(this.handoff.kind==='frame'){
        requireThat(image && !reply.view && !reply.viewId,409,stale)
        return resolve(image)
      }
      requireThat(uuid(reply.viewId),409,stale)
      const preview=this.handoff.kind==='approval'
      const view=preview?publicPreview(reply.view):publicView(reply.view)
      if(!view.private && image) view.frame=image
      if(!preview && !view.private) this.viewId=reply.viewId
      resolve(view)
    }catch{reject(new Problem(409,stale))}
  }
}

// Destination side. The original exact-turn guard consumes a layout before
// acting. A repeated poll may retrieve a reply, but never repeat a click.
export async function serveSurface(entry,handoffs,query,wake){
  const {id,proof,request,handoffId,sequence,command}=query
  if(!entry?.browser || !uuid(request) || !Number.isSafeInteger(sequence) || sequence<1 ||
      entry.proof!==proof || !entry.row || !command) return
  const prompt=currentSurface(handoffs,entry)
  if(!prompt || prompt.id!==handoffId || reviewProof(id,prompt)!==proof) return
  const frameOnly=prompt.kind==='frame',preview=frameOnly || prompt.kind==='approval'
  if(preview){
    if((frameOnly?query.frameV1!==true:!prompt.canPreview) || command.op!=='inspect' || Object.keys(command).length!==1) return
  }else if(!prompt.canControl) return
  if(entry.read?.proof===proof && entry.read.sequence>=sequence) return
  entry.read?.controller.abort()
  const read=entry.read={proof,sequence,controller:new AbortController()}
  const response={id,request,handoffId,proof}
  try{
    const data=preview?await handoffs.preview(entry.row,handoffId,read.controller.signal):
      await handoffs.surface(entry.row,handoffId,command,read.controller.signal)
    if(data.liveTab===prompt.liveTab && data.handoffId===handoffId){
      response.liveTab=data.liveTab
      if(!frameOnly){
        response.view=preview?publicPreview(data.preview):publicView(data.view)
        response.viewId=preview?data.previewId:data.viewId
      }
      const frame=preview?data.preview.frame:data.view.frame
      if(query.frameV1===true && !response.view?.private && validFrame(frame)){
        if(Buffer.byteLength(JSON.stringify(response))+frame.length<15000) response.image=frame
        else{
          response.length=frame.length
          read.parts=[]
          for(let offset=0;offset<frame.length;offset+=14400)
            read.parts.push({id,request,handoffId,proof,offset,fragment:frame.slice(offset,offset+14400)})
        }
      }
    }
  }catch{ /* Return a stale marker. Never send page or provider errors. */ }
  if(!read.controller.signal.aborted && entry.proof===proof && entry.read===read){
    read.reply=response
    wake?.()
  }
}
