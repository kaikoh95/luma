// Contract 4C: the fence, the simulated portal record and the carrying app. Every value is made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {closeSync,fsyncSync,mkdtempSync,openSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {checkProof,fencedLink,guard,hostKeys,prove,sign,verify} from '../hub/engine-fence.js'
import {portal} from './simulator/portal.js'
import {carrier} from './simulator/carrier.js'

const workspace='ws_fence'
const machine='11111111-1111-4111-8111-111111111111'
const other='22222222-2222-4222-8222-222222222222'
const ops=['do','launch','poll','stop','answer','lookup','withdraw','acknowledge']
const offline={ok:false,code:'coordinator_offline'}
const clock={now:()=>1000}

const root=hostKeys()
const host=hostKeys()
const statementFor=(epoch,keys=host,over={})=>sign({workspace,epoch,machine:other,key:keys.publicKey,...over},root.privateKey)

// One machine: its guard, what it saved and what its executor heard.
function machineWith(fence,{held=null,save,load}={}){
  const heard=[]
  let saved=held
  const one=guard({machine,workspace,fence,root:root.publicKey,
    load:load??(()=>saved), save:save??(value=>{ saved=value }),
    executor:{receive:async message=>{ heard.push(message); return {ok:true} }}})
  return {guard:one,heard,held:()=>saved}
}

// The MESSAGE that the host's link makes, and what would have gone over the wire.
async function made({fence,op,epoch,keys=host,statement=statementFor(epoch,keys),to=machine}){
  let sent
  const link=fencedLink({link:{send:async(id,message)=>{ sent=message; return {ok:true} }},
    epoch:()=>epoch, statement:()=>statement, privateKey:keys.privateKey, fence})
  await link.send(to,{id:'msg_'+op,op,body:{operation:'op_1'}})
  return sent
}

test('all eight ops with an old epoch, no epoch, a foreign workspace, a wrong proof, a proof for another machine and another body are refused and the executor hears nothing',async()=>{
  for(const fence of [true,false]){
    for(const op of ops){
      const one=machineWith(fence,{held:{epoch:3,key:fence?host.publicKey:null}})
      const good=await made({fence,op,epoch:3})
      const bad={'an old epoch':await made({fence,op,epoch:2}),'no epoch':{...good,epoch:undefined},
        'an epoch that is not whole':{...good,epoch:3.5}}
      // Without the fence a MESSAGE holds no statement and no proof, so only the number can be judged.
      if(fence){
        bad['a foreign workspace']=await made({fence,op,epoch:3,statement:statementFor(3,host,{workspace:'ws_other'})})
        bad['a wrong proof']={...good,proof:(await made({fence,op,epoch:3,keys:hostKeys(),statement:good.statement})).proof}
        bad['no proof']={...good,proof:undefined}
        bad['a proof for another machine']=await made({fence,op,epoch:3,to:other})
        bad['another body']={...good,body:{operation:'op_2'}}
        bad['another id']={...good,id:'msg_again'}
        bad['a statement of another epoch']={...good,statement:statementFor(4)}
        bad['a statement that the root did not sign']={...good,statement:sign(good.statement,hostKeys().privateKey)}
      }
      for(const [name,message] of Object.entries(bad)){
        assert.deepEqual(await one.guard.receive(message,{authenticated:true}),offline,`${op}, ${name}, fence ${fence}`)
      }
      assert.equal(one.heard.length,0,`${op}, fence ${fence}`)
      assert.equal(one.guard.epoch(),3)
      assert.deepEqual(await one.guard.receive(good,{authenticated:false}),{ok:true},`${op}, fence ${fence}`)
      assert.deepEqual(one.heard,[good])
    }
  }
})

test('a higher number from a link that is not authenticated raises nothing. With the fence a higher number without a statement raises nothing either',async()=>{
  const without=machineWith(false,{held:{epoch:3,key:null}})
  const higher=await made({fence:false,op:'do',epoch:4})
  for(const port of [{authenticated:false},{},undefined,{authenticated:'yes'}]){
    assert.deepEqual(await without.guard.receive(higher,port),offline)
  }
  assert.equal(without.guard.epoch(),3)
  assert.equal(without.heard.length,0)
  assert.deepEqual(await without.guard.receive(higher,{authenticated:true}),{ok:true})
  assert.equal(without.guard.epoch(),4)

  const fenced=machineWith(true,{held:{epoch:3,key:host.publicKey}})
  const bare=await made({fence:false,op:'do',epoch:4})
  assert.deepEqual(await fenced.guard.receive(bare,{authenticated:true}),offline)
  assert.equal(fenced.guard.epoch(),3)
  assert.equal(fenced.heard.length,0)
  // The statement is what raises it, over any link.
  assert.deepEqual(await fenced.guard.receive(await made({fence:true,op:'do',epoch:4}),{authenticated:false}),{ok:true})
  assert.equal(fenced.guard.epoch(),4)
})

