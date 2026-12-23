// The two checks of step 2 (plan 12, acceptance) that look back over everything before them. All of it is synthetic.
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {format} from 'node:util'
import {compare as sixFacts,limits} from '../../../hub/engine-contract.js'
import {fixture} from '../fixture.js'
import {forEngine} from '../fixture-scripts.js'
import {NAMES} from '../outcome.js'
import {createStore} from '../store.js'
import {all} from '../evidence.js'
import {answered} from '../world.js'

const DAY=86400000, MINUTE=60000
const SELF='activity-holds-no-content'

const entriesOf=store=>store.bytes().toString().split('\n').filter(Boolean).flatMap(line=>JSON.parse(line).entries)
const activityOf=store=>entriesOf(store).filter(entry=>entry.type==='activity')

// The server log is what console.error writes while run() runs.
async function logged(logs,run){
  const kept=console.error
  console.error=(...line)=>logs.push(format(...line))
  try{ return await run() }finally{ console.error=kept }
}

// ---- same-engine-three-surfaces

// 01's five cases, by the names of Contract Z.
const FIVE=['greeting','diagram-read','draft-edit','machine-run','lost-']
// A request in words is a variant and is not compared (Contract V). The fault cases are the engine's alone.
const compared=name=>!name.endsWith('-in-words') && !name.startsWith('fault-')
const byAction=receipts=>[...receipts].sort((a,b)=>a.action<b.action?-1:a.action>b.action?1:0)

// The names of the facts in which the receipts of two requesters differ.
function differences(first,other){
  if(first.length!==other.length) return ['number of receipts']
  const theirs=byAction(other)
  return [...new Set(byAction(first).flatMap((receipt,i)=>sixFacts(receipt,theirs[i])))]
}

async function sameEngine({assert,collect}){
  const modules=await Promise.all(['read','change','machine'].map(name=>import('../cases/'+name+'.js')))
  const cases=modules.flatMap(module=>module.cases.map(made=>({made,side:module.side})))
    .filter(({made})=>compared(made.name))
  assert.deepEqual(cases.map(({made})=>made.name).sort(),NAMES.filter(compared).sort(),'a case is left out')

  const logs=[], activity=[], results=[], wrong=[], received=new Set()
  let sample
  await logged(logs,async()=>{
    for(const {made,side} of cases){
      // a connection's draft always has its card, so this one has no requester without a screen (Contract Z)
      const requesters=made.name==='draft-edit-no-review'?['app','portal']:['app','portal','agent']
      const outcomes=[]
      for(const requester of requesters){
        const store=createStore(), what=made.name+' '+requester
        const outcome=await side(made,{requester,route:'engine',clock:'scripted',store})
        assert.ok(store.bytes().length,what+': the side did not run on the store that it was given (Contract Z)')
        activity.push(...activityOf(store))
        results.push(outcome)
        outcomes.push(outcome)
        if(!outcome.completed) wrong.push(what+': incomplete')
        // only the third requester is a connection, so the comparison is between different ones
        const connected=outcome.receipts.some(receipt=>receipt.requester.kind==='connection')
        if(connected!==(requester==='agent' && outcome.receipts.length>0)) wrong.push(what+': the wrong requester')
      }
      const [first,...others]=outcomes
      others.forEach((other,i)=>{
        const differs=differences(first.receipts,other.receipts)
        if(differs.length) wrong.push(made.name+' '+requesters[i+1]+' differs in '+differs.join(', '))
      })
      if(first.receipts.length){
        received.add(FIVE.find(family=>made.name.startsWith(family)))
        sample??=first.receipts[0]
      }
    }
  })
  collect({check:'same-engine-three-surfaces',logs,activity,results})
  assert.deepEqual(wrong,[])
  assert.deepEqual(FIVE.filter(family=>!received.has(family)),[],'a case of the five made no receipt to compare')
  // the comparison sees a difference
  assert.deepEqual(differences([sample],[{...sample,outcome:'unknown',proof:'dispatched'}]),['outcome','proof'])
}

// ---- activity-holds-no-content

// Made-up words that only this check plants, beside the fixture's canaries.
const HOST='tamlinhost', CHOSEN='orrisgate-chosen'
const WORDS=Object.entries({...fixture.canaries,fileText:fixture.rows.files[0].body.text.slice(0,16),
  hostLabel:HOST,agentString:CHOSEN})

