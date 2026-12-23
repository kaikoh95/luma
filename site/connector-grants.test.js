// The grant challenge (Contract 5.5). One list of cases runs against the Node portal here and against the
// shipped Worker in connector-worker.test.js. Every account, key, token and grant in it is synthetic.
import assert from 'node:assert/strict'
import {createHash, createHmac, randomBytes, randomUUID} from 'node:crypto'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {EncryptJWT, SignJWT, decodeJwt, jwtDecrypt} from 'jose'
import {identity} from './lib/auth.js'
import {tasks} from './lib/tasks.js'

const session='__Host-luma', acl='__Host-luma-acl', renewal='__Host-luma-renewal'
export const secret=randomBytes(32).toString('base64url')
export const project={url:'https://fixture.supabase.co',publishableKey:'sb_publishable_fixture_only',
  acl:true,email:true,passportClientId:randomUUID()}
const signingKey=randomBytes(32)
const token43=()=>randomBytes(32).toString('base64url')
const sha=value=>createHash('sha256').update(value).digest('hex')
const proof=(name,value)=>createHmac('sha256',Buffer.from(secret,'base64url')).update('tasks:v1:'+name+':'+value).digest('hex')
const until=Date.UTC(9999,11,31)

// The owner has two computers, so that a refusal for the other one rests on the key alone.
export function world(){
  const owner={id:randomUUID(),email:'mira@example.test',name:'Mira'}
  const other={id:randomUUID(),email:'noor@example.test',name:'Noor'}
  const account=user=>proof('account','supabase:fixture:'+user.id)
  const keys={first:token43(),second:token43(),unowned:token43(),others:token43()}
  const row=key=>proof('key',key)
  const seed={version:3,keys:Object.values(keys).map(key=>[row(key),until]),pins:[],
    machines:[[row(keys.first),account(owner),'macos'],[row(keys.second),account(owner),'linux'],
      [row(keys.others),account(other),'windows']]}
  return {owner,other,keys,seed,users:new Map([owner,other].map(user=>[user.id,user])),life:3600}
}

function sign(state,now,user,{iat=Math.floor(now/1000),life=state.life,sid=randomUUID()}={}){
  return new SignJWT({iss:project.url+'/auth/v1',aud:'authenticated',role:'authenticated',sub:user.id,
    session_id:sid,client_id:project.passportClientId,is_anonymous:false,email:user.email,iat,exp:iat+life,jti:randomUUID()})
    .setProtectedHeader({alg:'HS256'}).sign(signingKey)
}

export function accountServer(state,now){
  return async request=>{
    const {pathname}=new URL(request.url)
    if(pathname==='/auth/v1/user'){
      const user=state.users.get(decodeJwt(request.headers.get('authorization').slice(7)).sub)
      return Response.json({id:user.id,aud:'authenticated',role:'authenticated',is_anonymous:false,email:user.email,
        email_confirmed_at:'2020-01-01T00:00:00Z',user_metadata:{full_name:user.name}})
    }
    if(pathname==='/auth/v1/oauth/token'){
      const [id,sid]=new URLSearchParams(await request.text()).get('refresh_token').split('~')
      return Response.json({access_token:await sign(state,now(),state.users.get(id),{sid}),refresh_token:id+'~'+sid})
    }
    if(pathname==='/rest/v1/pool_access') return Response.json([])
    if(pathname==='/rest/v1/rpc/session_active') return Response.json(true)
    return new Response(null,{status:404})
  }
}

