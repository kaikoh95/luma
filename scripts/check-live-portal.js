import {appendFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'

const {ORIGIN, WORKSPACE_SHA}=process.env
if(!/^https:\/\//.test(ORIGIN) || new URL(ORIGIN).origin!==ORIGIN || !/^[a-f0-9]{64}$/.test(WORKSPACE_SHA))
  throw Error('Expected HTTPS origin and deployed workspace digest')

class EdgeChallenge extends Error {}

async function check(page){
  function requireSuccess(response){
    if(response?.status()===403 && response.headers()['cf-mitigated']==='challenge')
      throw new EdgeChallenge()
    if(response?.status()!==200) throw Error('Workspace unavailable')
    return response
  }
  const responseFor=path=>page.waitForResponse(response=>{
    const url=new URL(response.url())
    return url.origin===ORIGIN && url.pathname===path && response.request().method()==='GET'
  },{timeout:25000})
  page.on('response',response=>{
    const url=new URL(response.url())
    if(url.origin!==ORIGIN || !['/workspace','/api/session','/workspace.js'].includes(url.pathname)) return
    const headers=response.headers()
    console.log(url.pathname,response.status(),headers['content-type']?.split(';')[0],
      headers['cf-mitigated']==='challenge'?'challenge':'',headers['cf-ray']||'')
  })
  const [session,script]=await Promise.all([
    responseFor('/api/session'),responseFor('/workspace.js'),
    page.goto(ORIGIN+'/workspace',{waitUntil:'commit',timeout:15000}).then(requireSuccess)
  ])
  const result=await session.json()
  return result?.user===null && createHash('sha256').update(await script.body()).digest('hex')===WORKSPACE_SHA
}

const browser=await chromium.launch()
try{
  for(let attempt=1;attempt<=3;attempt++){
    const context=await browser.newContext()
    try{
      if(await check(await context.newPage())){
        console.log('Verified signed-out session and workspace bundle')
        break
      }
    }catch(error){
      if(error instanceof EdgeChallenge && process.env.GITHUB_STEP_SUMMARY){
        const message='Cloudflare challenged this runner. Live session and script verification are inconclusive. Run the browser check from a trusted workstation.'
        console.log('::warning::'+message)
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, message+'\n')
        break
      }
      console.log('Workspace check failed',error.name)
    }finally{
      await context.close()
    }
    if(attempt===3) throw Error('Live workspace did not match the deployment')
    await delay(5000)
  }
}finally{
  await browser.close()
}
