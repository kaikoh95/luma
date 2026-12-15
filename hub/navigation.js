// Match installed names, including unambiguous abbreviations, without a table of sites or Mac apps.
const words = name=>name.toLowerCase().normalize('NFKC').replace(/\.app$/,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim()
export function matchApp(name,names=[]) {
  if(typeof name!=='string' || /[\/\\\r\n]/.test(name)) return
  const key=words(name)
  if(!key) return
  const exact=names.find(n=>n.toLowerCase()===name.toLowerCase())
  if(exact) return exact
  const matches=names.filter(n=>{
    const full=words(n), parts=full.split(' ')
    const acronym=parts.slice(0,-1).map(w=>w[0]).join('')
    return full===key || full.endsWith(' '+key) ||
      (acronym.length>1 && key===acronym+' '+parts.at(-1))
  })
  return matches.length===1?matches[0]:undefined
}
export function webURL(raw) {
  if(typeof raw!=='string'|| raw.length>1800 || /[\s\\\p{C}]/u.test(raw) || !/^https:\/\//i.test(raw)) return
  try {
    const url=new URL(raw)
    if(url.username || url.password || !url.hostname || url.protocol!=='https:') return
    return url.href
  } catch {return}
}
export function explicitURL(message) {
  const literal=message.match(/(?:^|\s)((?:https?:\/\/|www\.)[^\s]+)/i) ||
    message.match(/(?:^|\s)((?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?:\/[^\s]*)?)(?=$|\s)/iu)
  if(!literal) return
  return /^https?:\/\//i.test(literal[1])?literal[1]:'https://'+literal[1]
}
function mentions(message,browsers=[]){
  const lower=' '+words(message.replace(/(?:https?:\/\/|www\.)\S+|(?:[\p{L}\d-]+\.)+[\p{L}]{2,}\S*/giu,' '))+' '
  return browsers.filter(n=>{
    if(lower.includes(' '+words(n)+' ')) return true
    const tail=words(n).split(' ').at(-1)
    return tail.length>2 && tail!=='browser' && lower.includes(' '+tail+' ') && matchApp(tail,browsers)===n
  })
}
export function browserMention(message,browsers=[]) {
  const selected=mentions(message,browsers)
  if(selected.length===1) return selected[0]
}
export function multipleDestinations(message,device) {
  return mentions(message,device.browsers).length>1
}
export function wantsNavigation(message,device){
  const browser=browserMention(message,device.browsers)
  const web=/\b(?:website|homepage|site|browser|webpage|web page|visit|go to|browse to|take me to|navigate to|look up|search for)\b/i.test(message)
  return !!(web || (browser && /\b(?:open|launch|show|load|in|using|with|head to|find)\b/i.test(message)) || explicitURL(message))
}
export function directNavigation(message,device){
  const url=explicitURL(message)
  const browser=browserMention(message,device.browsers)
  if(!url || !/^(open|visit|go to|launch|browse|take me to|navigate to|load|https?:|www\.)/i.test(message)) return
  if(browser) {
    const address=message.split(/\s+/).find(s=>s===url || 'https://'+s===url)
    if(!address) return
    const remainder=message.replace(address,' ').replace(/\b(?:open|in|with|using|visit|take me to|launch|load|and|then|go to|browse to|navigate to|the|please)\b/gi,' ').replace(/\s+/g,' ').trim()
    if(matchApp(remainder,device.browsers)===browser) return ['browse',JSON.stringify({browser,url})]
    return
  }
  if(/^(?:open |visit |go to |browse to |load |take me to |navigate to )?\S+$/i.test(message)) return ['open_url',url]
}
export function modelNavigation(result,message,device,validate) {
  if(result?.question?.trim() || !(result?.url || result?.value)) return {reply:result?.question||'Which website should I open?',job:null}
  const raw=explicitURL(message) || result?.url || result?.value
  const browser=browserMention(message,device.browsers)
  if(!raw || typeof raw!=='string') return {reply:result?.question||'Which HTTPS address should I open?',job:null}
  if(!webURL(raw)) return {reply:'I need a complete HTTPS address without embedded credentials.',job:null}
  if(browser) return validate('browse',JSON.stringify({browser,url:raw}),device)
  // A model cannot choose a named browser the person didn't ask for.
  return validate('open_url',raw,device)
}
