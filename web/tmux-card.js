// Receipts live only in the client that received an exact turn result.
// Never recognize a card by its wording, a model label or stored transcript.
export function tmuxReceipt(session,result){
  if(!session?.chatId || !session.turnId || typeof session.target!=='string' || !session.target ||
    result?.job || result?.engine?.type!=='observation' || result.engine.name!=='tmux') return
  const turn={chatId:session.chatId,turnId:session.turnId,target:session.target}
  if(session.state==='failed' && result.tmux?.access===true && session.target!=='mac') return {...turn,access:true}
  if(result.failed || session.state!=='complete') return
  if(result.tmux?.created===true) return {...turn,created:true}
  const {total,attached,checkedAt,filter}=result.tmux||{}
  if(!Number.isSafeInteger(total) || !Number.isSafeInteger(attached) || attached<0 || attached>total ||
    !['all','attached','detached'].includes(filter) || typeof checkedAt!=='string' ||
    !Number.isFinite(Date.parse(checkedAt))) return
  return {...turn,total,attached,checkedAt,filter}
}

// A legacy prompt may have returned names in the text body. Keep them out
// of local history and the synced transcript, including on reconnect.
export function chatReply(result,text){
  if(result?.engine?.type==='observation' && result.engine.name==='tmux' && text?.includes('\n• '))
    return 'Session details omitted. Ask for a fresh check.'
  return text
}

const mounted=new WeakMap()
function el(tag,text){
  const element=document.createElement(tag)
  if(text!==undefined) element.textContent=text
  return element
}
export function tmuxCard(body,receipt,open){
  if(!body) return
  const old=mounted.get(body)
  if(old && receipt===old.receipt && old.card.isConnected) return
  if(old){
    old.card.remove()
    body.hidden=false
    mounted.delete(body)
  }
  if(!receipt) return
  if(receipt.access || receipt.created){
    // Navigation only. A separate explicit request opens the screen.
    const card=el('div'),button=el('button',receipt.created?'Open sessions':'Review access in Advanced')
    card.className='tmux-card'
    button.type='button'
    button.onclick=()=>open(button)
    card.append(button)
    body.after(card)
    mounted.set(body,{receipt,card})
    return
  }
  const {total,attached,filter,checkedAt}=receipt
  const card=el('section'),head=el('div'),list=el('dl'),foot=el('div')
  card.className='tmux-card'
  card.setAttribute('aria-label','tmux session summary')
  head.append(el('strong','tmux sessions'),el('span',filter==='all'?'Default server':filter==='attached'?'Attached only':'Detached only'))
  const counts=filter==='all'?[['Total',total],['Attached',attached],['Detached',total-attached]]:
    [[filter==='attached'?'Attached':'Detached',total]]
  for(const [label,count] of counts){
    const group=el('div')
    group.append(el('dt',label),el('dd',count.toLocaleString()))
    list.append(group)
  }
  const stamp=new Date(checkedAt)
  const time=el('time','Checked '+stamp.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}))
  time.dateTime=checkedAt
  time.title=stamp.toLocaleString()
  const button=el('button','Open sessions')
  button.type='button'
  button.title='View sessions in Advanced'
  button.onclick=()=>open(button)
  foot.append(time,button)
  card.append(head,list,foot)
  body.hidden=true
  body.after(card)
  mounted.set(body,{receipt,card})
}

// Paint a placeholder while the lazy view itself is in flight. An old
// import can finish after another machine has claimed the same mount.
export async function loadSessionView(host,signal){
  const slot=document.createElement('div')
  slot.className='luma-skeleton sv-loading'
  slot.setAttribute('role','status')
  slot.setAttribute('aria-label','Loading tmux sessions')
  const clear=()=>slot.remove()
  host.append(slot)
  signal.addEventListener('abort',clear,{once:true})
  try{return await import('/session-view.js')}
  finally{
    signal.removeEventListener('abort',clear)
    clear()
  }
}
