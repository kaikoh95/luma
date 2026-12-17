// Same HTTP handlers, signed Google-shaped fixtures and encrypted delivery
// on an ephemeral local port. No customer account or machine is involved.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from 'jose'
import {randomBytes} from 'node:crypto'
import {request} from 'node:http'
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {portal} from './server.js'
import {start} from '../hub/server.js'
import {site,cloudExchange} from '../hub/cloud.js'
import {releasePage} from '../web/release.js'
import QRCode from 'qrcode'

test('public installation QR matches the desktop release page exactly and accepts no parameters',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-release-qr-'))
  const app=portal({clientId:'123456-offline.apps.googleusercontent.com',secret:randomBytes(32).toString('base64url'),dir})
  t.after(()=>{app.close();app.closeAllConnections();rmSync(dir,{recursive:true,force:true})})
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
  const get=path=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:app.address().port,path,headers:{Host:new URL(site).host}},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}))
    })
    req.on('error',reject)
    req.end()
  })
  const png=await get('/release-qr.png')
  assert.equal(png.code,200)
  assert.equal(png.headers['content-type'],'image/png')
  assert.equal(png.headers['cache-control'],'public,max-age=86400')
  assert.deepEqual(png.body,await QRCode.toBuffer(releasePage,{margin:2,width:500,errorCorrectionLevel:'M'}))
  assert.equal((await get('/release-qr.png?url=https://example.org')).code,404)
})

