// What stays apart: the data rule of Contract Q over the item rows of Contract J. A pure part: it reads the view it
// is given and writes nothing. Who has which right is access's to say.
import {fromConnection} from './engine-contract.js'

// The connection that a REF stands for, or null.
const connectionOf=ref=>ref.origin!=='none'?ref.origin.connection:ref.kind==='connection'?ref.id:null

// A row of a member or of another connection, or a chat that is a member's, a device's or a web link's. A connection
// owns what it wrote, except a saved note, and what it asked for. The owner's own chats name no ownerOfChat. A REF does
// not tell a phone from another paired device, nor a verified web workspace from an unverified link, so every chat that
// names one of either is kept from a connection.
function anothers(item,connection){
  if(item.author.kind==='member') return true
  if(item.kind!=='note' && item.author.kind==='connection' && item.author.id!==connection) return true
  if(['schedule','automation','goal'].includes(item.kind) && item.body.requester){
    const asked=connectionOf(item.body.requester)
    if(asked!==null && asked!==connection) return true
  }
  const chat=item.ownerOfChat
  if(chat==='none') return false
  if(chat.account!==item.account || chat.kind==='device' || chat.kind==='web') return true
  const held=connectionOf(chat)
  return held!==null && held!==connection
}

export function createIsolation({access}){
  function refuses(view,requester,item,readers){
    if(!item) return true
    const connected=fromConnection(requester), connection=connected?requester.origin.connection:null
    if(item.account!==requester.account.id) return true
    // A Universe row is its own Universe. Any other row that names one is bound by that row too.
    const universe=item.kind==='universe'?item.id:item.universe
    const bound=universe==='none'?[item]:[item,view.row('universes',universe)]
    if(!bound.every(row=>row?.status==='known')) return true
    if(connected && bound.some(row=>row.withheld!==false)) return true
    if(item.draftOf!=='none' && connection!==item.draftOf){
      const shownTheCard=!connected && (requester.kind==='coordinator' || requester.kind==='web') &&
        requester.account.standing==='owner'
      if(!shownTheCard) return true
    }
    if(connected && anothers(item,connection)) return true
    for(const {restrictedTo:only} of bound){
      if(only!=='none' && (connected || only.length===0 || !readers.every(machine=>only.includes(machine)))) return true
    }
    if(universe==='none') return false
    const held=access.rights(view,requester).universes
    return held!=='all' && !held.has(universe)
  }
  return {mayRead(view,requester,item,readers){ return refuses(view,requester,item,readers)?'not_found':true }}
}
