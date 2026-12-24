// Dedicated portal. No imports from the coordinator. Only files registered
// below are public. Task messages are opaque and never become HTTP requests.
import {createServer} from 'node:http'
import {isIP} from 'node:net'
import {randomBytes,createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync,mkdirSync,lstatSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gzipSync,brotliCompressSync,constants as zlib} from 'node:zlib'
import {tasks} from './lib/tasks.js'
import {identity,publicSupabase} from './lib/auth.js'
import {headers} from './lib/headers.js'
import {filePublicNotes,publicNoteResponse,publicNoteRoute} from './lib/public-notes.js'
import {universeRequest,universeRoute} from './lib/universe.js'
import {installPlatformRoute,workspaceRoute} from './public/workspace-routes.js'

export const origin='https://luma.kaikoh.io'
const mime={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',txt:'text/plain; charset=utf-8',xml:'application/xml',png:'image/png',webp:'image/webp',ico:'image/x-icon',woff2:'font/woff2',webmanifest:'application/manifest+json'}
// Discover only the static imports of the workspace at startup. The
// browser can request them in the same round trip as the entry script.
// Dynamic imports (notes, previews, remote sessions) stay on demand.
function workspaceHints(source){
  const modules=new Set(['/workspace.js'])
  for(const name of modules){
    const js=source.get(name).bytes.toString('utf8')
    for(const [,file] of js.matchAll(/^import [^'"\n]+ from ['"][.]?([/][a-z-]+[.]js)['"]/gm)){
      if(source.has(file)) modules.add(file)
    }
  }
  modules.delete('/workspace.js')
  return Array.from(modules,file=>'<link rel="modulepreload" href="'+file+'">').join('\n')
}
// Compose both versions of the portal (Node and Worker) from the same
// navigation markup before stamping asset URLs. No client-side layout swap.
function publicPage(page,home,path){
  const header=home.match(/<body>\s*([\s\S]*?<\/header>)/)?.[1]
  const footer=home.match(/<footer\b[\s\S]*?<\/footer>/)?.[0]
  if(!header || !footer) throw Error('Missing public navigation')
  const navigation=header.replace(/href="#(downloads|setup|faq|google-questions)"/g,'href="/#$1"')
    .replace(' aria-haspopup="dialog" aria-controls="auth-dialog"','')
  return Buffer.from(page.toString('utf8')
    .replace('<!-- public-header -->',()=>navigation)
    .replace('<!-- public-footer -->',()=>path==='/privacy'
      ?footer.replace('href="/privacy"','href="/privacy" aria-current="page"')
      :footer))
}

export function assets(supabase){
  const pages=new Map(),source=new Map(),revision=createHash('sha256')
  // Keep the worker and its matching module on the same immutable revision
  // as the preview code. No other dependency files are public.
  for(const [path,file] of [['/pdf-core.js','pdf.min.mjs'],['/pdf-worker.js','pdf.worker.min.mjs']]){
    const bytes=readFileSync(new URL('./node_modules/pdfjs-dist/build/'+file,import.meta.url))
    source.set(path,{type:'js',bytes,pdf:true})
    revision.update(path).update(bytes)
  }
  const shared=['universe-map.js','universe-page.js','universe-client.js','universe-crypto.js','universe.css','account-methods.js','constellation.js','constellation.css','install-page.js','install-page.css','install-public.html','builds.js','release.js','phone-preview.js','chat-remotes.js','beam-view.js','beam.css','browser-review.js','browser-review.css','browser-surface.js','browser-surface.css','conductor.js','conductor.css','workspace-clips.js','workspace-clips.css','voice-session.js','diagram.js','diagram-export.js','sidebar.js','icons.js','lucide-LICENSE.txt','host-move.js','host-plan.js','host-move.css','workflow-plan.js','workflow-canvas.js','workflow-canvas.css','workflows.js','workflows.css','theme.js','theme.css','workspace-home.css','chat-history.js','desktop-button.js','chat-rich.js','chat-rich.css','work-preview.js','work-preview.css','tmux-card.js','note-source.js','note-source.css','note-passages.js','note-previews.js','note-library.js','note-library.css','note-lines.js','note-rich.js','note-attachments.js','agent-routing.css','agent-routing.js','note-editor.js','note-editor.css','note-recorder.js','note-recorder.css','assist.js','session-view.js','session-view.css','run-stream.js','usage-chart.js','usage-chart.css','usage-search.js','agent-files.js','schedule-time.js','usage-report.js','table-data.js','table-preview.js','table-preview.css','note-blocks.js','workspace-replica.js','workspace-crypto.js','workspace-merge.js','turn-stream.js','chat-outbox.js','chat-text.js','diagram-model.js','engine-shell.js','loading-shell.js','engine-client.js','list-window.js','list-window.css','search-field.js','request-card.js','request-card.css','reference-card.js','references.js']
  for(const file of ['index.html','public-note.html','public-note.js','public-note.css','site.js','signin-loading.js','site.css','auth.css','passport-session.js',...(supabase?['auth-client.js']:[]),'privacy.html','privacy.css','workspace.html','approve.html','approve.js','approve.css','workspace.js','workspace-view.js','workspace-routes.js','workspace-agent.js','workspace-progress.js','workspace-chat.js','workspace-pools.js','workspace.css',
    ...['automations','accounts','organizer','agent-settings'].flatMap(part=>['workspace-'+part+'.js','workspace-'+part+'.css']),'orb.png','orb.webp','social.png','favicon.ico',
    'icon-96.png','icon-192.png','icon-512.png','apple-touch-icon.png','inter.woff2','manifest.webmanifest','robots.txt','sitemap.xml',...shared]){
    const path=file==='public-note.html'?'/public-note-template':file==='install-public.html'?'/install':file==='index.html'?'/':file==='privacy.html'?'/privacy':file==='workspace.html'?'/workspace':file==='approve.html'?'/approve':'/'+file
    const type=file.split('.').at(-1)
    const local=new URL('./public/'+file,import.meta.url)
    const bytes=readFileSync(shared.includes(file)&&!existsSync(local)?new URL('../web/'+file,import.meta.url):local)
    source.set(path,{type,bytes})
    if(type==='css'||type==='js') revision.update(path).update(bytes)
  }
  source.set('/account',{type:'html',bytes:Buffer.from(source.get('/').bytes.toString('utf8')
    .replace(/<title>[^<]*<\/title>/,'<title>Account settings · Luma</title>')
    .replace('<section id="portal-settings" class="wrap portal-settings" hidden>','<section id="portal-settings" class="wrap portal-settings">')
    .replace('<div id="luma-landing">','<div id="luma-landing" hidden>')
    .replace('</head>','<meta name="robots" content="noindex,nofollow">\n</head>'))})
  // Edge caches can keep an older script after deployment. Give the browser a
  // new URL whenever the CSS, JS or authentication bundle changes.
  const version=revision.digest('hex').slice(0,16)
  for(const [path,entry] of source) {
    const {type}=entry
    let bytes=entry.bytes
    if(path==='/privacy' || path==='/install' || path==='/public-note-template') bytes=publicPage(bytes,source.get('/').bytes.toString('utf8'),path)
    if(path==='/workspace'){
      bytes=Buffer.from(bytes.toString('utf8').replace('</head>',workspaceHints(source)+'\n</head>'))
    }
    if(['/diagram.js','/diagram-export.js','/workflows.js'].includes(path)){
      bytes=Buffer.from(bytes.toString('utf8').replace(/'\.\/(workflow-plan|diagram-export|workflows)\.js'/g,"'/$1.js'"))
    }
    // The files that both shells mount name each other, and are named, as './x.js'.
    const mounts=['/engine-shell.js','/list-window.js','/search-field.js','/request-card.js','/reference-card.js']
    if(mounts.includes(path) || path==='/workflows.js' || path==='/workspace.js')
      bytes=Buffer.from(bytes.toString('utf8').replace(/'\.\/(engine-shell|engine-client|loading-shell|list-window|search-field|request-card|reference-card|references)\.js'/g,"'/$1.js'"))
    if(path==='/universe-page.js' || path==='/universe-client.js')
      bytes=Buffer.from(bytes.toString('utf8').replace(/'\.\/(universe-[a-z]+|workflows)\.js'/g,"'/$1.js'"))
    if(path==='/release.js') bytes=Buffer.from(bytes.toString('utf8').replace("'./builds.js'","'/builds.js'"))
    if(type==='html'||mounts.includes(path)||path==='/universe-page.js'||path==='/universe-client.js'||path==='/phone-preview.js'||path==='/chat-remotes.js'||path==='/beam-view.js'||path==='/browser-review.js'||path==='/browser-surface.js'||path==='/install-page.js'||path==='/release.js'||path==='/sidebar.js'||path==='/conductor.js'||path==='/voice-session.js'||path==='/tmux-card.js'||path==='/diagram.js'||path==='/diagram-export.js'||path==='/workflow-canvas.js'||path==='/workflows.js'||path==='/chat-rich.js'||path==='/host-move.js'||path==='/work-preview.js'||path==='/workspace-organizer.js'||path==='/note-editor.js'||path==='/note-rich.js'||path==='/public-note.js'||path==='/note-attachments.js'||path==='/workspace-agent-settings.js'||path==='/note-source.js'||path==='/note-library.js'||path==='/site.js'||path==='/signin-loading.js'||path==='/workspace.js'||path==='/workspace-view.js'||path==='/workspace-agent.js'||path==='/workspace-automations.js'||path==='/usage-chart.js'||path==='/agent-files.js'||path==='/table-preview.js'){
      const text=bytes.toString('utf8').replace(/(["'])(\/[a-z-]+\.(?:js|css))\1/g,
        (original,quote,url)=>source.has(url)?quote+url+'?v='+version+quote:original)
      bytes=Buffer.from(text)
    }
    const files={identity:bytes}
    if(entry.pdf) files.gzip=gzipSync(bytes,{level:3})
    else if(bytes.length>800 && !['png','webp','woff2','ico'].includes(type)){
      // Compression runs before the portal starts listening. Bound startup
      // work so a busy host can accept requests within the readiness window.
      files.br=brotliCompressSync(bytes,{params:{[zlib.BROTLI_PARAM_QUALITY]:4}})
      files.gzip=gzipSync(bytes)
    }
    // Only a request for the exact current public code revision can be
    // reused without contacting the server. Never cache HTML or API traffic.
    const versioned=type==='js'||type==='css'?path+'?v='+version:null
    pages.set(path,{type,files,versioned,pdf:entry.pdf})
  }
  // Use the public installer links shipped by this portal, independent of
  // the incoming origin, user, pool and any private pairing invitations.
  const release=pages.get('/').files.identity.toString('utf8')
    .match(/data-download="(https:\/\/github\.com\/[\w-]+\/[\w.-]+\/releases\/latest)\/download\//)?.[1]
  return {pages,version,release}
}
async function read(req,limit){
  if(Number(req.headers['content-length'])>limit) throw new Error()
  const chunks=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    if(size>limit) throw new Error()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks,size)
}
export function portal({clientId,secret,dir,keys,trustTunnel=false,supabase:options}){
  const supabase=options==null?null:publicSupabase(options)
  if(options!=null&&(!supabase||!(supabase.google||supabase.email||supabase.passkeys||supabase.passportClientId)))
    throw new Error('Check the Supabase URL, publishable key and enabled sign-in methods.')
  if(options?.acl!==undefined && typeof options.acl!=='boolean') throw Error('Invalid access configuration')
  // Private identity continuity belongs to the server alone. Never pass it
  // to assets, login metadata or CSP. A live destination ACL is mandatory.
  const preserved=options && (Object.hasOwn(options,'preservedSubjects') || Object.hasOwn(options,'preservedFor'))
  if(preserved && options.acl!==true) throw Error('Preserving accounts requires a live Supabase ACL.')
  const project=options?.acl?{...supabase,acl:true,...(preserved?{
    preservedFor:options.preservedFor,preservedSubjects:options.preservedSubjects
  }:{})}:supabase
  const settings={clientId,secret,dir,origin,keys,sync:true,supabase:project}
  const publicNotes=filePublicNotes(dir)
  const auth=identity(settings),inbox=tasks({...settings,publicNotes})
  const {pages,version,release}=assets(supabase)
  let releaseQR
  const byIP=new Map()
  let reset=0
  const server=createServer({maxHeaderSize:16384,requestTimeout:18000,headersTimeout:12000},async(req,res)=>{
    const path=req.url.split('?')[0]
    const workspace=path===req.url && workspaceRoute(path)
    const sharedNote=path===req.url && publicNoteRoute(path)
    const assetPath=installPlatformRoute(req.url)?'/install':path
    const fail=status=>{res.statusCode=status;res.end()}
    headers(res,path==='/',supabase,!!workspace || path==='/workspace' || path==='/approve',origin,!!sharedNote||path==='/privacy'||assetPath==='/install'||path==='/account')
    if(req.headers.host!==new URL(origin).host) return fail(404)
    if(trustTunnel && req.headers['x-forwarded-proto']!=='https'){
      if(req.headers['x-forwarded-proto']==='http' && req.method==='GET' && (pages.has(assetPath) || workspace || sharedNote)){
        res.setHeader('Location',origin+path)
        return fail(308)
      }
      return fail(403)
    }
    try{
      if(sharedNote){
        if(!['GET','HEAD'].includes(req.method)) return fail(405)
        const result=publicNoteResponse(publicNotes,sharedNote,{origin,template:pages.get('/public-note-template').files.identity.toString('utf8')})
        res.statusCode=result.status
        res.setHeader('Content-Type',result.type)
        return res.end(req.method==='HEAD'?undefined:result.body)
      }
      if(path==='/public-note-template') return fail(404)
      const universe=universeRoute.exec(path)
      if(path==='/api/session'||path==='/api/tasks'||universe){
        if(path!==req.url || !['GET','POST','PUT','DELETE'].includes(req.method) || req.method==='PUT' && !universe) return fail(405)
        const ip=trustTunnel?req.headers['cf-connecting-ip']:req.socket.remoteAddress
        if(!isIP(ip)) return fail(403)
        if(Date.now()>reset){byIP.clear();reset=Date.now()+60000}
        if(byIP.size>4096 && !byIP.has(ip)) return fail(429)
        const used=(byIP.get(ip)||0)+1
        if(used>600) return fail(429)
        byIP.set(ip,used)
        if(universe){
          req.read=async(limit,type)=>{
            if((req.headers['content-type']||'').split(';')[0].toLowerCase()!==type)
              throw Object.assign(Error(),{status:415})
            try{return await read(req,limit)}catch{throw Object.assign(Error(),{status:413})}
          }
          const result=await universeRequest(req,{id:universe[1],settings})
          res.statusCode=result.status
          res.setHeader('Content-Type',result.type)
          return res.end(result.body)
        }
        if(req.method==='POST'){
          if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return fail(415)
          try{req.body=JSON.parse((await read(req,path==='/api/session'?12288:788000)).toString('utf8'))}
          catch{return fail(400)}
          if(!req.body || Array.isArray(req.body)||typeof req.body!=='object') return fail(400)
        }
        // Share only the public asset revision already in the module URLs.
        // Existing session checks keep open tabs current without another poll.
        if(path==='/api/session' && req.method==='GET') res.setHeader('X-Luma-Revision',version)
        req.clientAddress=ip
        return await (path==='/api/session'?auth:inbox)(req,res)
      }
      if(!['GET','HEAD'].includes(req.method)) return fail(404)
      if(req.url==='/release-qr.png' && release){
        releaseQR??=import('qrcode').then(({default:qr})=>qr.toBuffer(release,{margin:2,width:500,errorCorrectionLevel:'M'}))
        const png=await releaseQR
        res.setHeader('Cache-Control','public,max-age=86400')
        res.setHeader('Content-Type',mime.png)
        res.setHeader('Content-Length',png.length)
        return res.end(req.method==='HEAD'?undefined:png)
      }
      if(workspace && workspace.path!==path){
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Location',workspace.path)
        return fail(302)
      }
      const asset=pages.get(workspace?'/workspace':assetPath)
      if(!asset) return fail(404)
      const {type,files,versioned,pdf}=asset
      if(pdf) res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
      const accept=String(req.headers['accept-encoding']||'').split(',').map(s=>s.trim())
      const coding=files.br && accept.includes('br')?'br':files.gzip && accept.includes('gzip')?'gzip':'identity'
      const bytes=files[coding]
      if(coding!=='identity') res.setHeader('Content-Encoding',coding)
      res.setHeader('Vary','Accept-Encoding')
      res.setHeader('Cache-Control',req.url===versioned?'private,max-age=31536000,immutable':
        type==='html'?'no-store, no-transform':type==='woff2'||type==='png'||type==='webp'?'public,max-age=86400':'public,max-age=0,must-revalidate')
      res.setHeader('Content-Type',mime[type])
      res.setHeader('Content-Length',bytes.length)
      res.end(req.method==='HEAD'?undefined:bytes)
    }catch{
      if(!res.headersSent) fail(500)
      else res.destroy()
    }
  })
  server.maxConnections=512
  server.setTimeout(55000)
  return server
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  process.umask(0o077)
  const dir=process.env.LUMA_PORTAL_DATA
  if(!dir) throw new Error('Set LUMA_PORTAL_DATA to a private portal directory.')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file=join(dir,'cookie.key')
  if(!existsSync(file)) writeFileSync(file,randomBytes(32).toString('base64url'),{mode:0o600,flag:'wx'})
  const config=new URL('./supabase.json',import.meta.url)
  const supabase=existsSync(config)?JSON.parse(readFileSync(config,'utf8')):undefined
  const googleId=join(dir,'google-client-id')
  const secret=readFileSync(file,'utf8').trim(),clientId=existsSync(googleId)?readFileSync(googleId,'utf8').trim():''
  if((!supabase&&!/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) || Buffer.from(secret,'base64url').length!==32)
    throw new Error('Check the Google client ID and portal key.')
  const server=portal({dir,secret,clientId,trustTunnel:true,supabase})
  const socket=join(dir,'portal.sock')
  if(lstatSync(socket,{throwIfNoEntry:false})?.isSocket()) unlinkSync(socket)
  server.listen(socket)
  for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{server.close();server.closeAllConnections()})
}
