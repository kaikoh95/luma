// The portal's record of Contract 4C, simulated in one file, so that it outlives the process that asked it.
import {randomUUID} from 'node:crypto'
import {closeSync,existsSync,fsyncSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import path from 'node:path'
import {hostKeys,sign} from '../../hub/engine-fence.js'

const yes=()=>({ok:true})
const no=code=>({ok:false,code})
const same=(a,b)=>a?.machine===b?.machine && a?.key===b?.key

function flushed(file,text){
  const open=openSync(file,'w',0o600)
  try{ writeFileSync(open,text); fsyncSync(open) }finally{ closeSync(open) }
}

export function portal({workspace,fence,clock,file}){
  let offline=false
  const read=()=>JSON.parse(readFileSync(file,'utf8'))
  // Written beside and renamed, so that a child that is ended in the middle leaves the record as it was.
  function write(state){
    flushed(file+'.next',JSON.stringify(state))
    renameSync(file+'.next',file)
    // Windows opens no folder for a flush.
    if(process.platform==='win32') return
    const folder=openSync(path.dirname(file),'r')
    try{ fsyncSync(folder) }finally{ closeSync(folder) }
  }

  if(!existsSync(file)){
    const {publicKey,privateKey}=hostKeys()
    write({workspace,root:publicKey,key:privateKey.toString('base64'),epoch:0,host:null,statement:null,
      tombstones:[],pending:[],applied:[],transfers:{}})
  }

  // One call of the port: it reads the record, and writes it where the call changed it.
  async function call(asked,change){
    if(offline) throw new Error('portal_offline')
    const state=read()
    if(asked!==state.workspace) throw new Error('foreign_workspace')
    const before=JSON.stringify(state)
    const answer=change(state)
    if(JSON.stringify(state)!==before) write(state)
    return answer
  }
  const transfer=(state,id)=>Object.hasOwn(state.transfers,id)?state.transfers[id]:null
  const bury=(state,connection)=>{ if(!state.tombstones.includes(connection)) state.tombstones.push(connection) }

  return {
    root:read().root,

    read:({workspace})=>call(workspace,({epoch,host,statement,tombstones,pending})=>
      ({epoch,host,statement,tombstones,pending})),

    open:({workspace,transfer:id,kind,from,destination})=>call(workspace,state=>{
      const values={kind,from,destination:{machine:destination.machine,key:destination.key}}
      const known=transfer(state,id)
      // One that was aborted before it was opened holds no values yet, and stays aborted.
      if(known?.values) return JSON.stringify(known.values)===JSON.stringify(values)?yes():no('transfer_used')
      state.transfers[id]={...known,values}
      return yes()
    }),

    promote:({workspace,transfer:id,from,to,destination})=>call(workspace,state=>{
      const known=transfer(state,id)
      if(!known) return no('transfer_unknown')
      if(known.aborted) return no('transfer_aborted')
      const {values,taken}=known
      if(!same(values.destination,destination)) return no('transfer_used')
      if(taken) return taken.from===from && taken.answer.epoch===to?taken.answer:no('transfer_used')
      if(state.epoch!==from) return no('epoch_moved')
      if(values.from!==from) return no('transfer_used')
      if(!Number.isSafeInteger(to) || to<=from) return no('epoch_moved')
      const statement=fence?sign({workspace,epoch:to,...values.destination},Buffer.from(state.key,'base64')):null
      Object.assign(state,{epoch:to,host:values.destination,statement})
      known.taken={from,answer:{ok:true,epoch:to,statement}}
      return known.taken.answer
    }),

    abort:({workspace,transfer:id})=>call(workspace,state=>{
      const known=transfer(state,id)
      if(known?.taken) return no('transfer_promoted')
      state.transfers[id]={...known,aborted:true}
      return yes()
    }),

    end:({workspace,connection})=>call(workspace,state=>{
      bury(state,connection)
      return yes()
    }),

    applied:({workspace,ids,epoch})=>call(workspace,state=>{
      // A host that was replaced must not clear what the newest one has not applied.
      if(!Number.isSafeInteger(epoch) || epoch<state.epoch) return no('epoch_moved')
      for(const row of state.pending.filter(row=>ids.includes(row.id))){
        if(row.to==='ended') bury(state,row.connection)
        state.applied.push(row.connection)
      }
      state.pending=state.pending.filter(row=>!ids.includes(row.id))
      return yes()
    }),

    // What the owner does at the portal, whether or not a host can reach it.
    disconnect(connection,{to='ended',reason='owner'}={}){
      const state=read()
      const row={id:randomUUID(),connection,to,reason,at:clock.now()}
      state.pending.push(row)
      if(to==='ended') bury(state,connection)
      write(state)
      return row
    },

    state(connection){
      const {pending,applied,tombstones}=read()
      if(pending.some(row=>row.connection===connection)) return 'not yet reached'
      return applied.includes(connection) || tombstones.includes(connection)?'applied':'none'
    },

    cut(){ offline=true },
    join(){ offline=false }
  }
}
