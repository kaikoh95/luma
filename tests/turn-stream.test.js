import test from 'node:test'
import assert from 'node:assert/strict'
import {PACES,open,apply,createReader,pageReaders} from '../web/turn-stream.js'

// Values in the forms of Contract C (EVENTS, RESULT) and Contract 5.13 (TURN), as plain data.
const event=(seq,type,value,step=null)=>({kind:'event',value:{seq,type,step,value}})
const turnOf=(more={})=>({id:'turn-1',chat:'chat-1',run:'run-1',operation:'op_1',kind:'turn',state:'running',reason:null,
  paused:false,answer:null,steps:[],cards:[],activity:null,...more})
const textPart=text=>({id:'txt_1',text:text.slice(0,8000),length:text.length,references:[]})
const reply=(state,events,cursor,more={})=>({state,problem:null,ids:{run:'run-1',cursor},data:events,...more})
const refused=(problem,state='denied')=>({state,problem,ids:{run:null,cursor:null},data:[]})
const failure=(status,code)=>Object.assign(new Error(code),{code,...(status?{status}:{})})

const flush=async()=>{ for(let i=0;i<4;i++) await new Promise(setImmediate) }
function scripted(){
  let now=0, made=0
  let timers=[]
  return {
    now:()=>now,
    sleep:(ms,signal)=>new Promise(resolve=>{
      if(signal?.aborted) return resolve()
      const timer={at:now+ms,order:made++,resolve}
      timers.push(timer)
      signal?.addEventListener('abort',()=>{ timers=timers.filter(other=>other!==timer); resolve() },{once:true})
    }),
    async run(ms){
      const end=now+ms
      await flush()
      for(;;){
        timers.sort((a,b)=>a.at-b.at || a.order-b.order)
        if(!timers.length || timers[0].at>end) break
        const timer=timers.shift()
        now=timer.at
        timer.resolve()
        await flush()
      }
      now=end
    }
  }
}

// A client and a history that record what they were asked. serve answers one inspect.
function doubles(clock,serve,{page,list,text}={}){
  const reads=[], pages=[], lists=[], texts=[]
  let open=0, most=0
  const client={call:async(entry,input,options)=>{
    const read={entry,input,once:options.once,at:clock.now(),signal:options.signal}
    reads.push(read)
    most=Math.max(most,++open)
    options.signal.addEventListener('abort',()=>{ if(!read.ended){read.ended=true; open--} },{once:true})
    try{ return await serve(input,reads.length,options) }
    finally{ if(!read.ended){read.ended=true; open--} }
  }}
  const history={
    page:async input=>{ pages.push({...input,at:clock.now()}); return page(input,pages.length) },
    list:async input=>{ lists.push({...input,at:clock.now()}); return list(input,lists.length) },
    text:async input=>{ texts.push(input); return text(input,texts.length) }
  }
  return {client,history,reads,pages,lists,texts,most:()=>most}
}
function fakeDocument(t){
  const page=new EventTarget()
  page.hidden=false
  page.set=hidden=>{ page.hidden=hidden; page.dispatchEvent(new Event('visibilitychange')) }
  const before=globalThis.document
  globalThis.document=page
  t.after(()=>{ globalThis.document=before })
  return page
}
const never=()=>new Promise(()=>{})
function watched(t,clock,made,options={}){
  const reader=createReader({client:made.client,history:made.history,clock,paces:PACES.app,...options})
  t.after(()=>reader.close())
  const seen=[]
  const stop=reader.watch('chat-1',turnOf(),live=>seen.push(live))
  return {reader,stop,seen,last:()=>seen.at(-1)}
}

const PIECES=Array.from({length:995},(_,i)=>`w${i} `)
const WHOLE=PIECES.join('')
const thousand=()=>[
  event(1,'accepted',{operation:'op_1'}),
  event(3,'handoff',{handoff:'hand_1',class:'start'}),
  event(4,'state',{of:'step',from:'running',to:'waiting',reason:null},0),
  ...PIECES.map((piece,i)=>event(10+i*2,'delta',piece)),
  event(5000,'result',{receipt:'rcp_1',text:WHOLE}),
  event(5001,'state',{of:'run',from:'running',to:'done',reason:null})
]

