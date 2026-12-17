import {universeSession} from './auth.js'
import {universeSupabase} from '../../hub/universe-store.js'
import {universeGraphLimit,universeOriginalLimit} from '../../web/universe-crypto.js'

const graphLimit=universeGraphLimit+256
const originalLimit=universeOriginalLimit+28
export const universeRoute=/^\/api\/universe(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/
const methods=new Set(['GET','PUT','DELETE'])
const response=(status,body,type='application/json')=>({
  status,body:body===undefined?undefined:type==='application/json'?JSON.stringify(body):body,type
})
export const universeBodyLimit=id=>id?originalLimit:graphLimit

// Shared by both portal hosts. Only a verified website session supplies the
// JWT and subject. Supabase RLS is the final authority on every operation.
export async function universeRequest(req,{id,settings,fetcher=fetch}){
  if(!methods.has(req.method) || (!id && req.method==='DELETE')) return response(405)
  if((req.method!=='GET' || req.headers.origin) && req.headers.origin!==settings.origin)
    return response(403)
  if(req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')
    return response(403)
  const session=await universeSession(req,settings)
  if(!session) return response(401)
  const access=universeSupabase(session,fetcher)
  try{
    if(id){
      const body=req.method==='PUT'?await req.read(originalLimit,'application/octet-stream'):undefined
      if(req.method==='PUT' && (!body || body.length<28)) return response(400)
      const file=await access.original(req.method,id,body)
      return req.method==='GET'?response(200,file,'application/octet-stream'):response(204)
    }
    if(req.method==='GET') return response(200,await access.read())
    const bytes=await req.read(graphLimit,'application/json')
    let value
    try{value=JSON.parse(new TextDecoder().decode(bytes))}catch{return response(400)}
    await access.write(value)
    return response(204)
  }catch(error){return response(error?.status || 503)}
}
