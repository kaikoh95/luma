// The connector checks of the group repeat (plan 12, acceptance): repeats, limits and losses. tests/connector.test.js
// runs them. Each section keeps its own helpers in a block.
import {PassThrough} from 'node:stream'
import {createInterface} from 'node:readline'
import {answered} from '../world.js'
import {forEngine} from '../fixture-scripts.js'
import {player} from '../evidence.js'
import {used} from '../surfaces.js'
import * as launcher from '../../../hub/luma-mcp.js'
import * as messages from '../../../hub/connector-channel.js'
import * as codec from '../../../hub/connector-mcp.js'
import * as tools from '../../../hub/connector-tools.js'
import {exchange,savedList} from '../stubs.js'
import {createGate} from '../../../hub/engine-gate.js'
import {products} from '../products.js'
import * as connector from '../../../hub/connector.js'
import {asks,limits} from '../../../hub/engine-contract.js'
import {randomUUID} from 'node:crypto'
import {clock as scripted} from '../clock.js'
import {createStore} from '../store.js'
import {fixture} from '../fixture.js'

export const checks={}

// same key, key rules, possible repeat
{
  const DAY=86400000
  const A1=fixture.connections[0].id
  const EDIT=fixture.requests['draft-edit'].input
  const RUN=fixture.requests['machine-run'].input
  const titled=title=>({title,content:'Made by the check.'})

  // A world of the draft edit as the agent sees it, with the agent over MCP through the real codec, launcher and channel.
  async function setup({world,surfaces,assert},name='draft-edit'){
    const w=await world({fixture:forEngine(name,'agent')})
    assert.deepEqual(w.open(),[])
    const bot=surfaces.agent({contract:w.contract,stamp:w.stamp,toolCall:w.toolCall,clock:w.clock,label:'atlas'},{codec:w.parts.codec,launcher:w.parts.launcher,channel:w.parts.channel})
    return {w,bot,view:()=>w.parts.journal.view}
  }

  const draftNew=(bot,title)=>bot.command({action:'notes.draft.new',input:titled(title)})

  // What one operation left: its receipts, and the drafts and operations of the whole store.
  const left=(view,result)=>({receipts:view.receipts(result.ids.run),drafts:view.drafts('connection:'+A1).length})

  // Entries that the coordinator writes itself, as world.js writes them.
  async function write(w,make){
    const account=fixture.accounts[0].id, coordinator=fixture.machines[0].id
    const head={epoch:w.authority.epoch(),workspace:fixture.workspaces[0].id,account,
      requester:{kind:'coordinator',id:coordinator,account,machine:coordinator,grant:'none',origin:'none'},
      run:null,step:null,operation:null}
    await w.parts.journal.transact(view=>({entries:make(view).map(entry=>({...head,...entry}))}),{flush:true,lane:'owner'})
  }

  const access=(w,change)=>write(w,view=>{
    const made=w.parts.access.change(view,{id:A1,record:null,by:null,reason:null,confirmed:{passport:true,owner:true},...change})
    if(!made.ok) throw new Error('access change refused: '+made.code)
    return made.entries
  })

  Object.assign(checks,{
    'same-key-same-receipt':async deps=>{
      const {assert}=deps

      // twice, then after a restart, then at the daily limit
      {
        const {w,bot,view}=await setup(deps)
        try{
          const first=await bot.command({action:'notes.draft.change',input:EDIT})
          assert.equal(first.problem,null)
          assert.equal(first.state,'done')
          assert.equal(first.repeated,null)
          const firstAt=view().operation(first.ids.operation).at
          const stored=left(view(),first)
          assert.equal(stored.receipts.length,1)
          assert.equal(stored.drafts,1)
          assert.equal(first.ids.receipt,stored.receipts[0].id)

          const same=async(label)=>{
            const again=await bot.resend()
            assert.deepEqual(again.repeated,{at:firstAt},label)
            assert.equal(again.problem,null,label)
            assert.equal(again.ids.operation,first.ids.operation,label)
            assert.equal(again.ids.receipt,first.ids.receipt,label)
            assert.deepEqual(left(view(),again),stored,label)
          }
          await w.clock.advance(5000)
          await same('twice')
          await w.restart()
          await w.clock.advance(5000)
          await same('after a restart')
        }finally{ await w.close() }
      }

      // at the daily limit: the asks of the day, which is the limit that a request in words meets
      {
        const {w,bot,view}=await setup(deps,'greeting')
        try{
          const owner=deps.surfaces.app({contract:w.contract,stamp:w.stamp,clock:w.clock})
          const waits=await bot.ask({text:'hello',wait:0})
          assert.equal(waits.state,'waiting')
          await answered(w.clock,owner.press({handoff:waits.waiting.handoff,decision:'approve'}))
          await w.clock.advance(5000)
          const first=await bot.read({operation:waits.ids.operation,wait:0})
          assert.equal(first.state,'done')
          assert.ok(first.ids.receipt)
          // the 50 asks of the day are used up
          await write(w,()=>[{type:'limit.reserved',actor:'connection:'+A1,reservation:'resv_'+'d'.repeat(32),parent:null,
            runs:0,dispatches:0,calls:0,wallMs:0,outputBytes:0,money:null,raises:0,asks:50,drafts:0,draftBytes:0,addresses:0,
            fetches:0,webBytes:0,localMs:0}])
          const again=await bot.resend()
          assert.equal(again.problem,null)
          assert.equal(again.ids.receipt,first.ids.receipt)
          assert.deepEqual(again.repeated,{at:view().operation(first.ids.operation).at})
          assert.equal(view().receipts(first.ids.run).length,1)
          assert.equal(w.report().modelCalls,1)
          const other=await bot.ask({text:'hello again',wait:0})
          assert.equal(other.problem,'limit_reached','a new key meets the daily limit')
        }finally{ await w.close() }
      }

      // at the same moment
      {
        const {w,bot,view}=await setup(deps)
        try{
          const one=draftNew(bot,'At one moment'), two=bot.resend()
          const [a,b]=await Promise.all([one,two])
          assert.equal(a.problem,null)
          assert.equal(b.problem,null)
          assert.equal(a.ids.operation,b.ids.operation)
          assert.equal(a.ids.receipt,b.ids.receipt)
          assert.equal(view().receipts(a.ids.run).length,1)
          assert.equal(view().drafts('connection:'+A1).length,1)
          assert.equal([a,b].filter(r=>r.repeated===null).length,1,'one is the first and one the repeat')
          assert.deepEqual([a,b].find(r=>r.repeated).repeated,{at:view().operation(a.ids.operation).at})
        }finally{ await w.close() }
      }

      // an ended, paused or narrowed connection gets its code and no receipt
      const narrowed={...fixture.connections[0],scopes:fixture.connections[0].scopes.filter(s=>s.scope!=='notes:draft')}
      for(const [change,code] of [
        [{op:'end'},'ended'],
        [{op:'pause',by:'owner'},'paused'],
        [{op:'narrow',record:narrowed},'scope_needed']
      ]){
        const {w,bot}=await setup(deps)
        try{
          const first=await draftNew(bot,'Before the '+change.op)
          assert.equal(first.problem,null)
          assert.ok(first.ids.receipt)
          await access(w,change)
          const again=await bot.resend()
          assert.equal(again.problem,code,change.op)
          assert.equal(again.ids.receipt,null,change.op)
          assert.equal(again.repeated,null,change.op)
          assert.deepEqual(again.data,[],change.op)
        }finally{ await w.close() }
      }
    },

    'key-rules':async deps=>{
      const {assert}=deps
      const {w,view}=await setup(deps)
      try{
        // The surfaces make their own keys, so the key under test goes to toolCall of Contract C.
        const account=fixture.accounts[0]
        const channel={via:'local',account,constellation:fixture.constellation,workspace:fixture.workspaces[0].id,
          machine:fixture.machines[0].id,deviceClass:'hub',shares:0,label:'atlas',handle:null,capability:null,peer:null,
          insideRun:false,proof:null}
        const call=(input)=>{
          const who=w.stamp(channel)
          assert.equal(who.ok,true)
          return w.toolCall({channel,requester:who.requester,tool:'notes_draft',input,signal:new AbortController().signal})
        }
        const operations=()=>view().drafts('connection:'+A1).length

        const short=await call({...titled('Short'),key:'k'.repeat(21)})
        assert.equal(short.problem,'key_required','a key of 21 characters')
        assert.equal(short.ids.operation,null)
        const missing=await call(titled('Missing'))
        assert.equal(missing.problem,'key_required','no key')
        assert.equal(missing.ids.operation,null)
        assert.equal(operations(),0)

        const key='k'.repeat(22)
        const first=await call({...titled('Kept'),key})
        assert.equal(first.problem,null,'22 characters are enough')
        assert.equal(operations(),1)

        const reused=await call({...titled('Other input'),key})
        assert.equal(reused.problem,'key_reused')
        assert.equal(reused.ids.receipt,null)
        assert.equal(operations(),1)

        // 29 days on the key still names its receipt, and 31 days on it is too old
        await w.clock.advance(29*DAY)
        const young=await call({...titled('Kept'),key})
        assert.equal(young.ids.receipt,first.ids.receipt)
        assert.ok(young.repeated)
        await w.clock.advance(2*DAY)
        const old=await call({...titled('Kept'),key})
        assert.equal(old.problem,'key_expired')
        assert.equal(old.ids.receipt,null)
        assert.equal(view().receipts(first.ids.run).length,1)
      }finally{ await w.close() }
    },

    'possible-repeat':async deps=>{
      const {assert}=deps
      const {w,bot,view}=await setup(deps,'machine-run')
      try{
        const run=extra=>bot.command({action:'tasks.run',input:{...RUN,...extra},wait:0})
        const cards=()=>view().waiting({}).length

        const first=await run()
        assert.equal(first.problem,null)
        assert.equal(first.state,'waiting')

        const again=await run()
        assert.equal(again.problem,'possible_repeat')
        assert.equal(again.ids.operation,first.ids.operation,'it names the open operation')
        assert.equal(again.ids.run,null)
        assert.equal(cards(),1)

        const second=await run({separate_from:first.ids.operation})
        assert.equal(second.problem,null)
        assert.equal(second.state,'waiting')
        assert.notEqual(second.ids.operation,first.ids.operation)
        assert.notEqual(second.ids.run,first.ids.run)
        assert.equal(second.repeated,null)
        assert.equal(cards(),2)
        assert.equal(w.report().launches,0)
      }finally{ await w.close() }
    }
  })
}

