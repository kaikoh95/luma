import test from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {createConnection,createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {dataFolder,dial,readNames,readRoute} from '../hub/connector-route.js'
import {channelOf,openSocket} from '../hub/connector-socket.js'
import {serve as serveChannel,connect} from '../hub/connector-channel.js'

const uid=process.getuid()
const PEER={pid:4101,uid,path:'/synthetic/agent',chain:[{pid:4101,path:'/synthetic/agent'},{pid:1,path:'/synthetic/init'}]}
const RESULT={state:'done',error:false}

const tick=()=>new Promise(resolve=>setImmediate(resolve))
// Real sockets need real turns of the loop.
const until=async done=>{ for(let n=0;n<400 && !done();n++) await new Promise(resolve=>setTimeout(resolve,5)) }

// The smallest clock of Contract P: nothing runs until advance.
function fakeClock(){
  let now=0
  const timers=new Set()
  return {
    now:()=>now,
    sleep(ms,signal){
      if(signal?.aborted) return Promise.resolve()
      return new Promise(resolve=>{
        const timer={due:now+ms,run:resolve}
        timers.add(timer)
        signal?.addEventListener('abort',()=>{ timers.delete(timer); resolve() },{once:true})
      })
    },
    async advance(ms){
      now+=ms
      for(const timer of [...timers]) if(timer.due<=now){ timers.delete(timer); timer.run() }
      await tick()
    }
  }
}

// A short folder, so that a socket path stays under 103 bytes. It is removed by its exact path.
function folders(t){
  const base=mkdtempSync(join(tmpdir(),'ls-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dir=join(base,'d'), root=join(base,'r')
  mkdirSync(dir,{mode:0o700})
  mkdirSync(root,{mode:0o700})
  return {base,dir,root}
}

// The hub's parts as plain answers. A call of 'held' ends only when its wait is cancelled.
function hubParts(){
  const seen={cancelled:0,channels:[]}
  const parts={
    contract:{describe:async()=>({problem:null,data:[{kind:'tools',value:[{name:'luma_status'}]}]})},
    stamp:channel=>{ seen.channels.push(channel); return {ok:true,requester:{}} },
    toolCall:({tool,signal})=>tool!=='held'?Promise.resolve(RESULT):new Promise(resolve=>{
      signal.addEventListener('abort',()=>{ seen.cancelled++; resolve(RESULT) },{once:true})
    })
  }
  return {seen,serve:options=>serveChannel(parts,options)}
}

async function door(t,{peer=async()=>PEER,serve,clock=fakeClock(),...given}={}){
  const at=given.dir?given:folders(t)
  const hub=hubParts()
  const socket=openSocket({dir:at.dir,root:at.root,serve:serve??hub.serve,channelOf,peer,clock})
  t.after(()=>socket.close())
  return {...at,socket,hub,clock}
}

const routeFile=dir=>join(dir,'connector-route.json')
const routeOf=dir=>JSON.parse(readFileSync(routeFile(dir),'utf8'))
const mode=path=>lstatSync(path).mode&0o777
const privately=(path,text)=>{ writeFileSync(path,text,{mode:0o600}); chmodSync(path,0o600) }
const writeRoute=(dir,path,state='on')=>privately(routeFile(dir),JSON.stringify({v:1,state,path}))

async function listen(t,path){
  const server=createServer(socket=>socket.destroy())
  await new Promise((resolve,reject)=>{ server.once('error',reject); server.listen(path,resolve) })
  chmodSync(path,0o600)
  t.after(()=>server.close())
  return server
}

// A socket that nothing answers: it is renamed, so that the close of its server leaves it.
async function deadSocket(t,folder){
  const server=await listen(t,join(folder,'was.sock'))
  renameSync(join(folder,'was.sock'),join(folder,'door.sock'))
  server.close()
  return join(folder,'door.sock')
}

// A client that speaks raw bytes and notes its end.
async function raw(t,path){
  const socket=createConnection(path)
  const one={socket,closed:false}
  socket.on('error',()=>{})
  socket.on('close',()=>{ one.closed=true })
  socket.resume()
  t.after(()=>socket.destroy())
  await new Promise(resolve=>{ socket.once('connect',resolve); socket.once('error',resolve) })
  return one
}
const hello=label=>JSON.stringify({v:1,id:1,type:'hello',label,served:null})+'\n'

test('over a real socket: hello, list, call and cancel_wait between serve and connect, and a line above 256 KiB closes it',async t=>{
  const stand=await door(t)
  await stand.socket.sync(true,{claude:['luma_status']})

  const route=readRoute(stand.dir,{uid})
  assert.equal(route.state,'on')
  assert.equal(mode(route.path),0o600)
  assert.equal(mode(dirname(route.path)),0o700)
  assert.equal(dirname(dirname(route.path)),stand.root)
  assert.ok(basename(dirname(route.path)).startsWith('luma-door-'))
  assert.equal(mode(routeFile(stand.dir)),0o600)
  assert.deepEqual(readNames(stand.dir,'claude'),['luma_status'])

  const client=connect({stream:await dial(route.path),clock:stand.clock})
  const greeted=await client.hello({label:'claude',served:null})
  assert.equal(greeted.ok,true)
  assert.deepEqual((await client.list(null)).tools,['luma_status'])
  assert.deepEqual(await client.call('luma_status',{}),RESULT)

  const waiting=new AbortController()
  const held=client.call('held',{},waiting.signal)
  await until(()=>stand.hub.seen.channels.length>=4)
  waiting.abort()
  assert.deepEqual(await held,RESULT)
  assert.equal(stand.hub.seen.cancelled,1)
  client.close()

  const long=await raw(t,route.path)
  long.socket.write('x'.repeat(262144+1))
  await until(()=>long.closed)
  assert.equal(long.closed,true)
})

test('cache-and-route-tampering, the reader: a route to a socket elsewhere, a link for each of the three, a wide mode, another owner by a made-up user number, a path of 104 bytes, bad JSON and a big file each give null',async t=>{
  const {base,dir}=folders(t)
  const folder=join(base,'s')
  mkdirSync(folder,{mode:0o700})
  const path=join(folder,'door.sock')
  await listen(t,path)
  const read=()=>readRoute(dir,{uid})
  const good=()=>{ rmSync(routeFile(dir),{force:true}); writeRoute(dir,path); assert.deepEqual(read(),{state:'on',path}) }

  writeRoute(dir,null,'off')
  assert.deepEqual(read(),{state:'off'})
  good()

  // Elsewhere: another name in the folder, a folder that is not private, a relative path, a path with dots.
  await listen(t,join(folder,'other.sock'))
  const open=join(base,'o')
  mkdirSync(open)
  chmodSync(open,0o755)
  await listen(t,join(open,'door.sock'))
  for(const elsewhere of [join(folder,'other.sock'),join(open,'door.sock'),'door.sock',folder+'/../s/door.sock',null]){
    writeRoute(dir,elsewhere)
    assert.equal(read(),null,String(elsewhere))
  }

  // The route file as a link.
  good()
  renameSync(routeFile(dir),join(dir,'kept'))
  symlinkSync(join(dir,'kept'),routeFile(dir))
  assert.equal(read(),null)
  // The folder as a link.
  symlinkSync(folder,join(base,'l'))
  rmSync(routeFile(dir))
  writeRoute(dir,join(base,'l','door.sock'))
  assert.equal(read(),null)
  // The socket as a link.
  const linked=join(base,'k')
  mkdirSync(linked,{mode:0o700})
  symlinkSync(path,join(linked,'door.sock'))
  writeRoute(dir,join(linked,'door.sock'))
  assert.equal(read(),null)

  // A wide mode on each of the three.
  for(const [entry,wide,back] of [[routeFile(dir),0o644,0o600],[folder,0o750,0o700],[path,0o660,0o600]]){
    good()
    chmodSync(entry,wide)
    assert.equal(read(),null,entry)
    chmodSync(entry,back)
  }

  good()
  assert.equal(readRoute(dir,{uid:uid+1}),null)

  // 103 bytes pass and 104 do not. A socket cannot be bound at 104, so its folder is renamed.
  const named=bytes=>join(base,'p'.repeat(bytes-Buffer.byteLength(join(base,'x','door.sock'))+1))
  const short=join(base,'q')
  mkdirSync(short,{mode:0o700})
  await listen(t,join(short,'door.sock'))
  renameSync(short,named(103))
  writeRoute(dir,join(named(103),'door.sock'))
  assert.equal(Buffer.byteLength(join(named(103),'door.sock')),103)
  assert.equal(read()?.state,'on')
  renameSync(named(103),named(104))
  writeRoute(dir,join(named(104),'door.sock'))
  assert.equal(read(),null)

  for(const text of ['{','null','[]','{"v":2,"state":"off","path":null}','{"v":1,"state":"open","path":null}',
    JSON.stringify({v:1,state:'off',path:null,pad:'x'.repeat(65536)})]){
    privately(routeFile(dir),text)
    assert.equal(read(),null,text.slice(0,40))
  }
  rmSync(routeFile(dir))
  assert.equal(read(),null)
  mkdirSync(routeFile(dir),{mode:0o700})
  assert.equal(read(),null)
})

test('a names file with unknown names, a wrong label and 10,000 entries gives only a list of strings or null, and never a throw',t=>{
  const {base,dir}=folders(t)
  const file=join(dir,'connector-names.json')
  const put=value=>privately(file,typeof value==='string'?value:JSON.stringify(value))
  const read=label=>readNames(dir,label)

  assert.equal(read('claude'),null)
  put({v:1,labels:{claude:['luma_status','made_up',7,null,{name:'x'},['y']]}})
  assert.deepEqual(read('claude'),['luma_status','made_up'])
  for(const label of ['codex','__proto__','constructor','toString','',undefined]) assert.equal(read(label),null,String(label))

  const many=Array.from({length:10000},()=>'a')
  put({v:1,labels:{claude:many}})
  assert.deepEqual(read('claude'),many)
  put({v:1,labels:{claude:many.map((_,n)=>'synthetic_'+n)}})
  assert.equal(read('claude'),null)

  for(const value of ['{','null','7',{v:2,labels:{claude:[]}},{v:1},{v:1,labels:null},{v:1,labels:{claude:'luma_status'}},{v:1,labels:[['a']]}]){
    put(value)
    assert.equal(read('claude'),null,JSON.stringify(value))
  }
  put({v:1,labels:{claude:['luma_status']}})
  assert.equal(readNames(dir,'claude',{uid:uid+1}),null)
  chmodSync(file,0o604)
  assert.equal(read('claude'),null)
  renameSync(file,join(base,'kept'))
  chmodSync(join(base,'kept'),0o600)
  symlinkSync(join(base,'kept'),file)
  assert.equal(read('claude'),null)
})

test('a dead socket is replaced and its folder is gone, a live one gives door_taken, and a folder that fails a check, lies outside root, has another prefix or holds a second file is left alone',async t=>{
  // A route of an earlier run that points at a dead socket in a folder of the given place.
  async function earlier(place,prefix='luma-door-'){
    const at=folders(t)
    const folder=mkdtempSync(join(place??at.root,prefix))
    const path=await deadSocket(t,folder)
    writeRoute(at.dir,path)
    return {...at,folder,path}
  }
  async function opened(at){
    const stand=await door(t,at)
    await stand.socket.sync(true,{})
    const route=routeOf(at.dir)
    assert.equal(route.state,'on')
    assert.notEqual(route.path,at.path)
  }

  const dead=await earlier()
  await opened(dead)
  assert.equal(existsSync(dead.folder),false)

  const gone=await earlier()
  const off=await door(t,gone)
  await off.socket.sync(false,{})
  assert.equal(existsSync(gone.folder),false)

  const first=await door(t)
  await first.socket.sync(true,{claude:['one']})
  const before=readFileSync(routeFile(first.dir),'utf8')
  const second=await door(t,{dir:first.dir,root:first.root})
  await assert.rejects(second.socket.sync(true,{claude:['two']}),{message:'door_taken'})
  await assert.rejects(second.socket.sync(false,{}),{message:'door_taken'})
  await second.socket.close()
  assert.equal(readFileSync(routeFile(first.dir),'utf8'),before)
  assert.deepEqual(readNames(first.dir,'claude'),['one'])
  assert.equal(existsSync(routeOf(first.dir).path),true)

  const wide=await earlier()
  chmodSync(wide.folder,0o750)
  await opened(wide)
  assert.deepEqual(readdirSync(wide.folder),['door.sock'])

  const elsewhere=folders(t)
  const outside=await earlier(elsewhere.base)
  await opened(outside)
  assert.deepEqual(readdirSync(outside.folder),['door.sock'])

  const other=await earlier(null,'other-')
  await opened(other)
  assert.deepEqual(readdirSync(other.folder),['door.sock'])

  const full=await earlier()
  privately(join(full.folder,'kept'),'synthetic')
  await opened(full)
  assert.deepEqual(readdirSync(full.folder).sort(),['door.sock','kept'])
})

test('off closes every channel and the route file says off. close leaves neither route nor folder',async t=>{
  const stand=await door(t)
  await stand.socket.sync(true,{claude:['one']})
  const {path}=routeOf(stand.dir)
  const greeted=await raw(t,path), silent=await raw(t,path)
  greeted.socket.write(hello('claude'))
  await until(()=>stand.hub.seen.channels.length===1)

  await stand.socket.sync(false,{claude:['two']})
  await until(()=>greeted.closed && silent.closed)
  assert.equal(greeted.closed && silent.closed,true)
  assert.deepEqual(routeOf(stand.dir),{v:1,state:'off',path:null})
  assert.deepEqual(readRoute(stand.dir,{uid}),{state:'off'})
  assert.deepEqual(readNames(stand.dir,'claude'),['two'])
  assert.deepEqual(readdirSync(stand.root),[])

  await stand.socket.sync(true,{})
  await stand.socket.sync(true,{claude:['three']})
  assert.equal(readdirSync(stand.root).length,1)
  assert.deepEqual(readNames(stand.dir,'claude'),['three'])
  const last=await raw(t,routeOf(stand.dir).path)

  await stand.socket.close()
  await until(()=>last.closed)
  assert.equal(last.closed,true)
  assert.equal(existsSync(routeFile(stand.dir)),false)
  assert.deepEqual(readdirSync(stand.root),[])
})

test('16 sockets in all, 4 for a label, no hello in 5 s: closed, on a made-up clock',async t=>{
  const stand=await door(t)
  await stand.socket.sync(true,{})
  const {path}=routeOf(stand.dir)

  const four=[]
  for(let n=0;n<4;n++){
    four.push(await raw(t,path))
    four[n].socket.write(hello('claude'))
    await until(()=>stand.hub.seen.channels.length===n+1)
  }
  const fifth=await raw(t,path)
  fifth.socket.write(hello('claude'))
  await until(()=>fifth.closed)
  assert.equal(fifth.closed,true)
  assert.equal(four.some(one=>one.closed),false)

  const silent=[]
  for(let n=0;n<12;n++) silent.push(await raw(t,path))
  const over=await raw(t,path)
  await until(()=>over.closed)
  assert.equal(over.closed,true)
  assert.equal(silent.some(one=>one.closed),false)

  await stand.clock.advance(4999)
  await new Promise(resolve=>setTimeout(resolve,50))
  assert.equal(silent.some(one=>one.closed),false)
  await stand.clock.advance(1)
  await until(()=>silent.every(one=>one.closed))
  assert.equal(silent.every(one=>one.closed),true)
  assert.equal(four.some(one=>one.closed),false)
})

test('a peer of another uid is closed before a byte is read. No PID 1 in the chain gives insideRun null',async t=>{
  let accepted=null, served=0
  const stand=await door(t,{serve:()=>{ served++ },peer:async socket=>{ accepted=socket; return {...PEER,uid:uid+1} }})
  await stand.socket.sync(true,{})
  const stranger=await raw(t,routeOf(stand.dir).path)
  stranger.socket.write(hello('claude'))
  await until(()=>stranger.closed)
  assert.equal(stranger.closed,true)
  assert.equal(accepted.bytesRead,0)
  assert.equal(served,0)

  const hub={pid:process.pid,path:'/synthetic/hub'}, init={pid:1,path:'/synthetic/init'}
  const agent={pid:4101,path:'/synthetic/agent'}
  const from=chain=>channelOf({pid:4101,uid,path:'/synthetic/agent',chain})
  assert.deepEqual(from([agent]),{via:'local',deviceClass:'hub',label:null,proof:null,peer:{pid:4101,path:'/synthetic/agent'},insideRun:null})
  assert.equal(from([]).insideRun,null)
  assert.equal(from([agent,init]).insideRun,false)
  assert.equal(from([agent,hub,init]).insideRun,true)
  assert.equal(from([agent,hub]).insideRun,true)
  assert.deepEqual(channelOf(null),{via:'local',deviceClass:'hub',label:null,proof:null,peer:null,insideRun:null})
})

test('a peer that does not answer is waited for 2 s, and the 5 s of the hello begin then',async t=>{
  const clock=fakeClock()
  const stand=await door(t,{clock,peer:()=>new Promise(()=>{})})
  await stand.socket.sync(true,{})
  const one=await raw(t,routeOf(stand.dir).path)
  one.socket.write(hello('claude'))
  await new Promise(resolve=>setTimeout(resolve,50))
  assert.equal(stand.hub.seen.channels.length,0)
  await clock.advance(2000)
  await until(()=>stand.hub.seen.channels.length===1)
  assert.equal(stand.hub.seen.channels[0].peer,null)
  assert.equal(stand.hub.seen.channels[0].insideRun,null)
})

test('the data folder is LUMA_HOME, else the default folder of the system',()=>{
  const home='/synthetic/home'
  assert.equal(dataFolder({env:{LUMA_HOME:'/synthetic/luma'},platform:'darwin',home}),'/synthetic/luma')
  assert.equal(dataFolder({env:{},platform:'darwin',home}),'/synthetic/home/Library/Application Support/Luma')
  assert.equal(dataFolder({env:{},platform:'linux',home}),'/synthetic/home/.local/share/luma')
  assert.equal(dataFolder({env:{XDG_DATA_HOME:'/synthetic/data'},platform:'linux',home}),'/synthetic/data/luma')
  assert.equal(dataFolder({env:{},platform:'win32',home:'C:\\synthetic'}),'C:\\synthetic\\AppData\\Local\\Luma\\Hub')
})
