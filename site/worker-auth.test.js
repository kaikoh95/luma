import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {build} from 'esbuild'
import {SignJWT} from 'jose'
import {Miniflare, Response} from 'miniflare'

const origin='https://portal.example.test'
const project={url:'https://fixture.supabase.co',publishableKey:'sb_publishable_fixture_only',
  google:false,email:true,passkeys:true}

// Bundle the production modules directly. In particular, workerd rejects
// redirect:'error' under some compatibility dates unless explicitly enabled.
async function runtime(t,outbound){
  const config=JSON.parse(await readFile(new URL('./wrangler.json',import.meta.url),'utf8'))
  const options={origin,sync:true,secret:randomBytes(32).toString('base64url'),
    supabase:{...project,acl:true,signup:true}}
  const result=await build({bundle:true,write:false,platform:'neutral',format:'esm',external:['node:*'],
    stdin:{resolveDir:import.meta.dirname,contents:`
      import {identity,workspaceSession} from './lib/auth.js'
      import {supabaseAcl} from './lib/acl.js'
      const options=${JSON.stringify(options)}
      const session=identity(options), acl=supabaseAcl(options.supabase)
      export default {async fetch(request){
        const url=new URL(request.url), headers=new Headers()
        const req={method:request.method,headers:{...Object.fromEntries(request.headers),host:url.host}}
        if(url.pathname==='/grants'){
          const active=await workspaceSession(req,options)
          if(!active) return new Response(null,{status:401})
          return Response.json([...await acl.list(active.jwt)])
        }
        if(req.method==='POST') req.body=await request.json()
        const res={setHeader(name,values){for(const v of [values].flat()) headers.append(name,v)},
          end(data){this.data=data}}
        await session(req,res)
        return new Response(res.data,{headers,status:res.statusCode})
      }}
    `}})
  const worker=new Miniflare({cf:false,telemetry:{enabled:false},workers:[{
    config:{name:'auth-test',compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
      manifest:{mainModule:'test.mjs',modules:{'test.mjs':{type:'esm',contents:result.outputFiles[0].text}}}},
    dev:{outboundService:{type:'fetcher',handler:outbound}}
  }]})
  t.after(()=>worker.dispose())
  return (path,cookie='',body)=>worker.dispatchFetch(origin+path,{
    headers:{origin,cookie,'sec-fetch-site':'same-origin','content-type':'application/json',
      'x-luma-workspace':'1','x-luma-pools':'1'},
    method:body?'POST':'GET',body:body&&JSON.stringify(body)
  })
}

test('workerd isolates confirmed accounts and preserves pool access between password and OAuth sign-ins',async t=>{
  const accounts=new Map()
  const call=await runtime(t,request=>{
    const url=new URL(request.url)
    assert.equal(url.origin,project.url)
    assert.equal(request.headers.get('apikey'),project.publishableKey)
    const account=accounts.get(request.headers.get('authorization'))
    assert.ok(account)
    if(url.pathname==='/auth/v1/user') return Response.json(account.user)
    assert.equal(url.pathname,'/rest/v1/pool_access')
    assert.equal(request.headers.get('accept-profile'),'luma')
    assert.equal(request.headers.get('content-profile'),'luma')
    return Response.json([{grant_id:account.grant,expires_at:new Date(Date.now()+60000).toISOString()}])
  })
  const fixture=()=>({grant:randomBytes(16).toString('hex'),user:{id:randomUUID(),email:'same@example.test',
    email_confirmed_at:new Date().toISOString(),role:'authenticated',aud:'authenticated',is_anonymous:false}})
  const cookies=res=>res.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')
  async function login(account,method){
    const {user}=account, now=Math.floor(Date.now()/1000)
    const accessToken=await new SignJWT({iss:project.url+'/auth/v1',sub:user.id,email:user.email,session_id:randomUUID(),
      aud:user.aud,role:user.role,is_anonymous:false,iat:now,exp:now+600,amr:[{method,timestamp:now}]})
      .setProtectedHeader({alg:'HS256'}).sign(randomBytes(32))
    accounts.set('Bearer '+accessToken,account)
    const start=await call('/session')
    const {supabase,nonce}=await start.json()
    assert.deepEqual(supabase,project)
    const signed=await call('/session',cookies(start),{nonce,accessToken})
    assert.equal(signed.headers.get('cache-control'),'private, no-store')
    assert.equal((await signed.text()).includes(accessToken),false)
    if(!user.email_confirmed_at){
      assert.equal(signed.status,401)
      assert.equal(cookies(signed),'')
      return
    }
    assert.equal(signed.status,200)
    const cookie=cookies(signed)
    const profile=await (await call('/session',cookie)).json()
    assert.ok(profile.binding && profile.poolKey)
    assert.deepEqual(await (await call('/grants',cookie)).json(),[account.grant])
    return {cookie,...profile}
  }
  const first=fixture(),second=fixture()
  const [password,oauth,other]=await Promise.all([
    login(first,'password'),login(first,'oauth'),login(second,'oauth')
  ])
  assert.equal(password.poolKey,oauth.poolKey)
  assert.notEqual(password.binding,oauth.binding)
  assert.notEqual(oauth.poolKey,other.poolKey)
  const session=/__Host-luma=[^;]+/
  const mixed=other.cookie.replace(session,password.cookie.match(session)[0])
  assert.equal((await call('/grants',mixed)).status,401)
  const pending=fixture()
  pending.user.email_confirmed_at=null
  await login(pending,'password')
})