// losses and dropped messages
{
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  const row=(hop,message,nth,what)=>({hop,message,nth,what,ms:0,for:'all',holds:null})

  // A player of hub-executor rows that also keeps every message that Luma sent to a machine.
  function wire(rows=[]){
    const faults=player(rows), sent=[]
    return {used:faults.used,sent:op=>sent.filter(one=>one===op).length,
      play(hop,message){ if(hop==='hub-executor') sent.push(message); return faults.play(hop,message) }}
  }

  async function machineRun(world,{rows,events}={}){
    const built=forEngine('machine-run','app')
    // events: the provider's script of this check, in place of the case's.
    const fixture=events?{...built,provider:[{...built.provider[0],events:events(built.provider[0].events)}]}:built
    const link=wire(rows)
    const w=await world({fixture,faults:link})
    return {w,link,request:fixture.request,coordinator:fixture.coordinator,account:fixture.accounts[0]}
  }

  const press=(w,app,result)=>answered(w.clock,app.press({handoff:result.waiting.handoff,decision:'approve'}))
  // The owner's own typed command starts at once. What waits for a press is pressed.
  const pressed=(w,app,result)=>result.state==='waiting'?press(w,app,result):result

  // Moves the scripted clock until the read is no longer running.
  async function until(w,read,step=500){
    let now=await read()
    for(let turn=0;turn<200 && now.state==='running';turn++){
      await w.clock.advance(step)
      await settle()
      now=await read()
    }
    return now
  }

  const receiptsOf=(w,result)=>w.parts.journal.view.receipts(result.ids.run)

  async function unknownStaysUnknown({world,surfaces,assert,collect}){
    const {w,link,request,coordinator,account}=await machineRun(world,
      {rows:[row('hub-executor','launch',1,'drop-reply'),row('hub-executor','lookup',1,'drop-reply')]})
    assert.deepEqual(w.open(),[])
    const app=surfaces.app(w)
    const raised=await app.command({...request,wait:0})
    const {operation}=raised.ids
    const read=()=>app.read({operation,wait:0})
    await w.clock.advance(100)
    const lost=await read()
    const unknown=async()=>{
      const now=await read()
      assert.equal(now.state,'unknown')
      assert.equal(now.problem,'unknown_outcome')
      assert.equal(link.sent('launch'),1,'nothing is resent')
      assert.equal(w.report().launches,1)
      return now
    }
    assert.equal(lost.state,'unknown')
    await unknown()
    // Time alone changes nothing, and neither does the client's repeat.
    await w.clock.advance(120000)
    await unknown()
    const again=await app.resend()
    assert.equal(again.state,'unknown')
    assert.ok(again.repeated,'the repeat is marked')
    assert.equal(again.ids.operation,operation)
    await unknown()
    assert.equal(receiptsOf(w,again).length,0)
    assert.equal(link.sent('lookup'),1)

    const channel={via:'app',account,constellation:forEngine('machine-run','app').constellation,
      workspace:forEngine('machine-run','app').workspaces[0].id,machine:coordinator,deviceClass:'desktop',shares:0,
      label:null,handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}
    const reconciled=await w.contract.reconcile({channel,requester:w.stamp(channel).requester,
      input:{operation},signal:new AbortController().signal})
    const settled=await until(w,read)
    assert.equal(settled.state,'reported')
    assert.equal(link.sent('lookup'),2)
    assert.equal(link.sent('launch'),1)
    assert.equal(w.report().launches,1)
    assert.equal(w.report().duplicates,0)
    assert.deepEqual(receiptsOf(w,settled).map(receipt=>receipt.outcome),['reported'])
    assert.deepEqual(link.used(),[])
    collect({check:'unknown-stays-unknown',results:[lost,again,reconciled,settled]})
    await w.close()
  }

  // An agent's program over MCP: its own launcher and its own end of the channel to the hub. kill() is what the death
  // of that process leaves behind: its end of the channel closes, and no line comes or goes any more.
  function process_(w,{coordinator,account,fixture}){
    const channel={via:'local',account,constellation:fixture.constellation,workspace:fixture.workspaces[0].id,
      machine:coordinator,deviceClass:'hub',shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,
      proof:null}
    const stdin=new PassThrough(), stdout=new PassThrough(), pending=new Map()
    const [near,far]=messages.pair({peerA:null,peerB:null})
    let sent=0
    const write=message=>stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
    const ask=(method,params)=>new Promise(resolve=>{
      pending.set(++sent,resolve)
      write({id:sent,method,params})
    })
    messages.serve(w,{channel:{...channel,label:'atlas'},stream:far,clock:w.clock})
    createInterface({input:stdout}).on('line',line=>{
      const {id,result}=JSON.parse(line)
      pending.get(id)?.(result)
      pending.delete(id)
    })
    const ended=launcher.run({argv:['--as','atlas'],env:{},stdin,stdout,clock:w.clock,tools,connect:async()=>near,
      readFile:()=>'',readDescriptor:()=>'',unlink(){}})
    const ready=ask('initialize',{protocolVersion:'2025-11-25',capabilities:{},
      clientInfo:{name:'simulator',version:'1'}}).then(()=>write({method:'notifications/initialized'}))
    return {
      async tool(name,input){
        await ready
        return (await ask('tools/call',{name,arguments:input})).structuredContent
      },
      async kill(){
        stdout.removeAllListeners('data')
        pending.clear()
        near.close()
        stdin.end()
        await ended
      }
    }
  }

  async function disconnectIsNotStop({world,surfaces,assert,collect}){
    // The report comes a minute of the clock after the start, so that the launcher dies in the middle of the run.
    const run=await machineRun(world,{events:events=>events.map(event=>
      event.type==='report'?{...event,afterMs:60000}:event)})
    const {w,link,request}=run
    assert.deepEqual(w.open(),[])
    const app=surfaces.app(w)
    const built=forEngine('machine-run','app')
    const first=process_(w,{...run,fixture:built})
    const key='0d6f1a2b-3333-4333-8333-000000000001'
    const raised=await first.tool('tasks_run',{...request.input,key,wait:0})
    assert.equal(raised.state,'waiting')
    const {operation}=raised.ids
    const going=await press(w,app,raised)
    assert.equal(going.state,'running')

    // The launcher dies while it holds a read of the run.
    let heard=false
    first.tool('luma_check',{operation,wait:20}).then(()=>{ heard=true })
    for(let turn=0;turn<5;turn++) await settle()
    assert.equal(heard,false,'the read is still held')
    await first.kill()
    await w.clock.advance(5000)
    assert.equal(heard,false)
    assert.equal(link.sent('stop'),0,'nothing stops the provider')

    const second=process_(w,{...run,fixture:built})
    const back=await second.tool('luma_check',{key,wait:0})
    assert.equal(back.ids.operation,operation)
    assert.equal(back.ids.run,going.ids.run)
    assert.equal(back.state,'running')
    // Every 5 s: a connection has a limit of calls in a minute.
    const done=await until(w,()=>second.tool('luma_check',{key,wait:0}),5000)
    assert.equal(done.state,'reported')
    assert.equal(done.ids.run,going.ids.run)
    assert.equal(link.sent('stop'),0)
    assert.equal(link.sent('launch'),1)
    assert.equal(w.report().launches,1)
    assert.deepEqual(receiptsOf(w,done).map(receipt=>receipt.outcome),['reported'])
    collect({check:'disconnect-is-not-stop',results:[raised,going,back,done]})
    await second.kill()
    await w.close()
  }

  // The two hops of an agent. Every drop has a send of its own: two reply drops on one send, or one repeat at both hops,
  // would be one loss, and used() would not show it. A request dropped at the first hop never reaches the second, so the
  // second hop counts from the second send on.
  async function agentHops({world,surfaces,assert,collect}){
    const {w,link,request}=await machineRun(world)
    const faults=[row('client-launcher','start',1,'drop-request'),row('client-launcher','start',2,'drop-reply'),
      row('launcher-hub','start',2,'drop-request'),row('launcher-hub','start',3,'drop-reply')]
    let arrived=0
    const toolCall=call=>{ if(call.tool==='tasks_run') arrived++; return w.toolCall(call) }
    const agent=surfaces.agent({...w,toolCall,faults,label:'atlas'},
      {codec,launcher,channel:messages})
    const app=surfaces.app(w)
    const firstAt=w.clock.now()

    assert.deepEqual(await agent.command({...request,wait:0}),{lost:true},'send 1: the request, client to launcher')
    const key=agent.lastKey()
    assert.equal(arrived,0)
    assert.deepEqual(await agent.resend(),{lost:true},'send 2: the reply, launcher to client')
    assert.equal(arrived,1)
    const raised=await agent.read({key,wait:0})
    assert.equal(raised.state,'waiting')
    const {operation}=raised.ids
    // The owner presses now, so that each later repeat comes after the effect.
    await press(w,app,raised)
    await until(w,()=>app.read({operation,wait:0}))

    assert.deepEqual(await agent.resend(),{lost:true},'send 3: the request, launcher to hub')
    assert.equal(arrived,1)
    assert.deepEqual(await agent.resend(),{lost:true},'send 4: the reply, hub to launcher')
    assert.equal(arrived,2)
    const kept=await agent.resend()
    assert.equal(arrived,3,'five sends, three at the hub')
    assert.deepEqual(used(faults),[])
    assert.equal(kept.ids.operation,operation)
    assert.equal(kept.state,'reported')
    assert.equal(kept.repeated?.at,firstAt)
    assert.equal(w.report().cards,1)
    assert.equal(w.report().launches,1)
    assert.equal(w.report().duplicates,0)
    assert.equal(link.sent('launch'),1)
    assert.equal(receiptsOf(w,kept).length,1)
    collect({check:'drop-each-message',results:[raised,kept]})
    await w.close()
  }

  // Hub and executor, one world for each drop. Luma sends nothing again by itself, so the retry is the client's: the
  // same key gets the stored result.
  async function executorHop({world,surfaces,assert,collect},op,what){
    const at=op+' '+what
    const {w,link,request}=await machineRun(world,{rows:[row('hub-executor',op,1,what)]})
    const app=surfaces.app(w)
    const raised=await app.command({...request,wait:0})
    const {operation}=raised.ids
    const read=()=>app.read({operation,wait:0})
    await pressed(w,app,raised)
    let ended=await until(w,read)
    // A lost acknowledgement is after the run's end: let the clock pass it.
    await w.clock.advance(5000)
    assert.deepEqual(link.used(),[],at)

    const retried=await app.resend()
    assert.equal(retried.ids.operation,operation,at)
    assert.ok(retried.repeated,at)
    assert.equal(retried.state,ended.state,at)
    if(op==='launch' && what==='drop-request'){
      // The machine never had it: it is withdrawn and nothing ran. Only the owner's continue makes a new attempt.
      assert.equal(ended.state,'blocked',at)
      assert.equal(ended.problem,'machine_offline',at)
      assert.equal(w.report().launches,0,at)
      const next=await app.continue({operation})
      await pressed(w,app,next)
      ended=await until(w,read)
      assert.equal((await app.resend()).state,'reported',at)
    }
    assert.equal(ended.state,'reported',at)
    assert.equal(w.report().launches,1,at+': one effect')
    assert.equal(w.report().duplicates,0,at)
    assert.equal(receiptsOf(w,ended).filter(receipt=>receipt.outcome==='reported').length,1,at)
    collect({check:'drop-each-message',results:[raised,retried,ended]})
    await w.close()
  }

  // The same hop for a command that the machine performs itself. A command is never sent a second time, so a request that
  // was dropped leaves no effect: the machine is told to withdraw it, and the retry gets that stored result.
  async function commandHop({world,surfaces,assert,collect},what){
    const at='do '+what
    const {w,link,request}=await machineRun(world,{rows:[row('hub-executor','do',1,what)]})
    const app=surfaces.app(w)
    const raised=await app.command({action:'devices.run.timer',
      input:{machine:request.input.machine,action:'timer',seconds:5},wait:0})
    const {operation}=raised.ids
    const read=()=>app.read({operation,wait:0})
    await pressed(w,app,raised)
    const ended=await until(w,read)
    const retried=await app.resend()
    assert.equal(retried.ids.operation,operation,at)
    assert.ok(retried.repeated,at)
    assert.equal(retried.state,ended.state,at)
    const lost=what==='drop-request'
    assert.equal(ended.state,lost?'blocked':'done',at)
    assert.equal(ended.problem,lost?'machine_offline':null,at)
    assert.equal(w.report().effects,lost?0:1,at+': one effect at most')
    assert.equal(w.report().duplicates,0,at)
    assert.equal(link.sent('do'),1,at+': the command is not sent again')
    assert.deepEqual(link.used(),[],at)
    collect({check:'drop-each-message',results:[raised,retried,ended]})
    await w.close()
  }

  // What every lost message of a running launch must leave: one launch at most, nothing twice, and no run that stands
  // at running with nobody on it.
  async function settledOnce(assert,w,read,at){
    // In steps, so that whoever drives the run gets its turns: two minutes are far past every script of these cases.
    for(let moved=0;moved<120000;moved+=500){
      await w.clock.advance(500)
      await settle()
    }
    const now=await read()
    assert.notEqual(now.state,'running',at)
    assert.ok(w.report().launches<=1,at+': one launch at most')
    assert.ok(w.report().effects<=1,at+': one effect at most')
    assert.equal(w.report().duplicates,0,at)
    return now
  }

  // A stop that was lost either way is sent again until the provider confirms (Contract M, STOP).
  async function stopHop({world,surfaces,assert,collect},what){
    const at='stop '+what
    const {w,link,request}=await machineRun(world,{rows:[row('hub-executor','stop',1,what)],events:()=>[
      {type:'progress',afterMs:500,text:'Working.'},
      {type:'report',afterMs:600000,text:'Done.',outcome:'reported',files:[]}]})
    const app=surfaces.app(w)
    const raised=await app.command({...request,wait:0})
    const {operation}=raised.ids
    const read=()=>app.read({operation,wait:0})
    await w.clock.advance(1000)
    const asked=await answered(w.clock,app.stop())
    assert.ok(['unknown','stopped','running'].includes(asked.state),at+': '+asked.state)
    const ended=await settledOnce(assert,w,read,at)
    assert.equal(ended.state,'stopped',at)
    assert.ok(link.sent('stop')>=2,at+': the stop is sent again')
    assert.equal(w.machines.counts().stops,1,at+': the provider is told once')
    assert.deepEqual(link.used(),[],at)
    collect({check:'drop-each-message',results:[raised,asked,ended]})
    await w.close()
  }

  // An answer to a provider's prompt that was lost either way is sent again, and the executor gives it on once.
  async function answerHop({world,surfaces,assert,collect},what,choices=[]){
    const at='answer '+what+(choices.length?' to a choice':'')
    const {w,link,request}=await machineRun(world,{rows:[row('hub-executor','answer',1,what)],events:()=>[
      {type:'prompt',afterMs:500,prompt:'p1',text:'May the check write a folder?',
        choices,expires:forEngine('machine-run','app').at+3600000},
      {type:'report',afterMs:5000,text:'Done.',outcome:'reported',files:[]}]})
    const app=surfaces.app(w)
    const raised=await app.command({...request,wait:0})
    const {operation}=raised.ids
    const read=()=>app.read({operation,wait:0})
    await w.clock.advance(2000)
    const prompted=await read()
    assert.equal(prompted.state,'waiting',at)
    const pressedPrompt=await answered(w.clock,
      app.press({handoff:prompted.waiting.handoff,
        ...choices.length?{decision:'choose',choice:choices[0].id}:{decision:'approve'}}))
    const ended=await settledOnce(assert,w,read,at)
    assert.equal(ended.state,'reported',at)
    assert.equal(link.sent('answer'),2,at+': the answer is sent again')
    assert.equal(w.machines.counts().prompts,1,at)
    assert.equal(w.report().launches,1,at)
    assert.deepEqual(link.used(),[],at)
    collect({check:'drop-each-message',results:[raised,pressedPrompt,ended]})
    await w.close()
  }

  // withdraw follows a launch or a command that never arrived. When it is lost too, nothing is proven, so the run is
  // unknown until the owner's reconcile asks again (Contract M, LOST LAUNCH OR RESULT).
  async function withdrawHop({world,surfaces,assert,collect},of,what){
    const at='withdraw after a lost '+of+', '+what
    const {w,link,request,coordinator,account}=await machineRun(world,
      {rows:[row('hub-executor',of,1,'drop-request'),row('hub-executor','withdraw',1,what)]})
    const app=surfaces.app(w)
    const raised=await app.command(of==='launch'?{...request,wait:0}:{action:'devices.run.timer',
      input:{machine:request.input.machine,action:'timer',seconds:5},wait:0})
    const {operation}=raised.ids
    const read=()=>app.read({operation,wait:0})
    await pressed(w,app,raised)
    const lost=await settledOnce(assert,w,read,at)
    assert.equal(lost.state,'unknown',at)
    assert.equal(lost.problem,'unknown_outcome',at)
    const channel={via:'app',account,constellation:forEngine('machine-run','app').constellation,
      workspace:forEngine('machine-run','app').workspaces[0].id,machine:coordinator,deviceClass:'desktop',shares:0,
      label:null,handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}
    const reconciled=await answered(w.clock,w.contract.reconcile({channel,requester:w.stamp(channel).requester,
      input:{operation},signal:new AbortController().signal}))
    const ended=await settledOnce(assert,w,read,at)
    assert.equal(ended.state,'blocked',at)
    assert.equal(ended.problem,'machine_offline',at)
    assert.equal(link.sent('withdraw'),2,at)
    assert.equal(link.sent(of),1,at+': nothing is sent a second time')
    assert.equal(w.report().launches,0,at)
    assert.equal(w.report().effects,0,at)
    assert.deepEqual(link.used(),[],at)
    collect({check:'drop-each-message',results:[raised,lost,reconciled,ended]})
    await w.close()
  }

  async function dropEachMessage(args){
    await agentHops(args)
    for(const op of ['launch','poll','acknowledge'])
      for(const what of ['drop-request','drop-reply']) await executorHop(args,op,what)
    for(const what of ['drop-request','drop-reply']) await commandHop(args,what)
    for(const what of ['drop-request','drop-reply']){
      await stopHop(args,what)
      await answerHop(args,what)
      for(const of of ['launch','do']) await withdrawHop(args,of,what)
    }
    // A prompt that offers choices, last, so that everything above is judged first.
    for(const what of ['drop-request','drop-reply'])
      await answerHop(args,what,[{id:'allow',label:'Allow'},{id:'deny',label:'Deny'}])
  }

  Object.assign(checks,{
    'unknown-stays-unknown':unknownStaysUnknown,
    'disconnect-is-not-stop':disconnectIsNotStop,
    'drop-each-message':dropEachMessage
  })
}

