import {createConnection} from 'node:net'
import {readFileSync} from 'node:fs'

export const beamOrigin='chrome-extension://coneoffoccdcfpolpkjnilmnafobmfbi/'
export const beamHost='com.kaikoh.luma_beam'
const maxPacket=64*1024

export function beamPackets(stream,receive,invalid){
  let pending=Buffer.alloc(0)
  stream.on('data',chunk=>{
    pending=Buffer.concat([pending,chunk])
    while(pending.length>=4){
      const size=pending.readUInt32LE()
      if(size<2 || size>maxPacket) return invalid()
      if(pending.length<size+4) return
      let message
      try{message=JSON.parse(pending.toString('utf8',4,size+4))}catch{return invalid()}
      pending=pending.subarray(size+4)
      receive(message)
    }
  })
}

export function sendBeam(stream,message){
  const data=Buffer.from(JSON.stringify(message))
  if(data.length>maxPacket || stream.destroyed) return false
  const header=Buffer.alloc(4)
  header.writeUInt32LE(data.length)
  stream.write(Buffer.concat([header,data]))
  return true
}

if(process.argv[2] && process.argv[3]){
  const caller=process.argv[3]
  if(caller!==beamOrigin && caller!==beamOrigin.slice(0,-1)) process.exit(1)
  // The launcher passes a route selected by the app, never an extension-supplied path.
  try{
    const route=readFileSync(process.argv[2],'utf8').trim()
    if(!/^\/[^\r\n]+\.sock$/.test(route)) process.exit(1)
    const link=createConnection(route)
    const close=()=>{link.destroy();process.stdin.destroy()}
    link.on('error',close)
    link.on('close',close)
    process.stdin.on('end',close)
    process.stdout.on('error',close)
    process.stdin.pipe(link,{end:false})
    link.pipe(process.stdout)
  }catch{process.exitCode=1}
}
