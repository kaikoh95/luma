import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,unlinkSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after,before,beforeEach,test} from 'node:test';
import {createTabs,startChromium} from '../hub/engine-browser.js';

// Everything is synthetic. One TLS server of this test answers for every host name, so no real origin is reached.
const site='https://site.example';
const refused=['https://refused.example/private','http://127.0.0.1:9043/'];
// A small stand-in for Contract 3A: https, a named host, and not the refused one.
const surfaces={address(value){
  try{
    const url=new URL(value);
    if(url.protocol==='https:'&&!url.port&&!/^[\d.]+$/.test(url.hostname)&&url.hostname!=='refused.example')
      return {ok:true,origin:url.origin,href:url.href};
  }catch{/* refused below */}
  return {ok:false,code:'unsupported',at:'address'};
}};
const owner={kind:'owner',account:'account_fixture'};
const agent={kind:'connection',account:'account_fixture'};

let server,log=[];
const text=value=>JSON.stringify(value).replaceAll('<','\\u003c');
const rules=(how,to)=>JSON.stringify({[how]:[{source:'list',urls:[to],eagerness:'immediate'}]});
function page(url,plain,host,res){
  log.push({host,path:url,plain});
  if(plain||host!=='site.example'){
    res.writeHead(plain?404:200,{'content-type':'text/html'}).end('<!doctype html><title>REFUSED PAGE</title>');return;
  }
  const {pathname,searchParams}=new URL(url,site),to=searchParams.get('to'),how=searchParams.get('how');
  if(pathname==='/away'){res.writeHead(302,{location:to}).end();return}
  let body='<p>Fixture</p>';
  if(pathname==='/go'){
    const away='/away?to='+encodeURIComponent(to);
    const script={script:`location.href=${text(to)}`,redirect:`location.href=${text(away)}`,
      window:`window.open(${text(to)})`,'window-redirect':`window.open(${text(away)})`,
      frame:`document.body.append(Object.assign(document.createElement('iframe'),{src:${text(to)}}))`,
      'frame-in-frame':`document.body.append(Object.assign(document.createElement('iframe'),{src:${text('/frame?to='+encodeURIComponent(to))}}))`}[how];
    body=how==='link'?`<a id="go" href="${to.replaceAll('"','&quot;')}">Go</a>`
      :`<button id="go">Go</button><script>go.onclick=()=>{${script}}</script>`;
  }
  if(pathname==='/rules'){
    res.writeHead(200,{'content-type':'application/speculationrules+json'}).end(rules(how,to));return;
  }
  if(pathname==='/speculate'){
    const header=searchParams.has('header');
    if(header)res.setHeader('speculation-rules',`"/rules?how=${how}&to=${encodeURIComponent(to)}"`);
    body=(header?'':`<script type="speculationrules">${rules(how,to)}</script>`)+`<a id="go" href="${to}">Go</a>`;
  }
  if(pathname==='/frame')body=`<iframe src="${to.replaceAll('"','&quot;')}"></iframe>`;
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end('<!doctype html>'+body);
}
async function pageServer(){
  const folder=mkdtempSync(join(tmpdir(),'luma-engine-browser-'));
  const key=join(folder,'key.pem'),cert=join(folder,'cert.pem');
  execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=fixture',
    '-keyout',key,'-out',cert],{stdio:'ignore',timeout:15000});
  const answer=plain=>(req,res)=>page(req.url,plain,req.headers.host,res);
  const secure=https.createServer({key:readFileSync(key),cert:readFileSync(cert)},answer(false));
  const clear=http.createServer(answer(true));
  // A WebSocket asks with an upgrade. It is recorded and closed.
  for(const [each,plain] of [[secure,false],[clear,true]])each.on('upgrade',(req,socket)=>{
    log.push({host:req.headers.host,path:req.url,plain});socket.destroy()});
  unlinkSync(key);unlinkSync(cert);rmSync(folder,{recursive:true});
  const sockets=new Set();
  const keep=socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>socket.destroy())};
  const listen=each=>new Promise(resolve=>each.listen(0,'127.0.0.1',()=>resolve(each.address().port)));
  const ports=[await listen(secure),await listen(clear)];
  // The first byte of a TLS connection is 22. Anything else is plain HTTP, and each goes to the server for it.
  const front=net.createServer(socket=>{
    keep(socket);
    socket.once('data',chunk=>{
      const inner=net.connect(ports[chunk[0]===22?0:1],'127.0.0.1');
      keep(inner);
      inner.write(chunk);
      socket.pipe(inner).pipe(socket);
    });
  });
  const port=await listen(front);
  // Contract 3F: only the two ports are mapped, because the browser's own way to the gate must stay as it is.
  return {
    args:[`--host-resolver-rules=MAP *:443 127.0.0.1:${port},MAP *:9043 127.0.0.1:${port}`,'--ignore-certificate-errors'],
    connect:()=>net.connect(port,'127.0.0.1'),
    close:async()=>{
      sockets.forEach(socket=>socket.destroy());
      secure.closeAllConnections();clear.closeAllConnections();
      await Promise.all([front,secure,clear].map(each=>new Promise(resolve=>each.close(resolve))));
    }
  };
}