// revoked while queued
{
  // revoked-while-queued. The connection ends by a pending revocation of the authority (12: "Pending revocations and the
  // coordinator's epoch: simulated"), at a moment that a wrapper round the real gate names by its point.

  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  const signal=()=>new AbortController().signal
  const step=(type,afterMs,extra={})=>({type,afterMs,...extra})
  const progress=(afterMs,text)=>step('progress',afterMs,{text})
  const report=text=>step('report',500,{text,outcome:'reported',files:[]})

  // A world of the machine case with its own provider events, the real gate seen through a hook, and the real tool
  // call seen through a record of what a provider inside a run was answered.
  async function setup(createWorld,{events=[report('done')]}={}){
    const built=forEngine('machine-run','agent')
    built.provider=[{for:{case:'machine-run',nth:1},events,keeps:true,outcome:'reported'}]
    const hook={before:null,after:null,readBack:null}, bridged=[]
    const world=await createWorld({fixture:built,modules:{
      'tests/simulator/products.js':{products(...made){
        const port=products(...made)
        return {...port,readBack(...asked){ hook.readBack?.(); return port.readBack(...asked) }}
      }},
      'hub/engine-gate.js':{createGate(parts){
        const gate=createGate(parts)
        return {...gate,check(view,call){
          hook.before?.(call)
          const checked=gate.check(view,call)
          hook.after?.(call,checked)
          return checked
        }}
      }},
      'hub/connector.js':{...connector,createToolCall(parts){
        const call=connector.createToolCall(parts)
        return async made=>{
          const result=await call(made)
          bridged.push({channel:made.channel.via,tool:made.tool,result})
          return result
        }
      }}
    }})
    const channel=over=>({account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
      machine:built.coordinator,shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,...over})
    const agent=channel({via:'local',deviceClass:'hub',label:'atlas',proof:null})
    const owner=channel({via:'app',deviceClass:'desktop',proof:'os-prompt'})
    const call=(by,entry,input)=>world.contract[entry]({channel:by,requester:world.stamp(by).requester,input,signal:signal()})
    let keys=0
    const key=()=>'6b8f0d3c-1111-4222-8333-'+String(++keys).padStart(12,'0')
    const start=(action,input,{wait=0,id=key()}={})=>call(agent,'start',{action,input,key:id,separateFrom:null,wait,
      base:null,deadline:null,minted:false,review:false,tell:'client'})
    const view=()=>world.parts.journal.view
    const inspect=(operation,{wait=0,cursor=null}={})=>call(agent,'inspect',{operation,wait,cursor,includeText:true})
    const press=(handoff,decision='approve')=>{
      const held=view().handoff(handoff)
      const card=JSON.parse(view().text(held.card).text)
      return answered(world.clock,call(owner,'answer',{handoff,digest:held.digest,decision,choice:null,text:null,
        shown:card.files.map(file=>file.sha)}))
    }
    const run=async(ms=30000)=>{
      for(let moved=0;moved<ms;moved+=500){ await settle(); await world.clock.advance(500) }
    }
    // What had started when the connection ended. end() may be called from a hook, so it only counts.
    const tally=()=>{
      const made=world.report(), far=world.machines.counts()
      return {effects:made.effects,launches:made.launches,prompts:far.prompts,modelCalls:made.modelCalls,
        drafts:view().rows('drafts').length}
    }
    let atEnd=null
    const end=()=>{
      if(atEnd) return
      atEnd=tally()
      world.authority.revoke({id:'rev_1',connection:built.connections[0].id,to:'ended',reason:null})
    }
    // What started after the end.
    const since=()=>{
      if(!atEnd) throw new Error('the connection never ended: the point was not reached')
      const now=tally()
      return Object.fromEntries(Object.keys(now).map(name=>[name,now[name]-atEnd[name]]))
    }
    return {built,world,hook,bridged,agent,owner,call,start,inspect,press,run,view,end,since,key}
  }

  const NOTHING={effects:0,launches:0,prompts:0,modelCalls:0,drafts:0}
  const sent=result=>({state:result.state,problem:result.problem,data:result.data.length})

  async function revoked({world:createWorld,assert,collect}){
    const table=[], results=[]
    async function point(name,how,options,script){
      const at=await setup(createWorld,options)
      try{
        assert.deepEqual(at.world.open(),[],name)
        const {out,operation=null,extra=NOTHING}=await script(at)
        // Every answer that the connection gets after the end, the one in flight and a later read, carries no data.
        const later=operation?[await at.inspect(operation,{cursor:'start'})]:[]
        for(const result of [...out,...later]){
          results.push(result)
          assert.deepEqual({problem:result.problem,data:result.data},{problem:'ended',data:[]},name)
        }
        await at.run(5000)
        const after=at.since()
        assert.deepEqual(after,extra,name+': what started after the end')
        table.push({point:name,how,after,sent:[...out,...later].map(sent)})
      }finally{ await at.world.close() }
    }
    const task=at=>at.built.request.input
    const change=forEngine('draft-edit','agent').request.input
    const beforeCheck=(at,wanted)=>{ at.hook.before=call=>{ if(wanted(call)) at.end() } }
    // The end arrives once the transaction that holds this yes has run, so before anything that follows it.
    const afterCheck=(at,wanted)=>{ at.hook.after=(call,checked)=>{ if(checked.ok && wanted(call)) queueMicrotask(at.end) } }

    await point('before admission','start of tasks.run',{},async at=>{
      at.end()
      const refused=await at.start('tasks.run',task(at))
      assert.equal(refused.ids.run,null)
      assert.equal(at.view().waiting({}).length,0)
      return {out:[refused]}
    })

    await point('while waiting','tasks.run waits for its card; the owner presses after the end',{},async at=>{
      const waiting=await at.start('tasks.run',task(at))
      assert.equal(waiting.state,'waiting')
      at.end()
      const pressed=await at.press(waiting.waiting.handoff)
      assert.notEqual(pressed.problem,null)
      assert.equal(at.view().waiting({}).length,0,'the card is closed')
      return {out:[],operation:waiting.ids.operation}
    })

    await point('after the press','Save pressed for a waiting notes_save; ends once the press is taken',{},async at=>{
      await at.start('notes.draft.change',change,{wait:20})
      const [card]=at.view().waiting({})
      const [row]=at.view().rows('drafts')
      const save=await at.start('notes.save',{draft:row.id})
      assert.equal(save.state,'waiting')
      const [note]=at.built.rows.notes
      afterCheck(at,call=>call.point==='press')
      await at.press(card.id,'save')
      await at.run()
      at.hook.after=null
      assert.equal(at.view().row('notes',note.id).revision,note.revision,'nothing is saved')
      return {out:[],operation:save.ids.operation}
    })

    await point('before the work is handed on','tasks.run pressed; ends before the gate at handover',{},async at=>{
      const waiting=await at.start('tasks.run',task(at))
      beforeCheck(at,call=>call.point==='handover')
      await at.press(waiting.waiting.handoff)
      return {out:[],operation:waiting.ids.operation}
    })

    await point('at the effect','notes.draft.change; ends before the gate at effect',{},async at=>{
      beforeCheck(at,call=>call.point==='effect')
      const answer=await at.start('notes.draft.change',change,{wait:20})
      assert.equal(at.view().rows('drafts').length,0,'no draft is staged')
      return {out:[answer],operation:answer.ids.operation}
    })

    const bridging={events:[progress(500,'working'),step('tool',40000,{tool:'notes_draft',input:{...change,
      key:'4e700000-0000-4000-8000-000000000001'}}),step('stopped',500)]}
    await point('during a provider run','the provider works and makes a bridge call after the end',bridging,async at=>{
      const waiting=await at.start('tasks.run',task(at))
      await at.press(waiting.waiting.handoff)
      assert.equal(at.world.machines.counts().launches,1)
      assert.equal(at.bridged.length,0)
      at.end()
      await at.run(60000)
      assert.equal(at.world.machines.counts().stops>0,true,'the provider is told to stop')
      assert.equal(at.bridged.length,1,'the bridge call arrived')
      const [{channel,result}]=at.bridged
      assert.equal(channel,'bridge')
      assert.ok(['ended','not_connected'].includes(result.problem),'bridge call: '+result.problem)
      assert.deepEqual(result.data,[])
      table.bridge=sent(result)
      return {out:[],operation:waiting.ids.operation}
    })

    // The same held read twice: first with the connection in place, so that there is something that could leave.
    const heldRead=async (at,ends)=>{
      const waiting=await at.start('tasks.run',task(at))
      await at.press(waiting.waiting.handoff)
      const first=await at.inspect(waiting.ids.operation,{cursor:'start'})
      let done=null
      const held=at.inspect(waiting.ids.operation,{wait:25,cursor:first.ids.cursor}).then(result=>done=result)
      await settle()
      assert.equal(done,null,'the read is held')
      if(ends) at.end()
      await at.run(30000)
      await held
      return {waiting,done}
    }
    const late={events:[progress(30000,'late-line-7731'),step('stopped',500)]}
    {
      const control=await setup(createWorld,late)
      const {done}=await heldRead(control,false)
      assert.match(JSON.stringify(done.data),/late-line-7731/,'without the end the held read carries the line')
      await control.world.close()
    }
    await point('while a read is held','luma_check held while the provider works',late,async at=>{
      const {waiting,done}=await heldRead(at,true)
      return {out:[done],operation:waiting.ids.operation}
    })

    await point('between effect and read-back','notes.draft.change; ends once the effect is appended, as its read-back begins',{},async at=>{
      at.hook.readBack=at.end
      const answer=await at.start('notes.draft.change',change,{wait:20})
      // the effect had started before the end: its draft stands and its read-back settles it
      assert.equal(at.view().rows('drafts').length,1)
      const operation=at.view().recent(null,0).at(-1)
      assert.equal(at.view().receipts(operation.run)[0]?.proof,'read_back')
      return {out:[answer],operation:operation.operation}
    })

    await point('after a result is sealed and before it is sent',
      'finished tasks.run asked again by its key; ends before the gate at send',
      {events:[report('sealed-report-5520')]},async at=>{
      const id=at.key()
      const waiting=await at.start('tasks.run',task(at),{id})
      await at.press(waiting.waiting.handoff)
      await at.run()
      const control=await at.inspect(waiting.ids.operation,{cursor:'start'})
      assert.match(JSON.stringify(control.data),/sealed-report-5520/,'the sealed result would be sent')
      let checks=0
      beforeCheck(at,call=>call.point==='send' && ++checks)
      const again=await at.start('tasks.run',task(at),{id,wait:20})
      assert.equal(checks,1)
      return {out:[again],operation:waiting.ids.operation}
    })

    // The last two points use the stubs. check(point) is the real gate, asked as describe is.
    const gateAt=at=>{
      const {requester}=at.world.stamp(at.agent)
      return async point=>at.world.parts.gate.check(at.view(),{point,channel:null,requester,entry:'describe',action:null,
        input:null,key:null,fresh:null,separateFrom:null,chat:null,base:null,deadline:null,minted:false,review:false,
        run:null,origin:null,operation:null,handoff:null,admission:null,ask:null})
    }
    await point('while a cached list is served','stub savedList asks the gate at held',{},async at=>{
      const list=savedList({tools:['luma_check','tasks_run'],allowed:['luma_check','tasks_run'],check:gateAt(at)})
      assert.deepEqual(await list.list(),{ok:true,tools:['luma_check','tasks_run']})
      at.end()
      const served=await list.list()
      assert.deepEqual(served,{ok:false,code:'ended'})
      table.list=served
      return {out:[]}
    })

    await point('while a token exchange waits','stub exchange asks the gate at send on release',{},async at=>{
      const asked=[], check=gateAt(at)
      const waiting=exchange({check:point=>{ asked.push(point); return check(point) }})
      await settle()
      assert.deepEqual(asked,[])
      at.end()
      const answer=await waiting.release()
      assert.deepEqual(answer,{ok:false,code:'ended'})
      assert.deepEqual(asked,['send'])
      table.exchange=answer
      return {out:[]}
    })

    assert.equal(table.length,11)
    for(const row of table) console.log('# ROW',JSON.stringify(row))
    console.log('# STUBS',JSON.stringify({bridge:table.bridge,list:table.list,exchange:table.exchange}))
    collect({check:'revoked-while-queued',results})

    // The control of the bridge refusal, last so that the eleven points are judged first: without the end the same call
    // must be served. Without this the refusal above would prove nothing.
    {
      const control=await setup(createWorld,bridging)
      const waiting=await control.start('tasks.run',task(control))
      await control.press(waiting.waiting.handoff)
      await control.run(60000)
      assert.equal(control.bridged[0]?.result.problem,null,'without the end the bridge call is served')
      await control.world.close()
    }
  }

  Object.assign(checks,{'revoked-while-queued':revoked})
}

