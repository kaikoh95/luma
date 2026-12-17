const $=id=>document.getElementById(id)
const send=(op,values={})=>chrome.runtime.sendMessage({op,...values})
const notice=value=>{$('status').textContent=value}
async function status(){
  const state=await send('status')
  $('connect').hidden=state.connected
  $('connected').hidden=!state.connected
  notice(state.status)
}
$('connect').addEventListener('submit',async event=>{
  event.preventDefault()
  const out=await send('connect',{code:$('code').value,name:$('name').value})
  $('code').value=''
  notice(out.error||out.status)
})
$('grant').addEventListener('submit',async event=>{
  event.preventDefault()
  try{
    const url=new URL($('site').value)
    if(url.protocol!=='https:' || url.username || url.password || url.port) throw Error()
    const granted=await chrome.permissions.request({origins:[url.origin+'/*']})
    notice(granted?'Site access granted. Return to Luma.':'Site access was not granted.')
  }catch{notice('Enter the HTTPS site address.')}
})
let draft
$('preview').addEventListener('click',async()=>{
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  const out=await send('preview',{tab:tab.id})
  if(out.error) return notice(out.error)
  draft={tab:tab.id,id:out.id}
  $('image').src='data:image/jpeg;base64,'+out.image
  $('image').hidden=false
  $('publish').hidden=false
  notice('Check the image for private content before sharing it.')
})
$('publish').addEventListener('click',async()=>{
  if(!draft) return
  const out=await send('publish',draft)
  draft=null
  $('image').removeAttribute('src')
  $('image').hidden=true
  $('publish').hidden=true
  notice(out.error||out.status)
})
$('disconnect').addEventListener('click',async()=>{await send('disconnect');await status()})
await status()
setInterval(async()=>{
  const state=await send('status')
  if($('connect').hidden!==state.connected) await status()
  else if(!state.connected && $('status').textContent==='Connecting to Luma…' && state.status!==$('status').textContent) notice(state.status)
},350)