test('the same 1,000 events whole, one by one, doubled, with every overlap and with a piece missing give one equal TURN',()=>{
  const events=thousand()
  assert.equal(events.length,1000)
  const start=open(turnOf({steps:[{index:0,state:'running',reason:null}]}))
  const whole=apply(start,events)
  assert.equal(whole.text,WHOLE)
  assert.equal(whole.final,true)
  assert.equal(whole.seq,5001)
  assert.equal(whole.turn.state,'done')
  assert.equal(whole.turn.steps[0].state,'waiting')
  assert.deepEqual(whole.turn.cards,['hand_1'])
  const same=live=>{
    assert.deepEqual(live.turn,whole.turn)
    assert.equal(live.text,whole.text)
    assert.equal(live.seq,whole.seq)
  }
  same(events.reduce((live,one)=>apply(live,[one]),start))
  same(events.reduce((live,one)=>apply(apply(live,[one]),[one]),start))
  same(apply(apply(start,events),events))
  // Every place where a read can end, with the next one starting half way back.
  let prefix=start
  for(let end=1;end<=events.length;end++){
    prefix=apply(prefix,[events[end-1]])
    same(apply(prefix,events.slice(Math.floor(end/2))))
  }
  same(apply(start,[...events.slice(0,100),...events.slice(400)]))
})

test('text split inside a character and inside a word is the original text',()=>{
  const text='Grüße 👩‍👩‍👧 from the harbour'
  for(let cut=0;cut<=text.length;cut++){
    const live=apply(apply(open(turnOf()),[event(1,'delta',text.slice(0,cut))]),[event(2,'delta',text.slice(cut))])
    assert.equal(live.text,text)
  }
})

test('a delta that holds an open fence or a piece of an argument changes nothing but text',()=>{
  const start=open(turnOf())
  for(const delta of ['```luma-view\n{"component":"tab','{"action":"files.delete","input":{"id":']){
    const live=apply(start,[event(1,'delta',delta)])
    assert.deepEqual(live,{...start,seq:1,text:delta})
  }
})

test('a loss, a cursor that is not known, a restart that lost unflushed pieces: chats.page once, then the exact text of result. No start, no answer and no second read is ever sent',async t=>{
  const exact='The exact answer, whole.'
  const settled=turnOf({state:'done',answer:textPart(exact)})
  const cases={
    'a loss':{
      serve:(input,n)=>{
        if(n===1) return reply('running',[event(2,'delta','The ex')],'c2')
        if(n===2 || n===3) throw failure(undefined,'unreachable')
        if(n===4) return reply('done',[event(9,'result',{receipt:'rcp_1',text:exact})],'c9')
        return reply('done',[],'c9')
      },
      page:()=>({turns:[settled]})
    },
    'a cursor that is not known':{
      serve:(input,n)=>{
        if(n===1) return reply('running',[event(2,'delta','The ex')],'c2')
        if(n===2) return refused('not_found')
        if(n===3) return reply('done',[event(9,'result',{receipt:'rcp_1',text:exact})],'c9')
        return reply('done',[],'c9')
      },
      page:()=>({turns:[turnOf()]})
    },
    'a restart that lost unflushed pieces':{
      serve:(input,n)=>n===1?reply('running',[event(2,'delta','The ex')],'c2'):reply('done',[],'c2'),
      page:()=>({turns:[settled]})
    }
  }
  for(const [name,{serve,page}] of Object.entries(cases)){
    const clock=scripted()
    const made=doubles(clock,serve,{page})
    const {seen,last}=watched(t,clock,made)
    await clock.run(60000)
    assert.equal(made.pages.length,1,name)
    assert.equal(last().text,exact,name)
    assert.equal(last().final,true,name)
    assert.equal(last().link,'live',name)
    assert.deepEqual(made.reads.filter(read=>read.entry!=='inspect'),[],name)
    assert.equal(made.most(),1,name)
    const reads=made.reads.length
    await clock.run(60000)
    assert.equal(made.reads.length,reads,`${name}: nothing is read after the end`)
    assert.ok(seen.every(live=>live.text.length<=exact.length),`${name}: nothing shows twice`)
  }
})