const opened=[];
before(async()=>{server=await pageServer()});
beforeEach(()=>{log=[]});
after(async()=>{
  for(const each of opened)await each.close();
  await server?.close();
});

// Tabs over a browser of their own, with the started browsers and the proxy of each context kept for the test.
function world(options={}){
  const browsers=[],proxies=[];
  let n=0;
  const tabs=createTabs({surfaces,device:'device_fixture',newId:prefix=>prefix+(++n),connect:server.connect,
    start:async()=>{
      const browser=await startChromium({args:server.args}),make=browser.newContext.bind(browser);
      browser.newContext=given=>{proxies.push(given.proxy);return make(given)};
      browsers.push(browser);
      return browser;
    },...options});
  opened.push(tabs);
  return {tabs,browsers,proxies};
}
const open=(tabs,address=site+'/home')=>tabs.open({address,workspace:'workspace_fixture',actor:owner});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(condition,what){
  for(const end=Date.now()+10000;Date.now()<end;await sleep(20))if(await condition())return;
  assert.fail('Timed out waiting for '+what);
}
const goAddress=(how,to)=>`${site}/go?how=${how}&to=${encodeURIComponent(to)}`;
const reached=()=>log.filter(entry=>entry.plain||entry.host!=='site.example');
async function processes(browser){
  const session=await browser.newBrowserCDPSession();
  const {processInfo}=await session.send('SystemInfo.getProcessInfo');
  await session.detach();
  return processInfo;
}
const alive=pid=>{try{process.kill(pid,0);return true}catch{return false}};

test('an address that is refused starts no browser',async()=>{
  const {tabs,browsers}=world();
  for(const address of [...refused,'luma:open','not an address'])
    assert.deepEqual(await open(tabs,address),{ok:false,code:'unsupported'});
  assert.equal(browsers.length,0);
  assert.deepEqual(log,[]);
});

test('a page is opened, bound and shown with generation 1, and two tabs on one address have two handles',async()=>{
  const {tabs,browsers}=world();
  const [first,second]=await Promise.all([open(tabs),open(tabs)]);
  for(const each of [first,second]){
    assert.equal(each.ok,true);
    assert.equal(each.revision,1);
    assert.equal(each.address,site+'/home');
    assert.match(each.tab,/^tab_/);
    assert.deepEqual(tabs.show(each.tab),{address:site+'/home',revision:1,live:true});
  }
  assert.notEqual(first.tab,second.tab);
  assert.equal(browsers.length,1);
  const held=tabs.held(first.tab);
  assert.equal(held.handle,first.tab);
  assert.equal(held.workspace,'workspace_fixture');
  assert.deepEqual(held.actor,owner);
  assert.equal(held.address(),site+'/home');
  assert.equal(held.live(),true);
  assert.equal((await held.cdp.send('Runtime.evaluate',{expression:'location.href',returnByValue:true})).result.value,site+'/home');
  const target=held.lease.target();
  assert.deepEqual([target.handle,target.device,target.generation,target.control],[first.tab,'device_fixture',1,owner]);
  assert.match(target.profile,/^profile_/);
  assert.notEqual(target.profile,tabs.held(second.tab).lease.target().profile);
  assert.equal(tabs.held('tab_unknown'),null);
  assert.equal(tabs.show('tab_unknown'),null);
});

