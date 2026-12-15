// Exercise Node's real HTTP cancellation against a private, in-process
// Ollama fixture. No keys, models, network services or desktop actions needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,rmSync} from 'node:fs'
import {start} from '../hub/server.js'

test('stopping a background Ollama turn closes the request and releases the model for the next turn',{timeout:10000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-turn-'))
  let closed=false
  const prompts=[],aborted=Promise.withResolvers()
  const ollama=createServer(async(req,res)=>{
    const body=[]
    for await(const chunk of req) body.push(chunk)
    res.setHeader('Content-Type','application/json')
    if(req.url==='/prefix/api/tags') return res.end(JSON.stringify({models:[{name:'example:tiny'}]}))
    if(req.url!=='/prefix/api/chat'){res.statusCode=404;return res.end()}
    prompts.push(JSON.parse(Buffer.concat(body)))
    if(prompts.length===1){
      res.on('close',()=>{if(!res.writableEnded){closed=true;aborted.resolve()}})
      res.write('{"message":')
    }else res.end(JSON.stringify({message:{role:'assistant',content:'Follow-up complete.'},done:true,prompt_eval_count:17,eval_count:6}))
  })
  t.after(()=>{ollama.closeAllConnections();ollama.close();rmSync(dir,{recursive:true,force:true})})
  ollama.listen(0,'127.0.0.1')
  await once(ollama,'listening')
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],execute:null,think:null,providerKey:null,sample:()=>({cores:2})})
  t.after(()=>app.close())
  const post=async(path,data)=>{
    const response=await fetch('http://127.0.0.1:'+app.port+'/v1/'+path,{method:'POST',
      headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},body:JSON.stringify(data)})
    assert.equal(response.status,200)
    return response.json()
  }
  const settings={provider:'ollama-custom',endpoint:'http://127.0.0.1:'+ollama.address().port+'/prefix/api/chat'}
  assert.deepEqual((await post('intelligence',{...settings,op:'list'})).models,['example:tiny'])
  await post('intelligence',{...settings,op:'set',consent:true,enabled:true,model:'example:tiny'})
  const chatId=randomUUID(),turnId=randomUUID()
  const first=await post('ask',{background:true,target:'mac',chatId,turnId,text:'Why do leaves change color?'})
  assert(first.background)
  assert.equal(first.session.turnId,turnId)
  assert.equal((await post('sessions',{op:'stop',chatId,turnId})).session.state,'stopped')
  await aborted.promise
  assert(closed)
  const next=await post('ask',{target:'mac',chatId,turnId:randomUUID(),text:'And in warmer climates?'})
  assert.equal(next.reply,'Follow-up complete.')
  assert.equal(next.session.state,'complete')
  assert.equal(prompts.length,2)
  assert.equal(prompts[1].model,'example:tiny')
  assert.match(prompts[1].messages[1].content,/leaves change color/)
  assert.equal(app.hub.data.jobs.length,0)
})