test('one read at a time. App 0 ms, 15 s after 429, none while hidden. One, two and three pages of one scope with a round trip of 0 and an event every 150 ms make at most 105 reads in a minute of the scripted clock, all together. A page that closes gives its share back, and with readers() null each waits 1,500 ms',async t=>{
  const page=fakeDocument(t)
  {
    const clock=scripted()
    let seq=0
    const made=doubles(clock,async(input,n)=>{
      await clock.sleep(100)
      if(n===3) throw failure(429,'limit_reached')
      return reply('running',[event(++seq,'delta','a')],`c${seq}`)
    })
    watched(t,clock,made)
    await clock.run(300)
    assert.deepEqual(made.reads.map(read=>read.at),[0,100,200])
    await clock.run(14999)
    assert.equal(made.reads.length,3)
    await clock.run(1)
    assert.equal(made.reads[3].at,15300)
    page.set(true)
    await clock.run(120000)
    const reads=made.reads.length
    assert.equal(reads,4)
    assert.equal(made.reads[3].signal.aborted,true)
    page.set(false)
    await clock.run(0)
    assert.equal(made.reads.length,reads+1)
    assert.equal(made.reads.at(-1).input.cursor,made.reads[3].input.cursor)
    assert.equal(made.most(),1)
    page.set(true)
  }
  page.set(false)
  const several=async(count,shared)=>{
    const clock=scripted()
    let holding=0
    const pages=[]
    for(let i=0;i<count;i++){
      const made=doubles(clock,()=>{
        const seq=Math.floor(clock.now()/150)+1
        return reply('running',[event(seq,'delta','a')],`c${seq}`)
      })
      let holds=false
      const readers=async()=>{
        if(!shared) return null
        if(!holds){holds=true; holding++}
        return holding
      }
      readers.release=()=>{ if(holds){holds=false; holding--} }
      pages.push({...watched(t,clock,made,{paces:PACES.portal,readers}),made})
    }
    await clock.run(59999)
    return {clock,pages,total:pages.reduce((sum,one)=>sum+one.made.reads.length,0)}
  }
  for(const count of [1,2,3]){
    const {pages,total}=await several(count,true)
    assert.ok(total<=105 && total>=95,`${count} pages: ${total}`)
    assert.ok(pages.every(one=>one.made.most()===1))
    for(const one of pages) one.reader.close()
  }
  const {clock,pages}=await several(3,true)
  pages[1].reader.close()
  pages[2].reader.close()
  await clock.run(1800)
  const reads=pages[0].made.reads
  await clock.run(1800)
  assert.equal(reads.at(-1).at-reads.at(-2).at,600)
  const alone=await several(3,false)
  for(const one of alone.pages){
    const at=one.made.reads.map(read=>read.at)
    assert.ok(at.slice(1).every((time,i)=>time-at[i]===1500))
  }
})

test('each read is one call with once: 429, no answer and 5xx come at once, and the states of the link follow in the times of the contract',async t=>{
  for(const [status,code,first] of [[429,'limit_reached','behind'],[undefined,'unreachable','behind'],[503,'busy','behind']]){
    const clock=scripted()
    const made=doubles(clock,(input,n)=>{
      if(n===1) return reply('running',[],'c1')
      throw failure(status,code)
    })
    const {last,seen}=watched(t,clock,made,{paces:PACES.portal})
    await clock.run(1500)
    assert.ok(made.reads.every(read=>read.once===true))
    assert.equal(made.reads[0].input.wait,25)
    assert.equal(made.reads[0].input.cursor,'start')
    assert.equal(made.reads[1].at,1500)
    assert.equal(last().link,first)
    assert.equal(last().code,code)
    if(status===429){
      await clock.run(120000)
      const at=made.reads.slice(1).map(read=>read.at)
      assert.ok(at.slice(1).every((time,i)=>time-at[i]===15000))
      assert.ok(seen.every(live=>live.link==='live' || live.link==='behind'))
      continue
    }
    // The second failure in a row follows 1.5 s later, and 60 s after the last answer it is offline.
    await clock.run(1500)
    assert.equal(last().link,'reconnecting')
    assert.equal(last().code,code)
    await clock.run(56999)
    assert.equal(last().link,'reconnecting')
    await clock.run(1)
    assert.equal(last().link,'offline')
    assert.equal(last().code,code)
    await clock.run(30000)
    const reads=made.reads.length
    await clock.run(150000)
    assert.equal(made.reads.length-reads,10)
  }
})

