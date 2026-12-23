// The hub's end of a press in a test (Contract 3F). The app's own class Hub starts this process, so it is given only
// the fixed environment of that class, and everything else of the run goes through the folder in LUMA_HOME.
import {appendFileSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createPresence, createPressDoor} from '../../hub/engine-press.js'
import {parentPipe} from '../../hub/parent-pipe.js'
import {fixture} from './fixture.js'

const {LUMA_HOME:folder}=process.env
const {port,scenario}=JSON.parse(readFileSync(join(folder,'press.json'),'utf8'))

// Whole or not there, because the other processes only look for the file.
function write(name,value){
  writeFileSync(join(folder,name+'.part'),JSON.stringify(value))
  renameSync(join(folder,name+'.part'),join(folder,name))
}
write('host.json',{pid:process.pid,execArgv:process.execArgv})

// The pipe is read from the start, so that the end of the app is seen even where the scenario serves no door.
const pipe=parentPipe(process.stdin)
const input=pipe.lines('press')
pipe.ended(()=>process.exit(0))

let door=null
function serve({contract,stamp}){
  // The fields that channelOf of surfaces.js gives the app, with proof null: only a line proves the owner.
  const channel={via:'app',account:fixture.accounts[0],constellation:fixture.constellation,
    workspace:fixture.workspaces[0].id,machine:fixture.machines[0].id,deviceClass:'desktop',shares:0,label:null,
    handle:null,capability:null,peer:null,insideRun:false,proof:null}
  door=createPressDoor({contract,stamp,channel,presence,input})
  return door
}
const asked=handoff=>{ appendFileSync(join(folder,'asked.jsonl'),JSON.stringify(handoff)+'\n') }
const presence=createPresence()
// The bearer, the proof and the instance come in the start line. Without a good one there is no host.
const {token,proof,instance}=await pipe.start().catch(()=>process.exit(1))

// The card route of Contract 3E.
async function card(request){
  const id=request.url.match(/^\/v1\/host\/card\/([^/?]+)$/)?.[1]
  if(request.method!=='GET' || !id || !door || request.headers.origin!==undefined ||
    request.headers.authorization!=='Bearer '+token+'.'+proof) return null
  return door.card(id)
}
const server=createServer(async(request,response)=>{
  if(request.url==='/health'){
    response.setHeader('X-Luma-Instance',instance)
    return response.end('ok')
  }
  const found=await card(request).catch(()=>null)
  response.statusCode=found?200:404
  response.end(found?JSON.stringify(found):'')
})

async function run(){
  try{
    const {default:play}=await import(pathToFileURL(scenario).href)
    write('result.json',{result:await play({presence,serve,asked,token,proof})??null})
  }catch(error){
    write('result.json',{error:String(error?.message??error)})
  }
}
server.listen(port,'127.0.0.1',run)