test('the highest epoch is there after a restart of the machine',async t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'luma-fence-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  for(const fence of [true,false]){
    const file=path.join(folder,'epoch-'+fence)
    const load=()=>existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null
    const save=value=>{
      const open=openSync(file,'w')
      writeFileSync(open,JSON.stringify(value))
      fsyncSync(open)
      closeSync(open)
    }
    const first=machineWith(fence,{load,save})
    let atHandover
    const watching=guard({machine,workspace,fence,root:root.publicKey,load,save,
      executor:{receive:async()=>{ atHandover=load(); return {ok:true} }}})
    assert.equal(first.guard.epoch(),0)
    await watching.receive(await made({fence,op:'do',epoch:5}),{authenticated:true})
    assert.deepEqual(atHandover,{epoch:5,key:fence?host.publicKey:null},'saved before the executor hears it')
    const again=machineWith(fence,{load,save})
    assert.equal(again.guard.epoch(),5)
    assert.deepEqual(await again.guard.receive(await made({fence,op:'do',epoch:4}),{authenticated:true}),offline)
  }
})

test('the epoch that is held is refused with another key, at the machine and at the carrying app',async()=>{
  const second=hostKeys()
  const one=machineWith(true)
  assert.deepEqual(await one.guard.receive(await made({fence:true,op:'do',epoch:2}),{authenticated:true}),{ok:true})
  assert.deepEqual(await one.guard.receive(await made({fence:true,op:'do',epoch:2,keys:second}),{authenticated:true}),offline)
  assert.equal(one.heard.length,1)

  const app=carrier({root:root.publicKey,workspace,fence:true})
  assert.deepEqual(await app.call(hostAt(2,host),()=>({ok:true})),{ok:true})
  assert.deepEqual(await app.call(hostAt(2,second),()=>({ok:true})),offline)
})

test('an epoch that was saved without the fence takes the key of the first statement that passes, and then holds it',async()=>{
  const second=hostKeys()
  const one=machineWith(true,{held:{epoch:3,key:null}})
  const good=await made({fence:true,op:'do',epoch:3})
  const unproved={...good,proof:(await made({fence:true,op:'do',epoch:3,keys:second,statement:good.statement})).proof}
  assert.deepEqual(await one.guard.receive(unproved,{authenticated:true}),offline)
  assert.deepEqual(one.held(),{epoch:3,key:null})
  assert.deepEqual(await one.guard.receive(good,{authenticated:false}),{ok:true})
  assert.deepEqual(one.held(),{epoch:3,key:host.publicKey})
  assert.deepEqual(await one.guard.receive(await made({fence:true,op:'do',epoch:3,keys:second}),{authenticated:true}),offline)
  assert.equal(one.heard.length,1)
})

test('a statement verifies only as it was signed, and a proof only for its nonce and addressee',()=>{
  const statement=statementFor(2)
  assert.equal(verify(statement,root.publicKey),true)
  for(const not of [null,undefined,'x',{},{...statement,v:2},{...statement,epoch:3},{...statement,epoch:'2'},
    {...statement,extra:1},{...statement,signature:'AAAA'}]){
    assert.equal(verify(not,root.publicKey),false,JSON.stringify(not))
  }
  assert.equal(verify(statement,hostKeys().publicKey),false)
  const proof=prove({nonce:'n1',to:'app'},host)
  const asked={nonce:'n1',to:'app',proof,statement,root:root.publicKey,workspace,atLeast:2}
  assert.equal(checkProof(asked),true)
  for(const change of [{nonce:'n2'},{to:'else'},{workspace:'ws_other'},{atLeast:3},{proof:undefined},{statement:null},
    {proof:prove({nonce:'n1',to:'app'},hostKeys())}]){
    assert.equal(checkProof({...asked,...change}),false,JSON.stringify(change))
  }
})

const destination={machine,key:host.publicKey}
const second={machine:other,key:hostKeys().publicKey}
const move=(over={})=>({workspace,transfer:'t-1',kind:'move',from:0,destination,...over})
const promotion=(over={})=>({workspace,transfer:'t-1',from:0,to:1,destination,...over})
const folderFor=t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'luma-fence-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  return folder
}

