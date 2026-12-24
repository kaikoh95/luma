import {randomInt,randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {createServer} from 'node:net'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {beamAddress} from '../beam/rules.js'
import {sensitive} from './agent-handoffs.js'
import {beamHost,beamOrigin,beamPackets,sendBeam} from './beam-host.js'
import {browserSupport} from './agent-browser.js'

const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const text=(s,n=90)=>typeof s==='string'?s.replace(/[\p{C}]/gu,'').slice(0,n).toWellFormed():''
const clean=(s,n)=>text(s,n).replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b\d{5,}\b|\b[A-Za-z0-9_-]{24,}\b/gi,'[redacted]')
const browserLocations=[
  {id:'chrome',name:'Google Chrome',folder:'Google/Chrome',app:'Google Chrome.app'},
  // Comet's macOS native host lookup also checks Chrome's user host directory.
  {id:'comet',name:'Comet',folder:'Google/Chrome',app:'Comet.app'}
]
export const beamURL=raw=>beamAddress(raw)?.href

const tabKey=(beam,tab)=>beam+':'+tab
const stale='The Beam tab changed. Inspect it again before sending input.'
const offline='Beam disconnected. Reconnect in the browser and inspect the current page before retrying.'
const hold='Beam is in human control. Hand it back to resume this run.'
const safeWrite=(file,data,mode=0o600)=>{
  const scratch=file+'.'+randomUUID()
  try{writeFileSync(scratch,data,{mode,flag:'wx'});renameSync(scratch,file)}
  finally{rmSync(scratch,{force:true})}
}
const shell=value=>"'"+value.replaceAll("'","'\"'\"'")+"'"
const integer=value=>Number.isSafeInteger(value) && value>=0
// A test run opens nothing on the person's screen.
const openApp=app=>{
  if(!process.env.NODE_TEST_CONTEXT) execFile('/usr/bin/open',['-a',app],{timeout:5000},()=>{})
}

function view(value){
  if(value?.private) return {private:true,controls:[],headings:[]}
  requireThat(typeof value?.revision==='string' && idPattern.test(value.revision),409,stale)
  const {url,title,headings,controls,status,pageText}=value
  const filtered=Array.isArray(controls)?controls.slice(0,24).filter(c=>integer(c?.ref) &&
    ['link','button','checkbox','radio','textbox','searchbox'].includes(c.role) &&
    ['read','click','fill'].includes(c.op)).map(({ref,role,label,op})=>({ref,role,label:clean(label),op})):[]
  const href=beamURL(url)
  return {revision:value.revision,...(href?{url:href}:{}),title:typeof title==='string' && !sensitive(title)?clean(title):'',pageText:Array.isArray(pageText)?
      pageText.slice(0,24).filter(line=>typeof line==='string' && !sensitive(line)).map(line=>clean(line,180)).join('\n').slice(0,2400):'',headings:Array.isArray(headings)?
    headings.slice(0,12).filter(s=>typeof s==='string' && !sensitive(s)).map(s=>clean(s,120)).filter(Boolean):[],controls:filtered,
    ...(typeof status==='string'?{status:clean(status,120)}:{})}
}

