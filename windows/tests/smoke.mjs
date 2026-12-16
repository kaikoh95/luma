import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { start } from '../../tests/apple-fixture.js'
import { syntheticRelay } from './relay.mjs'

await mkdir('build', {recursive: true})
const dir = await mkdtemp('build/windows-test-')
const host = '127.0.0.1'
let app,test
async function call(path, data) {
  const response = await fetch('http://127.0.0.1:'+app.port+'/v1/'+path, {
    method:'POST', headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},
    body:JSON.stringify(data)
  })
  if (!response.ok) throw new Error('Test fixture error on '+path+' ('+response.status+')')
  return response.json()
}
try {
  app = await start({dir, port:0, lanPort:0, hosts:()=>[{name:'loopback',host}], execute:null,
    hostPlatform:'windows', sample:()=>({cores:8,cpuPercent:30}),
    providerKey:null,providerFetch:async()=>{throw Error('Unexpected provider call')},
    think:async (input,flags,signal)=>{
      if(flags?.includes('--check')) return {available:true}
      if(input?.modelFirst){
        const actions={
          'open Notepad':['launch','Notepad'],
          'Tile window left':['window','left'],
          'Set a 10 minute timer':['timer','600'],
          'Set a timer for 5 minutes':['timer','300'],
          'Note a shared idea':['note','a shared idea'],
          'Note machine placement check':['note','machine placement check'],
          'note buy tea':['note','buy tea'],
          'Note manual':['note','manual'],
          'Note small green book':['note','small green book'],
          'Note withdraw':['note','withdraw'],
          'Note a pending request':['note','a pending request']
        }
        const decision=actions[input.text]
        if(decision) return {action:decision[0],value:decision[1],reply:''}
      }
      if(input?.text==='Begin a fixture story'){
        await new Promise(resolve=>{
          const timer=setTimeout(resolve,8000)
          signal?.addEventListener('abort',()=>{clearTimeout(timer);resolve()},{once:true})
        })
        return {action:'chat',reply:'Late response'}
      }
      return {action:'chat',reply:'Deterministic draft.'}
    }})
  const {link} = await call('invite',{host,accountId:'owner'})
  test = spawn('dotnet',['run','--project','tests/ProtocolTests.csproj','-c','Release'],{stdio:['pipe','pipe','inherit']})
  const done = once(test,'close')
  const lines = createInterface({input:test.stdout})
  test.stdin.write(link+'\n')
  for await (const line of lines) {
    if (line.startsWith('relay-fixture ')) {
      test.stdin.write(JSON.stringify(syntheticRelay(JSON.parse(line.slice('relay-fixture '.length))))+'\n')
    } else if (line==='issue-member-invite') {
      const {account} = await call('accounts',{op:'create',name:'Robin'})
      const member = await call('invite',{host,accountId:account.id})
      test.stdin.write(member.link+'\n')
    } else if(line==='seed-older-page'){
      for(let n=1;n<=50;n++) app.hub.clipboard('mac',{text:'Synthetic entry '+n})
      test.stdin.write('ready\n')
    } else if(line==='issue-auto-invite'){
      const sibling=await call('invite',{host,accountId:'owner'})
      test.stdin.end(sibling.link+'\n')
    } else console.log(line)
  }
  const [code] = await done
  if (code !== 0) throw new Error('Protocol test failed')
} finally {
  if (test?.exitCode === null) test.kill()
  app?.close()
  await rm(dir,{recursive:true,force:true})
}
