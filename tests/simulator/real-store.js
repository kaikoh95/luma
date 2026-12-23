// The container of Contract 4A in the simulator: the real store with what createWorld asks of the stand-in of
// store.js. It plays no fault. All of it is synthetic.
import {join} from 'node:path'
import {openStore} from '../../hub/engine-store.js'

export const synthetic=Object.freeze({key:Buffer.alloc(32,7),id:'00000000-0000-4000-8000-000000000000',
  machine:'m-0',program:'0.0.0-test'})

export function realStore({dir,key}){
  return wrap(openStore({...synthetic,file:join(dir,'engine.db'),key}),[])
}

function wrap(store,lines){
  const counts={appends:0,flushes:0,bytes:0}
  return {
    open:store.open,
    close:store.close,
    snapshot:store.snapshot,
    fill:store.fill,
    about:store.about,
    async append(append){
      const {entries=[],changes=[],flush=false}=append
      // Taken before the call, so that the line holds what was given to it.
      const line=JSON.stringify({entries,changes})+'\n'
      const answer=await store.append(append)
      lines.push(line)
      counts.appends++
      counts.bytes+=Buffer.byteLength(line)
      if(flush) counts.flushes++
      return answer
    },
    counts:()=>({...counts}),
    bytes:()=>Buffer.from(lines.join('')),
    // A crash of the process: the handle goes, and the mark with it. A commit that was not flushed stays, because
    // only a power cut loses it, and this wrapper cuts no power.
    crash:store.close,
    copy:()=>wrap(store.copy(),[...lines]),
    fault(){ throw new Error('not_here') }
  }
}
