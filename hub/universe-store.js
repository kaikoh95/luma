import {universeGraphLimit,universeId,universeOriginalLimit} from '../web/universe-crypto.js'

const bucket='luma-universe'
const originalLimit=universeOriginalLimit+28
function failure(status){return Object.assign(Error('Universe storage unavailable.'),{status})}

export function universeSupabase({jwt,subject,project},fetcher=fetch){
  const scope=project.url+'/auth/v1/'+subject
  const table='/rest/v1/universe?select=version,ciphertext&account_id=eq.'+subject
  const common={apikey:project.publishableKey,Authorization:'Bearer '+jwt}
  async function send(path,{method='GET',headers,body}={}){
    const res=await fetcher(project.url+path,{method,headers:{...common,...headers},
      body,cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(20000)})
    if(!res.ok || res.redirected){
      const status=res.status
      throw failure([400,401,403,404,409,413,429].includes(status)?status:503)
    }
    return res
  }
  const schema={'Accept-Profile':'luma','Content-Profile':'luma','Content-Type':'application/json'}
  const object='/storage/v1/object'
  return {
    scope,
    async active(){
      const active=await (await send('/rest/v1/rpc/session_active',{headers:schema})).json()
      if(active!==true) throw failure(401)
    },
    async read(){
      await this.active()
      const rows=await (await send(table,{headers:schema})).json()
      if(!Array.isArray(rows) || rows.length>1 || rows.some(row=>!universeId.test(row?.version) ||
          typeof row.ciphertext!=='string' || row.ciphertext.length>universeGraphLimit)) throw failure(503)
      return {scope,row:rows[0]||null}
    },
    async write(value){
      if(!value || Object.keys(value).length!==3 || !universeId.test(value.version) ||
          !(value.expected===null || universeId.test(value.expected)) || value.version===value.expected ||
          typeof value.ciphertext!=='string' || value.ciphertext.length<38 ||
          value.ciphertext.length>universeGraphLimit || !/^[\w-]+$/.test(value.ciphertext)) throw failure(400)
      const {expected,version,ciphertext}=value
      const path=expected===null?'/rest/v1/universe?select=version':table.replace('version,ciphertext','version')+'&version=eq.'+expected
      const rows=await (await send(path,{method:expected===null?'POST':'PATCH',
        headers:{...schema,Prefer:'return=representation'},body:JSON.stringify({version,ciphertext})})).json()
      if(rows?.length!==1 || rows[0]?.version!==version) throw failure(409)
    },
    async original(method,id,body){
      if(!universeId.test(id)) throw failure(400)
      const name=subject+'/'+id
      if(method==='DELETE'){
        await send(object+'/'+bucket,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[name]})})
        return
      }
      if(method==='PUT'){
        await send(object+'/'+bucket+'/'+name,{method:'POST',headers:{
          'Content-Type':'application/octet-stream','x-upsert':'false','cache-control':'no-store'},body})
        return
      }
      const result=await send(object+'/authenticated/'+bucket+'/'+name)
      if(Number(result.headers.get('content-length'))>originalLimit) throw failure(502)
      const bytes=new Uint8Array(await result.arrayBuffer())
      if(bytes.length<28 || bytes.length>originalLimit) throw failure(502)
      return bytes
    }
  }
}