export class Beams {
  constructor(hub,dir,{home=homedir(),platform=process.platform,location='/Applications',now=Date.now,launch=openApp}={}){
    Object.assign(this,{hub,dir,home,platform,location,now,launch,links:new Map(),tabs:new Map(),queues:new Map(),
      chats:new Map(),recordings:new Map(),running:new Map()})
  }
  // The one store of recordings. It is taken at each use, and Beams keeps none of its own.
  get flows(){
    if(this.hub.beamFlows) return this.hub.beamFlows
    throw Object.assign(new Problem(503,'The workflows of Beam are not available yet.'),{code:'coordinator_offline'})
  }
  get profiles(){return this.hub.data.beams??={}}
  detected(){
    if(this.platform!=='darwin') return []
    return browserLocations.filter(b=>[this.location,join(this.home,'Applications')].some(path=>existsSync(join(path,b.app))))
      .map(({id,name})=>({id,name,supported:true}))
  }
  async start(){
    if(this.platform!=='darwin') return
    const path=mkdtempSync(join(tmpdir(),'luma-beam-'))
    this.socketDir=path
    const route=join(path,'app.sock')
    this.server=createServer(socket=>this.accept(socket))
    await new Promise((resolve,reject)=>{
      this.server.once('error',reject)
      this.server.listen(route,()=>{this.server.off('error',reject);resolve()})
    }).catch(error=>{this.close();throw error})
    this.server.on('error',()=>this.close())
    chmodSync(route,0o600)
    this.route=route
    safeWrite(join(this.dir,'beam-route'),route+'\n')
  }
  compatible(browser){
    const entry=browserLocations.find(b=>b.id===browser && this.detected().some(d=>d.id===browser && d.supported))
    requireThat(entry && this.route,409,'Install a supported browser on this Mac first.')
    return entry
  }
  // waiting and expired are about the code. connected wins: a profile was accepted with it.
  enrollmentState(){
    const offer=this.enrollment
    if(!offer) return null
    const state=offer.connected?'connected':offer.expires>this.now() && offer.attempts<12?'waiting':'expired'
    return {browser:offer.browser,state,expires:offer.expires}
  }
  // A pending enrolment belongs to the browser that the person chose.
  chosen(browser){
    const state=this.enrollmentState()
    if(!state || state.state==='connected' || state.browser===browser) return
    const name=browserLocations.find(b=>b.id===state.browser).name
    throw new Problem(409,'This setup is for '+name+'. Use that browser, or start the setup again.')
  }
  offered(){
    const {browser,code,expires}=this.enrollment
    return {browser:browserLocations.find(b=>b.id===browser).name,code,expires,folder:fileURLToPath(new URL('../beam/',import.meta.url))}
  }
  install(browser){
    const entry=this.compatible(browser)
    const hostDir=join(this.home,'Library','Application Support',entry.folder,'NativeMessagingHosts')
    mkdirSync(hostDir,{recursive:true,mode:0o700})
    const launcher=join(this.dir,'beam-native-host')
    const module=fileURLToPath(new URL('./beam-host.js',import.meta.url))
    safeWrite(launcher,'#!/bin/sh\nexec '+shell(process.execPath)+' '+shell(module)+' '+shell(join(this.dir,'beam-route'))+' "$@"\n',0o700)
    safeWrite(join(hostDir,beamHost+'.json'),JSON.stringify({name:beamHost,description:'Luma Beam native connection',
      path:launcher,type:'stdio',allowed_origins:[beamOrigin]}))
    const present=this.enrollmentState()
    if(present?.state!=='waiting' || present.browser!==browser)
      this.enrollment={browser,code:String(randomInt(0,100000000)).padStart(8,'0'),expires:this.now()+300000,attempts:0}
    return this.offered()
  }
  refresh(browser){
    this.compatible(browser)
    this.chosen(browser)
    const present=this.enrollmentState()
    if(present?.state==='waiting')
      throw Object.assign(new Problem(409,'The present code is still valid.'),{code:'code_valid'})
    return this.install(browser)
  }
  openBrowser(browser){
    const entry=this.compatible(browser)
    this.chosen(browser)
    const app=[this.location,join(this.home,'Applications')].map(path=>join(path,entry.app)).find(path=>existsSync(path))
    this.launch(app)
    return {ok:true}
  }
  accept(socket){
    const timer=setTimeout(()=>socket.destroy(),4500)
    let link
    const end=()=>socket.destroy()
    socket.on('error',end)
    beamPackets(socket,message=>{
      try{
        if(!link){
          requireThat(message?.type==='hello' && typeof message.profile==='string' && idPattern.test(message.profile),403,'Connect Beam from its browser extension.')
          const {profile}=message
          let known=this.profiles[profile]
          if(!known){
            const offer=this.enrollment
            requireThat(offer && !offer.connected && offer.expires>this.now() && ++offer.attempts<=12 &&
              typeof message.code==='string' && message.code===offer.code,403,'Enter a fresh code from Remotes → Beams.')
            requireThat(Object.keys(this.profiles).length<20,409,'Revoke an old Beam before connecting another.')
            known={browser:offer.browser,name:clean(message.name,40)||'Browser profile'}
            this.profiles[profile]=known
            this.hub.save()
            offer.connected=true
          }
          this.links.get(profile)?.socket.destroy()
          link={profile,socket,pending:new Map()}
          this.links.set(profile,link)
          clearTimeout(timer)
          return sendBeam(socket,{type:'hello'})
        }
        if(message?.type==='result'){
          const request=link.pending.get(message.id)
          if(!request) return
          link.pending.delete(message.id)
          clearTimeout(request.timer)
          if(message.status==='ok') request.resolve(message.value)
          else request.reject(new Problem(409,clean(message.error,180)||stale))
        }
        if(message?.type==='event') this.event(link,message)
      }catch(error){
        sendBeam(socket,{type:'error',message:error instanceof Problem?error.message:'Beam connection failed.'})
        socket.end()
      }
    },end)
    socket.on('close',()=>{
      clearTimeout(timer)
      if(!link) return
      if(this.links.get(link.profile)===link) this.links.delete(link.profile)
      for(const request of link.pending.values()){
        clearTimeout(request.timer)
        request.reject(new Problem(409,offline))
      }
      if(this.links.has(link.profile)) return
      for(const tab of this.tabs.values()) if(tab.beam===link.profile){
        delete tab.frame
        delete tab.view
        if(tab.inFlight) tab.uncertain=true
      }
    })
  }
  event(link,{event,tab:tabId,value}){
    const tab=this.tabs.get(tabKey(link.profile,tabId))
    if(!tab) return
    if(event==='changed' || event==='closed'){
      delete tab.view
      delete tab.frame
      if(event==='closed') this.tabs.delete(tab.key)
      return
    }
    if(event==='frame' && tab.controller==='human' && !tab.private && typeof value==='string' &&
      value.length<=9300 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)){
      const raw=Buffer.from(value,'base64')
      if(raw[0]===255 && raw[1]===216 && raw.at(-2)===255 && raw.at(-1)===217){
        const frame=tab.frame={data:value,until:Date.now()+18000}
        setTimeout(()=>{if(tab.frame===frame) delete tab.frame},18000).unref()
      }
      return
    }
    const recording=this.recordings.get(tab.key)
    if(event==='step' && tab.controller==='human' && !tab.private && recording && recording.steps.length<36){
      const step=workflowStep(value)
      if(step) recording.steps.push(step)
    }
  }
  send(beam,op,input={}){
    const link=this.links.get(beam)
    requireThat(link,409,offline)
    const id=randomUUID(),{promise,resolve,reject}=Promise.withResolvers()
    const timer=setTimeout(()=>{
      link.pending.delete(id)
      reject(new Problem(409,'Beam did not confirm the action. Inspect the current tab before retrying.'))
    },8000)
    timer.unref()
    link.pending.set(id,{resolve,reject,timer})
    sendBeam(link.socket,{type:'command',id,op,...input})
    return promise
  }
  async queue(key,owner,fn){
    const prev=this.queues.get(key)||[]
    requireThat(prev.length<12,409,'The Beam queue is full. Try again after an active task finishes.')
    const job={owner,id:randomUUID()}
    prev.push(job)
    this.queues.set(key,prev)
    const prior=prev.at(-2)?.promise
    let release
    job.promise=new Promise(resolve=>{release=resolve})
    try{await prior;return await fn()}
    finally{
      prev.splice(prev.indexOf(job),1)
      if(!prev.length) this.queues.delete(key)
      release()
    }
  }
  owner(self){
    requireThat(this.hub.identity(self).id==='owner',403,'Beam is available to the paired owner account.')
  }
  summary(self){
    if(this.hub.identity(self).id!=='owner') return {}
    return {beams:[...this.links.keys()].map(id=>({id,name:this.profiles[id]?.name})),
      beamWorkflowCount:this.hub.beamFlows?.list().length??0,beamSetup:this.detected().some(browser=>browser.supported),beamChats:[...this.tabs.values()].filter(t=>this.links.has(t.beam)).map(t=>t.chat)}
  }
  inventory(self,chat,preferred){
    this.owner(self)
    return {machine:this.hub.device(baseId,self).name,
      beams:Object.entries(this.profiles).map(([id,{browser,name}])=>({id,name,browser:browserLocations.find(b=>b.id===browser)?.name,
        connected:this.links.has(id),default:id===this.hub.data.beamDefault})),
      browsers:this.detected(),preferredBrowser:preferred,
      tabs:[...this.tabs.values()].filter(tab=>!chat || tab.chat===chat).map(t=>this.publicTab(t)),
      workflows:(this.hub.beamFlows?.list()??[]).map(({id,name,revision})=>({id,name,revision}))}
  }
  publicTab(tab){
    return {key:tab.key,beam:tab.beam,chat:tab.chat,run:tab.run,agent:tab.agent,controller:tab.controller,private:tab.private,
      uncertain:!!tab.uncertain,title:tab.view?.title,url:tab.view?.url,recording:this.recordings.has(tab.key),
      waiting:(this.queues.get(tab.key)||[]).slice(1).map(job=>job.owner),
      windowWaiting:(this.queues.get(tab.beam+':window:'+tab.window)||[]).slice(1).map(job=>job.owner)}
  }
  steering(chat,run){
    const tab=[...this.tabs.values()].find(t=>t.chat===chat && t.run===run && t.active)
    if(tab) return {key:tab.key,run,version:tab.controlVersion||0,agent:tab.controller==='agent'}
  }
  choose(chat,wanted){
    const choices=[...this.links.keys()]
    requireThat(!wanted || typeof wanted==='string',400,'Choose a named Beam profile.')
    const explicit=wanted && Object.entries(this.profiles).filter(([id,p])=>id===wanted || p.name.toLowerCase()===wanted.toLowerCase())
    requireThat(!wanted || explicit.length===1,409,'Choose a named Beam from Remotes.')
    const beam=explicit?explicit[0][0]:[this.chats.get(chat),this.hub.data.beamDefault,...(choices.length===1?choices:[])].find(id=>choices.includes(id))
    requireThat(beam && choices.includes(beam),409,choices.length?'Choose a Beam profile in Remotes.':offline)
    return beam
  }
  async open({chat,url,wanted,agent,run,controller='human'}){
    requireThat(idPattern.test(chat),400,'Choose a current chat.')
    url=beamURL(url)
    requireThat(url,400,'Use a public HTTPS address without private credentials or access codes.')
    const beam=this.choose(chat,wanted)
    requireThat(this.tabs.size<80,409,'Remove an old tab from Beam before opening another.')
    const result=await this.send(beam,'open',{url})
    requireThat(integer(result?.id) && integer(result?.window),409,stale)
    const key=tabKey(beam,result.id),tab={key,beam,id:result.id,window:result.window,chat,agent:clean(agent),run,controller,private:false}
    this.tabs.set(key,tab)
    this.chats.set(chat,beam)
    return tab
  }
  async inspect(tab){
    if(tab.private) return {private:true,controls:[],headings:[]}
    const snapshot=view(await this.send(tab.beam,'inspect',{tab:tab.id}))
    if(tab.private) return {private:true,controls:[],headings:[]}
    tab.view=snapshot
    delete tab.uncertain
    return snapshot
  }
  async action(tab,owner,data){
    return this.queue(tab.key,owner,async()=>{
      data.check?.()
      requireThat(!tab.private && (tab.controller===owner || tab.controller==='agent' && owner===tab.chat),409,hold)
      // before runs after every refusal of Beams itself, with nothing awaited between it and the packet.
      const last=()=>{
        if(!data.before) return
        requireThat(this.links.has(tab.beam),409,offline)
        data.before()
      }
      if(data.op==='inspect'){last();return this.inspect(tab)}
      requireThat(!tab.uncertain && tab.view?.revision && data.revision===tab.view.revision,409,stale)
      const item=tab.view?.controls.find(c=>c.ref===data.ref)
      requireThat(item?.op===data.op,409,stale)
      const value=data.op==='fill'?data.value:undefined
      if(data.op==='fill') requireThat(typeof value==='string' && value===clean(value,180) && value.length>0,400,'Enter short public text, or take over for private input.')
      last()
      delete tab.frame
      delete tab.view
      tab.inFlight=true
      try{
        await this.send(tab.beam,'act',{tab:tab.id,action:data.op,revision:data.revision,ref:data.ref,value})
        return await this.inspect(tab)
      }catch(error){tab.uncertain=true;throw error}
      finally{tab.inFlight=false}
    })
  }
  async control(tab,op){
    if(op==='takeover' || op==='private'){
      const wasPrivate=tab.private
      tab.controller='human'
      tab.controlVersion=(tab.controlVersion||0)+1
      tab.private=wasPrivate || op==='private'
      delete tab.view
      delete tab.frame
      const recording=this.recordings.get(tab.key)
      if(tab.private && !wasPrivate && recording?.steps.length<36)
        recording.steps.push({op:'manual',label:'Private step'})
      return this.queue(tab.key,'human',()=>this.queue(tab.beam+':window:'+tab.window,tab.chat,
        ()=>this.send(tab.beam,'focus',{tab:tab.id,private:tab.private})))
    }
    return this.queue(tab.key,'human',async()=>{
      delete tab.view
      delete tab.frame
      tab.private=false
      try{
        await this.send(tab.beam,'resume',{tab:tab.id})
        const state=await this.inspect(tab)
        requireThat(!state.private,409,'Complete the private step in the browser before handing back.')
        tab.controller='agent'
        return state
      }catch(error){
        tab.private=true
        throw error
      }
    })
  }
  async handle(self,data,{local=false}={}){
    this.owner(self)
    const {op,key,chat,beam}=data
    if(op==='list'){
      const {preferred}=this.platform==='darwin' && !chat?await browserSupport.refresh():{}
      // An empty list alone would say that the recordings are gone.
      return {...this.inventory(self,chat,preferred),enrollment:this.enrollmentState(),
        ...(!this.hub.beamFlows && {workflowsOffline:true})}
    }
    if(['install','refresh','openBrowser'].includes(op)){
      requireThat(local && self===baseId,403,'Set up Beam from the Luma app on its Mac.')
      return this[op](data.browser)
    }
    if(op==='open') return this.publicTab(await this.open({chat,url:data.url,wanted:beam}))
    if(op==='default'){
      requireThat(this.profiles[beam],404,'Choose a connected Beam.')
      this.hub.data.beamDefault=beam
      this.hub.save()
      return {ok:true}
    }
    if(op==='revoke' || op==='disconnect'){
      requireThat(this.profiles[beam],404,'Choose a connected Beam.')
      const link=this.links.get(beam)
      if(link){sendBeam(link.socket,{type:op});link.socket.end()}
      if(op==='revoke'){
        delete this.profiles[beam]
        if(this.hub.data.beamDefault===beam) delete this.hub.data.beamDefault
        for(const [key,tab] of this.tabs) if(tab.beam===beam){this.tabs.delete(key);this.recordings.delete(key)}
        for(const [chat,id] of this.chats) if(id===beam) this.chats.delete(chat)
        this.hub.save()
      }
      return {ok:true}
    }
    if(op==='workflow') return this.workflow(data.id)
    if(op==='replay') return this.replay(data)
    if(op==='saveWorkflow') return this.saveWorkflow(data)
    if(op==='delete') return this.delete(data)
    const tab=this.tabs.get(key)
    requireThat(tab,404,'Choose an open Beam tab.')
    if(op==='state') return {tab:this.publicTab(tab),
      ...(tab.view && !tab.private?{view:tab.view}:{}),
      ...(tab.frame?.until>Date.now() && !tab.private?{frame:tab.frame.data}:{})}
    if(op==='release'){
      requireThat(!this.queues.has(key) && !tab.active,409,'Wait for Beam to finish its current action.')
      this.tabs.delete(key)
      this.recordings.delete(key)
      if(this.links.has(tab.beam)) await this.send(tab.beam,'release',{tab:tab.id}).catch(()=>{})
      return {ok:true}
    }
    if(['takeover','private','handback'].includes(op)) {await this.control(tab,op);return {tab:this.publicTab(tab)}}
    if(op==='inspect'){
      requireThat(!tab.active || tab.controller==='human',409,'The agent is inspecting this tab. Take over to refresh it.')
      return {view:await this.action(tab,tab.controller==='agent'?tab.chat:'human',{op}),tab:this.publicTab(tab)}
    }
    if(op==='click' || op==='fill') return {view:await this.action(tab,'human',data),tab:this.publicTab(tab)}
    if(op==='record'){
      requireThat(tab.controller==='human' && !tab.private && !this.recordings.has(key),409,'Take over and end any private step before recording.')
      const state=await this.inspect(tab)
      requireThat(state.url,409,'Choose a granted public page before recording.')
      await this.send(tab.beam,'record',{tab:tab.id})
      this.recordings.set(key,{url:state.url,steps:[]})
      return {ok:true}
    }
    if(op==='stopRecord'){
      const draft=this.recordings.get(key)
      requireThat(draft,409,'This Beam tab is not recording.')
      await this.send(tab.beam,'stopRecord',{tab:tab.id})
      this.recordings.delete(key)
      return {draft}
    }
    throw new Problem(400,'Choose a Beam action.')
  }
  workflow(id){
    const workflow=this.flows.get(id)
    requireThat(workflow,404,'Choose a saved Beam workflow.')
    return {workflow}
  }
  async saveWorkflow({id,name,url,steps,revision}){
    name=clean(name,80).trim()
    url=beamURL(url)
    const flows=this.flows
    const prior=id && flows.get(id)
    requireThat(!id || prior && revision===prior.revision,409,'Reload the current workflow before saving changes.')
    requireThat(name && url && Array.isArray(steps) && steps.length>0 && steps.length<=36,400,'Name the workflow and include a starting URL and steps.')
    const checked=steps.map(workflowStep)
    requireThat(checked.every(Boolean),400,'Check the workflow steps and remove private input.')
    requireThat(prior || flows.list().length<100,409,'Remove an old Beam workflow before adding another.')
    const row={id:id||randomUUID(),name,url,steps:checked,revision:(prior?.revision||0)+1}
    await flows.save(row)
    return {workflow:row}
  }
  // An unknown ID is answered as deleted, so that a lost reply may be sent again.
  async delete({id,revision}){
    const flows=this.flows
    const prior=flows.get(id)
    if(!prior) return {deleted:id}
    requireThat(prior.revision===revision,409,'This workflow changed. Open it again.')
    requireThat(!this.running.has(id),409,'This workflow is running.')
    await flows.remove(id,revision)
    return {deleted:id}
  }
  async replay(data){
    const {id}=data
    this.running.set(id,(this.running.get(id)||0)+1)
    try{return await this.steps(data)}
    finally{
      const left=this.running.get(id)-1
      if(left) this.running.set(id,left)
      else this.running.delete(id)
    }
  }
  async steps({id,chat,beam,key,verified,again,from,before}){
    requireThat(!(verified && again),400,'Choose to try the step again or to take it as made.')
    const current=this.workflow(id).workflow
    const start=key?0:from??0
    requireThat(integer(start) && start<current.steps.length,400,'Choose a step of this workflow.')
    const tab=key?this.tabs.get(key):await this.open({chat,url:current.url,wanted:beam,agent:'Beam workflow',controller:'agent'})
    requireThat(tab && (!key || tab.replay?.id===id && tab.replay.revision===current.revision),409,'Choose the current replay tab.')
    requireThat(tab.controller==='agent' && !tab.private && !tab.active,409,hold)
    const replay=tab.replay??={id,revision:current.revision,index:start}
    // The mark of a click that went out stays, so the same click never goes out twice.
    requireThat(!again || replay.uncertain!==replay.index,409,'This step may have been made. Check the page, then continue.')
    tab.active=true
    let refused
    const gate=before && (()=>{
      try{before()}
      catch(error){refused={error};throw error}
    })
    try{
      for(;replay.index<current.steps.length;replay.index++){
        const step=current.steps[replay.index]
        let state,sent=false
        try{
          state=await this.action(tab,tab.chat,{op:'inspect'})
          if(replay.waiting){
            if(!again){
              requireThat(verified===true && (step.op==='manual' || replay.private || replay.uncertain===replay.index),409,'Verify the correction to resume this step.')
              delete replay.waiting
              delete replay.private
              delete replay.uncertain
              verified=false
              continue
            }
            again=false
            delete replay.waiting
            delete replay.private
          }
          if(step.op==='manual') throw new Problem(409,step.label)
          if(step.op==='check'){
            requireThat(state.headings.includes(step.label) || state.title===step.label,409,'The expected result changed.')
          }else if(step.op==='visit'){
            requireThat(state.url===step.url,409,'The expected page changed.')
          }else{
            const matches=state.controls.filter(c=>c.op==='click' && c.role===step.role && c.label===step.label)
            requireThat(matches.length===1,409,'The expected control changed.')
            await this.action(tab,tab.chat,{op:'click',ref:matches[0].ref,revision:state.revision,before:()=>{
              gate?.()
              sent=true
            }})
          }
        }catch(error){
          // What before threw goes up as it is: nothing is paused and nothing was sent.
          if(refused) throw refused.error
          replay.waiting=true
          if(tab.private || state?.private) replay.private=true
          if(sent) replay.uncertain=replay.index
          tab.controller='human'
          return {tab:this.publicTab(tab),index:replay.index,paused:true,...(replay.uncertain===replay.index?{uncertain:true}:{}),
            message:error instanceof Problem?error.message:stale}
        }
      }
      delete tab.replay
      tab.controller='human'
      return {tab:this.publicTab(tab),done:true}
    }finally{tab.active=false}
  }
  close(){
    this.server?.close()
    for(const {socket} of this.links.values()) socket.destroy()
    if(this.socketDir) rmSync(this.socketDir,{recursive:true,force:true})
  }
}

function workflowStep(step){
  const label=clean(step?.label)
  if(step?.op==='visit'){
    const url=beamURL(step.url)
    return url?{op:'visit',url}:undefined
  }
  if(['manual','check'].includes(step?.op) && label) return {op:step.op,label}
  if(step?.op==='click' && label && ['link','button','checkbox','radio'].includes(step.role))
    return {op:'click',label,role:step.role}
}
