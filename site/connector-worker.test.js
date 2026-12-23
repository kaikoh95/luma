// The cases of connector-grants.test.js over the shipped Portal class in a local workerd.
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {accountServer,cases,project,secret,world} from './connector-grants.test.js'
import {origin} from './server.js'

const config=JSON.parse(readFileSync(new URL('./wrangler.json',import.meta.url)))

// workerd has a clock of its own. The banner lets a case set it, and the wrapper takes the time from a header
// that no shipped code reads. The Portal class itself is the shipped one.
const clock=`
const __Date=Date
globalThis.Date=class extends __Date{
  constructor(...args){ if(args.length) super(...args); else super(Date.now()) }
  static now(){return globalThis.__testClock??__Date.now()}
}`
const entry=`
import handler,{Portal as Shipped} from './${config.main.replace(/^\.\//,'')}'
export class Portal extends Shipped{
  fetch(request){
    const at=request.headers.get('x-test-clock')
    if(at) globalThis.__testClock=Number(at)
    return super.fetch(request)
  }
}
export default handler`

let built
function bundle(){
  return built??=build({
    absWorkingDir:import.meta.dirname,stdin:{contents:entry,resolveDir:import.meta.dirname},bundle:true,write:false,
    format:'esm',platform:'browser',target:'es2022',external:['node:*','cloudflare:*'],banner:{js:clock},
    plugins:[{name:'test-public-routes',setup(plugin){
      plugin.onResolve({filter:/build\/cloud\/generated\.js$/},()=>({path:'routes',namespace:'fixture'}))
      plugin.onLoad({filter:/.*/,namespace:'fixture'},()=>({
        contents:'export const origin='+JSON.stringify(origin)+',version="0123456789abcdef"'
      }))
    }}]
  }).then(result=>result.outputFiles[0].text)
}

function workerPortal(t){
  const state=world()
  let at=Date.now(), runtime
  async function open(){
    const dir=mkdtempSync(join(tmpdir(),'luma-workerd-'))
    let mf
    t.after(async()=>{
      await mf?.dispose()
      rmSync(dir,{recursive:true,force:true})
    })
    const manifest={mainModule:'worker.mjs',modulesRoot:dir,modules:{'worker.mjs':{type:'esm',contents:await bundle()}}}
    const {name,compatibility_date:compatibilityDate,compatibility_flags:compatibilityFlags}=config
    const [{name:binding,class_name:exportName}]=config.durable_objects.bindings
    const text=value=>({type:'text',value})
    const env={[binding]:{type:'durable-object',worker:name,exportName},
      PORTAL_CONFIG:text(JSON.stringify(project)),PORTAL_SECRET:text(secret),PORTAL_SEED:text(JSON.stringify(state.seed))}
    mf=new Miniflare({cf:false,logRequests:false,telemetry:{enabled:false},resourcePersistencePath:dir,
      workers:[{config:{name,compatibilityDate,compatibilityFlags,manifest,env,
        exports:{[exportName]:{type:'durable-object',storage:'sqlite'}}},
        dev:{stripCfConnectingIp:false,outboundService:{type:'fetcher',handler:accountServer(state,()=>at)}}}]})
    await mf.ready
    return mf
  }
  async function send(path,method,headers,body){
    const mf=await (runtime??=open())
    const response=await mf.dispatchFetch(origin+path,{method,
      headers:{...headers,'CF-Connecting-IP':'192.0.2.15','x-test-clock':String(at)},
      body:body===undefined?undefined:JSON.stringify(body)})
    return {status:response.status,text:await response.text(),cookies:response.headers.getSetCookie()}
  }
  return {state,origin,send,now:()=>at,tick:ms=>{at+=ms}}
}

test('the same list of cases runs against the Node portal and in Miniflare',async t=>{
  assert.ok(cases.length>=5)
  for(const [name,run] of cases) await t.test(name,sub=>run(workerPortal(sub)))
})
