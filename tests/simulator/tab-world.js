// The TAB WORLD of Contract 3F: the engine of the simulator's world over a real tab of the pinned Chromium, which
// stands on a page server of this file. Everything is synthetic and on this machine.
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {site} from '../../hub/cloud.js'
import {createTabs,startChromium} from '../../hub/engine-browser.js'
import {newId} from '../../hub/engine-identity.js'
import {createInput} from '../../hub/engine-input.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'
import {realClock} from './clock.js'
import {forEngine} from './fixture-scripts.js'
import {agent,app} from './surfaces.js'
import {createWorld} from './world.js'

// ---- the pages

const attribute=value=>value.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
const literal=value=>JSON.stringify(value).replaceAll('<','\\u003c')
// Every pointerdown, click and input goes to the server as it happens. No page has a timer.
const recorder=`<script>
for(const type of ['pointerdown','click','input']) document.addEventListener(type,event=>{
  const at=event.target
  fetch('/event',{method:'POST',keepalive:true,body:JSON.stringify({type,at:performance.timeOrigin+event.timeStamp,
    name:at.getAttribute('aria-label')||at.textContent.trim()||at.tagName,trusted:event.isTrusted})})
},true)
</script>`
const form=`<button>One</button><button>Two</button><button disabled>Three</button><button>Four</button>
<input aria-label="Name">`

function go(how,to){
  const away='/away?to='+encodeURIComponent(to)
  if(how==='link') return `<a role="button" href="${attribute(to)}">Go</a><button>After</button>`
  const script={redirect:`location.href=${literal(away)}`,script:`location.href=${literal(to)}`,
    window:`window.open(${literal(to)})`,
    frame:`document.body.append(Object.assign(document.createElement('iframe'),{src:${literal(to)}}))`}[how]
  return `<button id="go">Go</button><button>After</button><script>document.getElementById('go').onclick=()=>{${script}}</script>`
}

export async function pageServer(){
  let requests=[], events=[]
  const page=plain=>(req,res)=>{
    requests.push({host:req.headers.host,path:req.url,plain})
    if(plain) return res.writeHead(404).end()
    const {pathname,searchParams}=new URL(req.url,'https://page.invalid')
    if(pathname==='/event'){
      let body=''
      req.setEncoding('utf8').on('data',chunk=>{ body+=chunk }).on('end',()=>{
        events.push(JSON.parse(body))
        res.writeHead(204).end()
      })
      return
    }
    if(pathname==='/away') return res.writeHead(302,{location:searchParams.get('to')}).end()
    const body=pathname==='/form'?form:pathname==='/go'?go(searchParams.get('how'),searchParams.get('to')):null
    if(body===null) return res.writeHead(404).end()
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
      .end(`<!doctype html><link rel="icon" href="data:,"><body>${body}${recorder}`)
  }

  const folder=mkdtempSync(join(tmpdir(),'luma-tab-pages-'))
  let secure
  try{
    const key=join(folder,'key.pem'), cert=join(folder,'cert.pem')
    execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=fixture',
      '-keyout',key,'-out',cert],{stdio:'ignore',timeout:15000})
    secure=https.createServer({key:readFileSync(key),cert:readFileSync(cert)},page(false))
  }finally{ rmSync(folder,{recursive:true,force:true}) }
  const clear=http.createServer(page(true))

  const sockets=new Set()
  const keep=socket=>{
    sockets.add(socket)
    socket.on('close',()=>sockets.delete(socket))
    socket.on('error',()=>socket.destroy())
  }
  const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)))
  const tlsPort=await listen(secure), clearPort=await listen(clear)
  // The first byte of a TLS connection is 22. Anything else is plain HTTP.
  const front=net.createServer(socket=>{
    keep(socket)
    socket.once('data',chunk=>{
      const inner=net.connect(chunk[0]===22?tlsPort:clearPort,'127.0.0.1')
      keep(inner)
      inner.write(chunk)
      socket.pipe(inner).pipe(socket)
    })
  })
  const port=await listen(front)

  return Object.freeze({
    // The two ports are named, because 'MAP *' would send the browser's way to its proxy here too.
    args:[`--host-resolver-rules=MAP *:443 127.0.0.1:${port},MAP *:9043 127.0.0.1:${port}`,
      '--ignore-certificate-errors'],
    connect:()=>net.connect(port,'127.0.0.1'),
    address:(host,path)=>'https://'+host+path,
    requests:()=>structuredClone(requests),
    events:()=>[...events].sort((a,b)=>a.at-b.at).map(({type,name,trusted})=>({type,name,trusted})),
    reset(){ requests=[]; events=[] },
    async close(){
      sockets.forEach(socket=>socket.destroy())
      secure.closeAllConnections(); clear.closeAllConnections()
      await Promise.all([front,secure,clear].map(server=>new Promise(resolve=>server.close(resolve))))
    }
  })
}

