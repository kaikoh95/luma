import {pageOperation} from './page.js'
import {beamAddress as safeURL} from './rules.js'

const native='com.kaikoh.luma_beam'
const session=new Map(),previews=new Map()
const grants=()=>chrome.storage.local.get(['profile','name','enabled'])
let port,connected=false,status='Disconnected',profile
const emit=(event,tab,value)=>{if(connected) port.postMessage({type:'event',event,tab,value})}
const fail=message=>{throw new Error(message)}
const pattern=u=>u.origin+'/*'
async function grant(url){
  if(!url || !await chrome.permissions.contains({origins:[pattern(url)]}))
    fail('Grant this site in the Beam extension before continuing.')
}
async function current(id){
  const allowed=session.get(id)
  if(!allowed) fail('This tab is no longer attached. Open a new Beam tab.')
  const tab=await chrome.tabs.get(id)
  if(tab.incognito) fail('Private browsing is unavailable in Beam.')
  return {tab,allowed}
}
async function page(id,op,input){
  const {tab,allowed}=await current(id),url=safeURL(tab.url)
  if(allowed.private && op!=='private') return {private:true}
  await grant(url)
  if(url.origin!==allowed.origin) fail('The tab left its assigned site. Continue in the browser.')
  if(tab.status==='loading') fail('The page is still loading. Inspect it again when it is ready.')
  try{
    const result=await chrome.scripting.executeScript({target:{tabId:id},func:pageOperation,args:[op,input??null]})
    return result[0]?.result
  }catch{fail('This page is blocked or changed. Continue in the browser.')}
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function settle(id){
  for(let i=0;i<24;i++){
    if((await chrome.tabs.get(id)).status==='complete') return
    await delay(100)
  }
}
async function command(message){
  const {op,tab:id}=message
  if(op==='open'){
    const url=safeURL(message.url)
    await grant(url)
    const tab=await chrome.tabs.create({url:url.href,active:false})
    session.set(tab.id,{origin:url.origin,private:false})
    return {id:tab.id,window:tab.windowId}
  }
  const {tab,allowed}=await current(id)
  if(op==='release'){
    await page(id,'private').catch(()=>{})
    session.delete(id)
    previews.delete(id)
    return true
  }
  if(op==='focus'){
    if(message.private){
      if(allowed.recording){
        await drain(id)
        await page(id,'stopRecord').catch(()=>{})
      }
      await page(id,'private').catch(()=>{})
      allowed.private=true
    }
    await chrome.windows.update(tab.windowId,{focused:true})
    await chrome.tabs.update(id,{active:true})
    return true
  }
  if(op==='resume'){
    allowed.private=false
    if(allowed.recording) await page(id,'record').catch(()=>{})
    return true
  }
  if(op==='inspect'){await settle(id);return page(id,'inspect')}
  if(op==='act'){
    const result=await page(id,'act',message)
    if(!result?.ok) fail(result?.error||'This page requires a private handoff.')
    return true
  }
  if(op==='record'){
    const result=await page(id,'record')
    if(result!==true) fail('Take over and choose a public page before recording.')
    allowed.recording=true
    allowed.recordURL=tab.url
    return true
  }
  if(op==='stopRecord'){
    allowed.recording=false
    const entries=await page(id,'stopRecord').catch(()=>[])
    for(const entry of Array.isArray(entries)?entries:[]) emit('step',id,entry)
    return true
  }
  fail('Unknown Beam action.')
}
let reconnect
async function connect(code,name){
  if(port && !code) return
  if(port){const prior=port;port=null;prior.disconnect()}
  clearTimeout(reconnect)
  const stored=await grants()
  if(!stored.enabled && !code) return
  profile=stored.profile||crypto.randomUUID()
  await chrome.storage.local.set({profile,name:name||stored.name||'Browser profile',enabled:true})
  const p=port=chrome.runtime.connectNative(native)
  p.onDisconnect.addListener(()=>{
    const failed=chrome.runtime.lastError?.message
    if(port!==p) return
    port=null
    connected=false
    if(failed && code && status==='Connecting to Luma…') status='Could not reach Luma. Keep the app open and check Beam setup.'
    else if(status==='Connected') status='Luma app disconnected. Reconnecting when available.'
    if(!code) reconnect=setTimeout(()=>connect(),5000)
  })
  p.onMessage.addListener(async message=>{
    if(port!==p) return
    if(message.type==='hello'){connected=true;code=undefined;status='Connected';return}
    if(message.type==='error'){
      status=message.message
      await chrome.storage.local.set({enabled:false})
      return
    }
    if(message.type==='revoke' || message.type==='disconnect'){
      status=message.type==='revoke'?'Connection revoked. Pair Beam again in Luma.':'Disconnected by Luma.'
      if(message.type==='revoke') session.clear()
      await chrome.storage.local.set({enabled:false})
      port=null
      connected=false
      p.disconnect()
      return
    }
    if(message.type!=='command' || !connected) return
    let result
    try{result={status:'ok',value:await command(message)}}
    catch(error){result={status:'failed',error:error.message}}
    if(port===p) p.postMessage({type:'result',id:message.id,...result})
  })
  status='Connecting to Luma…'
  p.postMessage({type:'hello',profile,code,name:name||stored.name||'Browser profile'})
}
async function drain(id){
  const entries=await page(id,'drain').catch(()=>[])
  for(const entry of Array.isArray(entries)?entries:[]) emit('step',id,entry)
}
chrome.tabs.onRemoved.addListener(id=>{if(session.delete(id)) emit('closed',id)})
chrome.tabs.onReplaced.addListener((added,removed)=>{if(session.delete(removed)) emit('closed',removed)})
chrome.tabs.onUpdated.addListener((id,change)=>{
  const allowed=session.get(id)
  if(!allowed) return
  if(change.status==='loading' || change.url){previews.delete(id);emit('changed',id)}
  if(change.status==='complete' && allowed.recording && !allowed.private){
    chrome.tabs.get(id).then(tab=>{
      const url=safeURL(tab.url)
      if(url && allowed.origin===url.origin && url.href!==allowed.recordURL){
        emit('step',id,{op:'visit',url:url.href})
        allowed.recordURL=url.href
      }
      return page(id,'record')
    }).catch(()=>{})
  }
})
chrome.permissions.onRemoved.addListener(()=>{for(const id of session.keys()) emit('changed',id)})
chrome.alarms.create('reconnect',{periodInMinutes:.5})
chrome.alarms.onAlarm.addListener(()=>connect())
setInterval(()=>{for(const [id,entry] of session) if(entry.recording && !entry.private) void drain(id)},250)
chrome.runtime.onMessage.addListener((request,sender,respond)=>{
  if(sender.id!==chrome.runtime.id) return
  if(request.op==='recordingStep'){
    const id=sender.tab?.id,assignment=session.get(id),source=safeURL(sender.url)
    if(sender.frameId===0 && assignment?.recording && !assignment.private && source?.origin===assignment.origin)
      emit('step',id,request.value)
    return
  }
  if(sender.url!==chrome.runtime.getURL('popup.html')) return
  ;(async()=>{
    if(request.op==='status') return {status,connected}
    if(request.op==='connect'){
      if(!/^\d{8}$/.test(request.code)) fail('Enter the eight-digit code displayed by the Luma app.')
      await connect(request.code,request.name?.slice(0,40))
      return {status}
    }
    if(request.op==='disconnect'){
      await chrome.storage.local.set({enabled:false})
      const prior=port
      port=null
      prior?.disconnect()
      connected=false
      clearTimeout(reconnect)
      status='Disconnected'
      return {status}
    }
    if(request.op==='preview'){
      const {tab,allowed}=await current(request.tab)
      if(!connected || allowed.private || !tab.active) fail('Open the assigned Beam tab before sharing a preview.')
      const checked=await page(tab.id,'preview')
      if(!checked?.safe) fail('Preview is unavailable on this private or changing page.')
      let bitmap
      try{
        const active=async()=>{
          const [visible]=await chrome.tabs.query({windowId:tab.windowId,active:true})
          if(visible?.id!==tab.id || visible.url!==tab.url || allowed.private)
            fail('The active tab changed. Open the Beam menu again.')
        }
        const grab=()=>chrome.tabs.captureVisibleTab(tab.windowId,{format:'jpeg',quality:44})
        let image
        await active()
        try{image=await grab()}catch(error){
          if(!/readback failed/i.test(error.message)) throw error
          await delay(560)
          await active()
          image=await grab()
        }
        await active()
        bitmap=await createImageBitmap(await (await fetch(image)).blob())
        for(const width of [360,280,200]){
          const canvas=new OffscreenCanvas(width,Math.round(width*bitmap.height/bitmap.width))
          const ctx=canvas.getContext('2d')
          ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
          ctx.fillStyle='#47484b'
          for(const rect of checked.masks){
            const left=rect.x*canvas.width,top=rect.y*canvas.height
            ctx.fillRect(left-3,top-3,rect.width*canvas.width+6,rect.height*canvas.height+6)
          }
          const blob=await canvas.convertToBlob({type:'image/jpeg',quality:.38})
          if(blob.size<=6900){
            const bytes=new Uint8Array(await blob.arrayBuffer()),image=btoa(String.fromCharCode(...bytes))
            const id=crypto.randomUUID()
            previews.clear()
            previews.set(tab.id,{id,image,url:tab.url,until:Date.now()+20000})
            return {id,image}
          }
        }
        fail('This page did not fit the preview limit.')
      }finally{bitmap?.close()}
    }
    if(request.op==='publish'){
      const {tab,allowed}=await current(request.tab),draft=previews.get(tab.id)
      previews.delete(tab.id)
      if(!draft || draft.id!==request.id || draft.until<Date.now() || draft.url!==tab.url ||
        !tab.active || allowed.private || !connected) fail('The preview expired or the tab changed. Review a fresh preview.')
      const checked=await page(tab.id,'preview')
      if(!checked?.safe) fail('The tab changed before the preview could be sent.')
      emit('frame',request.tab,draft.image)
      return {status:'Preview sent to Luma.'}
    }
  })().then(respond,error=>respond({error:error.message}))
  return true
})
void connect()
