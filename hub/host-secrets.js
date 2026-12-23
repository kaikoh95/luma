// Contract 4B: the secrets port of a host, in its file form. Each value is sealed under a wrapping key that lies
// beside it with mode 0600.
import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { flushFolder } from './engine-tombstones.js'
import { providerStore } from './provider-store.js'

const ports=new Map()

// The folder may not be made yet, so the part of the path that stands is resolved
function realPath(path){
  try{return realpathSync.native(path)}
  catch{
    const parent=dirname(path)
    return parent===path ? path : join(realPath(parent),basename(path))
  }
}

// ONE PORT FOR A FOLDER: the store holds its rows in memory, so a second one would write the first one's rows away
export function hostSecrets({dir}){
  const real=realPath(resolve(dir))
  if(!ports.has(real)) ports.set(real,port(real))
  return ports.get(real)
}

function port(dir){
  const store=providerStore(dir,undefined,'engine')
  const asked=async work=>{
    try{return await work()}
    catch(error){throw new Error(error.message==='secrets_full' ? 'secrets_full' : 'secrets_locked')}
  }
  let last=Promise.resolve()
  return {
    get:name=>asked(async()=>{
      const all=store.all()
      return Object.hasOwn(all,name) ? await store.open(name,all[name]) : null
    }),
    set(name,value){
      const done=last.then(()=>asked(async()=>{
        const sealed=await store.seal(name,undefined,value)
        store.save({...store.all(),[name]:{sealed}})
        flushFolder(join(dir,'secrets'))
      }))
      // a set that fails does not hold up the next one
      last=done.catch(()=>{})
      return done
    }
  }
}
