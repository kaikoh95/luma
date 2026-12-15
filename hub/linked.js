// The second Mac is both a self-contained hub and an independently revocable
// client of a trusted upstream Mac. Never merge their accounts, jobs or data.
import {randomUUID} from 'node:crypto'
import {MacLink} from './mac-link.js'
import {requireThat} from './core.js'
import {validate} from './planner.js'

export class LinkedMac {
  constructor(dir,hub){
    this.link=new MacLink(dir)
    this.hub=hub
    this.pending=0
    this.online=false
    this.claims=new Set()
  }
  get info() {
    return this.link.connected?{...this.link.info,pending:this.pending,online:this.online}:null
  }
  async snapshot(){
    const state=await this.link.call('state')
    const peer=this.link.info
    requireThat(peer && state.self===peer.id && Array.isArray(state.jobs),502,'The linked hub sent an unexpected response.')
    const mac=this.hub.device('mac')
    for(const job of state.jobs) if(job.target===state.self && job.status==='pending'){
      const checked=validate(job.action,job.value,mac)
      job.summary=checked.summary||'Unsupported request. Decline it or check the installed apps.'
    }
    this.pending=state.jobs.filter(j=>j.target===state.self && j.status==='pending').length
    this.online=true
    return {...state,localTimers:this.hub.data.timers}
  }
  async poll(){
    if(!this.link.connected || this.polling) return
    this.polling=true
    try{await this.snapshot()}catch{this.online=false;this.pending=0}
    finally{this.polling=false}
  }
  async handle(path,data){
    if(path==='pair' && data){
      const mac=this.hub.device('mac')
      const info=await this.link.pair(data.link,data.name,this.hub.catalog,mac.capabilities)
      this.pending=0;this.online=true
      return info
    }
    if(path==='state' && !data) return this.snapshot()
    if(path==='unpair' && data) return this.link.unlink()
    if(path==='forget' && data) return this.link.forget()
    if(/^jobs\/[a-f0-9-]{36}\/resolve$/.test(path)){
      const id=path.split('/')[1]
      requireThat(['running','declined','cancelled'].includes(data?.status),400,'Choose an action on the receiving Mac.')
      if(data.status!=='running') return this.link.call(path,{status:data.status})
      requireThat(!this.claims.has(id),409,'The action is already running.')
      this.claims.add(id)
      try{
        const before=(await this.snapshot()).jobs.find(j=>j.id===id && j.target===this.link.info?.id)
        const preview=validate(before?.action,before?.value,this.hub.device('mac'))
        requireThat(before?.status==='pending' && preview.action && preview.action===data.action && preview.value===data.value,409,'The request changed. Review it again.')
        const {job}=await this.link.call(path,{status:'running'})
        const device=this.link.info?.id
        const checked=validate(job?.action,job?.value,this.hub.device('mac'))
        requireThat(device && job?.status==='running' && job.target===device && job.id===id &&
          checked.action && checked.value===job.value && checked.action===data.action && checked.value===data.value,
          409,'The request changed. No action ran. Check the linked hub.')
        const receipt={id:randomUUID(),action:checked.action,value:checked.value}
        await this.hub.runLocal(receipt)
        requireThat(this.link.info?.id===device,409,'The Mac link changed after execution. Check the result before retrying.')
        try{return await this.link.call(path,{status:receipt.status,result:receipt.result})}
        catch {throw new Error('Receipt not delivered. Check this Mac before retrying.')}
      } finally {this.claims.delete(id)}
    }
    requireThat(data && ['goals','schedules','ask','assist','destinations','shares','clipboard'].includes(path),404,'Unknown linked Mac operation.')
    return this.link.call(path,data)
  }
}