test('a link, a script, a 302, a frame, a frame in a frame, a new window and a new window that redirects towards a refused origin: the server of that origin sees no request',async t=>{
  const {tabs,browsers}=world();
  for(const how of ['link','script','redirect','frame','frame-in-frame','window','window-redirect'])for(const to of refused){
    log=[];
    const {tab}=await open(tabs,goAddress(how,to));
    const held=tabs.held(tab);
    await held.page.click('#go');
    if(['link','script','redirect'].includes(how))
      await until(()=>!surfaces.address(tabs.show(tab).address).ok,`${how} to ${to}`);
    else{
      await sleep(1000);
      assert.equal(tabs.show(tab).address,goAddress(how,to));
    }
    t.diagnostic(`${how} to ${to}: ${JSON.stringify(log)}`);
    assert.deepEqual(reached(),[],`${how} to ${to}`);
    await until(()=>held.page.context().pages().length===1,'one page');
    await held.page.context().close();
  }
});

test('an open that redirects to a refused origin answers unsupported and leaves no tab',async t=>{
  const {tabs,browsers}=world();
  for(const to of refused){
    log=[];
    assert.deepEqual(await open(tabs,`${site}/away?to=${encodeURIComponent(to)}`),{ok:false,code:'unsupported'});
    t.diagnostic(`open, 302 to ${to}: ${JSON.stringify(log)}`);
    assert.deepEqual(reached(),[]);
    assert.equal(browsers[0].contexts().length,0);
  }
});

test('after a refused navigation the generation is higher and the address is one that surfaces refuses',async()=>{
  const {tabs}=world();
  const {tab,revision}=await open(tabs,goAddress('link',refused[0]));
  const held=tabs.held(tab),old=held.lease.target();
  await held.page.click('#go');
  await until(()=>!surfaces.address(tabs.show(tab).address).ok,'the error page');
  assert.ok(tabs.show(tab).revision>revision);
  assert.equal(tabs.show(tab).live,true);
  assert.equal(held.lease.check(old).code,'stale_revision');
});

test('a navigation, a change of address in the same document, a takeover and a close each make the old target stale',async()=>{
  const {tabs}=world();
  const {tab}=await open(tabs);
  const held=tabs.held(tab);
  const changes={
    navigation:()=>held.page.goto(site+'/other'),
    'same document':()=>held.page.evaluate(()=>history.pushState({},'','/moved')),
    takeover:()=>{
      const before=tabs.show(tab).revision;
      assert.deepEqual(tabs.takeover(tab,agent),{ok:true,revision:before+1});
      assert.deepEqual(held.lease.target().control,agent);
    },
    close:()=>held.page.close()
  };
  for(const [name,change] of Object.entries(changes)){
    const old=held.lease.target();
    assert.equal(held.lease.check(old).ok,true,name);
    await change();
    await until(()=>held.lease.target().generation>old.generation,name);
    assert.equal(held.lease.check(old).code,'stale_revision',name);
  }
  assert.deepEqual(tabs.takeover('tab_unknown',agent),{ok:false,code:'not_found'});
});

