// Cross-language fixture for the Windows task envelope. All IDs and keys in this
// file are disposable test constants. Nothing opens a network connection.
import assert from 'node:assert/strict'
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto'

const pin='a'.repeat(64),code='C'.repeat(43),token='T'.repeat(43)
const ids=new Set(),ivs=new Set()
let paired=false,turn
const deviceId=randomUUID()
const attachment=randomUUID(),cursor=randomUUID(),media=Buffer.alloc(384*1024+5,0x38)
export function syntheticRelay({mode,body}){
  assert.deepEqual(Object.keys(body).sort(),['box','op','pin'])
  assert.ok(body.op==='send' && body.pin===pin && /^[A-Za-z0-9_-]+$/.test(body.box))
  const packet=Buffer.from(body.box,'base64url')
  const iv=packet.subarray(0,12)
  assert.ok(!ivs.has(iv.toString('hex')))
  ivs.add(iv.toString('hex'))
  const key=createHash('sha256').update(paired?token:code).digest()
  const cipher=createDecipheriv('aes-256-gcm',key,iv)
  cipher.setAuthTag(packet.subarray(-16))
  cipher.setAAD(Buffer.from('luma.task.v1:request:'+pin))
  const task=JSON.parse(Buffer.concat([cipher.update(packet.subarray(12,-16)),cipher.final()]).toString())
  const {request,op,at,data}=task
  assert.match(request,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
  assert.ok(!ids.has(request))
  ids.add(request)
  assert.ok(Number.isSafeInteger(at) && Math.abs(Date.now()-at)<90000)
  assert.deepEqual(Object.keys(task).sort(),['request','op','at','data',...(paired?['token']:[]),...(op==='resolve'?['id']:[])].sort())
  if(paired) assert.ok(task.token===token)
  let result={ok:true}
  switch(op){
    case 'pair':
      assert.ok(!paired && data.code===code && data.platform==='windows' && data.name==='Synthetic PC')
      assert.equal(data.clipSync,true)
      paired=true
      result={token,deviceId,clipSync:true,account:{id:'owner',role:'owner',name:'Fixture'}}
      break
    case 'state':
      assert.deepEqual(data,mode==='missing'?{}:{report:{cores:6,cpuPercent:22,...(mode==='report-on'?{autoRun:true}:{})}})
      result={self:deviceId,account:{id:'owner',role:'owner',name:'Fixture'},
        devices:[{id:deviceId,platform:'windows',accountId:'owner',capabilities:['note','timer']},
          {id:'mac',name:'Fixture Mac',online:true,accountId:'owner',platform:'macos',capabilities:['note']}],
        jobs:[],clipSync:true,clips:[{id:'discarded'}],clipRetentionDays:30,clipCursor:'discarded'}
      if(mode==='resume'){
        result.agent={enabled:true,name:'Fixture',external:true,runRevision:'fixture-revision'}
        result.chatSessions=[turn]
      }
      if(mode==='clips') Object.assign(result,{clipSyncV1:true,clipRevision:42})
      break
    case 'clips':
      if(data.op==='list'){
        if(data.before){
          assert.deepEqual(data,{op:'list',before:cursor})
          result={clips:[]}
        }else{
          assert.deepEqual(data,{op:'list'})
          result={enabled:true,clipCursor:cursor,clips:[{id:attachment,from:'mac',kind:'file',name:'Fixture.bin',
            mime:'application/octet-stream',createdAt:new Date().toISOString(),size:media.length,
            fingerprint:createHash('sha256').update(media).digest('hex')}]}
        }
      }else if(data.op==='read'){
        assert.ok([0,384*1024].includes(data.offset))
        assert.deepEqual(data,{op:'read',offset:data.offset,id:attachment})
        const part=media.subarray(data.offset,data.offset+384*1024)
        result={id:mode==='wrong-clip'?cursor:attachment,offset:mode==='wrong-offset'?1:data.offset,
          bytes:(mode==='short-clip'?part.subarray(1):part).toString('base64url')}
      }else if(data.op==='set'){
        assert.deepEqual(data,'enabled' in data?{op:'set',enabled:true}:{op:'set',retentionDays:90})
      }else if(data.op==='share') assert.deepEqual(data,{op:'share',text:'Private clipboard'})
      else assert.deepEqual(data,{op:'delete',id:attachment})
      break
    case 'ask':
      assert.equal(data.modelFirst,true)
      if(mode==='resume'){
        assert.notEqual(data.turnId,turn.turnId)
        assert.deepEqual(data,{text:'New direction only',chatId:turn.chatId,turnId:data.turnId,
          resumeTurnId:turn.turnId,agent:true,background:true,modelFirst:true,target:'mac',agentRevision:'fixture-revision'})
        turn={...turn,turnId:data.turnId,state:'running',detail:'Busy',agent:{provider:'Fixture'}}
        result={background:true,session:turn}
        break
      }
      if(mode==='turn'){
        assert.ok(data.advise && data.background && data.target==='mac')
        assert.equal(data.agent,true)
        assert.equal(data.text,turn?'Revise a fixture':'Write a fixture')
        assert.match(data.chatId,/^[a-f0-9-]{36}$/)
        assert.match(data.turnId,/^[a-f0-9-]{36}$/)
        if(turn){
          assert.ok(data.steer && data.previousTurnId===turn.turnId && data.chatId===turn.chatId)
          assert.notEqual(data.turnId,turn.turnId)
        }else assert.ok(!data.steer && !data.previousTurnId)
        turn={chatId:data.chatId,turnId:data.turnId,state:'running',detail:'Busy',target:data.target,
          updatedAt:new Date().toISOString(),agent:{provider:'Fixture',canPause:true}}
        result={background:true,session:turn}
        break
      }
      assert.ok(!data.background && !data.turnId && !Object.hasOwn(data,'agent'))
      assert.ok(data.advise && data.target==='mac' && data.text==='Note crème brûlée')
      result={reply:'Fixture response',job:null}
      break
    case 'sessions':
      if(data.op==='watch'){
        assert.deepEqual(data,{op:'watch',chatId:turn.chatId,turnId:turn.turnId,after:3})
        result={session:{...turn,agent:{live:true,serial:4,steps:[],startedAt:turn.updatedAt}},
          events:[{seq:4,kind:'progress',text:'Checking the result',state:'running'}],cursor:4,ended:false}
        break
      }
      assert.deepEqual(data,{op:data.op,chatId:turn.chatId,turnId:turn.turnId})
      if(mode==='resume'){
        assert.ok(['pause','status'].includes(data.op))
        if(data.op==='pause') turn={...turn,state:'stopped',detail:'Paused',agent:{provider:'Fixture',paused:true,resume:true}}
        result={session:data.op==='pause'?turn:{...turn,agent:{...turn.agent,goal:'Private fixture goal'}}}
        break
      }
      assert.ok(data.op==='stop' || data.op==='status')
      if(data.op==='stop') turn={...turn,state:'stopped',detail:'Stopped'}
      result={session:mode==='mismatched'?{...turn,turnId:randomUUID()}:turn}
      break
    case 'resolve':
      assert.ok(task.id==='6bcefe95-a1dc-4177-a7e8-89144f698314' && data.status==='declined')
      result={job:{id:task.id,status:data.status}}
      break
    case 'resources':
      assert.equal(data.cores,6)
      break
    case 'shares': case 'unpair': case 'schedules': case 'placement': case 'goals': case 'destinations':
      break
    default: throw new Error('Unsupported task operation')
  }
  const reply={request:mode==='wrong-id'?randomUUID():request,status:mode==='revoked'?401:mode==='conflict'?409:200,data:result}
  const nonce=randomBytes(12)
  const seal=createCipheriv('aes-256-gcm',key,nonce)
  seal.setAAD(Buffer.from('luma.task.v1:'+(mode==='reflected'?'request':'response')+':'+pin))
  const encrypted=Buffer.concat([nonce,seal.update(JSON.stringify(reply)),seal.final(),seal.getAuthTag()])
  if(mode==='tampered') encrypted[15]^=1
  return {box:encrypted.toString('base64url')+(mode==='malformed'?'=':'')}
}