// Whether a text holds more of an address than its registrable domain: a path, a query, a credential or a further
// label of the host. An IP literal stands whole.
function beyondDomain(text){
  for(const [found] of text.matchAll(/\bhttps?:\/\/[^\s"'\\<>)]+/g)){
    let url
    try{ url=new URL(found) }catch{ return true }
    if(url.pathname!=='/' || url.search || url.hash || url.username) return true
    if(!/^[\d.]+$|^\[/.test(url.hostname) && url.hostname.replace(/\.$/,'').split('.').length>2) return true
  }
  return false
}

// The names of what a set of logs and activity holds and must not. It never gives the content back.
function held({logs=[],activity=[]}){
  const text=JSON.stringify([logs,activity])
  const found=WORDS.filter(([,word])=>text.includes(word)).map(([name])=>name)
  if(beyondDomain(text)) found.push('address beyond a domain')
  if(activity.some(({row})=>row?.address && !/^[\d.]+$|^\[/.test(row.address.domain)
    && row.address.domain.split('.').length>2)) found.push('host label in a row')
  return found
}

// The 44 checks that run before this one, from the table of the runner.
const earlier=()=>[...readFileSync(new URL('../../connector.test.js',import.meta.url),'utf8')
  .matchAll(/^ {2}'([a-z0-9-]+)':'[a-z]+',?$/gm)].map(([,name])=>name).filter(name=>name!==SELF)

// The checks that rightly leave no activity row, each with its reason. The list is closed: any other check that hands
// in none has lost its rows on the way, and the search over nothing would pass it.
const NO_ROW=Object.freeze({
  'mcp-ends-at-the-door':'it follows the imports of two files and builds no world',
  'registry-complete':'it reads the registry of a built world and makes no call',
  'tools-come-from-the-registry':'its one call is to a made-up action that no part runs, so nothing happens or is refused'
})

function lookBack(assert){
  const handed=all(), names=earlier()
  assert.equal(names.length,44,'the table of the runner was not read')
  const wrong=names.filter(name=>!handed.some(one=>one.check===name)).map(name=>name+': left nothing')
  for(const name of names){
    const mine=handed.filter(one=>one.check===name)
    if(mine.length && !Object.hasOwn(NO_ROW,name) && !mine.some(one=>one.activity?.length))
      wrong.push(name+': no activity row')
    const found=new Set(mine.flatMap(held))
    wrong.push(...[...found].map(word=>name+': '+word))
  }
  // the search is not vacuous: what is planted in a log or in a row is found, by the same function
  const planted={logs:[WORDS.map(([,word])=>word).join(' '),'see https://a.b.example/c'],
    activity:[{row:{address:{domain:'a.b.example'}}}]}
  assert.deepEqual(held(planted),[...WORDS.map(([name])=>name),'address beyond a domain','host label in a row'])
  assert.deepEqual(held({logs:['luma busy','luma:/run/x','https://b.example/'],activity:[]}),[])
  return wrong
}

// A world of this check's own: effects, then 90 days of reads, then the quotas.
async function ownWorld({world,assert}){
  const c=fixture.canaries
  const base=forEngine('greeting','agent')
  const address='https://'+HOST+'.garden.example/'+c.url+'/plan'
  const [first]=base.connections
  const connection={...first,scopes:[...first.scopes,
    {scope:'web:read',targets:'none',providers:'none',universes:'none',automations:'none',actions:['web.read']}]}
  const fixed={...base,connections:[connection],
    pages:[...base.pages,{address,title:'Plan '+c.pageTitle,text:'Sow in spring. '+c.restatePage}]}

  const logs=[], results=[]
  const made=await world({fixture:fixed})
  try{
    await logged(logs,async()=>{
      const channel=(via,over)=>({via,account:fixed.accounts[0],constellation:fixed.constellation,
        workspace:fixed.workspaces[0].id,machine:fixed.coordinator,deviceClass:'hub',shares:0,label:null,handle:null,
        capability:null,peer:null,insideRun:false,proof:null,...over})
      const agent=channel('local',{label:connection.label})
      const app=channel('app',{deviceClass:'desktop',proof:'os-prompt'})
      const owner=made.stamp(app).requester
      const signal=()=>new AbortController().signal
      const tool=async(name,input,as=agent)=>{
        const who=made.stamp(as)
        if(!who.ok) return {problem:who.code}
        const result=await answered(made.clock,
          made.toolCall({channel:as,requester:who.requester,tool:name,input,signal:signal()}))
        results.push(result)
        return result
      }
      const press=async decision=>{
        const open=await made.contract.describe({channel:app,requester:owner,input:{},signal:signal()})
        const card=open.data.find(item=>item.kind==='card').value
        const reply=await answered(made.clock,made.contract.answer({channel:app,requester:owner,signal:signal(),
          input:{handoff:card.handoff,digest:card.digest,decision,choice:null,text:null,
            shown:card.card.files.map(file=>file.sha)}}))
        assert.equal(reply.problem,null,decision)
        await made.clock.advance(5000)
      }
      const key=()=>CHOSEN+'-'+randomUUID()
      const note=fixed.rows.notes[0].id

      // effects whose words the agent chose, and a read of an address
      assert.equal((await tool('web_read',{address,key:key()})).state,'waiting')
      await press('approve')
      const draft=await tool('notes_draft',{title:CHOSEN+' '+c.title,content:c.noteText+' '+CHOSEN,key:key()})
      assert.equal(draft.problem,null)
      await press('save')
      // traffic with no connection is one counted row a day
      for(let call=0;call<5;call++)
        assert.equal((await tool('luma_status',{},channel('local',{label:CHOSEN}))).problem,'not_connected')

      // the stamp writes its row in the background
      await made.clock.advance(5000)
      // The journal takes its jobs one by one: a job of the same lane stands behind the counts that are not yet written.
      await made.parts.journal.transact(()=>({entries:[]}),{lane:'background'})
      const rows=()=>made.parts.activity.list(made.parts.journal.view,owner)
      const effects=made.parts.journal.view.activity().filter(entry=>entry.kind==='effect')
      assert.ok(effects.length>=2,'no effect left a row')
      assert.ok(rows().some(row=>row.address?.domain==='garden.example'),'no row holds the address as its domain')
      assert.deepEqual(rows().filter(row=>row.connection==='none' && row.state==='denied').map(row=>row.count),[5],
        'one counted row a day with no connection')

      // 90 days of read traffic
      const from=made.clock.now()
      let reads=0
      while(made.clock.now()-from<(limits.activityDays-1)*DAY){
        await made.clock.advance(DAY)
        for(let call=0;call<10;call++,reads++)
          assert.equal((await tool('notes_read',{note})).problem,null)
      }
      const kept=new Map(rows().map(row=>[row.seq,row]))
      assert.ok(reads>effects.length*100)
      assert.deepEqual(effects.filter(entry=>!kept.has(entry.seq)).map(entry=>entry.seq),[],'an effect row is gone')
      // read rows: one for each connection, action and minute
      const newest=rows().filter(row=>row.action==='notes.read')
      assert.equal(new Set(newest.map(row=>Math.floor(row.at/MINUTE))).size,newest.length,'a minute has two rows')
      assert.equal(newest.reduce((sum,row)=>sum+row.count,0),reads)

      // drafts: the open ones stop at their quota, and a key that is sent again adds none
      await made.clock.advance(DAY)
      let refused=null, stored
      for(let at=0;at<=limits.drafts.open && !refused;at++){
        const input={title:'Seeds '+at,content:'Sow '+at+'.',key:key()}
        const result=await tool('notes_draft',input)
        if(result.problem) refused={at,code:result.problem}
        else stored??=input
      }
      assert.deepEqual(refused,{at:limits.drafts.open,code:'limit_reached'})
      const reserved=()=>entriesOf(made.store).filter(entry=>entry.type==='operation.reserved').length
      const before=reserved()
      assert.equal((await tool('notes_draft',stored)).problem,null,'the same key at the quota')
      assert.equal(reserved(),before,'a key that is sent again adds a row')
      const open=()=>made.parts.journal.view.waiting({}).filter(card=>card.class==='save').length
      assert.equal(open(),limits.drafts.open)
      await made.clock.advance((limits.drafts.days+1)*DAY)
      assert.equal(open(),0,'a draft outlives its days')
      // keys have no count in step 2: what bounds them is their age
      await made.clock.advance(limits.keyDays*DAY)
      assert.equal((await tool('notes_draft',stored)).problem,'key_expired','a key outlives its days')
    })
    return {logs,activity:activityOf(made.store),results}
  }finally{ await made.close() }
}

async function noContent({world,assert,collect}){
  const wrong=lookBack(assert)
  const own=await ownWorld({world,assert})
  collect({check:SELF,...own})
  wrong.push(...held(own).map(word=>SELF+': '+word))
  assert.deepEqual(wrong,[])
}

export const checks={'same-engine-three-surfaces':sameEngine,'activity-holds-no-content':noContent}
