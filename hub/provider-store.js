// Only a local authenticated owner can edit this store. luma.json, metrics,
// relay state and downloads never contain a key or the custom endpoint.
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto'
import {chmodSync,lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Problem} from './core.js'

const broken=()=>new Problem(503,'Unable to open the AI connection store. Check your local profile and key storage.')
const locked=()=>new Problem(503,'Couldn’t unlock the provider key on this coordinator. Check key storage or forget and reconnect the provider.')
const aad=(provider,endpoint)=>Buffer.from(JSON.stringify(['luma-provider-v1',provider,endpoint||'']))
const fileInfo=path=>lstatSync(path,{throwIfNoEntry:false})

export function providerStore(dir,keychain,namespace='ai'){
  const folder=join(dir,'secrets')
  const file=join(folder,namespace+'-connections.json')
  const keyPath=join(folder,namespace+'-wrapping.key')
  // The engine keeps every workspace key it ever had in one file
  const limit=namespace==='engine' ? 8*1024*1024 : 96*1024
  let connections={},id=randomUUID(),method=keychain?'keychain':'file',unreadable=false
  function directory(){
    if(!fileInfo(folder)) mkdirSync(folder,{mode:0o700})
    if(!fileInfo(folder).isDirectory()) throw broken()
    if(process.platform!=='win32') chmodSync(folder,0o700)
  }
  try{
    if(fileInfo(folder) && !fileInfo(folder).isDirectory()) throw broken()
    const stat=fileInfo(file)
    if(stat){
      if(!stat.isFile() || stat.size>limit) throw broken()
      const saved=JSON.parse(readFileSync(file,'utf8'))
      if(saved?.version!==1 || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(saved.id) ||
        !['keychain','file'].includes(saved.method) || !saved.connections || Array.isArray(saved.connections) ||
        typeof saved.connections!=='object') throw broken()
      ;({connections,id,method}=saved)
    }
  }catch{unreadable=true}
  function all(){
    if(unreadable) throw broken()
    return connections
  }
  function save(next){
    if(unreadable) throw broken()
    const text=JSON.stringify({version:1,id,method,connections:next})
    // A larger file could never be opened again. The other namespaces answer as they always have
    if(namespace==='engine' && Buffer.byteLength(text)>limit) throw new Error('secrets_full')
    const temp=file+'.'+randomUUID()+'.tmp'
    try{
      directory()
      writeFileSync(temp,text,{flag:'wx',mode:0o600,flush:true})
      renameSync(temp,file)
      connections=next
    }catch{
      try{unlinkSync(temp)}catch{}
      throw broken()
    }
  }
  async function master(create){
    try{
      directory()
      let key
      if(method==='keychain'){
        if(!keychain) throw locked()
        const answer=await keychain({id,create})
        key=Buffer.from(answer.key,'base64')
      }else{
        const stat=fileInfo(keyPath)
        if(!stat && create) writeFileSync(keyPath,randomBytes(32),{flag:'wx',mode:0o600,flush:true})
        const checked=fileInfo(keyPath)
        if(!checked?.isFile() || checked.size!==32 || (process.platform!=='win32' && (checked.mode&0o077))) throw locked()
        key=readFileSync(keyPath)
      }
      if(key.length!==32) throw locked()
      return key
    }catch{throw locked()}
  }
  async function seal(provider,endpoint,apiKey){
    if(!apiKey) return undefined
    const first=!Object.values(all()).some(item=>item?.sealed)
    const key=await master(first)
    try{
      const iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',key,iv)
      cipher.setAAD(aad(provider,endpoint))
      return Buffer.concat([iv,cipher.update(apiKey,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64')
    }catch{throw locked()}
    finally{key.fill(0)}
  }
  async function open(provider,config){
    if(!config?.sealed) return undefined
    const key=await master(false)
    try{
      const bytes=Buffer.from(config.sealed,'base64')
      const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
      decipher.setAAD(aad(provider,config.endpoint))
      decipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8')
    }catch{throw locked()}
    finally{key.fill(0)}
  }
  return {all,save,open,seal,method}
}
