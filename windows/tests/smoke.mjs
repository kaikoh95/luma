import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { start } from '../../hub/server.js'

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
    think:async (_,flags)=> flags?.includes('--check') ? {available:true} : {reply:'Deterministic draft.'}})
  const {link} = await call('invite',{host,accountId:'owner'})
  test = spawn('dotnet',['run','--project','tests/ProtocolTests.csproj','-c','Release'],{stdio:['pipe','pipe','inherit']})
  const done = once(test,'close')
  const lines = createInterface({input:test.stdout})
  test.stdin.write(link+'\n')
  for await (const line of lines) {
    if (line==='issue-member-invite') {
      const {account} = await call('accounts',{op:'create',name:'Robin'})
      const member = await call('invite',{host,accountId:account.id})
      test.stdin.end(member.link+'\n')
    } else console.log(line)
  }
  const [code] = await done
  if (code !== 0) throw new Error('Protocol test failed')
} finally {
  if (test?.exitCode === null) test.kill()
  app?.close()
  await rm(dir,{recursive:true,force:true})
}