// limits hold
{
  const DAY=86400000
  const settle=()=>new Promise(resolve=>setImmediate(resolve))

  // The case's world with model lines that all take `ms`, and provider runs that stay open for five minutes.
  function fixtureOf({calls=80,ms=100,slow={}}={}){
    const built=structuredClone(forEngine('greeting-local-only','app'))
    built.model=Array.from({length:calls},(_,i)=>({for:{purpose:'reasoning-only',case:'limits-hold',nth:i+1},
      answer:'reply',text:'Hello.',use:[],deltas:[],kept:false,retryAfter:null,ms:slow[i+1]??ms,
      usage:{input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}}))
    built.provider=[1,2,3].map(nth=>({for:{case:'limits-hold',nth},keeps:true,outcome:'reported',events:[
      {type:'progress',afterMs:300000,text:'Running.'},
      {type:'report',afterMs:5000,text:'Done.',outcome:'reported',files:[]}]}))
    built.faults=[]
    return built
  }

  // The door of Contract V for one connection, and the owner's app.
  function doorsOf({world,surfaces},built){
    const {contract,stamp,toolCall,clock}=world
    const deps={contract,stamp,toolCall,clock}
    const agent=label=>surfaces.agent({...deps,label})
    return {app:surfaces.app(deps),agent,
      tool(label,name,input){
        const channel={via:'local',account:built.accounts[0],constellation:built.constellation,
          workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:'hub',shares:0,label,handle:null,
          capability:null,peer:null,insideRun:false,proof:null}
        return toolCall({channel,requester:stamp(channel).requester,tool:name,input,signal:new AbortController().signal})
      }}
  }

  const stateOf=(world,operation)=>{
    const {view}=world.parts.journal
    return view.run(view.operation(operation).run).state
  }
  // Moves the scripted clock until every named operation's run has ended.
  async function finish(world,operations,step=100){
    for(let turn=0;turn<2000;turn++){
      await settle()
      if(operations.every(id=>!['running','waiting'].includes(stateOf(world,id)))) return
      await world.clock.advance(step)
    }
    throw new Error('a run did not end: '+operations.map(id=>stateOf(world,id)).join(','))
  }
  const usedOf=(world,actor,name)=>{
    const {settled,open}=world.parts.journal.view.used(actor,world.clock.now()-DAY)
    return settled[name]+open[name]
  }

  Object.assign(checks,{
  'limits-hold':async({world:createWorld,surfaces,assert,collect})=>{
    const logs=[], results=[]
    const open=async(options)=>{
      const built=fixtureOf(options)
      const world=await createWorld({fixture:built})
      assert.deepEqual(world.open(),[])
      return {built,world,...doorsOf({world,surfaces},built)}
    }
    const done=async world=>{
      await collect({check:'limits-hold',logs,activity:world.parts.journal.view.activity(),results,requests:world.models.seen()})
      await world.close()
    }
    // other words each time: equal content that is not yet delivered would be answered possible_repeat
    let asked=0
    const local=()=>({text:'Tell me part '+(++asked)+' of the plan.',localOnly:true,wait:0})
    const taskOf=(built,goal)=>({action:'tasks.run',input:{machine:built.machines[1].id,provider:'claude',goal},wait:0})

    // ---- refused calls are counted
    {
      const {built,world,agent,tool}=await open()
      const [a1,a2]=built.connections.map(record=>record.id)
      const refusedRows=id=>world.parts.journal.view.activity()
        .filter(entry=>entry.kind==='refused' && entry.row.connection===id)
        .reduce((sum,entry)=>sum+entry.row.count,0)
      const answers=[]
      for(let i=0;i<limits.callsPerMinute.local+5;i++) answers.push(await tool('atlas','luma_status',{}))
      assert.equal(answers.filter(answer=>!answer.problem).length,limits.callsPerMinute.local)
      assert.equal(answers.filter(answer=>answer.problem==='limit_reached').length,5)
      assert.equal(refusedRows(a1),5,'each call over the rate is counted')
      const scoped=await agent('basil').command({action:'notes.search',input:{query:'Release'},wait:0})
      assert.equal(scoped.problem,'scope_needed')
      assert.equal(refusedRows(a2),1,'a call without its scope is counted')
      await done(world)
    }

    // ---- three pressed cards start at most two runs, pressed at the same moment
    {
      const {built,world,app,agent}=await open()
      const atlas=agent('atlas')
      for(const goal of ['first','second','third']){
        const asked=await atlas.command(taskOf(built,'Run the '+goal+' checks.'))
        assert.equal(asked.state,'waiting',asked.problem)
      }
      const cards=await app.waiting()
      assert.equal(cards.length,3)
      const pressed=await answered(world.clock,
        Promise.all(cards.map(card=>app.press({handoff:card.handoff,decision:'approve'}))))
      results.push(...pressed)
      await world.clock.advance(5000)
      assert.deepEqual(pressed.map(result=>result.problem).filter(Boolean),['limit_reached'])
      assert.equal(world.machines.counts().launches,2)
      assert.equal(world.parts.journal.view.running(null).length,2)
      assert.equal((await app.waiting()).length,1,'the third card is still open: nothing was recorded')
      await done(world)
    }

    // ---- parallel asks on the last remaining ask, and counters over a restart
    {
      const {built,world,agent}=await open()
      const actor='connection:'+built.connections[0].id, atlas=agent('atlas')
      for(let i=1;i<limits.asksPerDay;i++){
        const made=await atlas.ask(local())
        assert.equal(made.problem,null,'ask '+i)
        await finish(world,[made.ids.operation])
        await world.clock.advance(1000)
      }
      assert.equal(usedOf(world,actor,'asks'),limits.asksPerDay-1)
      const both=await Promise.all([atlas.ask(local()),atlas.ask(local())])
      assert.deepEqual(both.map(result=>result.problem).filter(Boolean),['limit_reached'],
        'two places are free and one ask is left')
      await finish(world,both.filter(result=>!result.problem).map(result=>result.ids.operation))
      assert.equal(usedOf(world,actor,'asks'),limits.asksPerDay)

      const counted=()=>world.parts.journal.view.used(actor,world.clock.now()-DAY)
      const before=structuredClone(counted())
      await world.restart({crash:true})
      assert.deepEqual(counted(),before)
      const after=await atlas.ask(local())
      assert.equal(after.problem,'limit_reached','after the restart')
      await done(world)
    }

    // ---- a limit change needs confirmation and leaves a row
    {
      const {built,world}=await open()
      const {journal,access}=world.parts
      const id=built.connections[0].id
      const stored=journal.view.connection(id)
      const next={...stored,limits:{...stored.limits,asksPerDay:5}}
      const change=confirmed=>access.change(journal.view,{op:'narrow',id,record:next,by:'owner',reason:null,confirmed})
      for(const confirmed of [null,{passport:true,owner:false},{passport:false,owner:true}])
        assert.equal(change(confirmed).code,'needs_person')
      const answer=change({passport:true,owner:true})
      assert.equal(answer.ok,true,answer.code)
      const head={epoch:built.epoch,workspace:built.workspaces[0].id,account:built.accounts[0].id,
        requester:{kind:'coordinator',id:built.coordinator,account:built.accounts[0].id,machine:built.coordinator,
          grant:'none',origin:'none'},run:null,step:null,operation:null}
      await journal.transact(()=>({entries:answer.entries.map(entry=>({...head,...entry}))}),{flush:true,lane:'owner'})
      await world.restart({crash:true})
      const kept=world.parts.journal.view.connection(id)
      assert.equal(kept.limits.asksPerDay,5)
      assert.equal(kept.grantRevision,stored.grantRevision+1)
      await done(world)
    }

    // ---- a loop that raises and withdraws cards stops at the daily count
    {
      const {built,world,app,agent}=await open()
      const atlas=agent('atlas')
      let raised=0, last=null
      for(let i=0;i<limits.raisesPerDay+5;i++){
        last=await atlas.command(taskOf(built,'Run check number '+i+'.'))
        if(last.problem) break
        assert.equal(last.state,'waiting')
        raised++
        const stopped=await atlas.stop()
        assert.equal(stopped.state,'stopped',stopped.problem)
        // past the rate of a minute, well inside the day
        await world.clock.advance(61000)
      }
      assert.equal(raised,limits.raisesPerDay)
      assert.equal(last.problem,'limit_reached')
      assert.equal(world.report().cards,limits.raisesPerDay)
      assert.equal((await app.waiting()).length,0)
      await done(world)
    }

    // ---- under local_only load the owner's time at the model slot is at most twice the unloaded engine's
    // Plan 12:686 and decision 64. Counted on the scripted clock, every call 1000 ms long.
    {
      const samples=10, call=1000
      const {built,world,app,agent}=await open({ms:call,calls:4*samples})
      const agents=['atlas','basil'].map(agent)
      const owner=async()=>{
        const from=world.clock.now()
        const asked=await app.ask(local())
        assert.equal(asked.problem,null)
        await finish(world,[asked.ids.operation],50)
        assert.equal(stateOf(world,asked.ids.operation),'done')
        return {ms:world.clock.now()-from,operation:asked.ids.operation}
      }
      const p95=times=>[...times].sort((a,b)=>a-b)[Math.ceil(0.95*times.length)-1]
      const alone=[], loaded=[]
      for(let i=0;i<samples;i++) alone.push((await owner()).ms)
      for(let i=0;i<samples;i++){
        // both places of the connections: one call holds the slot and one waits for it
        const load=[]
        for(const one of agents){
          const asked=await one.ask(local())
          assert.equal(asked.problem,null,'load '+i)
          load.push(asked.ids.operation)
          await world.clock.advance(0)
        }
        const before=world.models.seen().length
        await world.clock.advance(i*call/samples)
        const mine=await owner()
        loaded.push(mine.ms)
        await finish(world,load)
        // the owner went ahead of the connection that was already waiting
        const {view}=world.parts.journal
        const order=world.models.seen().slice(before-1).map(seen=>view.run(view.call(seen.call).run).operations[0])
        assert.deepEqual(order,[load[0],mine.operation,load[1]],'sample '+i)
      }
      assert.deepEqual([...new Set(world.models.seen().map(seen=>seen.route.connection))],['pc-ollama-s1'],
        'every call was at one slot')
      assert.ok(p95(loaded)>p95(alone),'the load was felt')
      assert.ok(p95(loaded)<=2*p95(alone),'p95 loaded '+p95(loaded)+' ms, unloaded '+p95(alone)+' ms')
      await done(world)
    }

    // ---- unpriced, local and stopped calls never satisfy a money ceiling, and a stopped one counts at its bound
    {
      const {built,world,agent}=await open({slow:{2:30000}})
      const actor='connection:'+built.connections[0].id, atlas=agent('atlas')
      const {parts}=world
      const money=()=>parts.limits.fits(parts.journal.view,actor,{...asks.words,money:1},null).code
      assert.equal(money(),'unpriced_route')
      for(const type of ['local','cli']){
        const chosen=parts.routes.choose({purpose:'reasoning-only',explicit:null,saved:null,feature:null,role:null,
          machineOverride:null,rights:null,dataClass:type==='local'?'local-only':'usual',
          size:{bytes:10,images:0,audio:0},budget:{...asks.words,money:1},
          catalogue:world.parts.routes && built.machines.flatMap(machine=>machine.providers)
            .filter(route=>route.type===type)})
        assert.deepEqual([chosen.ok,chosen.reason],[false,'budget'],type+' route under a money ceiling')
      }
      const finished=await atlas.ask(local())
      await finish(world,[finished.ids.operation])
      assert.equal(money(),'unpriced_route')
      const spent=usedOf(world,actor,'localMs')
      assert.ok(spent>0 && spent<limits.localOnly.askMs,'a finished local call counts its time: '+spent)

      const running=await atlas.ask(local())
      await world.clock.advance(2000)
      const stopped=await atlas.stop()
      results.push(stopped)
      await finish(world,[running.ids.operation])
      assert.equal(stateOf(world,running.ids.operation),'stopped')
      assert.equal(money(),'unpriced_route')
      assert.equal(usedOf(world,actor,'localMs')-spent,limits.localOnly.askMs,'a stopped call counts at its bound')
      assert.equal(usedOf(world,actor,'calls'),1+asks.words.calls,'its calls too')
      await done(world)
    }
  }
  })
}

