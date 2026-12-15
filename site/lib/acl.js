// Project RLS and the coordinator-approved route must both allow a request.
// Never use a service key. The client authenticates as the signed-in user.
export function supabaseAcl({url,publishableKey}){
  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !/^sb_publishable_[\w-]+$/.test(publishableKey))
    throw Error('Invalid Supabase project')
  const idPattern=/^[0-9a-f]{32}$/
  async function request(jwt,method,query,body){
    if(typeof jwt!=='string'||!jwt || jwt.length>10000) throw Error('Missing account session')
    const headers={apikey:publishableKey,Authorization:'Bearer '+jwt,'Accept-Profile':'luma',
      'Content-Profile':'luma','Content-Type':'application/json',Accept:'application/json'}
    if(body) headers.Prefer='return=representation'
    const response=await fetch(url+'/rest/v1/pool_access?'+query,{
      method,headers,redirect:'error',credentials:'omit',cache:'no-store',
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6500)
    })
    if(!response.ok || response.redirected){
      const error=new Error('Account access unavailable')
      if(response.status===401) error.status=401
      throw error
    }
    const entries=await response.json()
    if(!Array.isArray(entries) || entries.length>256 || entries.some(x=>!idPattern.test(x?.grant_id)))
      throw Error('Unexpected access response')
    return entries
  }
  return {
    async list(jwt){
      const rows=await request(jwt,'GET','select=grant_id,expires_at&revoked=eq.false&expires_at=gt.now')
      return new Set(rows.filter(x=>Date.parse(x.expires_at)>Date.now()).map(x=>x.grant_id))
    },
    async add(jwt,id,expires){
      if(!idPattern.test(id) || !Number.isSafeInteger(expires) || expires<=Date.now()) throw Error('Invalid access')
      const rows=await request(jwt,'POST','select=grant_id',{grant_id:id,expires_at:new Date(expires).toISOString()})
      if(rows.length!==1 || rows[0].grant_id!==id) throw Error('Unconfirmed access')
    },
    async revoke(jwt,id){
      if(!idPattern.test(id)) throw Error('Invalid access')
      const rows=await request(jwt,'PATCH','grant_id=eq.'+id+'&revoked=eq.false&select=grant_id',{revoked:true})
      if(rows.some(x=>x.grant_id!==id)) throw Error('Unconfirmed revocation')
    }
  }
}
