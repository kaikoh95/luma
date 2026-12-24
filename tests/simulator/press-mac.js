// A press through the app's own classes with nobody there (Contract 3F): a made-up app bundle in a temporary folder,
// the binary of mac/press-host.sh over the real class Hub, and press-host.js as the hub that it starts.
import {execFile, spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

const script=fileURLToPath(new URL('../../mac/press-host.sh',import.meta.url))
const host=new URL('./press-host.js',import.meta.url).href

async function freePort(){
  const server=createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const {port}=server.address()
  server.close()
  await once(server,'close')
  return port
}

const alive=pid=>{ try{ process.kill(pid,0); return true }catch{ return false } }
const kill=pid=>{ try{ process.kill(pid,'SIGKILL') }catch{} }
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))

export async function pressOnMac({scenario,answer,timeoutMs=120000}){
  const folder=await mkdtemp(join(tmpdir(),'luma-press-'))
  const read=name=>readFile(join(folder,name),'utf8').catch(()=>null)
  const hostRun=async()=>JSON.parse(await read('host.json'))
  try{
    const resources=join(folder,'mac/bin/Luma.app/Contents/Resources')
    await mkdir(resources,{recursive:true})
    await mkdir(join(folder,'hub'))
    await writeFile(join(resources,'../Info.plist'),'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">'+
      '<dict><key>CFBundleIdentifier</key><string>test.luma.press</string></dict></plist>')
    await writeFile(join(resources,'node-path'),process.execPath)
    await writeFile(join(folder,'package.json'),'{"type":"module"}')
    await writeFile(join(folder,'hub/server.js'),`import ${JSON.stringify(host)}\n`)

    const binary=join(folder,'press-host')
    await promisify(execFile)('bash',[script,binary],{timeout:600000,killSignal:'SIGKILL'})

    const port=await freePort()
    await writeFile(join(folder,'press.json'),JSON.stringify({port,scenario}))
    const app=spawn(binary,[String(port),answer],
      {env:{...process.env,LUMA_HOME:folder},stdio:['ignore','ignore','pipe']})
    let said='', late=false
    app.stderr.on('data',chunk=>{ said+=chunk })
    const timer=setTimeout(async()=>{
      late=true
      app.kill('SIGKILL')
      const running=await hostRun()
      if(running) kill(running.pid)
    },timeoutMs)
    let code
    try{ [code]=await once(app,'close') }finally{ clearTimeout(timer) }

    // The app stops its hub and does not wait for it.
    const running=await hostRun()
    if(running){
      for(let waited=0;alive(running.pid) && waited<5000;waited+=50) await sleep(50)
      if(alive(running.pid)) kill(running.pid)
      while(alive(running.pid)) await sleep(10)
    }

    if(late) throw new Error(`the press did not end within ${timeoutMs} ms`)
    const ended=JSON.parse(await read('result.json'))
    if(ended?.error!==undefined) throw new Error(ended.error)
    if(!ended || code!==0) throw new Error(said.trim()||'the press host ended with '+code)
    const presses=(await read('presses.jsonl')??'').split('\n').filter(Boolean).map(line=>JSON.parse(line))
    return {presses,result:ended.result,execArgv:running.execArgv}
  }finally{
    await rm(folder,{recursive:true,force:true})
  }
}