test('a page that closes or crashes and a browser that goes make the tab not live',async()=>{
  const {tabs,browsers}=world();
  const [closed,crashed,left]=[await open(tabs),await open(tabs),await open(tabs)];
  const gone=async({tab},what)=>{
    await until(()=>!tabs.held(tab).live(),what);
    assert.equal(tabs.show(tab).live,false);
    assert.equal(tabs.held(tab).lease.check(tabs.held(tab).lease.target()).code,'stale_revision');
  };
  await tabs.held(closed.tab).page.close();
  await gone(closed,'a closed page');
  tabs.held(crashed.tab).cdp.send('Page.crash').catch(()=>{});
  await gone(crashed,'a crashed page');
  assert.equal(tabs.held(left.tab).live(),true);
  // The browser this test started, stopped by its own process ID.
  process.kill((await processes(browsers[0])).find(each=>each.type==='browser').id,'SIGKILL');
  await gone(left,'a browser that goes');
  assert.equal((await open(tabs)).ok,true);
  assert.equal(browsers.length,2);
});

test('close ends the browser that was started, and no process stays',async()=>{
  const {tabs,browsers,proxies}=world();
  const {tab}=await open(tabs);
  const ids=(await processes(browsers[0])).map(each=>each.id);
  assert.ok(ids.length>1&&ids.every(alive));
  await tabs.close();
  assert.equal(browsers[0].isConnected(),false);
  assert.equal(tabs.held(tab).live(),false);
  await until(()=>!ids.some(alive),'every process of the browser to end');
  await assert.rejects(ask(proxies[0].server,'CONNECT site.example:443'),{code:'ECONNREFUSED'});
  assert.deepEqual(await open(tabs),{ok:false,code:'busy'});
  assert.equal(browsers.length,1);
});

test('control: in a browser of startChromium that createTabs has not touched, a link to http://127.0.0.1:9043/ is seen in the server\'s list as plain',async t=>{
  const browser=await startChromium({args:server.args});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(goAddress('link','http://127.0.0.1:9043/'));
  await page.click('#go');
  await until(()=>log.some(entry=>entry.plain),'the plain request');
  t.diagnostic(`control: ${JSON.stringify(log)}`);
  assert.ok(log.some(entry=>entry.plain&&entry.host==='127.0.0.1:9043'&&entry.path==='/'));
});

// Contract 3B's second barrier. A speculative load never reaches the guard, so these fail without the gate.
const speculations=to=>['prefetch','prerender'].flatMap(how=>[to,`${site}/away?to=${encodeURIComponent(to)}`].flatMap(by=>
  ['','&header'].map(header=>`${site}/speculate?how=${how}&to=${encodeURIComponent(by)}${header}`)));

test('speculation rules, prefetch and prerender, in the page and by the header, direct and through a 302, towards a refused origin: the server of that origin sees no request, and a click does not show its page',async t=>{
  const {tabs}=world();
  for(const to of refused)for(const address of speculations(to)){
    log=[];
    const {tab}=await open(tabs,address);
    const held=tabs.held(tab);
    // Time for the browser to load ahead.
    await sleep(1500);
    assert.deepEqual(reached(),[],address);
    await held.page.click('#go');
    await until(()=>!surfaces.address(tabs.show(tab).address).ok,address);
    t.diagnostic(`${address}: ${JSON.stringify(log)}`);
    assert.deepEqual(reached(),[],address);
    assert.notEqual(await held.page.title(),'REFUSED PAGE',address);
    await held.page.context().close();
  }
});

test('control: in a browser of startChromium that createTabs has not touched, each of these speculation rules reaches the refused server',async t=>{
  const browser=await startChromium({args:server.args});
  t.after(()=>browser.close());
  for(const to of refused)for(const address of speculations(to)){
    log=[];
    const page=await browser.newPage();
    await page.goto(address);
    await until(()=>reached().length>0,address);
    t.diagnostic(`control ${address}: ${JSON.stringify(log)}`);
    await page.close();
  }
});

