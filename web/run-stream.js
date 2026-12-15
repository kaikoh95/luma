// One foreground read at a time. The coordinator holds this read until an
// update or heartbeat. This works through the same authenticated encrypted
// relay, paired Mac connection and local API as the rest of chat.
const running=state=>state==='running' || state==='queued'
const natural=n=>Number.isSafeInteger(n) && n>=0
const kinds=new Set(['progress','tool','job','terminal'])
function merge(previous,reply,reader){
  const {session,events,cursor,ended}=reply||{}
  if(session?.chatId!==reader.chatId || session?.turnId!==reader.turnId ||
     !session.agent?.live || session.agent.serial!==cursor || !natural(cursor) ||
     !Array.isArray(events) || events.length>128 || ended!==!running(session.state)) return
  let last=-1
  const recent=new Map(previous.map(event=>[event.seq,event]))
  for(const event of events){
    const {seq,kind,state,text,target}=event||{}
    if(!natural(seq) || seq<=last || seq>cursor || typeof text!=='string' || text.length>220 ||
       /[\p{C}]/u.test(text) || !kinds.has(kind) || typeof state!=='string' ||
       (target!==undefined && typeof target!=='string')) return
    recent.set(seq,{seq,kind,state,text,...(target?{target}:{})})
    last=seq
  }
  return {session,events:[...recent.values()].slice(-8),cursor,ended}
}

export function runStream({read,update,finish,interval=250}){
  let active
  const release=reader=>{
    clearTimeout(reader.timer)
    reader.cancel?.abort()
    reader.cancel=null
  }
  function stop(){
    if(!active) return
    const old=active
    active=null
    release(old)
    document.removeEventListener('visibilitychange',visibility)
    window.removeEventListener('pagehide',hide)
    window.removeEventListener('pageshow',visibility)
  }
  function hide(){if(active) release(active)}
  function visibility(){
    if(document.hidden) return hide()
    if(active && !active.done && !active.cancel) schedule(active,0)
  }
  function schedule(reader,ms){
    if(reader!==active || reader.done || document.hidden) return
    clearTimeout(reader.timer)
    reader.timer=setTimeout(()=>watch(reader),ms)
  }
  async function watch(reader){
    if(reader!==active || reader.done || reader.cancel || document.hidden) return
    const cancel=reader.cancel=new AbortController()
    const valid=()=>reader===active && reader.cancel===cancel && !document.hidden
    const deadline=setTimeout(()=>cancel.abort(),17000)
    const start=performance.now()
    let wait=0,payload
    try{
      const {chatId,turnId,cursor:after}=reader
      const response=await read({op:'watch',chatId,turnId,after},cancel.signal)
      if(!valid() || cancel.signal.aborted) return
      payload=merge(reader.events,response,reader)
      if(!payload) throw new Error('Invalid run update')
      reader.failures=0
      // A more recent normal state read may have overtaken this packet.
      if(payload.cursor<reader.floor || (reader.sent && reader.cursor===payload.cursor && !payload.ended)) return
      reader.cursor=reader.floor=payload.cursor
      reader.events=payload.events
      reader.sent=true
      reader.done=payload.ended
      update(payload)
      if(reader.done && valid()) finish?.(payload)
    }catch(error){
      if(!valid()) return
      if([400,401,403,404,410].includes(error.status)){
        // Normal state sync owns revocation and recovery. Never dispatch an
        // action, append to transcript, or retry the user's original turn.
        reader.done=true
        reader.events=[]
        return
      }
      wait=error.status===429?15000:Math.min(12000,500*2**Math.min(5,reader.failures++))
    }finally{
      clearTimeout(deadline)
      if(valid()){
        reader.cancel=null
        schedule(reader,Math.max(wait,interval-(performance.now()-start)))
      }
    }
  }
  function follow(session){
    if(!session?.agent?.live || !session.chatId || !session.turnId ||
       !natural(session.agent.serial) || !running(session.state)) return stop()
    if(active && active.chatId===session.chatId && active.turnId===session.turnId){
      active.floor=Math.max(active.floor,session.agent.serial)
      return
    }
    stop()
    active={chatId:session.chatId,turnId:session.turnId,cursor:0,floor:session.agent.serial,
      events:[],cancel:null,done:false,sent:false,failures:0}
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pagehide',hide)
    window.addEventListener('pageshow',visibility)
    schedule(active,0)
  }
  return {follow,stop}
}
