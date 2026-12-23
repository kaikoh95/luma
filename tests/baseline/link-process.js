// The link between the page and the portal, in a process of its own.
// usage: forked with one argument, the port on 127.0.0.1 to forward to.
// It forwards raw TCP through one pacer and never looks inside the bytes, so TLS
// runs end to end and the byte counts hold it.
import net from 'node:net'
import {createPacer} from './link.js'

// Above the first the source socket pauses, below the second it reads again.
const HIGH=256000,LOW=64000
const target=Number(process.argv[2])
const pacer=createPacer({
  now:()=>performance.now(),
  timer(at,fn){
    const timer=setTimeout(fn,Math.max(0,Math.ceil(at-performance.now())))
    return ()=>clearTimeout(timer)
  }
})
const sockets=new Set,peers=new Set,targets=new Set
let open=0

const server=net.createServer({allowHalfOpen:true},client=>{
  const portal=net.connect({host:'127.0.0.1',port:target,allowHalfOpen:true})
  targets.add('127.0.0.1:'+target)
  // Bytes going up come from the client and go to the portal, and the other way round.
  const from={up:client,down:portal},to={up:portal,down:client}
  peers.add(client.remoteAddress)
  open++
  let closed=false
  const connection=pacer.open({
    deliver(direction,bytes){
      to[direction].write(bytes)
      if(from[direction].isPaused() && connection.waiting(direction)<LOW) from[direction].resume()
    },
    finish:direction=>to[direction].end()
  })
  function close(){
    if(closed) return
    closed=true
    open--
    connection.close()
    for(const socket of [client,portal]){
      sockets.delete(socket)
      socket.destroy()
    }
  }
  for(const direction of ['up','down']){
    const socket=from[direction]
    sockets.add(socket)
    socket.setNoDelay(true)
    socket.on('data',bytes=>{
      connection.push(direction,bytes)
      if(connection.waiting(direction)>HIGH) socket.pause()
    })
    socket.on('end',()=>connection.end(direction))
    socket.on('error',close)
    socket.on('close',close)
  }
})

process.on('message',({id,op,profile})=>{
  if(op==='set'){
    pacer.set(profile)
    process.send({id})
  }else if(op==='counts') process.send({id,...pacer.counts(),open,peers:[...peers],targets:[...targets],listening:server.address()})
  else if(op==='close'){
    server.close()
    for(const socket of sockets) socket.destroy()
    process.send({id},()=>process.exit(0))
  }
})
process.on('disconnect',()=>process.exit(0))
server.listen(0,'127.0.0.1',()=>process.send({op:'ready',port:server.address().port}))