// ---- the world

const goal='Press the buttons of the synthetic form'
const wait=20000

// The model of an agent's request: it looks up browser.act, uses it, and says so.
function scripted(line,input){
  const uses=(name,given)=>({text:'',deltas:[],use:[{name,input:given}]})
  return [uses('look_up',{kind:'tool',id:'browser.act'}),uses('browser_act',input),
    {text:'The steps were sent.',deltas:['The steps were sent.'],use:[]}]
    .map((reply,at)=>({...line,...reply,for:{...line.for,nth:at+1}}))
}

export async function createTabWorld({pages,requester,path='/form',steps,presence=null,may=null}){
  const surfaces=createSurfaces({portal:site,hosts:['https://consent.example']})
  const fixture=forEngine('greeting',requester)
  const coordinator=fixture.coordinator, account=fixture.accounts[0].id, workspace=fixture.workspaces[0].id
  const clock=realClock()
  const tabs=createTabs({start:()=>startChromium({args:pages.args}),surfaces,connect:pages.connect,
    newId:prefix=>newId(prefix,randomBytes),device:coordinator})
  let world=null
  const close=async()=>{
    await world?.close()
    world=null
    await tabs.close()
  }
  try{
    const address=pages.address('site.example',path)
    const opened=await tabs.open({address,workspace,
      actor:{kind:'coordinator',id:coordinator,account,machine:coordinator,grant:'none',origin:'none'}})
    if(!opened.ok) throw new Error('the tab did not open: '+opened.code)
    const {tab,revision}=opened
    const input={machine:coordinator,tab,revision,address,goal,steps}

    const [connection]=fixture.connections
    connection.scopes=[...connection.scopes,{scope:'interactive:propose',targets:[coordinator],providers:'none',
      universes:'none',automations:'none',actions:['browser.act']}]
    fixture.model=scripted(fixture.model[0],input)
    const performer=createInput({tabs,surfaces,clock})
    world=await createWorld({fixture,clock,presence,may,
      effects:{[coordinator]:{perform:performer.perform,ready:performer.ready}}})

    const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock}
    const owner=app(deps)
    const connected=agent({...deps,label:connection.label,ownerPress:owner},
      {codec:world.parts.codec,launcher:world.parts.launcher,channel:world.parts.channel})

    // The card of an action, once it waits for the owner.
    async function card(action){
      for(const end=Date.now()+wait;Date.now()<end;await clock.sleep(20)){
        const found=(await owner.waiting()).find(one=>one.card.action===action)
        if(found) return found
      }
      throw new Error('no card of '+action+' waits')
    }
    const press=async action=>owner.press({handoff:(await card(action)).handoff,decision:'approve'})

    async function task(){
      const first=requester==='agent'?await connected.ask({text:goal,wait})
        :await owner.command({action:'browser.act',input,wait})
      if(presence) return first
      if(requester==='agent') await press('luma.ask')
      return press('browser.act')
    }

    const page=tabs.held(tab).page
    return Object.freeze({
      world,tabs,surfaces,tab,revision,input,app:owner,agent:connected,task,close,
      release:()=>page.getByRole('button',{name:'Three',exact:true}).evaluate(button=>{ button.disabled=false }),
      landed:()=>pages.events().filter(one=>one.type==='click').map(one=>one.name),
      end(){
        world.authority.revoke({id:'rev_tab_world',connection:connection.id,to:'ended',reason:null})
      }
    })
  }catch(error){
    await close()
    throw error
  }
}
