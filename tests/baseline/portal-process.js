// The real portal server in a process of its own, for the baseline's stage.
// usage: forked with one argument, a folder that exists and is empty.
// The page's side is https on 127.0.0.1, the coordinator's side plain http on ::1.
import {createHash,createSign,generateKeyPairSync,randomBytes,X509Certificate} from 'node:crypto'
import dns from 'node:dns'
import {mkdirSync} from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import {join} from 'node:path'

// The guard goes on before any product code is loaded: every outgoing attempt is
// recorded, and anything but loopback written as numbers is refused.
const loopback=host=>host==='127.0.0.1' || host==='::1'
const refusal=host=>Error('The baseline portal connects to this machine only, not to '+host)
// Installs the guard and returns its record of attempts, each {host, port}.
export function guard(){
  const outgoing=[]
  const connect=net.Socket.prototype.connect
  net.Socket.prototype.connect=function(...args){
    const first=Array.isArray(args[0])?args[0][0]:args[0]
    const options=typeof first==='object' && first?first:{port:first,host:typeof args[1]==='string'?args[1]:undefined}
    // A pipe stays on this machine. Its path is not kept.
    if(options.path!==undefined) return connect.apply(this,args)
    const host=String(options.host??'localhost')
    outgoing.push({host,port:Number(options.port)})
    if(loopback(host)) return connect.apply(this,args)
    process.nextTick(()=>this.destroy(refusal(host)))
    return this
  }
  function refuse(holder,name){
    const real=holder[name]
    holder[name]=(host,...rest)=>{
      // Listening on a loopback number asks for it too. That contacts nothing.
      if(loopback(host)) return real.call(holder,host,...rest)
      outgoing.push({host:String(host),port:null})
      const done=rest.at(-1)
      if(typeof done!=='function') return Promise.reject(refusal(host))
      process.nextTick(done,refusal(host))
    }
  }
  for(const name of ['lookup','resolve','resolve4','resolve6']){
    refuse(dns,name)
    refuse(dns.promises,name)
  }
  return outgoing
}

async function serve(outgoing){
  const {portal}=await import('../../site/server.js')
  const {certificate}=await import('../../hub/portable.js')

  // The hosted portal's edge keeps a quiet connection open. Node's own 5 s would
  // make a slowed page pay for a new connection after every quiet moment.
  const KEEP_ALIVE_MS=600000

  const dir=process.argv[2]
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048})
  const clientId='123456-baseline.apps.googleusercontent.com'
  mkdirSync(join(dir,'portal'))
  const app=portal({clientId,secret:randomBytes(32).toString('base64url'),dir:join(dir,'portal'),keys:async()=>publicKey})
  const tls=certificate(join(dir,'tls'))

  // Counted from the request line and the answer's status. No body is read here.
  const counts={page:{requests:0,refused:0,signInReads:0,probes:0},relay:{requests:0,refused:0}}
  const peers={page:new Set,relay:new Set},hosts={page:new Set,relay:new Set}
  function count(side,req,res){
    peers[side].add(req.socket.remoteAddress)
    hosts[side].add(req.headers.host)
    // A request with this header is the harness's own.
    if(side==='page' && req.headers['x-baseline-probe']!==undefined) return counts.page.probes++
    counts[side].requests++
    if(side==='page' && req.method==='GET' && req.url==='/api/session') counts.page.signInReads++
    res.on('finish',()=>{if(res.statusCode===429) counts[side].refused++})
  }
  app.prependListener('request',(req,res)=>{if(!req.socket.encrypted) count('relay',req,res)})
  // The https server hands each request on, so the portal sees the real remote address.
  // Its limits are the portal server's own.
  const front=https.createServer({...tls.options,maxHeaderSize:16384,requestTimeout:18000,headersTimeout:12000,
    keepAliveTimeout:KEEP_ALIVE_MS},(req,res)=>{
    count('page',req,res)
    app.emit('request',req,res)
  })
  front.maxConnections=512
  front.setTimeout(55000)

  // Connections are held open for a long time, so closing ends them itself.
  const sockets=new Set
  for(const server of [app,front]) server.on('connection',socket=>{
    sockets.add(socket)
    socket.on('close',()=>sockets.delete(socket))
  })
  const listen=(server,host)=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,host,resolve))
  await listen(app,'::1')
  await listen(front,'127.0.0.1')

  const part=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
  // The made-up owner's Google-shaped token. The private key never leaves this process.
  function credential(nonce){
    const now=Math.floor(Date.now()/1000)
    const text=part({alg:'RS256',typ:'JWT'})+'.'+part({iss:'https://accounts.google.com',aud:clientId,sub:'baseline-owner',nonce,
      email:'owner@example.test',email_verified:true,name:'Baseline Owner',iat:now,exp:now+300})
    return text+'.'+createSign('RSA-SHA256').update(text).sign(privateKey).toString('base64url')
  }
  const list=sets=>({page:[...sets.page],relay:[...sets.relay]})
  process.on('message',({id,op,nonce})=>{
    if(op==='credential') process.send({id,credential:credential(nonce)})
    else if(op==='counts') process.send({id,page:{...counts.page},relay:{...counts.relay},outgoing,peers:list(peers),hosts:list(hosts),
        listening:{page:front.address(),relay:app.address()}})
    else if(op==='close'){
      app.close()
      front.close()
      for(const socket of sockets) socket.destroy()
      process.send({id},()=>process.exit(0))
    }
  })
  process.on('disconnect',()=>process.exit(0))
  process.send({op:'ready',httpsPort:front.address().port,relayPort:app.address().port,clientId,
    spki:createHash('sha256').update(new X509Certificate(tls.options.cert).publicKey.export({type:'spki',format:'der'})).digest('base64')})
}
// Imported, this file only offers the guard. Started, it is the portal process.
if(import.meta.main) await serve(guard())
