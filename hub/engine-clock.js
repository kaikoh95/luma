// Contract 4E: the real time behind the clock port, with the behaviour of realClock in tests/simulator/clock.js.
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

const skewed=(base,offset)=>({...base,now:()=>base.now()+offset,skew:more=>skewed(base,offset+more)})
