import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {identity} from './lib/auth.js'

const origin='https://portal.test'
const options={
  origin,secret:randomBytes(32).toString('base64url'),sync:true,
  supabase:{url:'https://testproject.supabase.co',publishableKey:'sb_publishable_public_fixture',email:true}
}
const workspace={'x-luma-workspace':'1'}
const remember={...workspace,'x-luma-remember':'1'}
const id=randomUUID()
const bytes=()=>randomBytes(32).toString('base64url')

async function signed(subject=id,settings=options,extra={}){
  const project=new URL(settings.supabase.url).hostname.split('.')[0]
  const cookie=await new EncryptJWT({
    sub:'supabase:'+project+':'+subject,provider:'supabase',email:'same@example.test',
    binding:bytes(),name:'Morgan',...extra
  }).setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(settings.origin).setAudience('__Host-luma')
    .setIssuedAt().setExpirationTime('8h').encrypt(Buffer.from(settings.secret,'base64url'))
  return '__Host-luma='+cookie
}
async function get(cookie,headers=remember,settings=options){
  const handler=identity(settings)
  const out={}
  const res={setHeader(k,v){out[k]=v},end(v){this.json=JSON.parse(v)}}
  await handler({method:'GET',headers:{host:new URL(settings.origin).host,'sec-fetch-site':'same-origin',...headers,cookie}},res)
  assert.equal(out['Cache-Control'],'private, no-store')
  return res.json
}

test('a remembered workspace requires both headers, the same origin and a current Supabase session',async()=>{
  const cookie=await signed()
  const active=await get(cookie)
  assert.match(active.rememberKey,/^[a-zA-Z0-9_-]{43}$/)
  for(const headers of [{},workspace,{'x-luma-remember':'1'},{...remember,'x-luma-remember':'true'},
    {...remember,'sec-fetch-site':'cross-site'},{...remember,origin:'https://elsewhere.test'}]){
    assert.equal((await get(cookie,headers)).rememberKey,undefined)
  }
  assert.equal((await get('')).rememberKey,undefined)
  assert.equal((await get(await signed(id,options,{sub:'legacy',provider:'google'}))).rememberKey,undefined)
  assert.equal((await get(cookie,remember,{...options,sync:false})).rememberKey,undefined)
  assert.equal((await get(cookie,remember,{...options,secret:bytes()})).rememberKey,undefined)
  const renewed=await get(await signed())
  assert.notEqual(active.binding,renewed.binding)
  assert.notEqual(active.binding,active.rememberKey)
  assert.equal(active.rememberKey,renewed.rememberKey)
  assert.equal(active.rememberKey,(await get(await signed(id,options,{email:'changed@example.test'}))).rememberKey)
  assert.notEqual(active.rememberKey,(await get(await signed(randomUUID()))).rememberKey)
  for(const config of [{...options,origin:'https://other.test'},
    {...options,supabase:{...options.supabase,url:'https://other.supabase.co'}}]){
    assert.equal((await get(cookie,remember,config)).rememberKey,undefined)
    const other=await get(await signed(id,config),remember,config)
    assert.ok(other.rememberKey)
    assert.notEqual(active.rememberKey,other.rememberKey)
  }
})
