// Contract 4C, AUTHORITY: what the portal's record says, kept so that it holds while the portal cannot be reached.
// It is the port authority of the gate and of hub/connections.js.
export function createAuthority({portal,record,tombstones,workspace}){
  let read=!portal

  const buried=connection=>({id:'tombstone.'+connection,connection,to:'ended',reason:'owner',at:null})

  async function refresh(){
    if(!portal) return {ok:true}
    let there
    try{ there=await portal.read({workspace}) }
    catch(error){
      if(error.message!=='portal_offline') throw error
      return {ok:false,code:'portal_offline'}
    }
    if(there.epoch>record.epoch){
      record.update({phase:'retired'})
      return {ok:false,code:'coordinator_offline'}
    }
    // The tombstones first: a process that ends between the two writes still ends these at its next start.
    tombstones.add([...there.tombstones,...there.pending.filter(row=>row.to==='ended').map(row=>row.connection)])
    record.update({pending:there.pending,portalRead:Date.now()})
    read=true
    const named=new Set(there.tombstones)
    for(const connection of tombstones.list().filter(connection=>!named.has(connection))){
      // An end that the portal did not hear is one it does not name, so the next refresh sends it again.
      try{ await portal.end({workspace,connection}) }catch{}
    }
    return {ok:true}
  }

  async function confirm(view){
    if(!portal) return
    const ids=record.pending
      .filter(row=>view.setting('revocation.'+row.id)!=null || !view.connection(row.connection))
      .map(row=>row.id)
    if(!ids.length) return
    // A failure leaves the rows for the next time.
    try{ await portal.applied({workspace,ids}) }catch{ return }
    // Read again: a refresh may have changed the rows meanwhile.
    record.update({pending:record.pending.filter(row=>!ids.includes(row.id))})
  }

  return Object.freeze({
    epoch:()=>record.epoch,
    revocations:()=>[...tombstones.list().map(buried),...record.pending],
    refresh,
    confirm,
    known:()=>read
  })
}