// What a case does to a portal. portal.send() is the only part that differs between Node and the Worker.
function driver(portal){
  const {state,origin}=portal
  const post=async(body,headers={},status=200)=>{
    const got=await portal.send('/api/tasks','POST',{'content-type':'application/json',...headers},body)
    assert.equal(got.status,status,body.op+' answered '+got.status)
    if(status!==200) assert.equal(got.text,'{"error":"Task unavailable."}')
    return JSON.parse(got.text)
  }
  function browser(){
    const jar=new Map()
    let binding
    const headers=()=>({origin,'sec-fetch-site':'same-origin',
      cookie:[...jar].map(pair=>pair.join('=')).join('; '),...(binding?{'x-luma-binding':binding}:{})})
    const request=async(method,body,extra={})=>{
      const got=await portal.send('/api/session',method,{...headers(),'content-type':'application/json',...extra},body)
      for(const item of got.cookies){
        const [pair]=item.split('; '), [name,value]=pair.split('=')
        if(value) jar.set(name,value); else jar.delete(name)
      }
      return {status:got.status,json:JSON.parse(got.text)}
    }
    const signIn=async accessToken=>{
      const {json:{nonce}}=await request('GET')
      const claims=decodeJwt(accessToken)
      const signed=await request('POST',{nonce,accessToken,passportRefresh:claims.sub+'~'+claims.session_id})
      assert.equal(signed.status,200)
      binding=(await request('GET',undefined,{'x-luma-workspace':'1'})).json.binding
      assert.match(binding,/^[\w-]{43}$/)
    }
    const renew=async()=>assert.deepEqual((await request('POST',{renew:true})).json,{ok:true})
    const opened=async(name)=>(await jwtDecrypt(jar.get(name),Buffer.from(secret,'base64url'),
      {issuer:origin,audience:name,currentDate:new Date(portal.now())})).payload
    return {jar,headers,signIn,renew,opened}
  }
  const signedIn=async(user=state.owner,issued={})=>{
    const client=browser()
    await client.signIn(await sign(state,portal.now(),user,issued))
    return client
  }
  // A session made before signedInAt existed, both of its cookies sealed as the portal sealed them.
  const before=async()=>{
    const sub='supabase:fixture:'+state.owner.id, binding=token43(), now=Math.floor(portal.now()/1000)
    const seal=(name,value)=>new EncryptJWT({sub,binding,...value}).setProtectedHeader({alg:'dir',enc:'A256GCM'})
      .setIssuer(origin).setAudience(name).setIssuedAt(now).setExpirationTime(now+3600).encrypt(Buffer.from(secret,'base64url'))
    const cookie=[session+'='+await seal(session,{provider:'supabase',parts:1}),
      acl+'='+await seal(acl,{jwt:'synthetic.fixture.test'})].join('; ')
    return {headers:()=>({origin,'sec-fetch-site':'same-origin','x-luma-binding':binding,cookie})}
  }
  async function start(changes={},status=200){
    const verifier=token43()
    const grant={kind:'grant',grant:sha(randomBytes(16)),connection:'connection_01',revision:7}
    const body={op:'startGrant',key:state.keys.first,challenge:sha(verifier),shown:sha(randomBytes(16)),...grant,...changes}
    const answer=await post(body,{},status)
    const values={kind:body.kind,grant:body.grant,connection:body.connection,revision:body.revision}
    return {verifier,challenge:body.challenge,values,shown:body.shown,answer}
  }
  const read=(client,entry,status)=>post({op:'readGrant',challenge:entry.challenge},client.headers(),status)
  const claim=(client,entry,status,changes={})=>
    post({op:'claimGrant',challenge:entry.challenge,...entry.values,...changes},client.headers(),status)
  const finish=(entry,status,key=state.keys.first)=>post({op:'finishGrant',key,verifier:entry.verifier},{},status)
  const pending=async entry=>assert.deepEqual(await finish(entry),{pending:true})
  // The one way in which a token of a session leaves the portal.
  async function handedOutBy(client){
    const pair=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,
      publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['wrapKey','unwrapKey'])
    const publicKey=Buffer.from(await crypto.subtle.exportKey('spki',pair.publicKey)).toString('base64url')
    const challenge=sha(randomBytes(16))
    await post({op:'provisionUniverse',key:state.keys.first,challenge,publicKey})
    const sealed=await post({op:'authorizeUniverse',challenge},client.headers())
    const key=await crypto.subtle.unwrapKey('raw',Buffer.from(sealed.key,'base64url'),pair.privateKey,
      {name:'RSA-OAEP'},'AES-GCM',false,['decrypt'])
    const bytes=Buffer.from(sealed.box,'base64url')
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),
      additionalData:Buffer.from('luma.universe.enroll.v1:'+challenge)},key,bytes.subarray(12))
    return JSON.parse(Buffer.from(plain).toString()).jwt
  }
  return {post,browser,signedIn,before,start,read,claim,finish,pending,handedOutBy}
}