test('portal versions appearance, usage charts and their shared assets together',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-usage-site-'))
  const listener=portal({clientId:'123456-offline.apps.googleusercontent.com',secret:randomBytes(32).toString('base64url'),dir})
  t.after(()=>{listener.close();listener.closeAllConnections();rmSync(dir,{recursive:true,force:true})})
  await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve))
  const get=path=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:listener.address().port,path,headers:{Host:new URL(site).host}},res=>{
      let text=''
      res.setEncoding('utf8')
      res.on('data',piece=>text+=piece)
      res.on('end',()=>res.statusCode===200?resolve(text):reject(Error('Missing '+path)))
    })
    req.on('error',reject)
    req.end()
  })
  const nav=path=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:listener.address().port,path,headers:{Host:new URL(site).host}},res=>{
      res.resume()
      resolve([res.statusCode,res.headers.location])
    })
    req.on('error',reject)
    req.end()
  })
  const paths={account:'account','settings/account':'account',install:'install','settings/install':'install','settings/history':'activity','settings/accounts':'machines','settings/machine-pool':'machines',history:'activity',
    chat:'chat',home:'overview',overview:'overview',chats:'chats',goals:'goals',schedules:'schedules',workflows:'workflows',
    browsers:'remotes/browsers',remotes:'remotes/browsers','remotes/desktops':'remotes/desktops','remotes/beams':'remotes/beams',
    accounts:'machines','settings/pool':'machines','settings/activity':'activity',activity:'activity',notes:'organizer',clipboard:'clips',pool:'machines',advanced:'advanced',settings:'settings',usage:'usage'}
  const page=await get('/workspace')
  for(const [path,panel] of Object.entries(paths)){
    const slug=({machines:'constellation',activity:'history',organizer:'notes',clips:'clipboard'})[panel]||panel
    const canonical=panel==='overview'?'/workspace':'/workspace/'+slug
    if('/workspace/'+path!==canonical) assert.deepEqual(await nav('/workspace/'+path),[302,canonical])
    assert.ok(await get(canonical)===page,canonical)
  }
  for(const id of ['new','c6c03b38-8397-45d6-9cbe-b6ed511882aa'])
    assert.ok(await get('/workspace/notes/'+id)===page)
  for(const path of ['advanced?command=go','browsers/new','browsers?url=example.org','remotes/desktops?target=mac',
    'remotes/browsers/new','remotes/unknown','run','pair','//example.org','notes/private','%61dvanced'])
    assert.deepEqual(await nav('/workspace/'+path),[404,undefined])
  const version=page.match(/src="\/workspace\.js(\?v=[a-f0-9]+)"/)[1]
  const install=await get('/install')
  for(const platform of ['ios','android','macos','windows','linux-x64','linux-arm64'])
    assert.ok(await get('/install/'+platform)===install,platform)
  for(const path of ['android?pair=example','ios/private','ios/','%69os','unknown'])
    assert.deepEqual(await nav('/install/'+path),[404,undefined])
  assert.ok(install.includes('/install-page.js'+version) && install.includes('/install-page.css'+version))
  assert.ok((await get('/workspace-view.js'+version)).includes('/install-page.js'+version))
  assert.ok((await get('/install-page.js'+version)).includes('/release.js'+version))
  assert.ok((await get('/release.js'+version)).includes('/builds.js'+version))
  for(const markup of [page,await get('/'),await get('/privacy'),install]){
    assert.ok(markup.includes('/theme.css'+version))
    assert.ok(markup.includes('/theme.js'+version))
    assert.ok(markup.includes('<luma-appearance>'))
  }
  assert.match(await get('/theme.js'+version),/customElements.define\('luma-appearance'/)
  assert.match(await get('/theme.css'+version),/button\[data-theme-choice\]/)
  assert.doesNotMatch(page,/workspace-actions[.]/)
  assert.doesNotMatch(await get('/workspace.js'+version),/workspace-actions[.]/)
  assert.ok(page.includes('/browser-review.css'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/browser-review.js'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/chat-remotes.js'+version))
  assert.ok((await get('/chat-remotes.js'+version)).includes('/browser-review.js'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/phone-preview.js'+version))
  assert.match(await get('/phone-preview.js'+version),/phonePreview/)
  assert.match(await get('/browser-review.js'+version),/function browserReview/)
  assert.ok(page.includes('/conductor.css'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/conductor.js'+version))
  assert.ok((await get('/conductor.js'+version)).includes('/voice-session.js'+version))
  assert.ok((await get('/voice-session.js'+version)).length)
  assert.ok(page.includes('/session-view.css'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/tmux-card.js'+version))
  assert.ok((await get('/tmux-card.js'+version)).includes('/session-view.js'+version))
  assert.match(await get('/session-view.js'+version),/function sessionView/)
  assert.match(await get('/diagram.js'+version),/function editDiagram/)
  for(const file of ['diagram','workflows'])
    assert.ok((await get('/'+file+'.js'+version)).includes('/diagram-export.js'+version))
  assert.ok((await get('/diagram-export.js'+version)).includes('/workflow-plan.js'+version))
  for(const file of ['workflows','chat-rich','note-rich'])
    assert.ok((await get('/'+file+'.js'+version)).includes('/diagram.js'+version))
  assert.match(await get('/session-view.css'+version),/session-view/)
  assert.ok(page.includes('/usage-chart.css'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/workspace-view.js'+version))
  assert.ok((await get('/workspace.js'+version)).includes('/run-stream.js'+version))
  assert.match(await get('/run-stream.js'+version),/function runStream/)
  assert.ok((await get('/workspace-view.js'+version)).includes('/usage-chart.js'+version))
  assert.match(await get('/usage-chart.js'+version),/usageChart/)
  assert.ok((await get('/workspace-view.js'+version)).includes('/usage-search.js'+version))
  assert.match(await get('/usage-search.js'+version),/sessionSearch/)
  assert.ok((await get('/workspace-agent.js'+version)).includes('/agent-files.js'+version))
  assert.match(await get('/agent-files.js'+version),/verifyFile/)
  assert.ok((await get('/agent-files.js'+version)).includes('/table-preview.js'+version))
  assert.ok((await get('/table-preview.js'+version)).includes('/table-data.js'+version))
  assert.match(await get('/table-data.js'+version),/parseTable/)
  assert.ok(page.includes('/table-preview.css'+version))
  for(const file of ['note-recorder','note-editor','note-source','note-library']){
    assert.ok(page.includes('/'+file+'.css'+version))
    assert.match(await get('/'+file+'.css'+version),/\.note-/)
  }
  assert.ok((await get('/workspace-organizer.js'+version)).includes('/note-editor.js'+version))
  assert.ok((await get('/note-editor.js'+version)).includes('/note-recorder.js'+version))
  assert.ok((await get('/workspace-organizer.js'+version)).includes('/note-library.js'+version))
  assert.ok((await get('/workspace-organizer.js'+version)).includes('/note-lines.js'+version))
  for(const js of ['/note-editor.js','/note-library.js'])
    assert.ok((await get(js+version)).includes('/note-lines.js'+version))
  assert.match(await get('/note-lines.js'+version),/noteLines/)
  assert.ok((await get('/note-editor.js'+version)).includes('/note-source.js'+version))
  assert.ok((await get('/note-source.js'+version)).includes('/note-passages.js'+version))
  assert.match(await get('/note-passages.js'+version),/function passages/)
  assert.match(await get('/note-recorder.js'+version),/function noteRecorder/)
  assert.match(await get('/table-preview.css'+version),/table-preview/)
  assert.ok((await get('/workspace-automations.js'+version)).includes('/schedule-time.js'+version))
  assert.ok((await get('/workspace-automations.js'+version)).includes('/usage-report.js'+version))
  assert.match(await get('/usage-report.js'+version),/runReceipt/)
  assert.match(await get('/schedule-time.js'+version),/schedulePreview/)
  assert.ok((await get('/usage-chart.js'+version)).includes('/usage-report.js'+version))
  assert.match(await get('/usage-report.js'+version),/usageReport/)
  assert.ok((await get('/usage-chart.css'+version)).length>50)
})

test('only exact static revisions persist in the browser, and optional previews stay lazy',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-static-'))
  const app=portal({clientId:'123456-offline.apps.googleusercontent.com',secret:randomBytes(32).toString('base64url'),dir})
  t.after(()=>{app.close();app.closeAllConnections();rmSync(dir,{recursive:true,force:true})})
  await new Promise(r=>app.listen(0,'127.0.0.1',r))
  const fetchPage=(path,method='GET')=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:app.address().port,path,method,headers:{Host:new URL(site).host}},res=>{
      let body=''
      res.setEncoding('utf8')
      res.on('data',data=>body+=data)
      res.on('end',()=>resolve({code:res.statusCode,type:res.headers['content-type'],length:Number(res.headers['content-length']),cache:res.headers['cache-control'],revision:res.headers['x-luma-revision'],body}))
    })
    req.on('error',reject)
    req.end()
  })
  const home=await fetchPage('/workspace')
  const version=home.body.match(/src="\/workspace\.js(\?v=[a-f0-9]+)"/)[1]
  const orb=await fetchPage('/orb.webp','HEAD')
  assert.equal(orb.type,'image/webp')
  assert.ok(orb.length>0 && orb.length<50000)
  assert.equal(orb.cache,'public,max-age=86400')
  for(const html of [home.body,(await fetchPage('/')).body]){
    assert.match(html,/src="\/orb\.webp"/)
    assert.doesNotMatch(html,/src="\/orb\.png"/)
  }
  const session=await fetchPage('/api/session')
  assert.equal(session.revision,version.slice(3))
  assert.equal(home.revision,undefined)
  assert.equal((await fetchPage('/api/tasks')).revision,undefined)
  const sidebar=await fetchPage('/sidebar.js'+version)
  assert.equal(sidebar.code,200)
  assert.match(sidebar.body,/export function chatLibrary/)
  assert.ok(sidebar.body.includes('/icons.js'+version))
  assert.ok((await fetchPage('/host-move.js'+version)).body.includes('/host-plan.js'+version))
  assert.ok((await fetchPage('/workspace.js'+version)).body.includes('/host-move.js'+version))
  assert.match((await fetchPage('/workflows.js'+version)).body,/export function workflowLibrary/)
  assert.ok((await fetchPage('/workspace-view.js'+version)).body.includes('/sidebar.js'+version))
  const hints=Array.from(home.body.matchAll(/rel="modulepreload" href="([^"]+)"/g),m=>m[1])
  const expected=['browser-review','phone-preview','chat-remotes','conductor','voice-session','workspace-accounts','icons','workspace-agent','workspace-agent-settings','workspace-automations','workspace-clips',
    'workspace-organizer','workspace-progress','workspace-view','workspace-routes','sidebar','workflows','workflow-plan','diagram-export','tmux-card','chat-rich','chat-history','desktop-button','workspace-chat',
    'workspace-pools','agent-files','agent-routing','schedule-time','usage-report','usage-chart','usage-search','universe-client']
  assert.deepEqual(hints.sort(),expected.map(file=>'/'+file+'.js'+version).sort())
  assert.ok(!hints.some(path=>/^\/(?:table-|note-|pdf-|session-view|work-preview|host-move|host-plan)/.test(path)))
  for(const path of [...hints,'/workspace.js'+version,'/table-preview.css'+version,'/table-data.js'+version]){
    assert.ok(path.endsWith(version))
    const {code,cache,body}=await fetchPage(path,'HEAD')
    assert.equal(code,200)
    assert.equal(body,'')
    assert.equal(cache,'private,max-age=31536000,immutable')
  }
  for(const path of ['/workspace.js','/workspace.js?v=old','/workspace.js'+version+'&extra=1','/workspace.css?x=y']){
    assert.match((await fetchPage(path)).cache,/must-revalidate/)
  }
  for(const path of ['/','/workspace','/privacy','/workspace'+version,'/api/session'+version,'/api/tasks'+version,'/missing.js'+version])
    assert.match((await fetchPage(path)).cache,/no-store/)
})

test('signed-in profiles have no machine authority until an explicit invitation and action grant',async t=>{
  const home=mkdtempSync(join(tmpdir(),'luma-portal-'))
  const {privateKey,publicKey}=await generateKeyPair('RS256')
  const key={...await exportJWK(publicKey),kid:'local-test',alg:'RS256',use:'sig'}
  const clientId='123456-offline.apps.googleusercontent.com'
  const listener=portal({clientId,secret:randomBytes(32).toString('base64url'),dir:home,keys:createLocalJWKSet({keys:[key]})})
  await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve))
  const call=(path,body,cookie='')=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:listener.address().port,path,method:body?'POST':'GET',
      headers:{Host:new URL(site).host,...(body?{'Content-type':'application/json'}:{}),...(cookie?{cookie,origin:site}:{})}},res=>{
      let value=''
      res.setEncoding('utf8')
      res.on('data',chunk=>value+=chunk)
      res.on('end',()=>resolve({status:res.statusCode,data:value?JSON.parse(value):{},cookies:res.headers['set-cookie']}))
    })
    req.on('error',reject)
    req.end(body?JSON.stringify(body):undefined)
  })
  const login=async sub=>{
    const challenge=await call('/api/session')
    const credential=await new SignJWT({name:sub,email:sub+'@example.org',email_verified:true,nonce:challenge.data.nonce})
      .setIssuer('https://accounts.google.com').setSubject(sub).setAudience(clientId).setIssuedAt()
      .setExpirationTime('5m').setProtectedHeader({alg:'RS256',kid:key.kid}).sign(privateKey)
    const login=await call('/api/session',{credential},challenge.cookies[0].split(';')[0])
    assert.equal(login.status,200)
    return login.cookies[1].split(';')[0]
  }
  const exchange=async payload=>{
    const {status,data}=await call('/api/tasks',payload)
    assert.equal(status,200)
    return data
  }
  const dir=join(home,'coordinator')
  mkdirSync(dir)
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],execute:null,think:null,cloudSend:exchange,sample:()=>({cpuPercent:9})})
  t.after(()=>{
    app.close()
    listener.close()
    listener.closeAllConnections()
    rmSync(home,{recursive:true,force:true})
  })
  const a=await login('Alex'),b=await login('Mira')
  const profile=await call('/api/session',undefined,a)
  assert.deepEqual(Object.keys(profile.data),['user'])
  for(const session of [a,b]){
    for(const path of ['/v1/state','/v1/accounts','/v1/ask','/v1/assist','/api/devices','/api/owner','/health']){
      assert.equal((await call(path,undefined,session)).status,404)
    }
    assert.notEqual((await call('/api/tasks',{op:'receive'},session)).status,200)
  }
  const grant=await call('/api/tasks',{op:'issue'},a)
  assert.equal(grant.status,200)
  await app.cloud.setup(grant.data)
  assert.equal(app.hub.data.devices.length,0)
  const {account}=app.hub.manage({op:'create',name:'Mira'})
  const {link}=await app.cloud.invite(account.id,true)
  const params=new URL(link).searchParams
  const peer={pin:params.get('pin')},remote=(path,body)=>cloudExchange(peer,path,body&&Buffer.from(JSON.stringify(body)),exchange)
  const joinResult=await remote('pair',{code:params.get('code'),name:'Mira’s browser',platform:'web',capabilities:[]})
  peer.token=joinResult.token
  const state=await remote('state')
  assert.equal(state.pool.machines.length,0)
  assert(!JSON.stringify(state).includes(app.token))
  assert(!JSON.stringify(state).includes(app.hub.data.cloud.key))
  await assert.rejects(remote('ask',{target:'mac',text:'Note Not authorized'}),{status:404})
  assert.equal(app.hub.data.jobs.length,0)
  app.hub.share('mac',{deviceId:'mac',accountId:account.id,capabilities:['note']})
  const allowed=await remote('state')
  assert.equal(allowed.pool.machines.length,1)
  assert.equal(allowed.pool.machines[0].metrics,undefined)
  const {job}=await remote('ask',{target:'mac',text:'Note Only with local approval'})
  assert.equal(job.status,'pending')
  assert.equal(app.hub.data.notes.length,0)
  app.hub.share('mac',{deviceId:'mac',accountId:account.id,capabilities:[]})
  assert.equal((await remote('state')).jobs[0].status,'cancelled')
  await app.cloud.setup({disable:true})
  assert.equal(app.hub.data.devices.length,0)
  assert.equal(app.hub.data.notes.length,0)
})

test('portal keeps migrated IDs private and refuses to preserve ownership without an ACL',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-portal-account-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const opts={dir,secret:randomBytes(32).toString('base64url')}
  const url='https://new.supabase.co'
  const supabase={url,publishableKey:'sb_publishable_'+'a'.repeat(20),google:true,preservedFor:url,
    preservedSubjects:{'00000000-0000-4000-8000-000000000001':'supabase:previous:00000000-0000-4000-8000-000000000002'}}
  assert.throws(()=>portal({...opts,supabase}),/ACL/)
  supabase.acl=true
  assert.throws(()=>portal({...opts,supabase:{...supabase,preservedFor:'https://other.supabase.co'}}),/preserved/)
  const server=portal({...opts,supabase})
  t.after(()=>{server.close();server.closeAllConnections()})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const body=await new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:server.address().port,path:'/api/session',headers:{Host:new URL(site).host}},res=>{
      let data=''
      res.on('data',chunk=>data+=chunk)
      res.on('end',()=>resolve(data))
    })
    req.on('error',reject)
    req.end()
  })
  assert.equal(JSON.parse(body).supabase.url,url)
  assert.doesNotMatch(body,/preserved|previous|00000000-/)
})
