// Stands in for the app that carries a paired connection (Contract 4C).
import {randomUUID} from 'node:crypto'
import {checkProof} from '../../hub/engine-fence.js'

const offline=()=>({ok:false,code:'coordinator_offline'})

export function carrier({root,workspace,fence}){
  // The highest epoch that passed, and the key that held it.
  let seen={epoch:0,key:null}

  async function passes(host){
    const asked={nonce:randomUUID(),to:'carrier'}
    let answer
    try{ answer=await host.prove({...asked}) }catch{ return false }
    const {proof,statement}=answer??{}
    if(!checkProof({...asked,proof,statement,root,workspace,atLeast:seen.epoch})) return false
    if(statement.epoch===seen.epoch && seen.key!==null && statement.key!==seen.key) return false
    seen={epoch:statement.epoch,key:statement.key}
    return true
  }

  return {
    async call(host,fn){
      if(!fence) return {...await fn(),told:false}
      return await passes(host)?fn():offline()
    }
  }
}
