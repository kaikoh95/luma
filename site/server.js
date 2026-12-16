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

const origin='https://luma.kaikoh.io'
// Page links are public navigation only. Drop the path on redirect and
// never accept forwarded URLs, command names, account IDs or login parameters.
const screens=new Map(['install','chat','chats','goals','schedules','workflows','activity','accounts','advanced','settings',
  'usage','machines','organizer','clips'].map(name=>['/workspace/'+name,name]))
for(const [alias,page] of Object.entries({home:'chat',pool:'machines',clipboard:'clips',notes:'organizer',history:'activity',
  'settings/install':'install','settings/machine-pool':'machines','settings/machines':'machines','settings/accounts':'machines','settings/history':'activity'}))
  screens.set('/workspace/'+alias,page)
const mime={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',txt:'text/plain; charset=utf-8',xml:'application/xml',png:'image/png',webp:'image/webp',ico:'image/x-icon',woff2:'font/woff2',webmanifest:'application/manifest+json'}
// Discover only the static imports of the workspace at startup. The
// browser can request them in the same round trip as the entry script.
// Dynamic imports (notes, previews, remote sessions) stay on demand.
function workspaceHints(source){
  const modules=new Set(['/workspace.js'])
  for(const name of modules){
    const js=source.get(name).bytes.toString('utf8')
    for(const [,file] of js.matchAll(/^import [^'"\n]+ from ['"]([/][a-z-]+[.]js)['"]/gm)){
      if(source.has(file)) modules.add(file)
    }
  }
  modules.delete('/workspace.js')
  return Array.from(modules,file=>'<link rel="modulepreload" href="'+file+'">').join('\n')
}
function assets(supabase){
  const pages=new Map(),source=new Map(),revision=createHash('sha256')
  // Keep the worker and its matching module on the same immutable revision
  // as the preview code. No other dependency files are public.
  for(const [path,file] of [['/pdf-core.js','pdf.min.mjs'],['/pdf-worker.js','pdf.worker.min.mjs']]){
    const bytes=readFileSync(new URL('./node_modules/pdfjs-dist/build/'+file,import.meta.url))
    source.set(path,{type:'js',bytes,pdf:true})
    revision.update(path).update(bytes)
  }
  const shared=['install-page.js','install-page.css','install-public.html','builds.js','release.js','browser-review.js','browser-review.css','conductor.js','conductor.css','voice-session.js','diagram.js','sidebar.js','icons.js','lucide-LICENSE.txt','host-move.js','host-plan.js','host-move.css','workflows.js','workflows.css','theme.js','theme.css','chat-rich.js','chat-rich.css','work-preview.js','work-preview.css','tmux-card.js','note-source.js','note-source.css','note-passages.js','note-library.js','note-library.css','note-lines.js','note-rich.js','agent-routing.css','agent-routing.js','note-editor.js','note-editor.css','note-recorder.js','note-recorder.css','assist.js','session-view.js','session-view.css','run-stream.js','usage-chart.js','usage-chart.css','usage-search.js','agent-files.js','schedule-time.js','usage-report.js','table-data.js','table-preview.js','table-preview.css']
  for(const file of ['index.html','site.js','site.css','auth.css',...(supabase?['auth-client.js']:[]),'privacy.html','privacy.css','workspace.html','workspace.js','workspace-view.js','workspace-agent.js','workspace-progress.js','workspace-chat.js','workspace-pools.js','workspace.css',
    ...['automations','accounts','clips','organizer','agent-settings'].flatMap(part=>['workspace-'+part+'.js','workspace-'+part+'.css']),'orb.png','orb.webp','social.png','favicon.ico',
    'icon-96.png','icon-192.png','icon-512.png','apple-touch-icon.png','inter.woff2','manifest.webmanifest','robots.txt','sitemap.xml',...shared]){
    const path=file==='install-public.html'?'/install':file==='index.html'?'/':file==='privacy.html'?'/privacy':file==='workspace.html'?'/workspace':'/'+file
    const type=file.split('.').at(-1)
    const local=new URL('./public/'+file,import.meta.url)
    const bytes=readFileSync(shared.includes(file)&&!existsSync(local)?new URL('../web/'+file,import.meta.url):local)
    source.set(path,{type,bytes})
    if(type==='css'||type==='js') revision.update(path).update(bytes)
  }
  // Edge caches can keep an older script after deployment. Give the browser a
  // new URL whenever the CSS, JS or authentication bundle changes.
  const version=revision.digest('hex').slice(0,16)
  for(const [path,entry] of source) {
    const {type}=entry
    let bytes=entry.bytes
    if(path==='/workspace'){
      bytes=Buffer.from(bytes.toString('utf8').replace('</head>',workspaceHints(source)+'\n</head>'))
    }
    if(path==='/release.js') bytes=Buffer.from(bytes.toString('utf8').replace("'./builds.js'","'/builds.js'"))
    if(type==='html'||path==='/install-page.js'||path==='/release.js'||path==='/sidebar.js'||path==='/conductor.js'||path==='/voice-session.js'||path==='/workflows.js'||path==='/chat-rich.js'||path==='/host-move.js'||path==='/work-preview.js'||path==='/workspace-organizer.js'||path==='/note-editor.js'||path==='/note-rich.js'||path==='/workspace-agent-settings.js'||path==='/note-source.js'||path==='/note-library.js'||path==='/site.js'||path==='/workspace.js'||path==='/workspace-view.js'||path==='/workspace-agent.js'||path==='/workspace-automations.js'||path==='/usage-chart.js'||path==='/agent-files.js'||path==='/table-preview.js'){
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
  return {pages,version}
}
function headers(res,login,supabase,workspace){
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Referrer-Policy',login?'strict-origin':'no-referrer')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Strict-Transport-Security','max-age=86400')
  res.setHeader('Cross-Origin-Opener-Policy',login?'same-origin-allow-popups':'same-origin')
  res.setHeader('Permissions-Policy','camera=(), geolocation=(), display-capture='+(workspace?'(self)':'()')+', microphone='+(workspace?'(self), on-device-speech-recognition=(self)':'()'))
  const gis=login&&!supabase?' https://accounts.google.com/gsi/':''
  const connect=login&&supabase?' '+supabase.url+'/auth/v1/':gis
  res.setHeader('Content-Security-Policy',`default-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; font-src 'self'; manifest-src 'self'; script-src 'self'${gis}; worker-src ${workspace?"'self'":"'none'"}; style-src 'self'${gis?" 'unsafe-inline'":''}${gis}; img-src 'self' data:${workspace?' blob:; media-src blob:':''}; connect-src 'self'${connect}; frame-src ${gis||"'none'"}`)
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
  const auth=identity(settings),inbox=tasks(settings)
  const {pages,version}=assets(supabase)
  // Use the public installer links shipped by this portal, independent of
  // the incoming origin, user, pool and any private pairing invitations.
  const release=pages.get('/').files.identity.toString('utf8')
    .match(/href="(https:\/\/github\.com\/[\w-]+\/[\w.-]+\/releases\/latest)\/download\//)?.[1]
  let releaseQR
  const byIP=new Map()
  let reset=0
  const server=createServer({maxHeaderSize:16384,requestTimeout:18000,headersTimeout:12000},async(req,res)=>{
    const path=req.url.split('?')[0]
    const fail=status=>{res.statusCode=status;res.end()}
    headers(res,path==='/',supabase,path==='/workspace')
    if(req.headers.host!==new URL(origin).host) return fail(404)
    if(trustTunnel && req.headers['x-forwarded-proto']!=='https'){
      if(req.headers['x-forwarded-proto']==='http' && req.method==='GET' && (pages.has(path) || path===req.url && screens.has(path))){
        res.setHeader('Location',origin+path)
        return fail(308)
      }
      return fail(403)
    }
    try{
      if(path==='/api/session'||path==='/api/tasks'){
        if(path!==req.url || !['GET','POST','DELETE'].includes(req.method)) return fail(405)
        const ip=trustTunnel?req.headers['cf-connecting-ip']:req.socket.remoteAddress
        if(!isIP(ip)) return fail(403)
        if(Date.now()>reset){byIP.clear();reset=Date.now()+60000}
        if(byIP.size>4096 && !byIP.has(ip)) return fail(429)
        const used=(byIP.get(ip)||0)+1
        if(used>600) return fail(429)
        byIP.set(ip,used)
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
      if(path===req.url && screens.has(path)){
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Location','/workspace#'+screens.get(path))
        return fail(302)
      }
      if(!pages.has(path)) return fail(404)
      const {type,files,versioned,pdf}=pages.get(path)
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
