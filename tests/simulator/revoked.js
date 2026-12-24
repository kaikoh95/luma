// The script of revoked-at-the-tab: a tab task runs until One and Two are in the page and Three is looked for, the
// end comes, and only then is Three enabled. The default export is the scenario that the Mac press host runs
// (Contract 3F): the tab world inside that host, with both cards pressed through Hub and PressPrompt.
import {createTabWorld,pageServer} from './tab-world.js'

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
export async function until(condition,what){
  for(const end=Date.now()+20000;Date.now()<end;await sleep(20)){
    const found=await condition()
    if(found) return found
  }
  throw new Error('Timed out waiting for '+what)
}

export const four=['One','Two','Three','Four'].map(name=>({op:'click',role:'button',name}))

// task starts the run and answers once it has ended. end takes the right to act away.
export async function revoke(made,pages,{task,end}){
  const running=task()
  running.catch(()=>{}) // read below
  await until(()=>made.landed().length>=2,'One and Two')
  await end()
  await made.release()
  const result=await running
  // What the page reports arrives on its own, after the answer.
  await sleep(500)
  return {result,events:pages.events()}
}

export default async function scenario({presence,serve,asked}){
  const pages=await pageServer()
  let made=null
  try{
    made=await createTabWorld({pages,requester:'agent',steps:four,presence})
    const door=serve({contract:made.world.contract,stamp:made.world.stamp})
    const {view}=made.world.parts.journal
    const handoffs=[]
    const card=action=>until(async()=>(await made.app.waiting()).find(one=>one.card.action===action),'the card of '+action)

    async function task(){
      await made.task()
      for(const action of ['luma.ask','browser.act']){
        const found=await card(action)
        handoffs.push(found.handoff)
        asked(found.handoff)
      }
      const {run}=view.handoff(handoffs[1])
      const receipt=await until(()=>view.receipts(run).find(one=>one.action==='browser.act'),'the receipt')
      await door.idle()
      return {receipt,step:view.steps(run).find(one=>one.action==='browser.act')}
    }

    const {result,events}=await revoke(made,pages,{task,end:made.end})
    return {...result,handoffs,events,tab:made.tab}
  }finally{
    await made?.close()
    await pages.close()
  }
}
