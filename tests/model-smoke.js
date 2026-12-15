import assert from 'node:assert/strict'
import {start} from '../hub/server.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout} from 'node:timers/promises'
const dir=mkdtempSync(join(tmpdir(),'luma-inference-'))
const app=await start({dir,port:0,lanPort:0})
const send=async obj=>{const r=await fetch('http://127.0.0.1:'+app.port+'/v1/goals',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+app.token},body:JSON.stringify(obj)});return await r.json()}
try {
 const response=await send({op:'create',mode:'write',brief:'Write an invitation under 45 words for a picnic on Saturday at eleven. Ask guests to bring their own water and mention the weather backup is the cafe.'})
 if (!response.goal) throw Error(response.error)
 const {goal}=response
 await send({op:'start',id:goal.id})
 for(let n=0;n<150;n++){
  await setTimeout(1000)
  if(app.hub.data.goals[0].state!=='active') break
 }
 const finished=app.hub.data.goals[0]
 assert.equal(finished.state,'review',finished.steps[finished.index]?.detail)
 assert.equal(app.hub.data.notes[0].text,finished.steps[2].detail)
 assert.ok(finished.steps[2].detail.split(/\s+/).length<45)
 console.log('Live writing goal reached review and saved the revised note under its word limit.')
} finally{app.close();rmSync(dir,{force:true,recursive:true})}