test('live, behind, reconnecting, offline and ended each with its code. From offline it goes back to live alone, never to reconnecting without an answer between',async t=>{
  const clock=scripted()
  let mode='answer'
  const made=doubles(clock,async()=>{
    await clock.sleep(1000)
    if(mode==='answer') return reply('running',[],'c1')
    if(mode==='slow') throw failure(429,'limit_reached')
    if(mode==='gone') throw failure(403,'connection_ended')
    throw failure(undefined,'unreachable')
  })
  const {last,seen}=watched(t,clock,made)
  await clock.run(2000)
  assert.deepEqual([last().link,last().code],['live',null])
  mode='lost'
  await clock.run(90000)
  assert.deepEqual([last().link,last().code],['offline','unreachable'])
  const at=seen.length
  mode='slow'
  await clock.run(60000)
  mode='lost'
  await clock.run(60000)
  assert.ok(seen.slice(at).every(live=>live.link==='offline'))
  mode='answer'
  await clock.run(20000)
  assert.deepEqual([last().link,last().code],['live',null])
  const links=seen.map(live=>live.link).filter((link,i,all)=>link!==all[i-1])
  assert.deepEqual(links,['live','behind','reconnecting','offline','live'])
  mode='gone'
  await clock.run(5000)
  assert.deepEqual([last().link,last().code],['ended','connection_ended'])
})

test('401 and 403 end with the reason and nothing is read again',async t=>{
  for(const [status,code] of [[401,'signed_out'],[403,'connection_ended']]){
    const clock=scripted()
    const made=doubles(clock,()=>{ throw failure(status,code) })
    const {last,reader}=watched(t,clock,made)
    await clock.run(120000)
    assert.deepEqual([last().link,last().code],['ended',code])
    assert.equal(made.reads.length,1)
    assert.equal(made.pages.length,0)
    reader.close()
  }
})

test('a turn that no longer holds the read is asked by chats.list every 15 s and settled when it has ended',async t=>{
  const clock=scripted()
  let running=true
  const made=doubles(clock,()=>never(),{
    list:()=>({items:running?[{id:'chat-1',state:'running'}]:[]}),
    page:()=>({turns:[turnOf({state:'done',answer:textPart('Done.')})]})
  })
  const {reader,seen,last}=watched(t,clock,made)
  reader.watch('chat-2',turnOf({id:'turn-2',chat:'chat-2',operation:'op_2'}),()=>{})
  await clock.run(30000)
  assert.deepEqual(made.lists.map(list=>list.at),[15000,30000])
  assert.equal(made.pages.length,0)
  running=false
  await clock.run(15000)
  assert.equal(made.pages.length,1)
  assert.equal(last().text,'Done.')
  assert.equal(last().turn.state,'done')
  const shown=seen.length
  await clock.run(60000)
  assert.equal(made.lists.length,3)
  assert.equal(seen.length,shown)
})

test('a page counts the pages of its scope that hold a read by the names of their Web Locks',async()=>{
  const held=new Set()
  const locks={
    request:async(name,run)=>{ held.add(name); await run(); held.delete(name) },
    query:async()=>({held:[...held].map(name=>({name}))})
  }
  const one=pageReaders('a',{locks}), two=pageReaders('a',{locks}), other=pageReaders('b',{locks})
  assert.equal(await one(),1)
  assert.equal(await two(),2)
  assert.equal(await other(),1)
  one.release()
  await flush()
  assert.equal(await two(),1)
  assert.equal(await pageReaders('a',{locks:null})(),null)
})

