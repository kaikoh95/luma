import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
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
function page(url,plain,host,res){
  log.push({host,path:url,plain});
  if(plain){res.writeHead(404).end();return}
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
  return {
    args:[`--host-resolver-rules=MAP * 127.0.0.1:${port}`,'--ignore-certificate-errors'],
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

// Tabs over a browser of their own, with the started browsers kept for the test to look at.
function world(){
  const browsers=[];
  let n=0;
  const tabs=createTabs({surfaces,device:'device_fixture',newId:prefix=>prefix+(++n),
    start:async()=>{const browser=await startChromium({args:server.args});browsers.push(browser);return browser}});
  opened.push(tabs);
  return {tabs,browsers};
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
  const {tabs,browsers}=world();
  const {tab}=await open(tabs);
  const ids=(await processes(browsers[0])).map(each=>each.id);
  assert.ok(ids.length>1&&ids.every(alive));
  await tabs.close();
  assert.equal(browsers[0].isConnected(),false);
  assert.equal(tabs.held(tab).live(),false);
  await until(()=>!ids.some(alive),'every process of the browser to end');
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
