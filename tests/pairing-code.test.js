import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import https from 'node:https'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import test from 'node:test'
import {site,cloudExchange} from '../hub/cloud.js'
import {MacLink} from '../hub/mac-link.js'
import {appInvitation,pairingSecrets} from '../hub/pairing-code.js'
import {start} from '../hub/server.js'
import {fixture} from './cloud-fixture.js'

const sample='0123-4567-89AB-CDEF-GHJK-MNPQ'
const spellings=[sample,sample.toLowerCase().replaceAll('-',' '),sample.replaceAll('-',''),
  ' 01234567\t89aB-cdef\nGHJKmnpq ']
const malformed=[sample+'Q',sample.slice(1),sample.replaceAll('-','/'),sample.replace('K','K'),
  ...[...'OILU'].map(letter=>sample.replace('0',letter))]

test('short codes match the Windows vector across separators and reject ambiguous or non-ASCII symbols',()=>{
  for(const text of spellings) assert.deepEqual(pairingSecrets(text),{
    pin:'ecc7a802bfce224fa25653b29106da41e4c4664c0d9c68a33da105f4e87719e1',
    code:'KB7x-aEw-PsxXsRXeOcX_ODsBS_uMfR66OT6OF1JeRI'
  })
  for(const text of [null,{},1,...malformed]) assert.equal(pairingSecrets(text),null)
  const a=appInvitation(),b=appInvitation()
  assert.ok(a.pin!==b.pin && a.code!==b.code && a.shortCode!==b.shortCode)
})

test('local cloud invitations work once via either desktop format and stay private on the wire and disk',async t=>{
  const {hub,send,wire,origin,token,dir,close}=await fixture()
  t.after(close)
  const desktopDir=join(dir,'desktop')
  const desktop=await start({dir:desktopDir,port:0,hostPlatform:'macos',hosts:()=>[],think:null,execute:null})
  t.after(()=>desktop.close())
  const local=fetch
  const post=async(base,auth,path,data,status=200)=>{
    const res=await local(base+'/v1/'+path,{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify(data)})
    assert.equal(res.status,status)
    return res.json()
  }
  const invite=browser=>post(origin,token,'invite',{cloud:true,browser})
  const pair=(link,status)=>post('http://127.0.0.1:'+desktop.port,desktop.token,'linked/pair',{link,name:'Fixture'},status)
  const endpoint=t.mock.method(https,'request',(url,options,resolve)=>{
    assert.equal(url,site+'/api/tasks')
    const req=new EventEmitter()
    req.end=body=>send(JSON.parse(body)).then(data=>{
      resolve(Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{statusCode:200}))
    }).catch(error=>req.emit('error',error))
    return req
  })
  for(const link of malformed) await pair(link,400)
  assert.equal(endpoint.mock.callCount(),0)
  const browser=await invite(true)
  assert.ok(!Object.hasOwn(browser,'shortCode') && hub.invite.browser)
  const before=Date.now()
  const {link,shortCode,expires,qr}=await invite(false)
  assert.ok(typeof shortCode==='string' && /^(?:[0-9A-HJKMNP-TV-Z]{4}-){5}[0-9A-HJKMNP-TV-Z]{4}$/.test(shortCode))
  assert.ok(expires>=before+300000 && expires<=Date.now()+300000)
  assert.ok(qr.startsWith('data:image/png;base64,') && !link.includes(shortCode))
  const params=new URL(link).searchParams,{pin,code}=pairingSecrets(shortCode)
  assert.ok(params.get('pin')===pin && params.get('code')===code && !hub.invite.browser)
  assert.ok(!JSON.stringify(hub.invite).includes(shortCode))
  await assert.rejects(cloudExchange({pin},'pair',Buffer.from(JSON.stringify({
    platform:'web',name:'Browser',capabilities:[],code})),send),{status:403})
  const info=await pair(shortCode.toLowerCase().replaceAll('-',' '))
  assert.equal(info.host,site)
  assert.equal(hub.clipOwner(info.id).accountId,'owner')
  assert.equal(hub.invite,null)
  const persisted=readFileSync(join(desktopDir,'mac-link.json'),'utf8')
  for(const value of [JSON.stringify(wire),JSON.stringify(hub.data),JSON.stringify(info),persisted])
    assert.ok(!value.includes(shortCode) && !value.includes(code))
  const second=new MacLink(join(dir,'second'))
  const retry=link=>second.pair(link,'Fixture 2',{},['note'])
  await assert.rejects(retry(link),{status:503})
  const expired=await invite()
  hub.invite.expires=Date.now()-1
  await assert.rejects(retry(expired.shortCode),{status:503})
  const cancelled=await invite()
  await post(origin,token,'invite/cancel',{})
  await assert.rejects(retry(cancelled.shortCode),{status:503})
  assert.equal(hub.data.devices.length,1)
  const fresh=await invite()
  assert.equal((await retry(fresh.link)).host,site)
  assert.equal(hub.data.devices.length,2)
})

test('coordinator and linked clipboard history exclude private app codes',async t=>{
  const {hub,dir,close}=await fixture()
  t.after(close)
  const desktop=new MacLink(join(dir,'desktop'))
  hub.clipboard('mac',{enabled:true})
  for(const text of [...spellings,'Invite abcd efgh jkmn pqrs tvwx yzab','luma://pair?code=sample']){
    assert.throws(()=>hub.clipboard('mac',{text}),{status:400})
    await assert.rejects(desktop.clipboard({text}),{status:400})
  }
  assert.equal(hub.data.clips.length,0)
  hub.clipboard('mac',{text:'Pick up the train at 3'})
  assert.equal(hub.data.clips.length,1)
})
