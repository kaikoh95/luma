import {createServer} from 'node:http'
import {connect} from 'node:net'
import {randomBytes} from 'node:crypto'
import {browserAddress} from './agent-public-page.js'

// Ephemeral Chromium-only HTTPS transport. No TLS termination, traffic
// logging, user profile or OS proxy settings. Pin accepted public addresses
// for the lifetime of each connection, including redirects and subresources.
export async function browserNetwork(signal,{resolve=browserAddress,dial=connect}={}){
  signal.throwIfAborted()
  const username='luma',password=randomBytes(32).toString('hex')
  const expected='Basic '+Buffer.from(username+':'+password).toString('base64')
  const sockets=new Set()
  let closed=false
  const server=createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:5000},(_,response)=>{
    response.writeHead(403,{Connection:'close'}).end()
  })
  server.maxConnections=128
  const track=s=>{
    sockets.add(s)
    s.once('close',()=>sockets.delete(s))
    s.on('error',()=>s.destroy())
    s.setTimeout(60000,()=>s.destroy())
  }
  server.on('connection',track)
  server.on('connect',async (request,client,head)=>{
    if(closed || request.headers['proxy-authorization']!==expected){
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Luma"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    const match=/^([a-z0-9.-]+):443$/.exec(request.url)
    if(!match || request.headers.host!==request.url) return client.destroy()
    try{
      const ip=await resolve(match[1])
      if(closed || client.destroyed) return
      const remote=dial({host:ip,port:443})
      track(remote)
      remote.setTimeout(10000)
      remote.once('close',()=>client.destroy())
      client.once('close',()=>remote.destroy())
      remote.once('connect',()=>{
        if(closed || client.destroyed) return remote.destroy()
        remote.setTimeout(60000)
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if(head.length) remote.write(head)
        client.pipe(remote).pipe(client)
      })
    }catch{client.destroy()}
  })
  const close=()=>{
    if(closed) return
    closed=true
    signal.removeEventListener('abort',close)
    server.close()
    for(const socket of sockets) socket.destroy()
    sockets.clear()
  }
  await new Promise((success,failure)=>{
    server.once('error',failure)
    server.listen(0,'127.0.0.1',()=>{server.off('error',failure);success()})
  })
  server.on('error',close)
  if(signal.aborted){close();signal.throwIfAborted()}
  signal.addEventListener('abort',close,{once:true})
  return {proxy:{server:'http://127.0.0.1:'+server.address().port,username,password},close}
}