test('promote is taken once: the second destination, the old from, an aborted transfer and a used one each give their code, and the same call again gives the same answer',async t=>{
  const folder=folderFor(t)
  for(const fence of [true,false]){
    const record=portal({workspace,fence,clock,file:path.join(folder,'portal-'+fence)})
    assert.equal((await record.read({workspace})).epoch,0)
    assert.deepEqual(await record.promote(promotion()),{ok:false,code:'transfer_unknown'})
    assert.deepEqual(await record.open(move()),{ok:true})
    assert.deepEqual(await record.open(move()),{ok:true})
    assert.deepEqual(await record.open(move({destination:second})),{ok:false,code:'transfer_used'})
    assert.deepEqual(await record.open(move({transfer:'t-2'})),{ok:true})
    assert.deepEqual(await record.promote(promotion({destination:second})),{ok:false,code:'transfer_used'})
    assert.deepEqual(await record.promote(promotion({to:0})),{ok:false,code:'epoch_moved'})
    assert.equal((await record.read({workspace})).epoch,0)

    const taken=await record.promote(promotion())
    assert.equal(taken.ok,true)
    assert.equal(taken.epoch,1)
    if(fence){
      assert.equal(verify(taken.statement,record.root),true)
      assert.deepEqual([taken.statement.workspace,taken.statement.epoch,taken.statement.machine,taken.statement.key],
        [workspace,1,machine,host.publicKey])
    }else assert.equal(taken.statement,null)
    assert.deepEqual(await record.promote(promotion()),taken)
    const now=await record.read({workspace})
    assert.deepEqual([now.epoch,now.host,now.statement],[1,destination,taken.statement])

    assert.deepEqual(await record.promote(promotion({to:2})),{ok:false,code:'transfer_used'})
    assert.deepEqual(await record.promote(promotion({destination:second})),{ok:false,code:'transfer_used'})
    assert.deepEqual(await record.promote(promotion({transfer:'t-2'})),{ok:false,code:'epoch_moved'})
    assert.deepEqual(await record.abort({workspace,transfer:'t-1'}),{ok:false,code:'transfer_promoted'})
    assert.deepEqual(await record.open(move({transfer:'t-3',from:1})),{ok:true})
    assert.deepEqual(await record.abort({workspace,transfer:'t-3'}),{ok:true})
    assert.deepEqual(await record.abort({workspace,transfer:'t-3'}),{ok:true})
    assert.deepEqual(await record.promote(promotion({transfer:'t-3',from:1,to:2})),{ok:false,code:'transfer_aborted'})
    // An abort of a transfer that the record never heard of still holds against a late open.
    assert.deepEqual(await record.abort({workspace,transfer:'t-4'}),{ok:true})
    await record.open(move({transfer:'t-4',from:1}))
    assert.deepEqual(await record.promote(promotion({transfer:'t-4',from:1,to:2})),{ok:false,code:'transfer_aborted'})
    assert.equal((await record.read({workspace})).epoch,1)
  }
})

test('what a replaced host says it applied changes nothing, and what the newest host says clears the row',async t=>{
  const folder=folderFor(t)
  for(const fence of [true,false]){
    const record=portal({workspace,fence,clock,file:path.join(folder,'portal-'+fence)})
    await record.open(move())
    await record.promote(promotion())
    await record.open(move({transfer:'t-2',from:1,destination:second}))
    await record.promote(promotion({transfer:'t-2',from:1,to:2,destination:second}))
    const paused=record.disconnect('conn_a',{to:'paused',reason:'owner'})
    for(const epoch of [1,0,undefined,null,'2',2.5]){
      assert.deepEqual(await record.applied({workspace,ids:[paused.id],epoch}),{ok:false,code:'epoch_moved'},String(epoch))
    }
    assert.deepEqual((await record.read({workspace})).pending,[paused])
    assert.equal(record.state('conn_a'),'not yet reached')
    assert.deepEqual(await record.applied({workspace,ids:[paused.id],epoch:2}),{ok:true})
    assert.deepEqual((await record.read({workspace})).pending,[])
    assert.equal(record.state('conn_a'),'applied')
  }
})

// A child that does what the owner and a destination do, says what promote answered, and stays until it is ended.
const child=`
const {portal}=await import(process.argv[1])
const [file,fence,asked]=[process.argv[2],process.argv[3]==='true',JSON.parse(process.argv[4])]
const record=portal({workspace:asked.open.workspace,fence,clock:{now:()=>2000},file})
await record.open(asked.open)
const answer=await record.promote(asked.promotion)
process.stdout.write(JSON.stringify(answer)+'\\n')
setInterval(()=>{},1000)
`

function endedAfterPromote(args){
  const run=spawn(process.execPath,['--input-type=module','-e',child,...args],{stdio:['ignore','pipe','inherit']})
  return new Promise((resolve,reject)=>{
    let out='', answer
    const late=setTimeout(()=>run.kill('SIGKILL'),30000)
    run.stdout.on('data',chunk=>{
      out+=chunk
      if(answer===undefined && out.includes('\n')){
        answer=JSON.parse(out)
        run.kill('SIGKILL')
      }
    })
    run.on('error',reject)
    run.on('exit',(code,signal)=>{
      clearTimeout(late)
      answer===undefined?reject(new Error('the child ended without an answer, '+(signal??code))):resolve({answer,signal})
    })
  })
}