export const cases=[
  ['approval-kinds-separate: finishDevice after claimDevice, a pairing, an authorizeUniverse and a session with no signedInAt each leave finishGrant at pending, and a grant challenge is unknown to claimDevice and finishDevice',
  async portal=>{
    const {state}=portal, d=driver(portal)
    const owner=await d.signedIn(), entry=await d.start()
    await d.post({op:'claimDevice',challenge:entry.challenge},owner.headers(),409)
    await d.post({op:'finishDevice',verifier:entry.verifier},{},403)

    const verifier=token43()
    await d.post({op:'startDevice',challenge:sha(verifier),label:'macos'})
    await d.post({op:'claimDevice',challenge:sha(verifier)},owner.headers())
    assert.ok((await d.post({op:'finishDevice',verifier})).id)
    await d.pending(entry)

    const pin=sha(randomBytes(16))
    await d.post({op:'create',key:state.keys.first,pin})
    await d.post({op:'activate',key:state.keys.first,pin})
    await d.pending(entry)

    await d.handedOutBy(owner)
    await d.pending(entry)

    const old=await d.before()
    assert.equal((await d.read(old,entry)).fresh,false)
    await d.claim(old,entry,401)
    await d.pending(entry)
    // The same entry is claimed by a fresh session, so none of the above left it pending by breaking it.
    await d.claim(await d.signedIn(),entry)
    assert.equal((await d.finish(entry)).ok,true)
  }],

  ['the challenge half of connect-needs-fresh-proof: each of kind, grant, connection and revision changed by one character is refused, a second claim is 409, a second finish and a finish with another computer\'s key are 403, and at 5 minutes and 1 ms the entry is gone',
  async portal=>{
    const {state}=portal, d=driver(portal)
    const owner=await d.signedIn(), began=portal.now(), entry=await d.start()
    assert.deepEqual(entry.answer,{ok:true,expires:began+300000})
    assert.deepEqual(await d.read(owner,entry),
      {...entry.values,shown:entry.shown,expires:began+300000,fresh:true,claimed:false})
    const flip=value=>value.slice(0,-1)+(value.endsWith('0')?'1':'0')
    await d.claim(owner,entry,400,{kind:'grans'})
    await d.claim(owner,entry,409,{kind:'change'})
    await d.claim(owner,entry,409,{grant:flip(entry.values.grant)})
    await d.claim(owner,entry,409,{connection:flip(entry.values.connection)})
    await d.claim(owner,entry,409,{revision:8})
    await d.pending(entry)
    portal.tick(1000)
    assert.deepEqual(await d.claim(owner,entry),{ok:true})
    assert.equal((await d.read(owner,entry)).claimed,true)
    await d.claim(owner,entry,409)
    await d.finish(entry,403,state.keys.second)
    await d.finish(entry,403,state.keys.others)
    portal.tick(1000)
    assert.deepEqual(await d.finish(entry),
      {ok:true,...entry.values,shown:entry.shown,signedInAt:began,approvedAt:began+1000})
    await d.finish(entry,403)

    const late=await d.start()
    portal.tick(300001)
    const again=await d.signedIn()
    await d.read(again,late,404)
    await d.claim(again,late,404)
    await d.finish(late,403)
  }],

  ['signedInAt of a session that was renewed three times is that of complete(). At 300,000 ms it counts and at 300,001 ms it does not. A renewed session with a new iat and an old signedInAt is 401 at the claim',
  async portal=>{
    const {state}=portal, d=driver(portal)
    // Short tokens make the session due for renewal at once, so that three renewals fit into the five minutes.
    state.life=30
    const signedInAt=portal.now(), owner=await d.signedIn()
    const iats=[(await owner.opened(session)).iat]
    for(let n=0;n<3;n++){
      portal.tick(40000)
      if(n===2) state.life=3600
      await owner.renew()
      const opened=await owner.opened(session)
      iats.push(opened.iat)
      assert.equal(opened.signedInAt,signedInAt)
      assert.equal((await owner.opened(renewal)).signedInAt,signedInAt)
    }
    assert.equal(new Set(iats).size,4)
    const entry=await d.start(), next=await d.start()
    portal.tick(signedInAt+300000-portal.now())
    assert.equal((await d.read(owner,entry)).fresh,true)
    await d.claim(owner,entry)
    portal.tick(1)
    assert.equal((await d.read(owner,next)).fresh,false)
    await d.claim(owner,next,401)

    state.life=30
    const stale=await d.signedIn(), at=portal.now()
    portal.tick(300001)
    state.life=3600
    await stale.renew()
    const renewed=await stale.opened(session)
    assert.equal(renewed.iat,Math.floor(portal.now()/1000))
    assert.equal(renewed.signedInAt,at)
    await d.claim(stale,await d.start(),401)
  }],

  ['a token issued 6 minutes ago, the token out of the package of authorizeUniverse, and that of a session that was renewed and then handed out each make a session as today, and its claimGrant is 401. A token issued now makes one that counts',
  async portal=>{
    const {state}=portal, d=driver(portal)
    const entry=await d.start()
    const seconds=()=>Math.floor(portal.now()/1000)
    const refused=async client=>{
      assert.equal((await client.opened(session)).signedInAt,undefined)
      await d.claim(client,entry,401)
    }
    await refused(await d.signedIn(state.owner,{iat:seconds()-360}))
    await refused(await d.signedIn(state.owner,{iat:seconds()-301}))

    const owner=await d.signedIn(), taken=await d.handedOutBy(owner)
    const replayed=d.browser()
    await replayed.signIn(taken)
    await refused(replayed)

    state.life=30
    const short=await d.signedIn()
    state.life=3600
    await short.renew()
    const second=await d.handedOutBy(short)
    const replayedAgain=d.browser()
    await replayedAgain.signIn(second)
    await refused(replayedAgain)

    await d.pending(entry)
    await d.claim(await d.signedIn(state.owner,{iat:seconds()}),entry)
  }],

  ['another account, an unknown, an ended and a finished challenge get the same 404 from readGrant and from claimGrant, byte for byte, and finishGrant answers 403 for the last three',
  async portal=>{
    const {state}=portal, d=driver(portal)
    const ended=await d.start()
    portal.tick(300001)
    const owner=await d.signedIn(), stranger=await d.signedIn(state.other)
    const open=await d.start(), finished=await d.start()
    await d.claim(owner,finished)
    await d.finish(finished)
    const unknown={...open,verifier:token43(),challenge:sha(token43())}
    const answers=[]
    for(const [client,entry] of [[stranger,open],[owner,unknown],[owner,ended],[owner,finished]]){
      for(const body of [{op:'readGrant',challenge:entry.challenge},{op:'claimGrant',challenge:entry.challenge,...entry.values}]){
        const got=await portal.send('/api/tasks','POST',{'content-type':'application/json',...client.headers()},body)
        assert.equal(got.status,404)
        answers.push(got.text)
      }
    }
    assert.deepEqual([...new Set(answers)],['{"error":"Task unavailable."}'])
    for(const entry of [unknown,ended,finished]) await d.finish(entry,403)
    await d.pending(open)
  }],

  ['a grant challenge is registered by an owned computer only, within its limits, and claimed apart from computer sign-in',
  async portal=>{
    const {state}=portal, d=driver(portal)
    const owner=await d.signedIn()
    await d.start({key:state.keys.unowned},403)
    await d.start({key:token43()},403)
    const body={op:'startGrant',key:state.keys.first,challenge:sha('x'),kind:'press',grant:sha('g'),
      connection:'handoff_0001',revision:1,shown:sha('s')}
    await d.post(body,owner.headers(),403)
    for(const bad of [{kind:'pair'},{connection:'short'},{connection:'x'.repeat(65)},{revision:0},{revision:'1'},
      {grant:'G'.repeat(64)},{shown:'a'},{extra:'x'},{op:['startGrant']}]) await d.post({...body,...bad},{},400)
    await d.post(body)
    await d.post(body,{},409)
    for(let n=0;n<3;n++) await d.start()
    await d.start({},429)
    await d.start({key:state.keys.second})
    // Twelve starts a minute count the refused ones too, on a counter of the computer's own.
    for(let n=0;n<6;n++) await d.start({},429)
    portal.tick(300001)
    for(let n=0;n<4;n++) await d.start()

    // Twelve claims a minute for an account, and claimDevice keeps its own twelve.
    const fresh=await d.signedIn(), unknown={challenge:sha(token43()),values:{kind:'grant',grant:sha('g'),connection:'connection_01',revision:1}}
    for(let n=0;n<12;n++) await d.claim(fresh,unknown,404)
    await d.claim(fresh,unknown,429)
    await d.post({op:'claimDevice',challenge:unknown.challenge},fresh.headers(),409)
  }],

  ['a claimed entry lives at most 60 s more',
  async portal=>{
    const d=driver(portal)
    const owner=await d.signedIn(), entry=await d.start()
    await d.claim(owner,entry)
    portal.tick(60000)
    await d.finish(entry,403)
    await d.read(owner,entry,404)
  }],

  ['a handed-out token whose signature is written another way makes no fresh session',
  async portal=>{
    const d=driver(portal)
    const owner=await d.signedIn(), taken=await d.handedOutBy(owner), entry=await d.start()
    // The last character of an HS256 signature has two bits that no decoder reads.
    const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const rewritten=taken.slice(0,-1)+alphabet[alphabet.indexOf(taken.at(-1))^1]
    assert.notEqual(rewritten,taken)
    const replayed=d.browser()
    await replayed.signIn(rewritten)
    await d.claim(replayed,entry,401)
  }],
]

