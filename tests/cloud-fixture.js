import {createHash,randomUUID,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {start} from '../hub/server.js'
import {cloudExchange,site} from '../hub/cloud.js'
import assert from 'node:assert/strict'
export const sha=s=>createHash('sha256').update(s).digest('hex')
export const reading={cpuPercent:94,cores:10,memoryTotalBytes:16*2**30,memoryAvailableBytes:6*2**30,diskTotalBytes:512*2**30,diskAvailableBytes:350*2**30}
export async function fixture({hostPlatform='linux',execute=null,instance,permissionsProof}={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-mail-'))
  const deliveries=new Map(),pins=new Set()
  const key=randomBytes(32).toString('base64url')
  const wire=[]
  let server
  const send=async r=>{
    if(r.op==='register') return {key,expires:Date.now()+86400000}
    if(r.op==='send' || r.op==='screen' || r.op==='noteFile' || r.op==='clipFile' || r.op==='chatMessage'){
      assert.ok(pins.has(r.pin))
      assert.deepEqual(Object.keys(r).sort(),['box','op','pin'])
      wire.push(r)
      const id=randomUUID()
      await server.cloud.process({id,pinHash:sha(r.pin),box:r.box,...(r.op==='chatMessage'?{chatMessage:true}:{})},key)
      if(!deliveries.has(id)) throw new Error('Undelivered')
      return deliveries.get(id)
    }
    assert.equal(r.key,key)
    if(r.op==='create') pins.add(r.pin)
    if(r.op==='remove') pins.delete(r.pin)
    if(r.op==='result') deliveries.set(r.id,{box:r.box})
    if(r.op==='receive') return {tasks:[]}
    return {ok:true}
  }
  server=await start({dir,port:0,hostPlatform,hosts:()=>[],execute,instance,permissionsProof,think:null,cloudSend:send,sample:()=>reading})
  const {hub,cloud,port,token}=server
  hub.data.profile.name='Alex'
  hub.manage({op:'rename',accountId:'owner',name:'Alex'})
  await cloud.setup({ticket:randomBytes(32).toString('base64url')})
  const pair=async(account='owner',platform='windows',name='Desk PC',profile={})=>{
    const {link}=await cloud.invite(account,platform==='web')
    const params=new URL(link).searchParams
    assert.equal(params.get('url'),site)
    const peer={pin:params.get('pin')}
    const call=(path,data)=>cloudExchange(peer,path,data?Buffer.from(JSON.stringify(data)):undefined,send)
    const r=await call('pair',{code:params.get('code'),name,platform,capabilities:['note','timer'],...profile})
    peer.token=r.token
    return {call,id:r.deviceId,peer}
  }
  return {dir,hub,server,cloud,pair,send,wire,origin:'http://127.0.0.1:'+port,token,
    close(){server.close();rmSync(dir,{force:true,recursive:true})}}
}