test('a delta or a result that arrives cut sets gap, the text is read anew with chats.page, and a cut result is never the final text',async t=>{
  const exact='The exact answer, whole.'
  const cut=(seq,type,value)=>({...event(seq,type,value),partial:true,omitted:9})
  const delta=apply(open(turnOf()),[event(1,'delta','The '),cut(2,'delta','exa'),event(3,'delta',' answer')])
  assert.deepEqual([delta.text,delta.final,delta.gap],['The ',false,true])
  const result=apply(delta,[cut(4,'result',{receipt:'rcp_1',text:'The exact'})])
  assert.deepEqual([result.text,result.final,result.gap],['The ',true,true])
  const whole=apply(result,[event(5,'result',{receipt:'rcp_1',text:exact})])
  assert.deepEqual([whole.text,whole.final,whole.gap],[exact,true,false])

  const clock=scripted()
  const made=doubles(clock,(input,n)=>n===1
    ?reply('done',[cut(2,'result',{receipt:'rcp_1',text:'The exact'})],'c2')
    :reply('done',[],'c2'),{page:()=>({turns:[turnOf({state:'done',answer:textPart(exact)})]})})
  const {seen,last}=watched(t,clock,made)
  await clock.run(60000)
  assert.equal(made.pages.length,1)
  assert.deepEqual([last().text,last().final,last().gap],[exact,true,false])
  assert.ok(seen.every(live=>live.text!=='The exact'))
})

test('a cut result keeps the whole text that was added up, and a page that holds only the start of an answer is not whole',()=>{
  const exact='x'.repeat(30000)
  const short={...event(2,'result',{receipt:'rcp_1',text:exact.slice(0,19700)}),partial:true,omitted:10300}
  const kept=apply(open(turnOf()),[event(1,'delta',exact),short])
  assert.deepEqual([kept.text===exact,kept.final,kept.gap],[true,true,false])
  const paged=apply(open(turnOf()),turnOf({state:'done',answer:textPart(exact)}))
  assert.deepEqual([paged.text.length,paged.final,paged.gap],[8000,true,true])
  const longer=apply(apply(open(turnOf()),[event(1,'delta',exact.slice(0,12000))]),
    turnOf({state:'done',answer:textPart(exact)}))
  assert.deepEqual([longer.text.length,longer.final,longer.gap],[12000,true,true])
})

test('a busy answer without a cursor is a lost read, and the next read goes on',async t=>{
  const clock=scripted()
  const made=doubles(clock,(input,n)=>{
    if(n===1) return reply('running',[event(2,'delta','The ex')],'c2')
    if(n===2) return refused('busy','failed')
    if(n===3) return reply('done',[event(9,'result',{receipt:'rcp_1',text:'The exact answer.'})],'c9')
    return reply('done',[],'c9')
  },{page:()=>({turns:[turnOf({state:'done',answer:textPart('The exact answer.')})]})})
  const {last}=watched(t,clock,made)
  await clock.run(60000)
  assert.equal(made.reads[2].input.cursor,'c2')
  assert.deepEqual([last().link,last().text,last().final],['live','The exact answer.',true])
})

test('a turn that chats.page settles is live again, whether its read ended or it was parked',async t=>{
  const done=turnOf({state:'done',answer:textPart('Done.')})
  {
    const clock=scripted()
    const made=doubles(clock,()=>reply('done',[],'c1'),{page:async()=>{
      await clock.sleep(70000)
      return {turns:[done]}
    }})
    const {seen,last}=watched(t,clock,made)
    await clock.run(80000)
    assert.ok(seen.some(live=>live.link==='offline'))
    assert.deepEqual([last().link,last().code,last().text],['live',null,'Done.'])
  }
  const clock=scripted()
  const made=doubles(clock,()=>{ throw failure(undefined,'unreachable') },
    {list:()=>({items:[]}),page:()=>({turns:[done]})})
  const {reader,last}=watched(t,clock,made)
  await clock.run(61000)
  assert.equal(last().link,'offline')
  reader.watch('chat-2',turnOf({id:'turn-2',chat:'chat-2',operation:'op_2'}),()=>{})
  await clock.run(15000)
  assert.deepEqual([last().link,last().code,last().text],['live',null,'Done.'])
})

// chats.text of Contract 5.13 over one answer: at most 64,000 characters a read.
const textOf=all=>({id,from,to})=>({id,from,to:Math.min(to,from+64000,all.length),length:all.length,
  text:all.slice(from,Math.min(to,from+64000))})
const LONG=Array.from({length:30000},(_,i)=>`${i} `).join('')