export function nodePortal(t){
  const state=world(), origin='https://example.invalid'
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,2,1)})
  const server=accountServer(state,()=>Date.now())
  t.mock.method(globalThis,'fetch',(url,init)=>server(new Request(url,init)))
  let handlers
  async function open(){
    const dir=await mkdtemp(join(tmpdir(),'luma-grants-'))
    t.after(()=>rm(dir,{recursive:true,force:true}))
    await writeFile(join(dir,'tasks.json'),JSON.stringify(state.seed),{mode:0o600})
    const settings={origin,secret,supabase:project,sync:true,dir}
    return {'/api/session':identity(settings),'/api/tasks':tasks(settings)}
  }
  async function send(path,method,headers,body){
    handlers??=open()
    const output={}
    const res={setHeader(name,value){output[name]=value},end(data){this.data=data},once(){},off(){}}
    await (await handlers)[path]({method,body,headers:{host:'example.invalid',...headers}},res)
    return {status:res.statusCode,text:res.data,cookies:[output['Set-Cookie']||[]].flat()}
  }
  return {state,origin,send,now:()=>Date.now(),tick:ms=>t.mock.timers.tick(ms)}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  for(const [name,run] of cases) test(name,t=>run(nodePortal(t)))

  // The renewal cookie has a size limit, and the new field goes into it and into the session.
  test('the longest synthetic profile still signs in and renews with signedInAt in its cookies',async t=>{
    const portal=nodePortal(t), {state}=portal
    Object.assign(state.owner,{email:'a'.repeat(299)+'@'+'b'.repeat(15)+'.test',name:'é'.repeat(100)})
    state.life=30
    const d=driver(portal), at=portal.now()
    const client=d.browser()
    const [id,sid]=[state.owner.id,randomUUID()]
    await client.signIn(await sign(state,at,state.owner,{sid}))
    portal.tick(1000)
    await client.renew()
    assert.equal((await client.opened(session)).signedInAt,at)
    for(const name of [session,renewal]) assert.ok(client.jar.get(name).length<=3800,name)
    assert.ok([...client.jar.values()].join('').length<=13000)
  })
}
