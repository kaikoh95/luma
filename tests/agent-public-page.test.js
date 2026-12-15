import assert from 'node:assert/strict'
import {EventEmitter,getEventListeners} from 'node:events'
import test from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {Problem} from '../hub/core.js'
import {publicPage,fetchPublicPage} from '../hub/agent-public-page.js'

const address='https://www.example.com/news/東京'
const blocked=status=>error=>{
  assert(error instanceof Problem)
  assert.equal(error.status,status)
  assert.doesNotMatch(error.message,/marker|example\.com|https:|127\.|10\.|\/news/)
  return true
}
const v4='93.184.216.34',v6='2606:2800:220:1:248:1893:25c8:1946'
const noData=Object.assign(new Error('No data'),{code:'ENODATA'})
const html=Buffer.from('<main>東京 · 🌱</main>')

// Never call a real resolver or open a socket. Even negative cases use the
// injected transport so a failed assertion cannot contact the network.
function fixture({A=[v4],AAAA=[v6],status=200,headers={},body=[html],complete=true,intercept}={}){
  const calls=[],queries=[]
  const resolver={cancelled:0,cancel(){this.cancelled++},async resolve(name,kind){
    queries.push([name,kind])
    const answer=kind==='A'?A:AAAA
    if(answer instanceof Error) throw answer
    return answer
  }}
  const channel=()=>Object.assign(new EventEmitter(),{destroyed:false,destroy(){this.destroyed=true}})
  const req=channel(),res=Object.assign(channel(),{statusCode:status,headers:{'content-type':'text/html',...headers},complete})
  function get(options,receive){
    calls.push(options)
    queueMicrotask(()=>{
      if(intercept) return intercept({req,res,receive})
      receive(res)
      for(const bytes of body) res.emit('data',bytes)
      res.emit('end')
      res.emit('close')
    })
    return req
  }
  const read=(signal,url=publicPage(address))=>fetchPublicPage(url,signal,{resolver,get})
  return {read,req,res,calls,queries,resolver}
}

test('publicPage accepts clean static addresses and rejects ambiguous or private locations before DNS',async()=>{
  assert.equal(publicPage('HTTPS://WWW.Example.com').href,'https://www.example.com/')
  assert.equal(publicPage(address).href,'https://www.example.com/news/%E6%9D%B1%E4%BA%AC')
  assert.equal(publicPage('https://docs.example.org/v1/Release%20notes.html').pathname,'/v1/Release%20notes.html')
  const f=fixture()
  for(const raw of [null,{},42,'',address+'?',address+'#',address+'?q=marker',address+'#join=marker',
    'http://example.com/','file:///marker','https:///example.com','https://example.com:443/',
    'https://example.com:9443/','https://user:marker@example.com/','https://@example.com/',
    'https://ex ample.com/','https://example.com\\marker','https://example.com./','https://host',
    'https://example.com/'+('a/'.repeat(245)),'https://example.com/\nmarker',
    ...['127.0.0.1','[::1]','[::ffff:127.0.0.1]','127.1','0177.0.0.1','0x7f000001','2130706433',v4,
      'localhost','host.local','m.internal','host.corp','dev.example','host.home.arpa','host.ts.net',
      'test.invalid','onion.onion','login.example.com','oauth.example.org','not..valid.com'].map(h=>'https://'+h+'/'),
    ...['../index.html','safe/%2e%2e/index','account','users/logout.html','%6cogin','sign-in',
      'password/reset/marker','join/marker','oauth2/callback','session;marker','secret/marker',
      'private/index.html','x%3Ftoken=marker','x%23marker','%2f%2fevil.com','%256cogin','%00marker',
      'marker%5c','%f0%af','//news','..','foo/eyJsynthetic.marker123.marker456','a'.repeat(44)]
      .map(p=>'https://example.com/'+p)]){
    assert.throws(()=>publicPage(raw),blocked(400))
    await assert.rejects(f.read(undefined,raw),blocked(400))
  }
  const changed=publicPage(address)
  changed.searchParams.set('id','marker')
  await assert.rejects(f.read(undefined,changed),blocked(400))
  assert.deepEqual(f.queries,[])
  assert.deepEqual(f.calls,[])
})

