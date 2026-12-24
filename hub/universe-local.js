import {randomBytes,randomUUID} from 'node:crypto'
import {closeSync,fstatSync,mkdirSync,openSync,readFileSync,readSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {providerStore} from './provider-store.js'
import {Problem} from './core.js'
import {newUniverse} from '../web/universe-client.js'
import {importUniverseKey,sealUniverseGraph,universeGraphLimit,universeId,universeOriginalLimit} from '../web/universe-crypto.js'

function read(path){
  try{return readFileSync(path)}
  catch(error){if(error.code!=='ENOENT') throw error}
}
function write(path,value){
  const temp=path+'.'+randomUUID()
  writeFileSync(temp,value,{flag:'wx',mode:0o600,flush:true})
  try{renameSync(temp,path)}catch(error){unlinkSync(temp);throw error}
}

export function localUniverse(dir,keychain){
  const folder=join(dir,'local-universe'),graphPath=join(folder,'graph.json')
  const vault=providerStore(dir,keychain,'local-universe')
  let pending
  const verify=()=>{}
  const graph=()=>{
    const data=read(graphPath)
    return data?JSON.parse(data.toString()):null
  }
  return {
    exists:()=>!!vault.all().local,
    connection(){
      return pending??=(async()=>{
        let saved=vault.all().local
        // Never a fresh graph where one may have been (Contract 5.21). A first use that was cut left its mark, and goes on
        const mark=join(folder,'.new')
        if(saved?!read(graphPath) && !read(mark):!!read(graphPath))
          throw new Problem(503,'The local Universe cannot be opened on this machine.')
        if(!saved){
          mkdirSync(folder,{recursive:true,mode:0o700})
          if(!read(mark)) write(mark,'')
          const scope='luma-local:'+randomUUID()
          const dataKey=randomBytes(32).toString('base64url')
          const sealed=await vault.seal('local',scope,dataKey)
          saved={scope,sealed,endpoint:scope}
          vault.save({local:saved})
        }
        const dataKey=await vault.open('local',saved)
        const scope=saved.scope
        if(!scope || !dataKey) throw new Problem(503,'Could not unlock the local Universe.')
        mkdirSync(folder,{recursive:true,mode:0o700})
        if(!graph()){
          const version=randomUUID(),key=await importUniverseKey(dataKey)
          write(graphPath,JSON.stringify({version,ciphertext:await sealUniverseGraph(key,version,newUniverse())}))
        }
        if(read(mark)) unlinkSync(mark)
        const store={
          read:()=>({scope,row:graph()}),
          write(value){
            if(!value || !universeId.test(value.version) || value.expected!==null && !universeId.test(value.expected) ||
               typeof value.ciphertext!=='string' || !/^[\w-]+$/.test(value.ciphertext) ||
               value.ciphertext.length<38 || value.ciphertext.length>universeGraphLimit)
              throw new Problem(400,'Invalid Universe update.')
            if((graph()?.version??null)!==value.expected || value.version===value.expected)
              throw new Problem(409,'Universe changed. Reload and try again.')
            write(graphPath,JSON.stringify({version:value.version,ciphertext:value.ciphertext}))
          },
          originalChunk(id,offset,length){
            if(!universeId.test(id)) throw new Problem(400,'Choose a Universe original.')
            let fd
            try{fd=openSync(join(folder,id+'.box'),'r')}
            catch(error){if(error.code==='ENOENT') throw new Problem(404,'This Universe original is unavailable.');throw error}
            try{
              const {size:end}=fstatSync(fd)
              if(offset>end || end>universeOriginalLimit+28) throw new Problem(400,'Invalid Universe original.')
              const bytes=Buffer.alloc(Math.min(length,end-offset))
              const size=readSync(fd,bytes,0,bytes.length,offset)
              return {bytes:bytes.subarray(0,size),end}
            }finally{closeSync(fd)}
          },
          original(method,id,body){
            if(!universeId.test(id)) throw new Problem(400,'Choose a Universe original.')
            const path=join(folder,id+'.box')
            if(method==='PUT'){
              if(!body || body.byteLength<28 || body.byteLength>universeOriginalLimit+28)
                throw new Problem(413,'The original is too large.')
              try{writeFileSync(path,body,{flag:'wx',mode:0o600,flush:true})}
              catch(error){if(error.code==='EEXIST') throw new Problem(409,'This original already exists.');throw error}
            }else if(method==='DELETE'){
              try{unlinkSync(path)}catch(error){if(error.code!=='ENOENT') throw error}
            }else{
              const value=read(path)
              if(!value) throw new Problem(404,'This Universe original is unavailable.')
              return value
            }
          }
        }
        return {store,verify,dataKey,id:scope.slice(11,19)}
      })().catch(error=>{pending=undefined;throw error})
    }
  }
}
