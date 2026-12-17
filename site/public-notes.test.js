import assert from 'node:assert/strict'
import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {request} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {portal,origin} from './server.js'

test('registered coordinator shares an independent snapshot with a public header, preview and revocable chunks',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-public-notes-'))
  const secret=randomBytes(32),key=randomBytes(32).toString('base64url'),otherKey=randomBytes(32).toString('base64url')
  const proof=value=>createHmac('sha256',secret).update('tasks:v1:key:'+value).digest('hex')
  const expires=Date.now()+60000
  writeFileSync(join(dir,'tasks.json'),JSON.stringify({
    version:3,keys:[[proof(key),expires],[proof(otherKey),expires]],pins:[],
    machines:[[proof(key),'a'.repeat(64),'macos'],[proof(otherKey),'b'.repeat(64),'linux']]
  }))
  const app=portal({dir,secret:secret.toString('base64url')})
  t.after(()=>{app.close();app.closeAllConnections();rmSync(dir,{recursive:true,force:true})})
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
  function call(path,body,headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:app.address().port,path,method:body?'POST':'GET',
        headers:{Host:new URL(origin).host,...(body?{'Content-Type':'application/json'}:{}),...headers}},res=>{
        let text=''
        res.setEncoding('utf8')
        res.on('data',value=>{text+=value})
        res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}))
      })
      req.on('error',reject)
      req.end(body&&JSON.stringify(body))
    })
  }
  const note=randomUUID()
  const text='# <unsafe "quote">\nPublic excerpt\n@Universe['+randomUUID()+']\n'+Array.from({length:220},(_,n)=>'Paragraph '+n).join('\n')
  const share={op:'sharePublicNote',key,note,text}
  const created=await call('/api/tasks',share)
  assert.equal(created.status,200)
  const {slug}=JSON.parse(created.text),path='/workspace/public/notes/'+slug
  const page=await call(path)
  assert.equal(page.status,200)
  assert.match(page.text,/<title>&lt;unsafe &quot;quote&quot;&gt; · Luma<\/title>/)
  assert.match(page.text,/<meta property="og:image" content="https:\/\/luma\.kaikoh\.io\/social.png">/)
  assert.match(page.text,/id="signin"/)
  assert.match(page.headers['cache-control'],/no-store/)
  assert.equal((await call('/public-note-template')).status,404)
  assert.equal((await call('/workspace/notes/'+note)).status,200)
  assert(!page.text.includes(note))
  let seen=''
  for(let n=0;;n++){
    const part=await call(path+'/part/'+n)
    assert.equal(part.status,200)
    const {text,next}=JSON.parse(part.text)
    seen+=text
    if(!next) break
    assert(n<20)
  }
  assert.match(seen,/Paragraph 219/)
  assert(!seen.includes('@Universe['))
  const other=await call('/api/tasks',{op:'revokePublicNote',key:otherKey,note})
  assert.equal(other.status,200)
  assert.equal((await call(path)).status,200)
  assert.equal((await call('/api/tasks',share,{Origin:origin})).status,403)
  const updated=await call('/api/tasks',{...share,text:'Updated'})
  assert.equal(JSON.parse(updated.text).slug,slug)
  assert.equal(JSON.parse((await call(path+'/part/0')).text).text,'Updated')
  await call('/api/tasks',{op:'revokePublicNote',key,note})
  assert.equal((await call(path)).status,404)
  assert.equal((await call(path+'/part/0')).status,404)
  const republished=await call('/api/tasks',share)
  assert.notEqual(JSON.parse(republished.text).slug,slug)
})