// owner goes first
{
  // ---- owner-goes-first
  const signal=()=>new AbortController().signal
  const settle=async()=>{ for(let turn=0;turn<5;turn++) await new Promise(setImmediate) }

  // The store with a latch: while it is shut an append waits for step(), so the order of the one writer can be counted.
  function latched(store){
    const waiting=[], done=[]
    let shut=false
    const append=record=>{
      if(!shut){ done.push(record.entries); return store.append(record) }
      return new Promise((resolve,reject)=>waiting.push({entries:record.entries,release(){
        done.push(record.entries)
        store.append(record).then(resolve,reject)
      }}))
    }
    return {store:{...store,append},done,waiting,shut(){ shut=true },open(){ shut=false }}
  }

  const channel=(built,via,label=null)=>({via,account:built.accounts[0],constellation:built.constellation,
    workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:via==='app'?'desktop':'hub',shares:0,label,
    handle:null,capability:null,peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:via==='app'?'os-prompt':null})

  // Ten connections on the local door, each with the grant of the fixture's first one.
  function crowd(){
    const built=forEngine('greeting','app')
    const connections=Array.from({length:limits.connections},(_,n)=>({...built.connections[0],
      id:'conn_'+'floodFloodFloodFloodFloodFlood'+String(n).padStart(2,'0'),label:'flood'+n,reportedName:'Flood '+n}))
    const model=Array.from({length:20},(_,n)=>({for:{purpose:'reasoning-only',case:'greeting',nth:n+1},
      answer:'reply',text:'Hello.',use:[],ms:1000}))
    return {...built,connections,model}
  }

  async function ownerGoesFirst({world:createWorld,assert}){
    const built=crowd(), clock=scripted({at:built.at}), latch=latched(createStore({clock}))
    const world=await createWorld({fixture:built,clock,store:latch.store})
    assert.deepEqual(world.open(),[])
    const {view}=world.parts.journal

    const app=channel(built,'app')
    const owner=(entry,input)=>world.contract[entry]({channel:app,requester:world.stamp(app).requester,input,
      signal:signal()})
    const greet=()=>owner('start',{action:'luma.ask',input:{text:'hello'},key:randomUUID(),separateFrom:null,wait:0,
      base:null,deadline:null,minted:false,review:false,tell:'client'})
    const press=handoff=>owner('answer',{handoff,digest:view.handoff(handoff).digest,decision:'approve',choice:null,
      text:null,shown:[]})
    const connections=built.connections.map(record=>{
      const own=channel(built,'local',record.label)
      return (tool,input={})=>world.toolCall({channel:own,requester:world.stamp(own).requester,tool,input,signal:signal()})
    })

    // ---- the model slot: one connection's turn holds it, another waits, and the owner's turn comes after them
    const asked=[]
    for(const call of connections.slice(0,3)){
      const card=await call('luma_ask',{text:'hello',key:randomUUID(),wait:0})
      assert.equal(card.state,'waiting')
      asked.push(card)
    }
    const pressed=[press(asked[0].waiting.handoff)]
    await settle()
    pressed.push(press(asked[1].waiting.handoff))
    await settle()
    assert.equal(world.models.seen().length,1,'one turn has the slot and one waits for it')
    const before=latch.done.length
    const first=await greet()
    assert.equal(first.state,'running')
    await settle()
    assert.equal(world.models.seen().length,1)
    for(let second=0;second<30;second++) await clock.advance(1000)
    await Promise.all(pressed)
    const runOf=call=>[asked[0].ids.run,asked[1].ids.run,first.ids.run].find(run=>view.run(run).calls.includes(call))
    const seen=world.models.seen()
    assert.deepEqual(seen.map(made=>runOf(made.call)),[asked[0].ids.run,first.ids.run,asked[1].ids.run],
      'the owner turn is next at the model slot, before the connection turn that waited longer')
    assert.equal(new Set(seen.map(made=>made.route.connection)).size,1,'all three on one provider connection')
    const ofRun=run=>entries=>entries.some(entry=>entry.run===run)
    const unloaded=latch.done.slice(before).filter(ofRun(first.ids.run)).length

    // ---- ten connections at their limits
    // Again after the clock has moved: what was admitted more than a minute before is admitted again.
    async function atLimits(){
      for(let round=0;round<13;round++) for(const call of connections) await call('luma_status')
      for(const call of connections) assert.equal((await call('luma_status')).problem,'limit_reached')
    }
    await atLimits()

    // ---- a raw channel of unknown labels and an endless line, over the real channel of the hub
    const sockets=[]
    function socket(){
      const [near,far]=world.parts.channel.pair({peerA:null,peerB:null})
      const replies=[]
      let closed=false
      ;(async()=>{ for await (const line of near.lines()) replies.push(JSON.parse(line)); closed=true })()
      world.parts.channel.serve({contract:world.contract,stamp:world.stamp,toolCall:world.toolCall},
        {channel:channel(built,'local'),stream:far,clock})
      sockets.push(near)
      return {send:line=>near.send(line),replies,closed:()=>closed}
    }
    let sent=0
    const raw=socket()
    const unknown=()=>{
      raw.send(JSON.stringify({v:1,id:++sent,type:'hello',label:'unknown'+sent,served:null}))
      raw.send(JSON.stringify({v:1,id:++sent,type:'call',tool:'luma_ask',input:{text:'x'.repeat(2000),key:randomUUID()}}))
    }
    const quiet=latch.done.length
    for(let n=0;n<50;n++) unknown()
    await settle()
    const long=socket()
    long.send('x'.repeat(limits.line*4))
    await settle()
    assert.equal(long.closed(),true,'the endless line closes its socket')
    assert.equal(long.replies.length,0)
    assert.equal(raw.replies.length,100)
    assert.equal(raw.replies.every(reply=>(reply.code??reply.result.problem)==='not_connected'),true)
    const written=latch.done.slice(quiet).flat()
    assert.equal(written.every(entry=>entry.type==='activity'),true,'raw traffic writes nothing but activity')

    // ---- the journal: each owner action arrives while one append of the flood is in hand and the rest wait
    const theirs=[]
    function flood(){
      for(const call of connections){
        for(let n=0;n<10;n++){
          theirs.push(call('luma_status'))
          // A stop of a run that has ended: the door takes it for a stop and not for a withdrawal.
          theirs.push(call('luma_stop',{operation:asked[0].ids.operation}))
        }
      }
      unknown()
      socket().send('x'.repeat(limits.line*4))
    }
    // How many appends of others went before each append of the owner, and how many before the call had its answer.
    async function inLine(act,mine){
      await atLimits()
      latch.shut()
      const from=theirs.length
      flood()
      await settle()
      assert.equal(latch.waiting.length,1)
      let answered=false, others=0, answeredAfter=null
      const reply=act()
      reply.then(()=>{ answered=true },()=>{ answered=true })
      const ahead=[]
      let all=0
      await settle()
      while(latch.waiting.length){
        if(answered) answeredAfter??=all
        const next=latch.waiting.shift()
        if(mine(next.entries)){ ahead.push(others); others=0 }
        else others++
        all++
        next.release()
        await settle()
      }
      answeredAfter??=answered?all:Infinity
      latch.open()
      const refused=await Promise.all(theirs.slice(from))
      assert.equal(refused.every(result=>result.problem==='limit_reached'),true,'every call of the flood is refused')
      return {ahead,answeredAfter,appends:all}
    }
    const byOwner=entries=>entries.some(entry=>entry.requester && entry.requester.kind!=='connection')

    const greeting=await inLine(greet,byOwner)
    // The end of a greeting: the model's reply arrives while the flood stands at the journal.
    for(let passed=0;passed<30;passed++) await clock.advance(1000)
    const ending=await greet()
    await settle()
    const calls=world.models.seen().length
    assert.equal(view.run(ending.ids.run).state,'running')
    assert.equal(view.run(ending.ids.run).calls.includes(world.models.seen()[calls-1].call),true,'it holds the slot')
    const reply=await inLine(()=>clock.advance(1000),ofRun(ending.ids.run))
    assert.equal(view.run(ending.ids.run).state,'done')
    const stopped=await greet()
    await settle()
    const stop=await inLine(()=>owner('stop',{operation:stopped.ids.operation}),
      entries=>entries.some(entry=>entry.type==='stop.asked'))
    // A press is held, so its own answer is not waited for.
    const answer=await inLine(async()=>{ press(asked[2].waiting.handoff) },
      entries=>entries.some(entry=>entry.type==='handoff.answered'))
    // The progress stream of a turn that still runs, so that the read has nothing of its own to write.
    const running=await greet()
    await settle()
    let page
    const progress=await inLine(()=>owner('inspect',{operation:running.ids.operation,cursor:'start',wait:0,
      includeText:true}).then(result=>page=result),()=>false)

    assert.equal(view.handoff(asked[2].waiting.handoff).state==='open',false,'the press was taken')
    assert.equal(view.run(stopped.ids.run).stop!=null,true,'the stop was taken')
    assert.equal(page.data.some(item=>item.kind==='event'),true,'the progress stream has its events')

    assert.equal(greeting.ahead.length+reply.ahead.length,unloaded,'the owner turn takes as many appends as with no flood')
    // One append may be in hand when the owner's work arrives. Nothing else may go before it.
    const place={
      greeting:Math.max(...greeting.ahead,...reply.ahead),
      stop:stop.ahead[0],press:answer.ahead[0],progress:progress.answeredAfter<=1?'next':progress.answeredAfter
    }
    for(let passed=0;passed<30;passed++) await clock.advance(1000)
    for(const near of sockets) near.close()
    await world.close()
    assert.deepEqual({greeting:place.greeting<=1?'next':[...greeting.ahead,...reply.ahead],stop:place.stop<=1?'next':place.stop,
      press:place.press<=1?'next':place.press,progress:place.progress},
    {greeting:'next',stop:'next',press:'next',progress:'next'},
    'the owner is next in line at the journal (appends of the flood that went first): unloaded greeting '+unloaded+
    ' appends, under flood '+JSON.stringify({greeting:greeting.ahead,greetingReply:reply.ahead,stop:stop.ahead,press:answer.ahead,
      progressAnsweredAfter:progress.answeredAfter,floodAppends:progress.appends}))
    const rows=world.parts.activity.list(world.parts.journal.view,world.stamp(channel(built,'app')).requester).filter(row=>row.connection==='none' && row.action==='none')
    assert.equal(rows.length,1,'traffic with no connection is one counted row a day')
    assert.equal(rows[0].count>=50,true,'the row counts the refused traffic')
  }

  Object.assign(checks,{'owner-goes-first':ownerGoesFirst})
}

// Round every check. Each hands evidence.collect what it left: the server log (the console lines of its run) and the
// activity rows of every world it made, never the store, which holds the seeded rows. A world that nobody closed
// keeps its test process alive (a card's timer runs for days), so each is closed here, also after a failure. The
// close is not awaited: a failed check may have left the store held.
for(const [name,check] of Object.entries(checks)) checks[name]=async context=>{
  const made=[], logs=[], kept=console.error
  const world=async options=>{
    const built=await context.world(options)
    made.push(built)
    return built
  }
  console.error=(...line)=>{ logs.push(line.join(' ')); kept(...line) }
  try { await check({...context,world}) }
  finally {
    console.error=kept
    context.collect({check:name,logs,activity:made.flatMap(built=>built.parts.journal.view.activity()),
      requests:made.flatMap(built=>built.models.seen())})
    for(const built of made) built.close().catch(()=>{})
  }
}
