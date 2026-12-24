import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers'
import {isIP} from 'node:net'
import {createTaskStore,tasks} from '../lib/tasks.js'
import {identity,publicSupabase} from '../lib/auth.js'
import {headers as portalHeaders} from '../lib/headers.js'
import {installPlatformRoute,workspaceRoute} from '../public/workspace-routes.js'
import {publicNoteResponse,publicNoteRoute,sqlitePublicNotes} from '../lib/public-notes.js'
import {universeRequest,universeRoute} from '../lib/universe.js'
import {sqliteStorage} from '../lib/workspace-record.js'
import {origin,version} from '../build/cloud/generated.js'

const api=new Set(['/api/session','/api/tasks'])
function error(status){
  return new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
}
function options(env){
  const supabase=JSON.parse(env.PORTAL_CONFIG)
  if(supabase.acl!==true || !publicSupabase(supabase) ||
      !/^[A-Za-z0-9_-]{43}$/.test(env.PORTAL_SECRET||'') ||
      Buffer.from(env.PORTAL_SECRET,'base64url').toString('base64url')!==env.PORTAL_SECRET)
    throw Error('Incomplete portal configuration')
  return {origin,sync:true,supabase,secret:env.PORTAL_SECRET}
}

export default {
  async fetch(request,env){
    try{
      const url=new URL(request.url),path=url.pathname
      // A link pasted without https still opens and unfurls. The API never answers plain HTTP.
      if(url.origin===origin.replace('https:','http:') && ['GET','HEAD'].includes(request.method) && !path.startsWith('/api/'))
        return new Response(null,{status:308,headers:{Location:origin+path+url.search,'Cache-Control':'no-store'}})
      if(url.origin!==origin) return error(404)
      if(!url.search && publicNoteRoute(path)){
        if(!['GET','HEAD'].includes(request.method)) return error(405)
        return env.PORTAL.getByName('luma-inbox-v1').fetch(request)
      }
      if(['/public-note-template','/public-note-template.html'].includes(path)) return error(404)
      const universe=universeRoute.exec(path)
      if(universe){
        if(url.search) return error(405)
        const req={method:request.method,headers:Object.fromEntries(request.headers),
          async read(limit,type){
            if((request.headers.get('content-type')||'').split(';')[0].toLowerCase()!==type)
              throw Object.assign(Error(),{status:415})
            const bytes=await readBytes(request,limit)
            if(!bytes) throw Object.assign(Error(),{status:413})
            return bytes
          }}
        const result=await universeRequest(req,{id:universe[1],settings:options(env)})
        return new Response(result.body,{status:result.status,headers:{
          'Cache-Control':'no-store','Content-Type':result.type,'X-Content-Type-Options':'nosniff'}})
      }
      if(api.has(path)){
        if(url.search || !['GET','POST','DELETE'].includes(request.method)) return error(405)
        if(path==='/api/tasks' && request.method!=='POST') return error(405)
        if(!isIP(request.headers.get('CF-Connecting-IP')||'')) return error(400)
        // A single durable inbox lets legacy coordinators rendezvous using
        // just their existing opaque device key. Never forward to the origin.
        const response=await env.PORTAL.getByName('luma-inbox-v1').fetch(request)
        // An active inbox may still be draining the previous deployment.
        // The update notice compares assets served by this Worker, so the
        // browser must see this release even while a prior poll finishes.
        if(path!=='/api/session' || request.method!=='GET' || !response.ok) return response
        const current=new Response(response.body,response)
        current.headers.set('X-Luma-Revision',version)
        return current
      }
      if(path.startsWith('/api/') || !['GET','HEAD'].includes(request.method)) return error(404)
      const workspace=!url.search && workspaceRoute(path)
      if(workspace && workspace.path!==path)
        return new Response(null,{status:302,headers:{Location:workspace.path,'Cache-Control':'no-store'}})
      if(path.startsWith('/workspace/') && !workspace) return error(404)
      const installer=!url.search && installPlatformRoute(path)
      if(path.startsWith('/install/') && !installer) return error(404)
      const assetPath=workspace?'/workspace':installer?'/install':path
      const response=await env.ASSETS.fetch(assetPath===path?request:new Request(origin+assetPath,request))
      if(!response.headers.get('content-type')?.startsWith('text/html')) return response
      const headers=new Headers(response.headers)
      portalHeaders({setHeader:(name,value)=>headers.set(name,value)},path==='/',publicSupabase(options(env).supabase),!!workspace || path==='/workspace' || path==='/approve',origin,path==='/privacy'||assetPath==='/install'||path==='/account')
      headers.set('Cache-Control','no-store, no-transform')
      return new Response(response.body,{status:response.status,headers})
    }catch{return error(503)}
  }
}