const webSockets=['wss://refused.example/socket','ws://127.0.0.1:9043/socket'];
const dial=page=>page.evaluate(all=>Promise.all(all.map(url=>new Promise(done=>{
  const each=new WebSocket(url);each.onclose=done;setTimeout(done,3000)}))),webSockets);

test('a WebSocket of a page to a refused address opens no connection there',async t=>{
  const {tabs}=world();
  const {tab}=await open(tabs);
  await dial(tabs.held(tab).page);
  t.diagnostic(`WebSockets: ${JSON.stringify(log)}`);
  assert.deepEqual(reached(),[]);
});

test('control: the same WebSockets without createTabs arrive',async t=>{
  const browser=await startChromium({args:server.args});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(site+'/home');
  await dial(page);
  t.diagnostic(`control WebSockets: ${JSON.stringify(log)}`);
  assert.deepEqual(reached().map(entry=>entry.host).sort(),['127.0.0.1:9043','refused.example']);
});

test('a browser that does not start answers busy, and the next open starts another',async()=>{
  let starts=0;
  const {tabs}=world({start:()=>starts++?startChromium({args:server.args}):Promise.reject(new Error('no browser'))});
  assert.deepEqual(await open(tabs),{ok:false,code:'busy'});
  assert.equal((await open(tabs)).ok,true);
  assert.equal(starts,2);
});

// One request to the gate, and all that comes back before the connection ends or the head is whole.
const ask=(proxy,line)=>new Promise((resolve,reject)=>{
  const {hostname,port}=new URL(proxy);
  const socket=net.connect(Number(port),hostname,()=>socket.write(`${line} HTTP/1.1\r\nHost: fixture\r\n\r\n`));
  let answer='';
  const done=()=>{socket.destroy();resolve(answer.split('\r\n')[0])};
  socket.setTimeout(5000,()=>{socket.destroy();reject(new Error('no end from the gate'))});
  socket.on('data',chunk=>{answer+=chunk;if(answer.includes('\r\n\r\n'))done()});
  socket.on('end',done);
  socket.on('error',reject);
});

test('a fault of surfaces.address or of connect inside the gate is answered with 403 and ends no process',async()=>{
  const {tabs,proxies}=world({
    surfaces:{address:value=>{
      if(value.includes('fault.example'))throw new Error('fault of surfaces');
      return surfaces.address(value);
    }},
    connect:(port,host)=>{
      if(host==='throws.example')throw new Error('fault of connect');
      // Nothing listens on port 1, so this connection fails after connect has answered.
      return host==='fails.example'?net.connect(1,'127.0.0.1'):server.connect();
    }
  });
  await open(tabs);
  assert.equal(proxies[0].bypass,'<-loopback>');
  for(const host of ['fault.example','throws.example','fails.example'])
    assert.equal(await ask(proxies[0].server,`CONNECT ${host}:443`),'HTTP/1.1 403 Forbidden',host);
  assert.equal((await open(tabs)).ok,true);
});

test('the gate tunnels port 443 of an address that surfaces lets through, and nothing else',async()=>{
  const {tabs,proxies}=world();
  await open(tabs);
  const proxy=proxies[0].server;
  assert.match(await ask(proxy,'CONNECT site.example:443'),/^HTTP\/1\.1 200/);
  for(const to of ['refused.example:443','site.example:9043','127.0.0.1:443','[::1]:443'])
    assert.equal(await ask(proxy,'CONNECT '+to),'HTTP/1.1 403 Forbidden',to);
  assert.equal(await ask(proxy,'GET http://site.example/'),'');
});

test('the context of a page that closed or crashed by itself is closed',async()=>{
  const {tabs,browsers}=world();
  const [closed,crashed]=[await open(tabs),await open(tabs)];
  await tabs.held(closed.tab).page.close();
  tabs.held(crashed.tab).cdp.send('Page.crash').catch(()=>{});
  await until(()=>browsers[0].contexts().length===0,'both contexts to close');
});

