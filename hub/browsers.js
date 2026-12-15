import { createServer } from 'node:http'
import QRCode from 'qrcode'
import { requireThat, Problem } from './core.js'

// Bind the limited browser client only to the verified Tailscale IPv4 interface.
// No DNS, public ingress, certificate issuance, or owner dashboard forwarding.
export class BrowserAccess {
  constructor({hub,listener,listen,loopback=false,hosts,isTailscaleIPv4}) {
    Object.assign(this,{hub,listener,listen,loopback,hosts,isTailscaleIPv4})
    this.origin=''
    this.server=null
    this.starting=false
    this.reason=''
  }
  address(){
    return this.hosts().find(h=>h.kind==='tailscale' && this.isTailscaleIPv4(h.host))?.host
  }
  async status(){
    if(this.loopback) return {enabled:!!this.origin,available:true,origin:this.origin,reason:''}
    const host=this.address()
    if(!host) return {enabled:false,available:false,origin:'',reason:'Connect the coordinator to Tailscale first.'}
    return {enabled:!!this.origin,available:true,origin:'http://'+host+':9443',reason:this.reason}
  }
  async open(expectedOrigin){
    if(this.origin) return {enabled:true,origin:this.origin}
    requireThat(!this.starting,409,'Private web access is already starting.')
    this.starting=true
    this.reason=''
    try{
      const check=await this.status()
      requireThat(check.available,409,check.reason)
      if(!this.loopback) requireThat(expectedOrigin===check.origin,409,'The Tailscale address changed. Review the new address first.')
      const host=this.loopback?'127.0.0.1':new URL(check.origin).hostname
      const server=createServer(this.listener(false,'browser'))
      this.server=server
      const port=await this.listen(server,this.loopback?0:9443,host)
      requireThat(server===this.server,409,'The browser listener was stopped.')
      this.origin='http://'+host+':'+port
      return {enabled:true,origin:this.origin}
    } catch(e) {
      this.close()
      if(e instanceof Problem) throw e
      throw new Problem(503,'Check the Tailscale connection and availability of TCP port 9443.')
    } finally {this.starting=false}
  }
  close(){
    this.origin=''
    const old=this.server
    this.server=null
    old?.close()
    old?.closeAllConnections()
    if(this.hub.invite?.browser) this.hub.invite=null
  }
  async invite(accountId){
    requireThat(this.origin,409,'Start private web access on the Mac first.')
    const ticket=this.hub.createInvite(accountId,null)
    ticket.browser=true
    const link=this.origin+'/#join='+ticket.code
    const qr=await QRCode.toDataURL(link,{margin:2,width:500,errorCorrectionLevel:'M'})
    return {link,qr,expires:ticket.expires}
  }
  guard(req){
    requireThat(this.origin && req.socket.server===this.server,403,'Web access is off.')
    if(!this.loopback) {
      requireThat(req.socket.localAddress===this.address() && this.isTailscaleIPv4(req.socket.remoteAddress),403,'Use a direct Tailscale connection.')
    }
    requireThat(req.headers.host===new URL(this.origin).host,403,'Use the private browser address.')
    const origin=req.headers.origin
    requireThat((req.method==='GET' && !origin) || origin===this.origin,403,'Use the original browser tab.')
    if(req.url.startsWith('/v1/')){
      const site=req.headers['sec-fetch-site']
      requireThat(!site || site==='same-origin',403,'Open the Luma browser client.')
    }
  }
  get cookieName(){return this.loopback?'luma-test':'luma-browser-9443'}
  cookie(req){
    const part=(req.headers.cookie||'').split(/;\s*/).find(x=>x.startsWith(this.cookieName+'='))
    return part?.slice(this.cookieName.length+1)||''
  }
  setCookie(res,value=''){
    res.setHeader('Set-Cookie',this.cookieName+'='+value+'; Path=/v1/; HttpOnly; SameSite=Strict; Max-Age='+(value?2592000:0))
  }
  authenticate(req){
    const id=this.hub.authenticate(this.cookie(req),true)
    requireThat(this.hub.clipOwner(id).browserAddress===req.socket.remoteAddress,401,'Return to the paired network identity or pair again.')
    return id
  }
  pair(data,req,res){
    let active=false
    try {active=!!this.authenticate(req)} catch {}
    requireThat(!active,409,'This browser is already linked. Sign out before switching accounts.')
    const {token,deviceId,account}=this.hub.pair(data,true)
    this.hub.clipOwner(deviceId).browserAddress=req.socket.remoteAddress
    this.hub.save()
    this.setCookie(res,token)
    return {deviceId,account,expiresAt:this.hub.clipOwner(deviceId).expiresAt}
  }
}
