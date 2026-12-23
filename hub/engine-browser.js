// The real tab of step 3: tabs in a browser that Luma starts itself, each bound to a handle and a generation,
// and no page of that browser reaches a surface of Luma. It never attaches to the person's browser and it presses
// nothing.
import {createTab} from './engine-tab.js';

const environment=['HOME','PATH','USER','LANG','LC_ALL','TMPDIR','SystemRoot','WINDIR','USERPROFILE',
  'LOCALAPPDATA','TEMP','TMP'];

export async function startChromium({args=[],executablePath}={}){
  const {chromium}=await import('playwright-core');
  return chromium.launch({headless:true,chromiumSandbox:true,timeout:15000,args,executablePath,
    env:Object.fromEntries(environment.filter(name=>process.env[name]!==undefined).map(name=>[name,process.env[name]]))});
}

const no=code=>({ok:false,code});
const ignore=()=>{};

export function createTabs({start,surfaces,newId,device}){
  const held=new Map(),ends=new Set();
  let running=null,closing=null;

  // One Fetch session of the whole browser. A session of one page does not see a new window, and route() does not
  // see the second request of a redirect.
  async function guard(browser){
    const session=await browser.newBrowserCDPSession();
    session.on('Fetch.requestPaused',({requestId,request})=>{
      let allowed=false;
      try{allowed=/^(data|blob):/i.test(request.url)||surfaces.address(request.url).ok===true}catch{/* refused */}
      // The page may have gone before the reply.
      session.send(allowed?'Fetch.continueRequest':'Fetch.failRequest',
        allowed?{requestId}:{requestId,errorReason:'BlockedByClient'}).catch(ignore);
    });
    await session.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  }

  // One browser for all tabs, and a new one only after the last has gone.
  function guarded(){
    if(running)return running;
    const starting=(async()=>{
      const browser=await start();
      try{await guard(browser)}catch(error){await browser.close().catch(ignore);throw error}
      browser.once('disconnected',()=>{
        if(running===starting)running=null;
        ends.forEach(end=>end());
      });
      return browser;
    })();
    running=starting;
    starting.catch(()=>{if(running===starting)running=null});
    return starting;
  }

  async function open({address,workspace,actor}){
    if(closing)return no('busy');
    const asked=surfaces.address(address);
    if(!asked.ok)return no(asked.code);
    let context,lease=null,gone=false;
    const end=()=>{
      if(gone)return;
      gone=true;
      ends.delete(end);
      lease?.close();
    };
    const drop=async code=>{ends.delete(end);await context?.close().catch(ignore);return no(code)};
    try{
      const browser=await guarded();
      context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',
        viewport:{width:1280,height:800},permissions:[]});
      const page=await context.newPage();
      context.on('page',other=>{if(other!==page)other.close().catch(ignore)});
      page.on('framenavigated',frame=>{if(frame===page.mainFrame())lease?.navigate()});
      page.on('close',end);
      page.on('crash',end);
      ends.add(end);
      page.on('dialog',dialog=>dialog.dismiss().catch(ignore));
      page.on('download',download=>download.cancel().catch(ignore));
      const cdp=await context.newCDPSession(page);
      await page.goto(address,{waitUntil:'domcontentloaded',timeout:15000});
      if(!surfaces.address(page.url()).ok)return await drop('unsupported');
      if(gone||closing||!browser.isConnected())return await drop('busy');
      const handle=newId('tab_'),owner=structuredClone(actor);
      lease=createTab({workspace,actor:owner,device,profile:newId('profile_'),handle});
      held.set(handle,Object.freeze({handle,page,cdp,lease,workspace,actor:owner,
        address:()=>page.url(),live:()=>!gone}));
      return {ok:true,tab:handle,revision:lease.target().generation,address:page.url()};
    }catch(error){
      return await drop(String(error?.message).includes('ERR_BLOCKED_BY_CLIENT')?'unsupported':'busy');
    }
  }

  return Object.freeze({
    open,
    held:handle=>held.get(handle)??null,
    takeover(handle,by){
      const tab=held.get(handle);
      if(!tab)return no('not_found');
      const taken=tab.lease.takeover(by);
      return taken.ok?{ok:true,revision:tab.lease.target().generation}:no(taken.code);
    },
    show(handle){
      const tab=held.get(handle);
      return tab?{address:tab.address(),revision:tab.lease.target().generation,live:tab.live()}:null;
    },
    close(){
      closing??=(async()=>{
        ends.forEach(end=>end());
        const browser=await running?.catch(()=>null);
        await browser?.close().catch(ignore);
      })();
      return closing;
    }
  });
}
