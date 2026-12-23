// Contract M: the one way back from a provider inside a run. A capability lives in this closure and nowhere else, so
// it can reach no entry, log or result, and a restart ends every one of them. It is made for one launch: over() reads
// the journal and says that the launch is settled, after which the process that still holds it is nobody.
export function createBridge({random}){
  const open=new Map()   // capability -> {run, epoch, connection, peer: null until the first one presents it}

  return {
    open({run,epoch,connection,over=()=>false}){
      const capability=random(32).toString('base64url')
      open.set(capability,{run,epoch,connection,over,peer:null})
      return {capability}
    },
    find(capability,peer){
      let held=open.get(capability)
      if(held?.over()) held=void open.delete(capability)
      // A peer that could not be placed (null) could not be told from the next one, so it binds nothing.
      if(held && peer) held.peer??={pid:peer.pid,path:peer.path}
      return held && peer && held.peer.pid===peer.pid && held.peer.path===peer.path
        ? {ok:true,run:held.run} : {ok:false,code:'not_connected',at:null,entries:[]}
    },
    // which is one of {run}, {connection} or {epoch}. {epoch} is the new one: what was issued before it ends.
    close(which,reason){
      const closes='run' in which ? held=>held.run===which.run
        : 'connection' in which ? held=>held.connection===which.connection
          : held=>held.epoch<which.epoch
      const runs=new Set()
      for(const [capability,held] of open)
        if(closes(held)){ open.delete(capability); runs.add(held.run) }
      return [...runs]
    }
  }
}
