// Shared by the native iPhone and Android protocol checks. No HTTP requests.
import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {seal, unseal} from '../../hub/cloud.js'

const fixturePin = 'a'.repeat(64)
const code = 'c'.repeat(43)
const token = 't'.repeat(43)
const job = 'a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29'
const seen = new Set()
export function cloudFixture(packet) {
  const outer = JSON.parse(packet)
  assert.deepEqual(Object.keys(outer).sort(), ['box','op','pin'])
  assert.equal(outer.pin, fixturePin)
  const hash = value => createHash('sha256').update(value).digest('hex')
  let message, key
  for (const secret of [code, token]) {
    key = hash(secret)
    try { message = unseal(outer.box, key, fixturePin, 'request'); break } catch {}
  }
  assert.ok(message, 'Native task failed to open')
  const write = message.op === 'clipboard' && message.data.op === 'write'
  assert.equal(outer.op, write ? 'clipFile' : 'send')
  assert.match(message.request, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
  assert.ok(Number.isSafeInteger(message.at) && Math.abs(message.at - Date.now()) < 60000)
  assert.ok(!seen.has(message.request))
  seen.add(message.request)
  const data = {
    pair:{code,name:'Fixture',platform:'ios',capabilities:['note']},
    clipboard:write ? {op:'write',id:job,offset:0,bytes:'_wE'} : {text:'Note Café'},
    ask:{text:'Note Café'}, state:{}, resolve:{status:'running'},
    sessions:{op:'stop',chatId:'8f4e0d98-2b9e-4b83-9eb7-b9e1d9c33ab7',turnId:job}
  }
  if (message.op === 'state' && message.data.report) data.state = {report:{cores:4,autoRun:true}}
  const watch = message.op === 'sessions' && message.data.op === 'watch'
  if (message.op === 'sessions' && message.data.op === 'phoneFrame')
    data.sessions = {op:'phoneFrame', jobId:job, ...(message.data.stop === true ? {stop:true} : {image:'/9j/2Q=='})}
  if (message.op === 'sessions' && message.data.op === 'phoneScreen')
    data.sessions = {op:'phoneScreen', id:job, ...(message.data.action === 'stop'
      ? {action:'stop'} : {action:'frame', scope:message.data.scope==='app'?'app':'screen', image:'/9j/2Q=='})}
  if (watch) data.sessions = {...data.sessions,op:'watch',after:2}
  if (message.op === 'sessions' && message.data.op === 'pause') data.sessions.op = 'pause'
  if (message.op === 'ask' && message.data.resumeTurnId) data.ask = {
    text:'Edited follow-up', target:'mac', chatId:data.sessions.chatId, advise:true, background:true, agent:true,
    turnId:'7427317b-f365-4d8b-93ea-94b3c1fe77f0', resumeTurnId:job, agentRevision:'fixture'
  }
  if (message.op === 'pair' && message.data.platform === 'android') data.pair.platform = 'android'
  assert.ok(Object.hasOwn(data, message.op))
  assert.deepEqual(message.data, data[message.op])
  assert.equal(message.token, message.op === 'pair' ? undefined : token)
  assert.equal(message.id, message.op === 'resolve' ? job : undefined)
  assert.equal(key, hash(message.op === 'pair' ? code : token))
  const result = {request:message.request,status:message.op === 'ask' ? 409 : 200,data:{ok:true}}
  if (watch) result.data = {
    session:{chatId:data.sessions.chatId,turnId:job,detail:'Planning step 2',target:'mac',state:'running',
      updatedAt:new Date().toISOString(),agent:{live:true,serial:3,rounds:2}},
    events:[{seq:3,kind:'progress',state:'running',text:'Planning step 2'}],cursor:3,ended:false
  }
  const good = seal(result, key, fixturePin, 'response')
  const wrongID = seal({...result, request:randomUUID()}, key, fixturePin, 'response')
  const wrongDirection = seal(result, key, fixturePin, 'request')
  const broken = Buffer.from(good, 'base64url')
  broken[broken.length-1] ^= 1
  return [wrongID,wrongDirection,broken.toString('base64url'),good]
    .map(box => JSON.stringify({box}) + '\n').join('')
}
