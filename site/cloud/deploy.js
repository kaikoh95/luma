// The only deployable files are the bundled Worker and build/cloud/static.
// State is transferred once via private Wrangler bindings, never via HTTP.
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {isAbsolute,join,resolve,sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {identity,publicSupabase} from '../lib/auth.js'
import {createTaskStore} from '../lib/tasks.js'
import {origin} from '../server.js'

const root=resolve(import.meta.dirname,'..')
const [action,base,...extra]=process.argv.slice(2)
const modes=['bootstrap','migrate','update','configure','check']
const existing=action==='update'||action==='configure'
if(!modes.includes(action) || extra.length || !base || !isAbsolute(base) || (resolve(base)+sep).startsWith(resolve(root,'..')+sep))
  throw Error('Specify bootstrap, migrate, update, configure or check and an absolute private configuration directory outside the checkout.')
const read=file=>readFileSync(join(base,file),'utf8')
const config=JSON.parse(read('supabase.json'))
const pub=publicSupabase(config)
if(!pub || config.acl!==true || !(pub.email||pub.google||pub.passportClientId)) throw Error('Supabase sign-in and pool access rules are required.')
const project={...pub,acl:true}
if(Object.hasOwn(config,'preservedFor')||Object.hasOwn(config,'preservedSubjects')){
  project.preservedFor=config.preservedFor
  project.preservedSubjects=config.preservedSubjects
}
const bindings={PORTAL_CONFIG:JSON.stringify(project)}
if(pub.email && pub.signup!==false){
  const res=await fetch(pub.url+'/auth/v1/settings',{headers:{apikey:pub.publishableKey},redirect:'error',signal:AbortSignal.timeout(8000)})
  const settings=res.ok && await res.json()
  if(!settings?.external?.email || settings.disable_signup!==false || settings.mailer_autoconfirm!==false)
    throw Error('Enable public email registration and email confirmation at your provider first.')
}
if(action==='migrate' || action==='check'){
  // Contract 5.27: the cloud portal would start with no record of a workspace, so a move would lose which host is
  // the coordinator and which agents were ended. One that cannot be read is never taken for an empty one.
  let held
  try{held=JSON.parse(read('state/workspaces.json')).record?.length!==0}
  catch(error){held=error.code!=='ENOENT'}
  if(held) throw Error('This portal holds a workspace record, and a move to the cloud does not take it along. Nothing was moved.')
  const transcripts=join(base,'state/transcripts')
  if(readdirSync(transcripts).some(file=>file.endsWith('.json')))
    throw Error('Transfer legacy transcripts to their coordinators first.')
  bindings.PORTAL_SECRET=read('state/cookie.key').trim()
  bindings.PORTAL_SEED=read('state/tasks.json').trim()
  // Validate the same schema as the remote database without modifying the source.
  const db=new DatabaseSync(':memory:')
  try{
    const store=createTaskStore({sql:{exec:(sql,...args)=>db.prepare(sql).all(...args)},
      transactionSync:work=>{db.exec('BEGIN');try{work();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}}})
    store.initialize(bindings.PORTAL_SEED)
  }finally{db.close()}
}
if(action==='bootstrap'){
  bindings.PORTAL_SECRET=randomBytes(32).toString('base64url')
  bindings.PORTAL_SEED=JSON.stringify({version:3,keys:[],pins:[]})
}
if(!existing && (!/^[\w-]{43}$/.test(bindings.PORTAL_SECRET) || Buffer.from(bindings.PORTAL_SECRET,'base64url').toString('base64url')!==bindings.PORTAL_SECRET)) throw Error('Invalid portal key')
identity({origin,supabase:project,sync:true,secret:bindings.PORTAL_SECRET??randomBytes(32).toString('base64url')})
if(Object.values(bindings).some(s=>Buffer.byteLength(s)>5000)) throw Error('Configuration exceeds a Worker binding limit.')
function run(file,args,quiet=false){
  const child=spawnSync(file,args,{cwd:root,env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_HIDE_BANNER:'true'},
    stdio:quiet?'pipe':'inherit',encoding:'utf8'})
  if(child.error) throw child.error
  return child
}
const cli=join(root,'node_modules/.bin/wrangler')
if(action!=='check'){
  const prior=run(cli,['deployments','list','--json'],true)
  if(existing){
    if(prior.status!==0 || !JSON.parse(prior.stdout)?.length) throw Error('No existing deployment found. Confirm your account and portal name.')
  }else if(!prior.status || !/\b10007\b/.test(prior.stderr+prior.stdout)){
    throw Error('Unable to confirm a new Worker. Do not overwrite an existing portal key.')
  }
}
if(run('npm',['run','build:cloud']).status!==0) throw Error('Build failed.')
const dest=new URL(origin)
const dir=mkdtempSync(join(tmpdir(),'luma-deploy-'))
try{
  const args=['deploy','--no-autoconfig','--route',dest.hostname+'/*']
  if(action==='check') args.push('--dry-run')
  // Leave live auth settings alone on code-only updates. Wrangler retains
  // existing secret bindings when omitted from a deployment.
  else if(action!=='update'){
    const filename=join(dir,'bindings.json')
    writeFileSync(filename,JSON.stringify(bindings),{mode:0o600,flag:'wx'})
    args.push('--secrets-file',filename)
  }
  if(run(cli,args).status!==0) throw Error('Cloud deployment did not complete. Verify status before retrying.')
}finally{rmSync(dir,{recursive:true,force:true})}