test('a partial result after a loss reads the text to its end with history.text, once, and gap is true until then',async t=>{
  const clock=scripted()
  const made=doubles(clock,(input,n)=>{
    if(n===1) return reply('running',[event(2,'delta',LONG.slice(0,12000))],'c2')
    if(n===2) throw failure(undefined,'unreachable')
    if(n===3) return reply('done',[{...event(9,'result',{receipt:'rcp_1',text:LONG.slice(0,19000)}),
      partial:true,omitted:LONG.length-19000}],'c9')
    return reply('done',[],'c9')
  },{page:()=>({turns:[turnOf({state:'done',answer:textPart(LONG)})]}),
    text:(input,n)=>{
      if(n===1) throw failure(503,'busy')
      return textOf(LONG)(input)
    }})
  const {seen,last}=watched(t,clock,made)
  await clock.run(60000)
  assert.ok(LONG.length>128000)
  assert.deepEqual([last().text===LONG,last().final,last().gap,last().link],[true,true,false,'live'])
  // One read that failed, then the answer from where the added-up text stops, in steps of 64,000.
  assert.deepEqual(made.texts.map(read=>read.from),[12000,12000,76000,140000].filter(from=>from<LONG.length))
  assert.ok(made.texts.every(read=>read.id==='txt_1'))
  assert.ok(seen.some(live=>live.final && live.gap && live.link==='behind'))
  assert.ok(seen.every(live=>live.text===LONG || !live.final || live.gap))
  const reads=[made.reads.length,made.texts.length]
  await clock.run(60000)
  assert.deepEqual([made.reads.length,made.texts.length],reads)
})

test('a finished turn whose answer is a part is read to its end without taking the held read',async t=>{
  const clock=scripted()
  const made=doubles(clock,async()=>{ await clock.sleep(1000); return reply('running',[],'c1') },
    {text:textOf(LONG)})
  const {reader}=watched(t,clock,made)
  const seen=[]
  reader.watch('chat-1',turnOf({id:'turn-0',state:'done',answer:textPart(LONG)}),live=>seen.push(live))
  await clock.run(5000)
  assert.deepEqual([seen[0].text.length,seen[0].final,seen[0].gap],[8000,true,true])
  assert.deepEqual([seen.at(-1).text===LONG,seen.at(-1).gap],[true,false])
  assert.equal(made.texts[0].from,8000)
  assert.equal(made.lists.length,0)
  assert.equal(made.reads.length,6)
})

test('a parked watch that ends leaves the lock of the watch that holds the read',async t=>{
  const clock=scripted()
  const made=doubles(clock,()=>never(),{list:()=>({items:[]}),page:()=>({turns:[turnOf({state:'done'})]})})
  let released=0
  const readers=async()=>1
  readers.release=()=>{ released++ }
  const {reader,stop}=watched(t,clock,made,{readers})
  reader.watch('chat-2',turnOf({id:'turn-2',chat:'chat-2',operation:'op_2'}),()=>{})
  assert.equal(released,1)
  stop()
  assert.equal(released,1)
  await clock.run(15000)
  assert.equal(released,1)
})

test('after a cursor that is not known, a page that holds only a part never replaces the longer text that was added up',async t=>{
  for(const length of [30000,40000]){
    const all=LONG.slice(0,length)
    const clock=scripted()
    const made=doubles(clock,(input,n)=>{
      if(n===1) return reply('running',Array.from({length:30},(_,i)=>event(i+2,'delta',all.slice(i*1000,(i+1)*1000))),'c31')
      if(n===2) return refused('not_found')
      if(n===3) return reply('done',[{...event(40,'result',{receipt:'rcp_1',text:all.slice(0,19700)}),
        partial:true,omitted:length-19700}],'c40')
      return reply('done',[],'c40')
    },{page:()=>({turns:[turnOf({state:'done',answer:textPart(all)})]}),text:textOf(all)})
    const {seen,last}=watched(t,clock,made)
    await clock.run(60000)
    assert.deepEqual([last().text===all,last().final,last().gap],[true,true,false],`${length}`)
    const from=seen.findIndex(live=>live.text.length===30000)
    assert.ok(seen.slice(from).every(live=>live.text.length>=30000),`${length}: the text never shrinks`)
    assert.deepEqual(made.texts.map(read=>read.from),length===30000?[]:[30000],`${length}`)
  }
})
