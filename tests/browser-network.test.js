import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {Server} from 'node:http'
import {duplexPair} from 'node:stream'
import test from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {browserAddress} from '../hub/agent-public-page.js'
import {browserNetwork} from '../hub/browser-network.js'
import {browserLaunchOptions,desktopEnvironment} from '../hub/browser-window.js'

test('temporary Mac browsers skip the updater clone without changing the sandbox or another platform',()=>{
  for(const platform of ['darwin','linux','win32']) for(const mode of ['background','visible']){
    const options=browserLaunchOptions('/fixture',mode,platform)
    assert.equal(options.chromiumSandbox,true)
    assert.equal(options.headless,mode==='background')
    assert.deepEqual(options.args,platform==='darwin'?['--disable-features=MacAppCodeSignClone']:[])
  }
})

const host='www.example.org',authority=host+':443'
const v4='93.184.216.34',v6='2606:2800:220:1:248:1893:25c8:1946'
const absent=Object.assign(new Error('No records'),{code:'ENODATA'})

function dns(A=[v4],AAAA=[v6]){
  return {queries:[],cancelled:false,cancel(){this.cancelled=true},async resolve(name,type){
    this.queries.push([name,type])
    const answer=type==='A'?A:AAAA
    if(answer instanceof Error) throw answer
    return answer
  }}
}

test('task addresses reject private names and numeric hosts before resolving',async()=>{
  const resolver=dns()
  for(const name of ['localhost','desktop.local','pool.ts.net','intranet','office.internal',
    'router.home.arpa','127.0.0.1','::1',v4,'a..org','-a.org','host.org.',null])
    await assert.rejects(browserAddress(name,resolver))
  assert.deepEqual(resolver.queries,[])
})

test('task DNS validates both families, accepts an absent family and cancels every lookup',async()=>{
  for(const [a,aaaa,expected] of [
    [[v4],[v6],v4],[[v4],absent,v4],[absent,[v6],v6],
    [[v4,'192.168.1.1'],[v6]],[[v4],['fc00::1']],[[v4],[v6,'::1']],
    [[v4],['::ffff:127.0.0.1']],[['100.64.0.1'],absent],[[v4],new Error('timeout')],
    [absent,absent],[[v6],[v4]],[Array(65).fill(v4),[v6]]
  ]){
    const resolver=dns(a,aaaa)
    const lookup=browserAddress(host,resolver)
    if(expected) assert.equal(await lookup,expected)
    else await assert.rejects(lookup)
    assert.deepEqual(resolver.queries,[[host+'.','A'],[host+'.','AAAA']])
    assert.ok(resolver.cancelled)
  }
})

// Use Node's HTTP parser over in-memory streams. Replace listen before
// startup and inject both DNS and dial, so even failing tests use no network.
async function fixture(t,resolver=dns()){
  const controller=new AbortController(),dials=[],streams=[]
  let server,closed=0,upstream
  t.mock.method(Server.prototype,'listen',function(port,address,ready){
    assert.equal(port,0)
    assert.equal(address,'127.0.0.1')
    server=this
    this.address=()=>({port:12345})
    this.close=()=>{closed++}
    ready()
    return this
  })
  function pair(){
    const [socket,other]=duplexPair()
    socket.setTimeout=()=>socket
    streams.push(socket,other)
    let text=''
    other.on('data',chunk=>{text+=chunk.toString()})
    return {socket,other,read:()=>text}
  }
  t.after(()=>{
    controller.abort()
    for(const stream of streams) stream.destroy()
  })
  const network=await browserNetwork(controller.signal,{
    resolve:name=>browserAddress(name,resolver),
    dial:options=>{
      dials.push(options)
      upstream=pair()
      return upstream.socket
    }
  })
  const {username,password}=network.proxy
  assert.equal(network.proxy.server,'http://127.0.0.1:12345')
  const proof='Basic '+Buffer.from(username+':'+password).toString('base64')
  async function request({method='CONNECT',to=authority,header=to,auth=proof,head=''}={}){
    const client=pair()
    server.emit('connection',client.socket)
    client.other.write(method+' '+to+' HTTP/1.1\r\nHost: '+header+'\r\n'+
      (auth?'Proxy-Authorization: '+auth+'\r\n':'')+'\r\n'+head)
    await tick()
    return client
  }
  return {request,dials,resolver,controller,close:network.close,get closed(){return closed},get upstream(){return upstream}}
}

