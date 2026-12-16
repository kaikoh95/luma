// Machine-local grants. Neither the portal nor a planner may supply paths,
// revisions, environment variables or Git options. Only read local HEAD.
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {lstat,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename,isAbsolute,join,resolve} from 'node:path'
import {promisify} from 'node:util'
import {requireThat,Problem} from './core.js'
import {sensitive} from './agent-handoffs.js'

const run=promisify(execFile)
const windows=process.platform==='win32'
const git=windows?join(process.env.ProgramFiles||'C:\\Program Files','Git','cmd','git.exe'):'/usr/bin/git'
const plain=s=>typeof s==='string' && s.length>0 && s.length<=100 && !/[\p{C}\p{Zl}\p{Zp}\\/]/u.test(s)
const label=s=>s.normalize('NFKC').toLowerCase()
const setup='On the coordinator, open Settings → Agent settings → Git projects and allow history for that repository.'
const unavailable='Could not read local Git history. Check that Git is installed, this folder has a commit and Luma can read it.'

async function identify(path){
  const directory=async p=>{
    const stat=await lstat(p,{bigint:true})
    if(!stat.isDirectory() || !windows && stat.uid!==BigInt(process.getuid())) throw Error()
    return stat.dev+':'+stat.ino
  }
  if(await realpath(path)!==path) throw Error()
  return await directory(path)+'/'+await directory(join(path,'.git'))
}

async function log(entry,count,signal){
  try{
    if(await identify(entry.path)!==entry.identity) throw Error()
    const empty=windows?'NUL':'/dev/null'
    const {stdout}=await run(git,['--no-pager','--no-optional-locks','--no-replace-objects',
      '--git-dir='+join(entry.path,'.git'),'-c','log.showSignature=false','-c','core.fsmonitor=false',
      'log','--no-notes','--no-decorate','--no-show-signature','--max-count='+count,
      '--format=%H%x00%cI%x00%s','HEAD','--'],{
      cwd:entry.path,timeout:4000,maxBuffer:128*1024,windowsHide:true,signal,
      env:{...(windows?{SystemRoot:process.env.SystemRoot}:{}),
        GIT_CONFIG_GLOBAL:empty,GIT_CONFIG_NOSYSTEM:'1',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',
        GIT_TERMINAL_PROMPT:'0',GIT_ATTR_NOSYSTEM:'1',LC_ALL:'C'}
    })
    if(await identify(entry.path)!==entry.identity) throw Error()
    const commits=stdout.trimEnd().split('\n').map(record=>{
      const [hash,date,title,...extra]=record.split('\0')
      if(!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash) || !Number.isFinite(Date.parse(date)) ||
        typeof title!=='string' || extra.length) throw Error()
      const clean=title.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,' ').trim()
      return {hash,date,title:sensitive(clean)?'[private title]':[...clean].slice(0,180).join('')}
    })
    if(commits.length>count) throw Error()
    return commits
  }catch{throw new Problem(409,unavailable)}
}

export function projectAccess(dir){
  const file=join(dir,'git-projects.json')
  let entries=[],damaged=false
  try{
    const info=lstatSync(file)
    if(!info.isFile() || info.size>256*1024 || !windows && (info.uid!==process.getuid() || (info.mode&0o077))) throw Error()
    const saved=JSON.parse(readFileSync(file,'utf8'))
    if(!Array.isArray(saved) || saved.length>32 || !saved.every(e=>typeof e.id==='string' &&
      typeof e.identity==='string' && isAbsolute(e.path) && plain(e.name) && basename(e.path)===e.name)) throw Error()
    entries=saved
  }catch(e){damaged=e.code!=='ENOENT'}
  function save(next){
    if(damaged) throw new Problem(409,'Check the private Git projects file on this computer.')
    const temp=file+'.'+randomUUID()
    try{
      writeFileSync(temp,JSON.stringify(next),{flag:'wx',mode:0o600})
      renameSync(temp,file)
      entries=next
    }catch{
      try{unlinkSync(temp)}catch{}
      throw new Problem(409,'Could not save Git projects on this computer.')
    }
  }
  return {
    list:()=>entries.map(({id,name})=>({id,name})),
    async add(value){
      requireThat(typeof value==='string' && value.length<=1024 && !/[\p{C}]/u.test(value) &&
        (value.startsWith('~/') || isAbsolute(value)) && !/^[/\\]{2}/.test(value),400,'Choose a local Git repository folder.')
      let path,identity
      try{
        const input=value.startsWith('~/')?join(homedir(),value.slice(2)):resolve(value)
        if((await lstat(input)).isSymbolicLink()) throw Error()
        path=await realpath(input)
        identity=await identify(path)
      }catch{throw new Problem(400,'Choose an accessible repository folder containing its own .git directory.')}
      const name=basename(path)
      requireThat(plain(name) && !sensitive(name),400,'Choose a project with a short, shareable folder name.')
      requireThat(entries.length<32 && !entries.some(e=>label(e.name)===label(name) || e.identity===identity),
        409,'Use a unique project name. You can allow up to 32 projects.')
      const entry={path,name,id:randomUUID(),identity}
      await log(entry,1)
      save([...entries,entry])
    },
    remove(id){
      requireThat(entries.some(e=>e.id===id),404,'Select a current project.')
      save(entries.filter(e=>e.id!==id))
    },
    async lookup({project,limit=5},signal){
      requireThat(plain(project) && Number.isInteger(limit) && limit>=1 && limit<=12,
        400,'Choose a project name and 1–12 commits.')
      const entry=entries.find(e=>label(e.name)===label(project))
      requireThat(entry,404,'That project is unavailable. '+setup)
      const commits=await log(entry,limit,signal)
      requireThat(entries.includes(entry),409,'Project access changed. '+setup)
      return {project:entry.name,source:'Local HEAD',checkedAt:new Date().toISOString(),commits}
    }
  }
}