// The gate alone, over a stand-in for the browser that only takes the address of the proxy. No browser is started.
async function gateAlone(connect){
  let proxy;
  // Closing it says 'disconnected', as the browser does, so that tabs.close ends the gate.
  const browser=Object.assign(new EventEmitter(),{isConnected:()=>true,close:async()=>{browser.emit('disconnected')},
    newBrowserCDPSession:async()=>({on(){},send:async()=>{}}),
    newContext:async given=>{proxy=given.proxy;throw new Error('no context in a stand-in')}});
  const {tabs}=world({start:async()=>browser,connect});
  await open(tabs);
  return new URL(proxy.server);
}

test('a far server that ends first loses no byte for a client that reads slowly, in 60 reads of 2,000,000 bytes',async t=>{
  const size=2000000;
  const far=net.createServer(socket=>{socket.on('error',()=>{});socket.once('data',()=>socket.end(Buffer.alloc(size,1)))});
  await new Promise(resolve=>far.listen(0,'127.0.0.1',resolve));
  t.after(()=>far.close());
  const gate=await gateAlone(()=>net.connect(far.address().port,'127.0.0.1'));
  const read=()=>new Promise((resolve,reject)=>{
    let got=0,head=false;
    const socket=net.connect(Number(gate.port),gate.hostname,()=>socket.write('CONNECT site.example:443 HTTP/1.1\r\n\r\n'));
    socket.on('data',chunk=>{
      if(head)got+=chunk.length;
      else{head=true;got+=chunk.length-chunk.indexOf('\r\n\r\n')-4;socket.write('x')}
      socket.pause();setTimeout(()=>socket.resume(),20);
    });
    socket.on('error',reject);
    socket.on('close',()=>resolve(got));
  });
  const missing=[];
  for(let batch=0;batch<6;batch++)
    missing.push(...(await Promise.all(Array.from({length:10},read))).filter(got=>got!==size).map(got=>size-got));
  assert.deepEqual(missing,[]);
});

test('bytes that are no HTTP get no answer and the connection is closed',async()=>{
  const gate=await gateAlone(server.connect);
  for(const bytes of ['\x16\x03\x01\x00\x05hello','no request\r\n\r\n']){
    const answer=await new Promise((resolve,reject)=>{
      let got='';
      const socket=net.connect(Number(gate.port),gate.hostname,()=>socket.write(bytes,'latin1'));
      socket.setTimeout(5000,()=>{socket.destroy();reject(new Error('not closed'))});
      socket.on('data',chunk=>{got+=chunk});
      socket.on('error',()=>{});
      socket.on('close',()=>resolve(got));
    });
    assert.equal(answer,'');
  }
});

test('after a clean end of the far server, bytes the client sends later leave the gate with no socket of that connection',async t=>{
  const far=net.createServer(socket=>{socket.on('error',()=>{});socket.once('data',()=>socket.end('bye'))});
  await new Promise(resolve=>far.listen(0,'127.0.0.1',resolve));
  t.after(()=>far.close());
  const upstreams=[];
  const gate=await gateAlone(()=>{upstreams.push(net.connect(far.address().port,'127.0.0.1'));return upstreams.at(-1)});
  // The gate's side of a connection is a socket of this process whose local port is the gate's.
  const held=()=>process._getActiveHandles().filter(each=>each instanceof net.Socket&&each.localPort===Number(gate.port)).length;
  const client=net.connect({port:Number(gate.port),host:gate.hostname,allowHalfOpen:true},
    ()=>client.write('CONNECT site.example:443 HTTP/1.1\r\n\r\n'));
  t.after(()=>client.destroy());
  client.once('data',()=>{
    assert.equal(held(),1);
    client.write('x');
  });
  await new Promise((resolve,reject)=>{client.once('end',resolve);client.once('error',reject)});
  await sleep(300);
  client.end(Buffer.alloc(31));
  await sleep(1000);
  assert.equal(held(),0);
  assert.equal(upstreams[0].destroyed,true);
});