async function readBytes(request,limit){
  if(Number(request.headers.get('content-length'))>limit || !request.body) return
  const chunks=[]
  let n=0
  for await(const bytes of request.body){
    if((n+=bytes.length)>limit) return
    chunks.push(bytes)
  }
  return Buffer.concat(chunks,n)
}

async function json(request,limit){
  const bytes=await readBytes(request,limit)
  if(!bytes) return
  const value=JSON.parse(bytes.toString('utf8'))
  if(value && typeof value==='object' && !Array.isArray(value)) return value
}

// Keep the existing request checks, secure cookie splitting, rate limits,
// membership revalidation and single-delivery semantics on both hosts.
async function respond(request,req,handler){
  const headers=new Headers()
  const res={
    statusCode:200, destroyed:request.signal.aborted, writableEnded:false,
    setHeader(name,values){
      headers.delete(name)
      for(const value of [values].flat()) headers.append(name,value)
    },
    end(data){this.data=data;this.writableEnded=true},
    once(event,listener){if(event==='close') request.signal.addEventListener('abort',listener,{once:true})},
    off(event,listener){if(event==='close') request.signal.removeEventListener('abort',listener)}
  }
  portalHeaders(res,false,null,false)
  await handler(req,res)
  if(!res.writableEnded) return error(503)
  return new Response(res.data,{status:res.statusCode,headers})
}

// Contract 5.26, part 3: the question of the hosted door, asked over a service binding that names this entrypoint.
// It has no fetch, so it is no route and nothing on the internet reaches it. The answer comes from the record.
export class HostedDoor extends WorkerEntrypoint{
  current(question){return this.env.PORTAL.getByName('luma-inbox-v1').current(question)}
}

export class Portal extends DurableObject{
  constructor(ctx,env){
    super(ctx,env)
    const settings=options(env)
    const store=createTaskStore(ctx.storage)
    // Seed once from the private deployment binding. No HTTP import,
    // overwrite, fallback account or regeneration after an invalid import.
    if(!store.ready()){
      if(!env.PORTAL_SEED) throw Error('Missing initial portal registry')
      store.initialize(env.PORTAL_SEED)
    }
    this.auth=identity(settings)
    this.publicNotes=sqlitePublicNotes(ctx.storage.sql)
    // The portal's own record (Contract 5.27) has new tables in the same storage. No table of today is altered.
    this.inbox=tasks({...settings,store,publicNotes:this.publicNotes,
      record:sqliteStorage(ctx.storage.sql,fn=>ctx.storage.transactionSync(fn))})
    this.env=env
    this.byIP=new Map()
    this.reset=0
  }

  // What HostedDoor asks. Only a binding of this account's Workers reaches a method of this object.
  current(question){return this.inbox.current(question)}

  async fetch(request){
    try{
      const url=new URL(request.url),path=url.pathname
      if(url.origin!==origin || url.search) return error(404)
      const note=publicNoteRoute(path)
      if(!note && !api.has(path)) return error(404)
      const clientAddress=request.headers.get('CF-Connecting-IP')
      if(!clientAddress || !isIP(clientAddress)) return error(400)
      const now=Date.now()
      if(now>this.reset){this.byIP.clear();this.reset=now+60000}
      const used=this.byIP.get(clientAddress)||0
      if(used>=600 || (!used && this.byIP.size>=8192)) return error(429)
      this.byIP.set(clientAddress,used+1)
      if(note){
        if(!['GET','HEAD'].includes(request.method)) return error(405)
        const template=note.part===undefined?await (await this.env.ASSETS.fetch(new Request(origin+'/public-note-template'))).text():''
        const result=publicNoteResponse(this.publicNotes,note,{origin,template})
        const headers=new Headers({'Content-Type':result.type})
        portalHeaders({setHeader:(key,value)=>headers.set(key,value)},false,null,false,origin,true)
        return new Response(request.method==='HEAD'?null:result.body,{status:result.status,headers})
      }
      const session=path==='/api/session'
      const req={method:request.method,clientAddress,headers:{...Object.fromEntries(request.headers),host:url.host}}
      if(req.method==='POST'){
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return error(415)
        try{req.body=await json(request,session?12288:788000)}catch{return error(400)}
        if(!req.body) return error(400)
      }
      return await respond(request,req,session?this.auth:this.inbox)
    }catch{return error(503)}
  }
}