test('one identified direct GET pins a vetted literal, retains the hostname for TLS, and decodes split UTF-8 exactly',async()=>{
  for(const [A,AAAA,ip] of [[[v4],[v6],v4],[noData,[v6],v6],[[v4],noData,v4]]){
    const f=fixture({A,AAAA,body:Array.from(html,b=>Buffer.from([b])),
      headers:{'content-type':'Text/HTML; charset="UTF-8"','content-length':String(html.length),'set-cookie':'ignored=marker'}})
    assert.equal(await f.read(),html.toString())
    assert.deepEqual(f.queries,[['www.example.com.','A'],['www.example.com.','AAAA']])
    assert.equal(f.calls.length,1)
    const options=f.calls[0]
    assert.equal(options.hostname,ip)
    assert.equal(options.port,443)
    assert.equal(options.method,'GET')
    assert.equal(options.path,publicPage(address).pathname)
    assert.equal(options.servername,'www.example.com')
    assert.equal(options.headers.Host,options.servername)
    assert.equal(options.rejectUnauthorized,true)
    assert.equal(options.agent,false)
    assert.match(options.headers['User-Agent'],/Luma.*automated/)
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','Accept-Encoding','Connection','Host','User-Agent'])
    assert.doesNotMatch(JSON.stringify(options),/marker|cookie|authorization|proxy/i)
  }
})

test('reject mixed DNS answers, reserved ranges, mismatched families and resolution failures without connecting',async()=>{
  for(const bad of ['0.1.2.3','10.0.0.1','127.0.0.1','100.64.0.1','100.127.255.255','169.254.169.254',
    '168.63.129.16','172.31.1.2','192.0.0.1','192.168.1.2','192.0.2.1','198.18.0.1','198.51.100.1',
    '203.0.113.7','224.0.0.1','255.255.255.255','::1','::','fe80::1','fc00::1','fd7a:115c:a1e0::1',
    '::ffff:127.0.0.1','64:ff9b::7f00:1','2001::1','2001:db8::1','2002:7f00:1::1','3fff::1',
    'ff02::1',v6+'%1','name.example.org']){
    const f=fixture(bad.includes(':')?{AAAA:[v6,bad]}:{A:[v4,bad]})
    await assert.rejects(f.read(),blocked(409))
    assert.equal(f.calls.length,0)
  }
  for(const config of [{A:[v6]},{AAAA:[v4]},{A:[],AAAA:noData},{A:Array(65).fill(v4)},
    {A:new Error('marker')},{AAAA:new Error('marker')}]){
    const f=fixture(config)
    await assert.rejects(f.read(),blocked(409))
    assert.equal(f.calls.length,0)
  }
})

test('redirects, blocked or incompatible responses, interrupted transfers and malformed UTF-8 fail once',async()=>{
  for(const config of [
    ...[204,206,301,302,303,307,308,401,403,429,503].map(status=>({status,headers:{location:'https://example.com/marker'}})),
    ...[{'content-type':'text/plain'},{'content-type':'text/html; charset=latin1'},{'content-type':'text/htmlx'},
      {'content-encoding':'gzip'},{'content-length':'-1'},{'content-length':'2'},{'content-length':'1048577'}].map(headers=>({headers})),
    {complete:false},{body:[]},{body:[Buffer.from([255])]},{body:[Buffer.from('x\0y')]},
    {body:[Buffer.alloc(1024*1024,65),Buffer.from('!')]},
    {intercept:({req})=>req.emit('error',new Error('TLS marker'))},
    {intercept:({receive,res})=>{receive(res);res.emit('error',new Error('marker'))}},
    {intercept:({receive,res})=>{receive(res);res.emit('aborted')}},
    {intercept:({receive,res})=>{receive(res);res.emit('close')}}
  ]){
    const f=fixture(config)
    await assert.rejects(f.read(),blocked(409))
    assert.equal(f.calls.length,1)
    assert(f.req.destroyed)
  }
  const exact=fixture({body:[Buffer.alloc(1024*1024,65)]})
  assert.equal((await exact.read()).length,1024*1024)
})

test('abort and one whole-operation deadline clean up a pending lookup, handshake or partial response',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const stage of ['before','lookup','handshake','body']){
    for(const timeout of [false,true]){
      if(timeout && stage==='before') continue
      const dns=Promise.withResolvers(),controller=new AbortController()
      const f=fixture({A:stage==='lookup'?dns.promise:[v4],intercept:({receive,res})=>{
        if(stage==='body'){receive(res);res.emit('data',html)}
      }})
      if(stage==='before') controller.abort()
      const stopped=assert.rejects(f.read(controller.signal),blocked(409))
      await tick()
      if(timeout) t.mock.timers.tick(10000)
      else controller.abort(new Error('marker'))
      await stopped
      dns.resolve([v4])
      await tick()
      assert.equal(getEventListeners(controller.signal,'abort').length,0)
      assert.equal(f.resolver.cancelled,1)
      if(stage==='before'||stage==='lookup') assert.equal(f.calls.length,0)
      else assert(f.req.destroyed)
      if(stage==='body') assert(f.res.destroyed)
    }
  }
})
