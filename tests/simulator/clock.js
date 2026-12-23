// The clock and random ports of Contract P. A scripted clock moves only in advance().
import {createHash} from 'node:crypto'

// Lets what a timer woke run to its next wait, so that a sleep started there is seen before the next one is picked.
// Two turns: the journal takes one of its own after each job (hub/engine-journal.js, pump). Add one here with any there.
const settled=()=>new Promise(done=>setImmediate(()=>setImmediate(done)))

export function clock({at}){
  let now=at, order=0
  const timers=new Set()
  const add=(ms,run,period)=>{
    const timer={due:now+ms,order:order++,run,period}
    timers.add(timer)
    return timer
  }
  const port={
    now:()=>now,
    sleep(ms,signal){
      if(signal?.aborted) return Promise.resolve()
      return new Promise(resolve=>{
        const done=()=>{ timers.delete(timer); signal?.removeEventListener('abort',done); resolve() }
        const timer=add(ms,done)
        signal?.addEventListener('abort',done,{once:true})
      })
    },
    every(ms,fn){
      if(!(ms>0)) throw new RangeError('A period is above 0.')
      const timer=add(ms,fn,ms)
      return ()=>timers.delete(timer)
    },
    // It waits for what an every callback returns, so a callback must not sleep on this clock.
    async advance(ms){
      const end=now+ms
      await settled()
      for(;;){
        const [next]=[...timers].filter(timer=>timer.due<=end).sort((a,b)=>a.due-b.due || a.order-b.order)
        if(!next) break
        now=Math.max(now,next.due)
        if(next.period){ next.due+=next.period; next.order=order++ }
        else timers.delete(next)
        await next.run()
        await settled()
      }
      now=end
    },
    skew:offset=>skewed(port,offset)
  }
  return port
}

const skewed=(base,offset)=>({...base,now:()=>base.now()+offset,skew:more=>skewed(base,offset+more)})

// The same functions over the real time, with no advance. Only the timed run uses it.
export function realClock(){
  const port={
    now:()=>Date.now(),
    sleep(ms,signal){
      if(signal?.aborted) return Promise.resolve()
      return new Promise(resolve=>{
        const done=()=>{ clearTimeout(timer); signal?.removeEventListener('abort',done); resolve() }
        const timer=setTimeout(done,ms)
        signal?.addEventListener('abort',done,{once:true})
      })
    },
    every(ms,fn){
      const timer=setInterval(fn,ms)
      return ()=>clearInterval(timer)
    },
    skew:offset=>skewed(port,offset)
  }
  return port
}

// A repeatable stream of bytes: SHA-256 over the seed and a counter.
export function random(seed){
  let drawn=0
  return bytes=>{
    const blocks=[]
    for(let have=0;have<bytes;have+=32) blocks.push(createHash('sha256').update(seed+' '+drawn++).digest())
    return Buffer.concat(blocks).subarray(0,bytes)
  }
}
