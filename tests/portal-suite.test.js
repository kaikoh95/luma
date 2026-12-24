// Contract 5.27, part 4: the suite itself. It runs over a memory record that keeps every rule, over the simulated portal,
// and over memory records with one rule broken each. Every value is made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {hostKeys,sign} from '../hub/engine-fence.js'
import {portal} from './simulator/portal.js'
import {portalSuite} from './simulator/portal-suite.js'

const BASE='base: each rule and code of PORTAL PORT, the same call twice, the same promotion twice, an old epoch at applied that leaves the rows'
const RACE='race: two promotes from one epoch, one yes and one epoch_moved, 50 times'

const yes=()=>({ok:true})
const no=code=>({ok:false,code})

// The record of Contract 5.27 kept in memory. broken names the one rule of Contract 4C that it does not keep.
function memory(broken){
  return ({clock,workspace:served})=>{
    const root=hostKeys()
    let records=new Map()
    const bury=(record,connection)=>{ if(!record.tombstones.includes(connection)) record.tombstones.push(connection) }
    const row=(connection,to,reason)=>({id:randomUUID(),connection,to,reason,at:clock.now()})

    const portFor=owner=>{
      const call=(op,change)=>async asked=>{
        let record=records.get(asked.workspace)
        if(!record && op==='open' && asked.kind==='first'){
          record={owner,epoch:0,host:null,statement:null,tombstones:[],pending:[],applied:[],live:[],transfers:{}}
          records.set(asked.workspace,record)
        }
        if(record?.owner!==owner) return no('record_missing')
        return structuredClone(change(record,asked))
      }
      return {
        read:call('read',({epoch,host,statement,tombstones,pending})=>
          ({ok:true,epoch,host,statement,tombstones,pending,root:root.publicKey})),
        open:call('open',(record,{transfer,kind,from,destination})=>{
          const values={kind,from,destination}
          const known=record.transfers[transfer]
          if(known?.values && broken!=='open') return JSON.stringify(known.values)===JSON.stringify(values)?yes():no('transfer_used')
          record.transfers[transfer]={...known,values}
          return yes()
        }),
        promote:call('promote',(record,{workspace,transfer,from,to,destination})=>{
          const known=record.transfers[transfer]
          if(!known) return no('transfer_unknown')
          if(known.aborted) return no('transfer_aborted')
          if(JSON.stringify(known.values.destination)!==JSON.stringify(destination)) return no('transfer_used')
          if(known.taken) return known.taken.from===from && known.taken.answer.epoch===to?known.taken.answer:no('transfer_used')
          // Broken: the update has no condition on the epoch that the record stands at.
          if(broken!=='promote' && record.epoch!==from) return no('epoch_moved')
          if(known.values.from!==from) return no('transfer_used')
          if(!(to>from)) return no('epoch_moved')
          const statement=sign({workspace,epoch:to,...destination},root.privateKey)
          Object.assign(record,{epoch:to,host:destination,statement})
          known.taken={from,answer:{ok:true,epoch:to,statement}}
          return known.taken.answer
        }),
        abort:call('abort',(record,{transfer})=>{
          const known=record.transfers[transfer]
          if(known?.taken && broken!=='abort') return no('transfer_promoted')
          record.transfers[transfer]={...known,aborted:true}
          return yes()
        }),
        end:call('end',(record,{connection})=>{
          if(broken!=='end') bury(record,connection)
          return yes()
        }),
        applied:call('applied',(record,{ids,epoch})=>{
          if(epoch<record.epoch && broken!=='applied') return no('epoch_moved')
          for(const done of record.pending.filter(one=>ids.includes(one.id))) record.applied.push(done.connection)
          record.pending=record.pending.filter(one=>!ids.includes(one.id))
          return yes()
        }),
        tell:call('tell',(record,{epoch,live})=>{
          if(epoch!==record.epoch) return no('epoch_moved')
          record.live=live
          return yes()
        })
      }
    }

    const record=()=>records.get(served)
    return {
      port:portFor('owner-1'),
      root:root.publicKey,
      disconnect(connection,{to='ended',reason='owner'}={}){
        record().pending.push(row(connection,to,reason))
        if(to==='ended' && broken!=='disconnect') bury(record(),connection)
      },
      state(connection){
        const {pending,applied,tombstones}=record()
        if(broken!=='state' && pending.some(one=>one.connection===connection)) return 'not yet reached'
        return applied.includes(connection) || tombstones.includes(connection)?'applied':'none'
      },
      unlink(){
        for(const {connection,door} of record().live){
          const to=door==='hosted'?'ended':'suspended'
          record().pending.push(row(connection,to,'account-link'))
          if(to==='ended') bury(record(),connection)
        }
      },
      other:()=>portFor('owner-2'),
      restart(){ records=new Map(JSON.parse(JSON.stringify([...records]))) },
      close(){}
    }
  }
}

// The simulated portal of Contract 4C. It has no owner, no tell and no link.
function simulated({clock,workspace}){
  const folder=mkdtempSync(path.join(tmpdir(),'luma-portal-suite-'))
  const start=()=>portal({workspace,fence:true,clock,file:path.join(folder,'portal')})
  let record=start()
  return {
    get port(){ return record },
    root:record.root,
    disconnect:(...asked)=>record.disconnect(...asked),
    state:connection=>record.state(connection),
    restart(){ record=start() },
    close(){ rmSync(folder,{recursive:true,force:true}) }
  }
}

portalSuite({test,name:'',make:memory()})
portalSuite({test,name:'the simulated portal',make:simulated,groups:['base','restart'],missing:'epoch 0'})

test('the suite fails for a memory record with one rule broken: seven broken ones, one for each of the seven rules, each caught by a named test',async()=>{
  const caughtBy={open:[BASE],promote:[BASE,RACE],abort:[BASE],end:[BASE],applied:[BASE],disconnect:[BASE],state:[BASE]}
  for(const [rule,titles] of Object.entries(caughtBy)){
    const tests=[]
    portalSuite({test:(title,run)=>tests.push({title,run}),name:'',make:memory(rule),groups:['base','race']})
    const failed=[]
    for(const {title,run} of tests){
      // A failure that is no assertion would be a fault of the suite, not a rule that it caught.
      try{ await run() }catch(error){ assert.equal(error.code,'ERR_ASSERTION',rule+': '+error.stack); failed.push(title) }
    }
    assert.deepEqual(failed,titles,rule)
  }
})