test('cut and join, and a child that is ended by its process ID right after promote answered, then a new one over the same file, keep pending rows, tombstones and epoch',async t=>{
  const folder=folderFor(t)
  for(const fence of [true,false]){
    const file=path.join(folder,'portal-'+fence)
    const record=portal({workspace,fence,clock,file})
    const beside=portal({workspace,fence,clock,file})
    assert.equal(beside.root,record.root)
    assert.equal(record.state('conn_a'),'none')

    record.cut()
    for(const call of [()=>record.read({workspace}),()=>record.open(move()),()=>record.promote(promotion()),
      ()=>record.abort({workspace,transfer:'t-1'}),()=>record.end({workspace,connection:'conn_c'}),
      ()=>record.applied({workspace,ids:[]})]){
      await assert.rejects(call(),{message:'portal_offline'})
    }
    // Only the object it is called on is cut, and the owner still acts there.
    assert.equal((await beside.read({workspace})).epoch,0)
    const ended=record.disconnect('conn_a',{to:'ended',reason:'owner'})
    assert.deepEqual(ended,{id:ended.id,connection:'conn_a',to:'ended',reason:'owner',at:1000})
    const paused=record.disconnect('conn_b',{to:'paused',reason:'owner'})
    assert.equal(record.state('conn_a'),'not yet reached')
    record.join()
    assert.deepEqual(await record.end({workspace,connection:'conn_c'}),{ok:true})

    const {answer,signal}=await endedAfterPromote([new URL('./simulator/portal.js',import.meta.url).href,file,
      String(fence),JSON.stringify({open:move(),promotion:promotion()})])
    assert.equal(signal,'SIGKILL')
    assert.equal(answer.epoch,1)

    const after=portal({workspace,fence,clock,file})
    assert.equal(after.root,record.root)
    const now=await after.read({workspace})
    assert.equal(now.epoch,1)
    assert.deepEqual(now.statement,answer.statement)
    assert.deepEqual(now.pending,[ended,paused])
    assert.deepEqual(now.tombstones,['conn_a','conn_c'])
    assert.deepEqual(await after.promote(promotion()),answer)

    assert.deepEqual(await after.applied({workspace,ids:[ended.id,paused.id],epoch:1}),{ok:true})
    const later=await record.read({workspace})
    assert.deepEqual(later.pending,[])
    assert.deepEqual(later.tombstones,['conn_a','conn_c'])
    assert.deepEqual([record.state('conn_a'),record.state('conn_b'),record.state('conn_d')],['applied','applied','none'])
  }
})

// What the carrying app asks of a host: its proof and the statement it holds.
function hostAt(epoch,keys){
  const statement=statementFor(epoch,keys)
  return {prove:async asked=>({proof:prove(asked,keys),statement})}
}

test('the carrying app refuses the old host with the fence, and says that it cannot tell without it',async()=>{
  const old=hostKeys(), fresh=hostKeys()
  let answered=0
  const answer=()=>{ answered++; return {ok:true,value:answered} }

  const app=carrier({root:root.publicKey,workspace,fence:true})
  assert.deepEqual(await app.call(hostAt(1,old),answer),{ok:true,value:1})
  assert.deepEqual(await app.call(hostAt(2,fresh),answer),{ok:true,value:2})
  assert.deepEqual(await app.call(hostAt(1,old),answer),offline)
  // A replayed proof, no proof and a host that cannot be asked are no proof either.
  let replay
  await app.call({prove:async asked=>replay=await hostAt(2,fresh).prove(asked)},answer)
  assert.deepEqual(await app.call({prove:async()=>replay},answer),offline)
  assert.deepEqual(await app.call({prove:async()=>null},answer),offline)
  assert.deepEqual(await app.call({prove:async()=>{ throw new Error('gone') }},answer),offline)
  assert.equal(answered,3)

  const bare=carrier({root:root.publicKey,workspace,fence:false})
  assert.deepEqual(await bare.call({prove:async()=>null},answer),{ok:true,value:4,told:false})
})

test('the guard judges look as it judges do',async()=>{
  for(const fence of [true,false]){
    const one=machineWith(fence,{held:{epoch:3,key:fence?host.publicKey:null}})
    assert.deepEqual(await one.guard.receive(await made({fence,op:'look',epoch:2})),offline)
    assert.equal(one.heard.length,0)
    await one.guard.receive(await made({fence,op:'look',epoch:3}),{authenticated:true})
    assert.deepEqual(one.heard.map(message=>message.op),['look'])
  }
})
