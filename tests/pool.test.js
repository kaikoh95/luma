// Every reading and identity in this suite is synthetic. The transport fixture
// uses its own directory, ephemeral loopback listeners and a disposable cert.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import http from 'node:http'
import https from 'node:https'
import {Hub} from '../hub/core.js'
import {MachinePool,defaults,normalize,loadOf} from '../hub/pool.js'
import {availableMemory} from '../hub/resources.js'
import {baseId,platformFor,defaultName} from '../hub/coordinator.js'
import {start} from '../hub/server.js'

const active={cores:8,cpuPercent:92,memoryTotalBytes:1000,memoryAvailableBytes:500,diskTotalBytes:2000,diskAvailableBytes:1500}
const idle={...active,cpuPercent:9.25}
const settings={name:'Lantern',reserve:{cpu:20,memory:30,disk:10}}

function fixture(t,hostPlatform='linux') {
  const dir=mkdtempSync(join(tmpdir(),'luma-pool-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const open=()=>new Hub(dir,{hostPlatform,think:null,execute:null})
  const hub=open()
  let clock=Date.now()
  const pool=hub.pool=new MachinePool(hub,{now:()=>clock})
  const add=(name,accountId='owner',platform='windows',capabilities=['note','timer'],catalog)=>{
    const invitation=hub.createInvite(accountId)
    if(platform==='web') invitation.browser=true
    return hub.pair({name,code:invitation.code,platform,capabilities,catalog},platform==='web').deviceId
  }
  const share=(deviceId,accountId,capabilities)=>hub.share(deviceId,{deviceId,accountId,capabilities})
  const row=(id,self=baseId)=>pool.state(self).machines.find(d=>d.id===id)
  const ask=(target=baseId,text='Note a private draft',sender=baseId)=>hub.ask(sender,{text,target,advise:true})
  const choose=(id,target,sender=baseId)=>pool.decide(sender,{id,target})
  return {dir,hub,pool,open,add,share,row,ask,choose,tick:ms=>{clock+=ms}}
}

test('resource normalization accepts only aggregate counters and maps available capacity to utilization',()=>{
  assert.deepEqual(normalize({...idle,processes:['example'],id:'untrusted',name:'ignored'}),{...idle,cpuPercent:9.3})
  assert.deepEqual(loadOf(active),{cpu:92,memory:50,disk:25})
  assert.deepEqual(loadOf(normalize({cores:1,diskTotalBytes:1000})),{})
  assert.deepEqual(loadOf(normalize({cpuPercent:0,memoryTotalBytes:10,memoryAvailableBytes:0})),{cpu:0,memory:100})
  for(const sample of [null,[],{},'5',{unknown:1},{cores:0},{cores:2.5},{cores:65537},{cpuPercent:NaN},
    {cpuPercent:-1},{cpuPercent:101},{cpuPercent:'50'},{cpuPercent:null},{memoryTotalBytes:0},{memoryAvailableBytes:1},
    {memoryTotalBytes:Number.MAX_SAFE_INTEGER+1},{diskTotalBytes:10,diskAvailableBytes:11},
    {diskTotalBytes:10,diskAvailableBytes:-1},{diskTotalBytes:10,diskAvailableBytes:0.5}])
    assert.throws(()=>normalize(sample),{status:400})
})

test('available memory distinguishes OS reporting formats, zero and fallback values',()=>{
  assert.equal(availableMemory('linux',()=> 'MemFree: 200 kB\nMemAvailable:    4000 kB\n',80),4000*1024)
  assert.equal(availableMemory('linux',()=> 'MemAvailable: 0 kB',80),0)
  assert.equal(availableMemory('darwin',()=> 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 2.\nPages inactive:   9.\n',80),11*16384)
  for(const os of ['darwin','linux','win32']){
    assert.equal(availableMemory(os,()=> 'No counter here',80),80)
    assert.equal(availableMemory(os,()=>{throw new Error('unavailable')},80),80)
  }
})

test('coordinator identity remains stable across platforms and explicit platform names follow the OS',async t=>{
  assert.equal(baseId,'mac')
  for(const [os,platform,name] of [['darwin','macos','Mac'],['win32','windows','Windows PC'],['linux','linux','Linux host'],['other','other','Coordinator']]){
    assert.equal(platformFor(os),platform)
    assert.equal(defaultName(platform),name)
    const {hub,pool,add,ask}=fixture(t,platform)
    const phone=add('Pine','owner','windows')
    const host=hub.device(baseId,phone)
    assert.equal(host.platform,platform)
    assert.equal(host.name,name)
    assert.equal(pool.state(phone).coordinatorId,baseId)
    assert.deepEqual(host.capabilities.sort(),['note','timer'])
    for(const alias of ['base','hub','coordinator']){
      const {job}=await ask(phone,'On the '+alias+', note Hello',phone)
      assert.equal(job.target,baseId)
      assert.equal(job.value,'Hello')
      assert.equal(job.status,'done')
    }
    assert.equal((await ask(phone,'Set a 5 minute timer on the coordinator',phone)).job.target,baseId)
    if(platform!=='macos'){
      assert.equal((await ask(phone,'On my Mac, note Review',phone)).job,null)
      const mac=add('Editing room','owner','macos')
      assert.equal((await ask(phone,'On my Mac, note Review',phone)).job.target,mac)
    }
    assert.equal(hub.data.notes.length,3)
    assert.equal(hub.data.timers.length,1)
  }
})

test('only local configuration persists, validates before saving and immediately affects thresholds',t=>{
  const {hub,pool,open,add,row,dir}=fixture(t)
  const pc=add('Side desk')
  assert.equal(pool.state(pc).configured,false)
  assert.deepEqual(pool.reserve,defaults)
  assert.throws(()=>pool.configure(pc,settings),{status:403})
  pool.record(baseId,{...active,cpuPercent:80,memoryAvailableBytes:300,diskAvailableBytes:200})
  assert.deepEqual(row(baseId).pressure,['disk'])
  pool.configure(baseId,{...settings,name:'  Cafe\u0301  ',autoRun:true})
  assert.deepEqual(row(baseId).pressure,['cpu','memory','disk'])
  assert.equal(hub.device(baseId,pc).name,'Café')
  for(const name of ['',null,'  ','\u0001','host\nname','x'.repeat(49)])
    assert.throws(()=>pool.configure(baseId,{...settings,name}),{status:400})
  for(const cpu of [4,51,10.1,null,'20'])
    assert.throws(()=>pool.configure(baseId,{...settings,reserve:{...settings.reserve,cpu}}),{status:400})
  assert.throws(()=>pool.configure(baseId,{name:'test',reserve:{cpu:20}}),{status:400})
  const reopened=open()
  assert.deepEqual(reopened.data.pool,{name:'Café',reserve:settings.reserve})
  reopened.data.pool.autoRun=true
  reopened.save()
  assert.equal(Object.hasOwn(open().data.pool,'autoRun'),false)
  assert.doesNotMatch(readFileSync(join(dir,'luma.json'),'utf8'),/cpuPercent|diskAvailableBytes|series|sampledAt/)
  const next=new MachinePool(reopened).state(baseId)
  assert.equal(next.configured,true)
  assert.equal(next.machines.find(d=>d.coordinator).status,'unknown')
})

test('display inventory is transient, owner-only, single-display and independent of resource counters',t=>{
  const {hub,pool,add,share,row,tick,dir}=fixture(t,'macos')
  const guest=hub.manage({op:'create',name:'Guest'}).account.id
  const member=add('Guest Mac',guest,'macos'),other=add('Studio','owner','macos'),pc=add('PC')
  const virtualDisplay={count:1,automatic:false}
  share(baseId,guest,['note'])
  share(other,guest,['note'])
  const report=(id,value)=>pool.record(id,{...idle,virtualDisplay:value})
  for(const id of [baseId,pc,member]){
    report(id,virtualDisplay)
    assert.equal(row(id,id).virtualDisplay,undefined)
  }
  for(const count of [-1,2,'1',null,true]){
    report(other,{count,automatic:true})
    assert.equal(row(other).virtualDisplay,undefined)
  }
  report(other,{count:1,automatic:'false'})
  assert.equal(row(other).virtualDisplay,undefined)
  report(other,{...virtualDisplay,extra:'not reported'})
  pool.observeDisplay('1-manual')
  for(const id of [baseId,other]){
    assert.deepEqual(row(id).virtualDisplay,virtualDisplay)
    assert.equal(row(id,member).virtualDisplay,undefined)
    assert.equal(row(id).metrics.virtualDisplay,undefined)
  }
  hub.save()
  assert.doesNotMatch(readFileSync(join(dir,'luma.json'),'utf8'),/virtualDisplay/)
  hub.seen.delete(other)
  assert.equal(row(other).virtualDisplay,undefined)
  hub.seen.set(other,Date.now())
  tick(35001)
  pool.record(baseId,idle)
  assert.equal(row(other).virtualDisplay,undefined)
  assert.equal(row(baseId).virtualDisplay,undefined)
})

test('Mac permission warnings are transient, owner-only and never part of the resource counters',t=>{
  const {hub,pool,add,share,row,tick,dir}=fixture(t,'macos')
  const guest=hub.manage({op:'create',name:'Member'}).account.id
  const member=add('Member Mac',guest,'macos'),other=add('Studio','owner','macos'),pc=add('PC')
  const portal=add('Portal','owner','web')
  const report=(id,macPermissionReview)=>pool.record(id,{...idle,macPermissionReview})
  share(baseId,guest,['note'])
  share(other,guest,['note'])
  for(const id of [baseId,pc,member]){
    report(id,'both')
    assert.equal(row(id,id).macPermissionReview,undefined)
  }
  for(const value of ['reviewed','unknown','private','both,input',['both'],{screenRecording:false},1,true,undefined]){
    report(other,value)
    pool.observeMacPermissions(value)
    for(const id of [baseId,other]) assert.equal(row(id,portal).macPermissionReview,undefined)
  }
  for(const value of ['both','input','accessibility','screenRecording','helper']){
    report(other,value)
    pool.observeMacPermissions(value)
    for(const id of [baseId,other]){
      assert.equal(row(id,portal).macPermissionReview,value)
      assert.equal(row(id,member).macPermissionReview,undefined)
      assert.equal(row(id).metrics.macPermissionReview,undefined)
    }
  }
  hub.save()
  assert.doesNotMatch(readFileSync(join(dir,'luma.json'),'utf8'),/macPermissionReview/)
  hub.seen.delete(other)
  assert.equal(row(other).macPermissionReview,undefined)
  hub.seen.set(other,Date.now())
  tick(35001)
  pool.record(baseId,idle)
  for(const id of [baseId,other]) assert.equal(row(id,portal).macPermissionReview,undefined)
})

test('samples coalesce, retain only sixteen points and expire without inventing missing readings',t=>{
  const {hub,pool,add,row,tick}=fixture(t)
  const id=add('Desk')
  assert.equal(row(id).status,'unknown')
  pool.record(id,{cores:4})
  assert.equal(row(id).status,'unknown')
  assert.deepEqual(row(id).series,[null])
  pool.record(id,active)
  assert.deepEqual(row(id).series,[92])
  for(let cpuPercent=1;cpuPercent<=20;cpuPercent++){
    tick(2000)
    pool.record(id,{cpuPercent})
  }
  assert.deepEqual(row(id).series,Array.from({length:16},(_,i)=>i+5))
  tick(35000)
  assert.equal(row(id).status,'ready')
  tick(1)
  assert.equal(row(id).status,'stale')
  for(const key of ['metrics','series','usage']) assert.ok(!(key in row(id)))
  pool.record(id,active)
  assert.deepEqual(row(id).series,[92])
  assert.equal(row(id).status,'limited')
  hub.seen.delete(id)
  assert.equal(row(id).status,'offline')
  assert.ok(!row(id).metrics)
  hub.unpair(id)
  pool.refresh()
  assert.equal(row(id),undefined)
  assert.equal(pool.readings.has(id),false)
})

test('sampling failure leaves no fabricated data and the coordinator can recover',t=>{
  const {hub}=fixture(t)
  let clock=0,reading
  const pool=new MachinePool(hub,{now:()=>clock,sample:()=>{if(!reading) throw new Error('offline');return reading}})
  const status=()=>pool.state(baseId).machines[0].status
  assert.equal(status(),'unknown')
  reading=idle
  pool.refresh()
  assert.equal(status(),'ready')
  reading=null
  clock+=36000
  pool.refresh()
  assert.equal(status(),'stale')
  reading=active
  pool.refresh()
  assert.equal(status(),'limited')
})

test('an opt-in choice queues nothing until its sender chooses, preserves exact work and cannot be replayed',async t=>{
  const {dir,hub,pool,add,ask,choose}=fixture(t)
  const pc=add('Desk')
  pool.record(baseId,active)
  pool.record(pc,idle)
  const proposal=await ask()
  assert.equal(proposal.job,null)
  const id=proposal.offerId
  assert.ok(id)
  assert.equal(hub.data.jobs.length,0)
  assert.equal(pool.state(pc).offers.length,0)
  assert.doesNotMatch(readFileSync(join(dir,'luma.json'),'utf8'),/private draft|offerId/)
  const [offer]=pool.state(baseId).offers
  assert.equal(offer.id,id)
  assert.equal(offer.original,baseId)
  assert.equal(offer.alternative,pc)
  assert.ok(offer.summary.includes('private draft'))
  assert.throws(()=>choose(id,pc,pc),{status:409})
  assert.throws(()=>choose(id,null,pc),{status:409})
  assert.throws(()=>choose(id,'another-machine'),{status:409})
  const {job}=pool.decide(baseId,{id,target:pc,action:'timer',value:'modified'})
  assert.equal(job.from,baseId)
  assert.equal(job.target,pc)
  assert.equal(job.action,'note')
  assert.equal(job.value,'a private draft')
  assert.equal(job.status,'pending')
  assert.throws(()=>choose(id,pc),{status:409})
  assert.equal(hub.data.jobs.length,1)
  assert.equal(pool.state(baseId).offers.length,0)
  const retained=await ask()
  assert.equal(choose(retained.offerId,baseId).job.target,baseId)
  const cancelled=await ask()
  assert.deepEqual(choose(cancelled.offerId,null),{ok:true})
  assert.equal(hub.data.jobs.length,2)
  assert.equal(hub.data.notes.length,0)
})

test('legacy requests, explicitly named devices and per-sender pins never migrate automatically',async t=>{
  const {hub,pool,add,ask,choose}=fixture(t)
  const pc=add('Studio'),other=add('Spare')
  pool.record(pc,active)
  pool.record(baseId,idle)
  for(const advise of [undefined,false,'true']){
    const {job}=await hub.ask(baseId,{target:pc,text:'Note legacy request',advise})
    assert.equal(job.target,pc)
  }
  assert.equal((await ask(baseId,'On Studio, note Keep local')).job.target,pc)
  assert.equal((await ask(other,'Set a timer for 5 minutes on Linux')).job.target,baseId)
  assert.equal(pool.state(baseId).offers.length,0)
  hub.destination(baseId,{action:'note',target:pc})
  assert.equal((await ask(baseId)).job.target,pc)
  assert.equal((await ask(baseId,'On Spare, note Prevent conflict')).job,null)
  const transfer=await ask(pc,'Note from another sender',other)
  assert.ok(transfer.offerId)
  hub.destination(other,{action:'note',target:baseId})
  assert.throws(()=>choose(transfer.offerId,baseId,other),{status:409})
  assert.equal(pool.state(other).offers.length,0)
  assert.equal((await ask(pc,'Note pinned elsewhere',other)).job.target,baseId)
})

test('a recommendation needs supported actions, matching app catalogs and enough measured reserve',async t=>{
  const {pool,add,ask}=fixture(t)
  const editor=add('Editor','owner','macos',['launch'],{apps:['Canvas']})
  const alternate=add('Peer','owner','macos',['launch'],{apps:['Other']})
  pool.record(editor,active)
  pool.record(alternate,idle)
  assert.equal((await ask(editor,'Open Canvas')).job.target,editor)
  const pc=add('Receiver')
  pool.record(baseId,{...active,memoryAvailableBytes:10})
  for(const sample of [{cores:12},{cpuPercent:12},{...idle,cpuPercent:81},{...idle,memoryAvailableBytes:190}]){
    pool.record(pc,sample)
    assert.equal((await ask()).job.target,baseId)
  }
  pool.record(pc,{...idle,cpuPercent:80})
  assert.ok((await ask()).offerId)
  assert.equal(pool.state(baseId).offers[0].alternative,pc)
})

test('low storage warns without diverting tasks or disqualifying a capable compute target',async t=>{
  const {pool,add,ask,row,choose}=fixture(t)
  const pc=add('Receiver')
  const low={...idle,diskAvailableBytes:20}
  pool.record(baseId,low)
  pool.record(pc,idle)
  assert.equal(row(baseId).status,'ready')
  assert.deepEqual(row(baseId).pressure,['disk'])
  assert.deepEqual(row(baseId).usage,{cpu:9.3,memory:50,disk:99})
  assert.equal((await ask()).job.target,baseId)
  assert.match((await ask(baseId,'Show machine resources')).reply,/CPU · 9%.*Memory · 50%.*Storage · 99% in use · Low space/s)
  pool.record(baseId,{...low,cpuPercent:92})
  pool.record(pc,{diskTotalBytes:1000,diskAvailableBytes:10})
  assert.equal(row(pc).status,'unknown')
  assert.deepEqual(row(pc).pressure,['disk'])
  assert.equal((await ask()).job.target,baseId)
  pool.record(pc,low)
  const {offerId}=await ask()
  assert.equal(pool.state(baseId).offers[0].alternative,pc)
  assert.equal((await choose(offerId,pc)).job.target,pc)
  pool.record(baseId,{...low,memoryAvailableBytes:20})
  assert.deepEqual(row(baseId).pressure,['memory','disk'])
  pool.record(pc,{memoryTotalBytes:1000,memoryAvailableBytes:550})
  assert.ok((await ask()).offerId)
})

test('only machines with grants for the requested action can be suggested, and private readings never cross accounts',async t=>{
  const {hub,pool,add,ask,share,row,choose}=fixture(t)
  const guest=hub.manage({op:'create',name:'Visitor'}).account.id
  const peer=add('Visitor PC',guest)
  const observer=add('Guest web',guest,'web',[])
  assert.throws(()=>pool.record(observer,active),{status:403})
  assert.equal(pool.state(observer).machines.some(d=>d.id===observer),false)
  pool.record(baseId,active)
  pool.record(peer,idle)
  assert.equal(row(peer),undefined)
  assert.equal(pool.state(observer).coordinatorId,undefined)
  share(peer,'owner',['timer'])
  assert.deepEqual(row(peer),{id:peer,status:'ready',coordinator:false})
  assert.equal(row(peer,observer).metrics.cpuPercent,9.3)
  assert.equal((await ask()).job.target,baseId)
  share(peer,'owner',['note'])
  const {offerId}=await ask()
  assert.equal(pool.state(baseId).offers[0].alternative,peer)
  assert.equal(pool.state(observer).offers.length,0)
  const own=add('Own PC')
  pool.record(own,{cpuPercent:70})
  assert.equal(pool.state(baseId).offers[0].alternative,own)
  assert.throws(()=>choose(offerId,peer),{status:409})
  hub.seen.delete(own)
  assert.equal(pool.state(baseId).offers[0].alternative,peer)
  share(peer,'owner',[])
  assert.equal(pool.state(baseId).offers[0].alternative,undefined)
  assert.throws(()=>choose(offerId,peer),{status:409})
  assert.equal(choose(offerId,baseId).job.target,baseId)
  assert.ok(!hub.data.jobs.some(j=>j.target===peer))
})

test('an original grant disappearing invalidates the entire offer, including switching to an owned device',async t=>{
  const {hub,pool,add,ask,share,choose}=fixture(t)
  const guest=hub.manage({op:'create',name:'Visitor'}).account.id
  const pc=add('Guest PC',guest)
  share(baseId,guest,['note'])
  pool.record(baseId,active)
  pool.record(pc,idle)
  const {offerId}=await ask(baseId,'Note Review',pc)
  assert.ok(offerId)
  share(baseId,guest,[])
  assert.throws(()=>choose(offerId,pc,pc),{status:404})
  assert.deepEqual(pool.state(pc).offers,[])
  assert.equal(hub.data.jobs.length,0)
})

test('stale, newly limited or disconnected alternatives cannot receive the held request',async t=>{
  const {hub,pool,add,tick,ask,choose}=fixture(t)
  const pc=add('Lab')
  pool.record(baseId,active)
  pool.record(pc,idle)
  const {offerId}=await ask()
  const decline=()=>assert.throws(()=>choose(offerId,pc),{status:409})
  tick(35001)
  pool.record(baseId,active)
  decline()
  pool.record(pc,active)
  decline()
  pool.record(pc,idle)
  hub.seen.delete(pc)
  decline()
  hub.seen.set(pc,Date.now())
  assert.equal(pool.state(baseId).offers[0].alternative,pc)
  pool.record(baseId,idle)
  decline()
  pool.record(baseId,active)
  hub.unpair(pc)
  decline()
  assert.equal(hub.data.jobs.length,0)
})

test('offer count is bounded per sender and expiration frees slots without dispatching work',async t=>{
  const {hub,pool,add,tick,ask,choose}=fixture(t)
  const pc=add('Workstation')
  pool.record(baseId,active)
  pool.record(pc,idle)
  for(let i=0;i<10;i++) assert.ok((await ask()).offerId)
  const [first]=pool.state(baseId).offers
  await assert.rejects(ask(),{status:429})
  assert.ok((await ask(baseId,'Note Different sender',pc)).offerId)
  tick(120000)
  assert.throws(()=>choose(first.id,baseId),{status:409})
  assert.equal(pool.state(baseId).offers.length,0)
  pool.refresh()
  assert.equal(pool.offers.size,0)
  assert.equal(hub.data.jobs.length,0)
})

test('approved alternatives need the same account, eligible action and explicit choice, independent of legacy flags',async t=>{
  const {hub,pool,add,ask,tick,share}=fixture(t)
  const source=add('Busy','owner','windows',['note','timer','clipboard','launch'])
  const dest=add('Ready','owner','windows',['note','timer','clipboard','launch'])
  pool.record(source,active)
  const decide=(id,target=dest,approve=true)=>pool.decide(baseId,{id,target,approve})
  for(const report of [idle,{...idle,autoRun:false},{...idle,autoRun:true},{...idle,autoRun:'true'}]){
    pool.record(dest,report)
    const {offerId}=await ask(source)
    assert.equal(pool.state(baseId).offers[0].autoRun,true)
    assert.equal(hub.data.jobs.length,0)
    decide(offerId,null)
  }
  pool.record(dest,{...idle,autoRun:true})
  for(const text of ['Copy some text','Open Notepad']){
    const {offerId}=await ask(source,text)
    const [offer]=pool.state(baseId).offers
    assert.equal(offer.alternative,dest)
    assert.equal(offer.autoRun,false)
    assert.throws(()=>decide(offerId),{status:403})
    decide(offerId,null)
  }
  const first=await ask(source)
  assert.equal(pool.state(baseId).offers[0].autoRun,true)
  assert.throws(()=>decide(first.offerId,source),{status:403})
  assert.equal(decide(first.offerId,dest,'true').job.approvedUntil,undefined)
  pool.record(dest,idle)
  for(const text of ['Note Approved sample','Set a 3 minute timer']){
    const {offerId}=await ask(source,text)
    const {job}=decide(offerId)
    assert.equal(job.fromAccountId,'owner')
    assert.equal(job.status,'pending')
    assert.equal(job.accountRun,true)
    assert.equal(job.capacityRun,true)
    assert.ok(job.approvedUntil>Date.now())
    assert.throws(()=>decide(offerId),{status:409})
    const approval=job.approvedUntil
    await assert.rejects(hub.resolve(dest,job.id,{status:'running',approval:approval-1}),{status:409})
    assert.equal(job.status,'pending')
    assert.equal(job.approvedUntil,approval)
    assert.equal((await hub.resolve(dest,job.id,{status:'running',approval})).job.status,'running')
    await hub.resolve(dest,job.id,{status:'done',result:'Dry run'})
  }
  const guest=hub.manage({op:'create',name:'Guest'}).account.id
  const guestPhone=add('Mobile',guest)
  share(source,guest,['note'])
  share(dest,guest,['note'])
  const {offerId}=await ask(source,'Note Shared',guestPhone)
  assert.equal(pool.state(guestPhone).offers[0].autoRun,false)
  assert.throws(()=>pool.decide(guestPhone,{id:offerId,target:dest,approve:true}),{status:403})
  assert.equal(pool.decide(guestPhone,{id:offerId,target:dest}).job.approvedUntil,undefined)
  tick(35001)
  assert.equal(pool.canRun(baseId,dest,{action:'note'}),false)
})

test('an exact placement must still have a fresh, capable destination at claim time',async t=>{
  const {hub,pool,add,ask,tick,open}=fixture(t)
  const pc=add('Spare')
  for(const invalidate of [
    job=>job.approvedUntil=Date.now()-1,job=>job.approvedUntil+=1000,job=>job.value='Different note',
    job=>job.fromAccountId='other',job=>job.action='clipboard',job=>delete job.capacityRun,
    ()=>pool.record(pc,active),()=>pool.record(pc,{cpuPercent:81}),
    ()=>pool.record(pc,{memoryTotalBytes:500,memoryAvailableBytes:450}),()=>tick(35001)
  ]){
    pool.record(baseId,active)
    pool.record(pc,idle)
    const {offerId}=await ask()
    const {job}=pool.decide(baseId,{id:offerId,target:pc,approve:true})
    invalidate(job)
    await assert.rejects(hub.resolve(pc,job.id,{status:'running'}),{status:job.action==='clipboard'?403:409})
    assert.equal(job.status,'pending')
    if(job.action!=='clipboard') assert.equal(job.approvedUntil,undefined)
    await hub.resolve(pc,job.id,{status:'declined'})
  }
  pool.record(baseId,active)
  pool.record(pc,idle)
  const {offerId}=await ask()
  const {job}=pool.decide(baseId,{id:offerId,target:pc,approve:true})
  const restored=open().data.jobs.find(j=>j.id===job.id)
  assert.ok(!restored.approvedUntil && !restored.accountRun && !restored.capacityRun)
})

test('a paired sender can explicitly approve its own coordinator without changing a setting',async t=>{
  const {hub,pool,add,ask}=fixture(t)
  const pc=add('Busy')
  pool.record(baseId,idle)
  pool.record(pc,active)
  const {offerId}=await ask(pc,'Note save here',pc)
  assert.equal(pool.state(pc).offers[0].autoRun,true)
  assert.equal(pool.state(pc).autoRun,undefined)
  assert.equal(pool.state(baseId).autoRun,undefined)
  assert.equal(hub.data.notes.length,0)
  const {job}=await pool.decide(pc,{id:offerId,target:baseId,approve:true})
  assert.equal(job.status,'done')
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.notes[0].text,'save here')
})

test('loopback API binds resources to paired machines, config to coordinator and choices to their sender',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-pool-api-'))
  let app
  t.after(()=>{app?.close();rmSync(dir,{recursive:true,force:true})})
  const host='127.0.0.1'
  app=await start({dir,port:0,lanPort:0,hosts:()=>[{host,name:'Fixture'}],hostPlatform:'windows',browserOrigin:'loopback',
    token:randomBytes(32).toString('base64url'),think:null,execute:null,instance:null,sample:()=>active})
  const localOrigin='http://'+host+':'+app.port,remote=app.browserURL
  let cookie=''
  function request(origin,path,data,expected,token,tls){
    const url=new URL('/v1/'+path,origin)
    assert.equal(url.hostname,host)
    const options={
      agent:false,signal:AbortSignal.timeout(5000),...tls,method:data?'POST':'GET',
      headers:{...(data?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{}),
        ...(origin===remote?{Origin:remote,'Sec-Fetch-Site':'same-origin',Cookie:cookie}:{})}
    }
    return new Promise((resolve,reject)=>{
      const req=(tls?https:http).request(url,options,async res=>{
        try{
          const chunks=[]
          for await(const b of res) chunks.push(b)
          assert.equal(res.statusCode,expected,path+' returned '+res.statusCode)
          if(origin===remote && res.headers['set-cookie']) cookie=res.headers['set-cookie'][0].split(';')[0]
          resolve(JSON.parse(Buffer.concat(chunks).toString()))
        }catch(error){reject(error)}
      })
      req.on('error',reject)
      req.end(data?JSON.stringify(data):undefined)
    })
  }
  const local=(path,data,status=200)=>request(localOrigin,path,data,status,app.token)
  const web=(path,data,status=200)=>request(remote,path,data,status)
  const params=new URL((await local('invite',{accountId:'owner',host})).link).searchParams
  const tls={ca:readFileSync(join(dir,'hub.pem')),rejectUnauthorized:true,checkServerIdentity(_host,cert){
    if(createHash('sha256').update(cert.raw).digest('hex')!==params.get('pin')) return new Error('Wrong fixture certificate')
  }}
  const native=(path,data,status=200,token)=>request(params.get('url'),path,data,status,token,tls)
  const pc=await native('pair',{code:params.get('code'),name:'Lab device',platform:'linux',capabilities:['note','timer','launch']})
  const peer=(path,data,status=200)=>native(path,data,status,pc.token)
  const url=new URL((await local('browser/invite',{accountId:'owner'})).link)
  const browser=await web('pair',{code:new URLSearchParams(url.hash.slice(1)).get('join'),name:'Browser',platform:'web',capabilities:[]})
  await native('resources',idle,401)
  await local('resources',idle,403)
  await web('resources',idle,403)
  await web('pool',settings,404)
  await peer('pool',settings,404)
  await peer('resources',{cpuPercent:-1},400)
  assert.deepEqual(await local('pool',settings),{ok:true})
  assert.deepEqual(await peer('resources',{...idle,id:baseId,username:'ignored'}),{ok:true})
  const state=await web('state')
  assert.equal(state.devices.find(d=>d.id===baseId).name,settings.name)
  assert.equal(state.devices.find(d=>d.id===baseId).platform,'windows')
  assert.deepEqual(state.devices.find(d=>d.id===pc.deviceId).capabilities.sort(),['note','timer'])
  assert.ok(!state.pool.machines.some(m=>m.id===browser.deviceId))
  assert.deepEqual(state.pool.machines.find(m=>m.id===pc.deviceId).metrics,normalize(idle))
  assert.deepEqual(state.pool.machines.find(m=>m.id===baseId).metrics,active)
  const {offerId}=await web('ask',{target:baseId,text:'Note check current machine',advise:true})
  assert.ok(offerId)
  assert.equal((await web('state')).pool.offers[0].autoRun,true)
  assert.equal((await local('state')).pool.offers.length,0)
  const decision={id:offerId,target:pc.deviceId,approve:true}
  await local('placement',decision,409)
  await peer('placement',decision,409)
  const {job}=await web('placement',decision)
  assert.equal(job.from,browser.deviceId)
  assert.equal(job.fromAccountId,'owner')
  assert.equal(job.status,'pending')
  assert.ok(job.approvedUntil>Date.now())
  await web('placement',decision,409)
  const route='jobs/'+job.id+'/resolve'
  await web(route,{status:'running'},403)
  await peer(route,{status:'running'})
  await peer(route,{status:'done',result:'Fixture receipt'})
  assert.equal((await web('state')).jobs.find(j=>j.id===job.id).result,'Fixture receipt')
  // Keep this transient listener open to verify revocation after removing its last machine.
  await local('invite',{accountId:'owner',host})
  await local('unpair',{id:pc.deviceId})
  await peer('resources',idle,401)
  assert.ok(!(await web('state')).pool.machines.some(m=>m.id===pc.deviceId))
})