test('ordinary HTTP is refused and CONNECT needs this window’s authorization',async t=>{
  const f=await fixture(t)
  const http=await f.request({method:'GET',to:'/',header:host})
  assert.ok(http.read().startsWith('HTTP/1.1 403 '))
  for(const auth of ['', 'Basic unrelated']){
    const client=await f.request({auth})
    assert.ok(client.read().startsWith('HTTP/1.1 407 '))
    assert.ok(client.read().includes('Proxy-Authenticate: Basic'))
  }
  assert.deepEqual(f.resolver.queries,[])
  assert.deepEqual(f.dials,[])
})

test('only matching HTTPS authorities with wholly public DNS can reach the dialer',async t=>{
  const f=await fixture(t,dns([v4],['fd00::1']))
  for(const options of [{to:host+':80'},{to:host+':8443'},{header:'other.example.org:443'},
    {to:'host.local:443'},{to:'127.0.0.1:443'}]){
    const client=await f.request(options)
    assert.ok(client.socket.destroyed)
  }
  assert.deepEqual(f.resolver.queries,[])
  assert.ok((await f.request()).socket.destroyed)
  assert.ok(f.resolver.cancelled)
  assert.deepEqual(f.dials,[])
})

test('authorized connection pins a single literal, waits for connect, and closes both ends on abort',async t=>{
  const f=await fixture(t)
  const client=await f.request({head:'first bytes'})
  assert.deepEqual(f.dials,[{host:v4,port:443}])
  assert.deepEqual(f.resolver.queries,[[host+'.','A'],[host+'.','AAAA']])
  assert.equal(client.read(),'')
  f.upstream.socket.emit('connect')
  await tick()
  assert.equal(client.read(),'HTTP/1.1 200 Connection Established\r\n\r\n')
  assert.equal(f.upstream.read(),'first bytes')
  client.other.write(' continued')
  f.upstream.other.write('reply')
  await tick()
  assert.equal(f.upstream.read(),'first bytes continued')
  assert.ok(client.read().endsWith('reply'))
  f.controller.abort()
  f.close()
  assert.ok(client.socket.destroyed && f.upstream.socket.destroyed)
  assert.equal(f.closed,1)
  assert.equal(getEventListeners(f.controller.signal,'abort').length,0)
})

test('dial failure closes the requesting stream without reporting a successful connection',async t=>{
  const f=await fixture(t,dns(absent,[v6]))
  const client=await f.request()
  assert.deepEqual(f.dials,[{host:v6,port:443}])
  f.upstream.socket.emit('error',new Error('Synthetic connection failure'))
  await tick()
  assert.ok(client.socket.destroyed && f.upstream.socket.destroyed)
  assert.equal(client.read(),'')
})

test('closing during DNS prevents a late connection and an aborted start does no work',async t=>{
  const gate=Promise.withResolvers()
  const f=await fixture(t,dns(gate.promise,absent))
  const client=await f.request()
  assert.equal(f.resolver.queries.length,2)
  f.close()
  gate.resolve([v4])
  await tick()
  assert.ok(client.socket.destroyed && f.resolver.cancelled)
  assert.deepEqual(f.dials,[])
  assert.equal(f.closed,1)
  assert.equal(getEventListeners(f.controller.signal,'abort').length,0)
  f.controller.abort()
  await assert.rejects(browserNetwork(f.controller.signal),{name:'AbortError'})
})

test('desktop launch passes only OS and graphical settings to a fresh child environment',()=>{
  const allowed={HOME:'/fixture',TMPDIR:'/temp',PATH:'/bin',LANG:'en_US',DISPLAY:':0',
    XDG_RUNTIME_DIR:'/runtime',WAYLAND_DISPLAY:'wayland-0',XAUTHORITY:'/fixture/x',
    DBUS_SESSION_BUS_ADDRESS:'fixture',SystemRoot:'System',USERPROFILE:'Profile',LOCALAPPDATA:'Local',
    'ProgramFiles(x86)':'Apps'}
  const source={...allowed,LUMA_MAC_TOKEN:'omitted',LUMA_MAC_INSTANCE:'omitted',LUMA_HOME:'omitted',
    OPENAI_API_KEY:'omitted',NODE_OPTIONS:'omitted',HTTPS_PROXY:'omitted',UNRELATED:'omitted',TMP:''}
  const result=desktopEnvironment(source)
  assert.deepEqual(result,allowed)
  result.HOME='changed'
  assert.equal(source.HOME,allowed.HOME)
  assert.deepEqual(desktopEnvironment({}),{})
})
