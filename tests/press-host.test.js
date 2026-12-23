// The host of a press in a test, driven as the app drives its hub: the start line, then press lines, on one pipe.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

const host=fileURLToPath(new URL('./simulator/press-host.js',import.meta.url))
const handoff='hand_'+'a'.repeat(32)

// A stand-in for the engine: one open card, and every answer written down.
const scenario=`
import {appendFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const card={title:'Run',label:null,agent:null,action:null,target:{kind:'machine',id:'m',name:null},addresses:[],
  text:null,fields:[],patch:null,machine:null,provider:null,model:null,effort:null,mode:null,
  ceiling:{hold:'none',calls:0,wallMs:0,outputBytes:0},reads:null,bytes:null,references:[],choices:[],files:[],control:'press'}
export default async ({serve,token,proof})=>{
  writeFileSync(join(process.env.LUMA_HOME,'given.json'),JSON.stringify({token,proof}))
  serve({stamp:()=>({ok:true,requester:{}}),contract:{
    inspect:async()=>({data:[{kind:'card',value:{handoff:'${handoff}',state:'open',control:'press',digest:'digest',card}}]}),
    answer:async({input})=>appendFileSync(join(process.env.LUMA_HOME,'answered.jsonl'),JSON.stringify(input)+'\\n')
  }})
}
`

const freePort=async()=>{
  const server=createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const {port}=server.address()
  server.close()
  await once(server,'close')
  return port
}

const get=(port,path,headers={})=>new Promise((resolve,reject)=>{
  http.get({host:'127.0.0.1',port,path,headers,agent:false,signal:AbortSignal.timeout(3000)},response=>{
    response.resume()
    resolve({status:response.statusCode,instance:response.headers['x-luma-instance']})
  }).on('error',reject)
})

async function until(check){
  const end=Date.now()+10000
  for(;;){
    const value=await check()
    if(value) return value
    assert.ok(Date.now()<end,'the host did not get there in time')
    await delay(50)
  }
}

test('press-host.js reads the start line from its pipe, compares the bearer and the proof of the card route with it and hands both to its scenario',
  {timeout:30000},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'luma-press-host-'))
  const port=await freePort()
  writeFileSync(join(folder,'scenario.mjs'),scenario)
  writeFileSync(join(folder,'press.json'),JSON.stringify({port,scenario:join(folder,'scenario.mjs')}))
  const line={type:'start',token:randomBytes(32).toString('base64url'),proof:randomBytes(32).toString('base64url'),
    instance:randomUUID(),linkKey:null}
  // Other values in the environment, which nothing reads any more.
  const child=spawn(process.execPath,[host],{stdio:['pipe','ignore','ignore'],env:{LUMA_HOME:folder,
    LUMA_MAC_TOKEN:'x'.repeat(43),LUMA_MAC_INSTANCE:randomUUID(),LUMA_MAC_PERMISSIONS_PROOF:'y'.repeat(43)}})
  const exited=once(child,'exit')
  t.after(async()=>{child.kill('SIGKILL');await exited;rmSync(folder,{recursive:true,force:true})})
  child.stdin.on('error',()=>{})
  child.stdin.write(JSON.stringify(line)+'\n')

  const health=await until(()=>get(port,'/health').catch(()=>null))
  assert.equal(health.instance,line.instance)
  const given=await until(()=>{try{return JSON.parse(readFileSync(join(folder,'given.json'),'utf8'))}catch{return null}})
  assert.deepEqual(given,{token:line.token,proof:line.proof})
  const card=authorization=>get(port,'/v1/host/card/'+handoff,{authorization}).then(response=>response.status)
  await until(async()=>await card('Bearer '+line.token+'.'+line.proof)===200)
  assert.equal(await card('Bearer '+line.token),404)
  assert.equal(await card('Bearer '+'x'.repeat(43)+'.'+'y'.repeat(43)),404)

  child.stdin.write(JSON.stringify({type:'press',handoff,digest:'digest',decision:'approve',shown:[]})+'\n')
  const answered=await until(()=>{try{return readFileSync(join(folder,'answered.jsonl'),'utf8')}catch{return null}})
  assert.equal(JSON.parse(answered.split('\n')[0]).handoff,handoff)
  child.stdin.end()
  assert.equal((await exited)[0],0)
})
