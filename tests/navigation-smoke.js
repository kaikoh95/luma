// Run an isolated Mac end-to-end navigation check. --open performs the approved example in Safari.
import {start} from '../hub/server.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'luma-browser-'))
const app=await start({dir,port:0,lanPort:0})
try {
 const request=async(path,data)=>{
   const res=await fetch(`http://127.0.0.1:${app.port}/v1/${path}`,{method:data?'POST':'GET',
     headers:{authorization:'Bearer '+app.token,'content-type':'application/json'},body:data?JSON.stringify(data):undefined})
   assert.equal(res.status,200)
   return res.json()
 }
 const {appCatalog,canThink}=await request('state')
 console.log('Apps',appCatalog.apps.length,'browsers',appCatalog.browsers,'AI',canThink)
 const {job,reply}=await request('ask',{text:'open safari go to reddit',target:'mac'})
 console.log(job?.summary||reply)
 assert.equal(job?.action,'browse')
 const {browser,url}=JSON.parse(job.value)
 assert.equal(browser,'Safari')
 assert.ok(['https://reddit.com/','https://www.reddit.com/'].includes(url))
 const execute=process.argv.includes('--open')
 const {job:receipt}=await request('jobs/'+job.id+'/resolve',{status:execute?'running':'declined'})
 assert.equal(receipt.status,execute?'done':'declined',receipt.result)
 console.log(receipt.result||'Validated without launching')
 const result=await request('ask',{text:'Every weekday at 9 am, open Safari and go to Reddit then wait 10 minutes then open Calendar',target:'mac'})
 assert.equal(result.timing?.cadence,'weekdays',result.reply)
 assert.deepEqual(result.goal.steps.map(s=>s.action||s.kind),['browse','wait','launch'])
 assert.ok(['https://reddit.com/','https://www.reddit.com/'].includes(JSON.parse(result.goal.steps[0].value).url))
 assert.equal(result.goal.steps[1].value,'600')
 assert.equal(result.goal.steps[2].value,'Calendar')
 assert.equal(result.goal.state,'planned')
 assert.equal((await request('state')).schedules.length,0)
 console.log('Live AI proposed a three-step weekday routine without scheduling or running it.')
}finally{app.close();rmSync(dir,{recursive:true,force:true})}
