// Random rounds and fixed cases over the real coordinator (hub/workspace.js) and the real copy of a device
// (web/workspace-replica.js), with their memory stores, the real crypto and the real mergeText. The checker reads
// only what a device or the coordinator answers through its own functions.
import {availableParallelism} from 'node:os'
import {parentPort, Worker, workerData} from 'node:worker_threads'
import {contractVersion, moves} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import {createWorkspace} from '../../hub/workspace.js'
import {canonical, deviceKeys} from '../../web/workspace-crypto.js'
import {createReplica, memoryStore} from '../../web/workspace-replica.js'
import {clock as scripted} from './clock.js'
import {createStore} from './store.js'

const account='acct-1', workspace='ws-1'
export const T0='one\ntwo\nthree\nfour\nfive\n'

// Answers of the link. A call that is not answered ends a sync without a wait, as three lost tries would. `busy` is
// an answer that is not final: the entry waits and the sync still takes the feed.
const unanswered={ok:false, code:'coordinator_offline'}
const busy={ok:false, code:'busy'}

// Three devices at most. Their pairs are made once, because nothing of a round depends on which they are.
let pairs
const devicePairs=()=>pairs??=Promise.all([0,1,2].map(()=>deviceKeys()))

const tokens=text=>String(text??'').match(/[a-z]+\d+#/g)??[]

export async function createWorld({devices=2, text=T0, title='Plan'}={}){
  const clock=scripted({at:1000})
  const versions=[new Uint8Array(32).fill(1)]
  const keys={current:()=>({version:versions.length, key:versions.at(-1)}), at:v=>versions[v-1]??null,
    next:async()=>{ versions.push(new Uint8Array(32).fill(versions.length+1)); return keys.current() }}
  const head={epoch:1, workspace, account, run:null, step:null, operation:null,
    requester:{kind:'coordinator', id:'m-0', account, machine:'m-0', grant:'none', origin:'none'}}
  let ids=0, lines=0
  const world={devices:[], violations:[],
    // Every value that this coordinator's history has held, by note. It goes into a backup and comes back with it.
    history:new Map(),
    // Every text that any note ever had.
    noteTexts:new Set()}

  const boot=store=>{
    const journal=openJournal({store, clock, moves, versions:[contractVersion, contractVersion-1]})
    const ws=createWorkspace({journal, clock, newId:()=>'new-'+(++ids), workspace, account, keys, head, limits:{}})
    Object.assign(world, {store, journal, view:journal.view, ws})
  }
  boot(createStore({clock}))

  const held=id=>{
    if(!world.history.has(id)) world.history.set(id, {title:new Set(), text:new Set(), pinned:new Set()})
    return world.history.get(id)
  }
  const note=()=>{
    for(const row of world.view.rows('notes')){
      const past=held(row.id)
      past.title.add(row.title??null)
      past.text.add(row.body.text)
      past.pinned.add(row.body.pinned??null)
      world.noteTexts.add(row.body.text)
    }
    for(const row of world.view.rows('held')){
      const past=held(row.item), fields=row.change.fields??{}
      for(const name of ['title','text','pinned']) if(name in fields) past[name].add(fields[name])
    }
  }

  // One request through the coordinator, sent twice: the second answer is the first.
  world.deliver=async(device, entry)=>{
    const first=await world.ws.submit(device.channel, structuredClone(entry))
    const second=await world.ws.submit(device.channel, structuredClone(entry))
    if(second.code==='key_reused' || canonical(first)!==canonical(second))
      world.violations.push({kind:'another answer', device:device.name, first, second})
    note()
    return first
  }

  world.enrol=device=>world.ws.enrol({device:device.channel.device, publicKey:device.pair.publicKey, via:'direct'})

  async function addDevice(name, pair){
    const store=memoryStore()
    let operations=0
    const device={name, pair, store, channel:{device:name, account, workspace},
      // What the link does next. The defaults answer everything.
      faults:{}}
    const link={
      async submit(entry){
        const {submit=()=>world.deliver(device, entry)}=device.faults
        return submit(entry)
      },
      async feed(position){
        const {feed=()=>world.ws.feed(device.channel, position)}=device.faults
        return feed(position)
      },
      acknowledge:cursor=>world.ws.acknowledge(device.channel, cursor)
    }
    // A restart reads the store again. Nothing that was not committed is left.
    device.boot=async()=>{
      store.crash()
      device.replica=createReplica({store, link, device:{id:name, publicKey:pair.publicKey, privateKey:pair.privateKey},
        account, workspace, newId:()=>name+'-'+(++operations)})
      await device.replica.open()
    }
    device.notes=()=>device.replica.rows().filter(row=>row.table==='notes')
    device.row=id=>device.notes().find(row=>row.id===id)
    device.held=()=>device.replica.rows().filter(row=>row.table==='held' && !row.row.closed)
    device.outbox=()=>device.replica.outbox()
    device.edit=(id, change, on)=>device.replica.edit({kind:'note', id, change, ...on!==undefined && {on}})
    device.type=(text, on, id='A')=>device.edit(id, {op:'edit', fields:{text}}, on)
    device.title=(title, id='A')=>device.edit(id, {op:'edit', fields:{title}})
    device.remove=(id='A')=>device.edit(id, {op:'delete'})
    device.undo=(id='A')=>device.edit(id, {op:'restore', fields:{}})
    device.resolve=(row, choice)=>device.edit(row.row.item, {op:'resolve', held:row.id, choice})
    device.sync=async(faults={})=>{
      device.faults=faults
      try{ return await device.replica.sync() } finally{ device.faults={} }
    }
    // The first `count` entries go out, and no feed is taken.
    device.send=(count=Infinity)=>device.sync({
      submit:entry=>count-->0 ? world.deliver(device, entry) : unanswered,
      feed:()=>unanswered})
    // The feed alone, while what waits keeps waiting.
    device.feed=()=>device.sync({submit:()=>busy})
    await device.boot()
    world.devices.push(device)
    await world.enrol(device)
    return device
  }

  // A backup of the coordinator, and the function that restores it under a new line, as Contract 4D says: a new
  // workspace key, every replica removed, and the ancestry one longer. The devices are then enrolled again.
  world.backup=()=>{
    const copy=world.store.copy(), history=structuredClone(world.history)
    return async()=>{
      await world.journal.close()
      boot(copy.copy())
      world.history=structuredClone(history)
      await keys.next()
      const line='L'+(++lines)
      await world.journal.transact(view=>{
        const before=view.setting('restored')
        const until=view.rows('edits').reduce((top,row)=>Math.max(top,row.n),0)
        const ancestry=[...before?.ancestry??[], {line:before?.line??'first', until}]
        return {
          changes:view.rows('replicas').map(row=>({table:'replicas', id:row.id, value:{...row, state:'removed'}})),
          entries:[{...head, type:'setting', name:'restored', value:{backupAt:1, epoch:1, line, ancestry}}]}
      }, {flush:true})
      for(const device of world.devices) await world.enrol(device)
    }
  }

  // The same store under a new device ID at the door. The old replica row stays.
  world.newDeviceId=async device=>{
    device.channel={...device.channel, device:device.channel.device+'x'}
    await world.enrol(device)
  }

  await world.ws.enrol({device:'seed', publicKey:(await devicePairs())[0].publicKey, via:'direct'})
  await world.deliver({name:'seed', channel:{device:'seed', account, workspace}},
    {operation:'seed-1', kind:'note', id:'A', base:null, change:{op:'create', fields:{text, title}}, on:null, line:'first'})
  const made=await devicePairs()
  for(let i=0;i<devices;i++){
    const device=await addDevice('D'+i, made[i])
    await device.sync()
  }
  return world
}

// ---------------------------------------------------------------- what a finished world must show
const shown=row=>canonical({status:row.status, title:row.title??null, text:row.body.text,
  pinned:row.body.pinned??null, draft:row.body.draft??null, files:row.body.files??[]})

// The notes and held rows of every copy are those of the coordinator, and nothing waits.
export function differences(world, devices=world.devices){
  const found=[]
  const notes=world.view.rows('notes'), rows=world.view.rows('held')
  const heldShown=row=>canonical({closed:row.closed, change:row.change, on:row.on, item:row.item})
  for(const device of devices){
    if(device.outbox().length){ found.push({kind:'no end', device:device.name, outbox:device.outbox()}); continue }
    const copy=new Map(device.replica.rows().map(row=>[row.table+'/'+row.id, row.row]))
    const same=(table,list,form)=>{
      for(const row of list){
        const mine=copy.get(table+'/'+row.id)
        if(!mine || form(mine)!==form(row)) found.push({kind:'copies differ', device:device.name, table, id:row.id,
          copy:mine??null, coordinator:row})
        copy.delete(table+'/'+row.id)
      }
    }
    same('notes', notes, shown)
    same('held', rows, heldShown)
    for(const key of copy.keys()) found.push({kind:'copies differ', device:device.name, only:key})
  }
  return found
}

// Where a line can still be had: a live note, an open held row, or the body that op restore brings back.
export function reachable(world){
  const parts=[]
  for(const row of world.view.rows('notes')){
    if(row.status!=='deleted'){ parts.push(row.title, row.body.text); continue }
    const before=row.operation===null ? null : world.view.text('prev_'+row.operation)
    parts.push(row.title, before ? JSON.parse(before.text).text : '')
  }
  // A held delete offers the fields that it names, to the choice `new`.
  for(const row of world.view.rows('held')) if(!row.closed) parts.push(row.change.fields?.title, row.change.fields?.text)
  return parts.filter(part=>typeof part==='string').join('\n')
}

// A line that was typed, can no longer be had and that nobody chose to drop. `typed` maps each line to the device
// that typed it, `given` to who gave it up.
export function lostLines(world, seed, typed, given){
  const here=reachable(world)
  return [...typed.keys()].filter(line=>!given.get(line)?.size && !here.includes(line)).map(line=>{
    const history=world.view.rows('texts').some(row=>row.text?.includes(line))
    return {seed, device:typed.get(line), line, where:history ? 'only in the history' : 'nowhere'}
  })
}

// Two open held edits of one device ID and one note where one was made on the other. A text that the note once had
// may be given back, so that pair passes.
function piles(world){
  const open=world.view.rows('held').filter(row=>!row.closed && row.change.op!=='delete')
  return open.flatMap(one=>open.filter(other=>other!==one && other.item===one.item && other.device===one.device &&
    typeof one.change.fields?.text==='string' && other.on?.text===one.change.fields.text &&
    !world.noteTexts.has(one.change.fields.text))
    .map(other=>({kind:'one made on the other', first:one, second:other})))
}

// ---------------------------------------------------------------- one random round
function random(seed){
  let x=seed*2654435761>>>0||1
  return ()=>{ x^=x<<13; x>>>=0; x^=x>>>17; x^=x<<5; x>>>=0; return x/2**32 }
}

export async function round(seed, {restores=false, behind=false, trace=null}={}){
  const R=random(seed), pick=list=>list[Math.floor(R()*list.length)]
  const base=Array.from({length:3+Math.floor(R()*4)}, (_,i)=>'l'+i+'\n').join('')
  const world=await createWorld({devices:2+(R()<.4), text:base, title:'t'})
  const say=(...words)=>trace?.push(words.map(word=>typeof word==='string' ? word : JSON.stringify(word)).join(' '))

  let t=0, restore=world.backup()
  const typed=new Map()   // token -> the device that typed it
  // token -> who gave it up: a device's name for what it typed over or deleted, the name with '?' for what it gave up
  // by a choice, or '!' for good. A restore of the note takes back a deletion and no choice.
  const given=new Map()
  const fresh=(letter, device)=>{ const token=letter+(++t)+'#'; typed.set(token, device.name); return token }
  const giveUp=(token, who)=>given.set(token, (given.get(token)??new Set()).add(who))
  const takeBack=(token, who)=>given.get(token)?.delete(who)
  const retype=(token, who)=>{ takeBack(token, who); takeBack(token, who+'?') }
  // What a text showed and no longer shows.
  const waive=(before, after, who)=>{ for(const token of tokens(before)) if(!tokens(after).includes(token)) giveUp(token, who) }
  const sessions=new Map()      // device -> a text that was read some steps earlier
  const shownBefore=new Map()   // device/note -> the texts that it showed
  const removed=new Map()       // device/note -> the tokens that its delete gave up

  const mutate=(text, device)=>{
    const lines=text.split(/(?<=\n)/).filter(Boolean)
    const line=()=>fresh('w', device)+'\n'
    const at=Math.floor(R()*(lines.length+1)), how=R()
    if(how<.45) lines.splice(at, 0, line())
    else if(how<.85 && lines.length) lines[Math.min(at, lines.length-1)]=line()
    else if(lines.length) lines.splice(Math.min(at, lines.length-1), 1)
    else lines.push(line())
    return lines.join('')
  }

  async function act(device){
    const who=device.name
    const note=pick(device.notes())
    if(!note) return
    const {id, row}=note
    const outbox=device.outbox()
    // A choice is not taken while the row is from a receipt, is being answered, or an edit of the note waits.
    const questions=device.held().filter(held=>!held.early && !outbox.some(entry=>entry.change.held===held.id ||
      entry.id===held.row.item && entry.change.op!=='resolve'))
    const what=R()
    if(questions.length && what<.3){
      const held=pick(questions), {change, item}=held.row
      const deletes=change.op==='delete'
      const choice=pick(deletes && !Object.keys(change.fields??{}).length ? ['restore','discard'] : ['restore','new','discard'])
      const now=device.row(item)?.row
      const its=[change.fields?.text, change.fields?.title].join(' ')
      // The choice "restore" gives up what the row shows. On a held delete the choice is a deletion, with the text that
      // the question carries, and an undo takes it back. On any other held row it is final against an undo.
      if(choice==='restore'){
        if(deletes){
          const key=who+'/'+item, its_=tokens([now?.body.text, now?.title, its].join(' '))
          for(const token of its_) giveUp(token, who)
          removed.set(key, [...removed.get(key)??[], ...its_])
        } else if(now){
          if(change.fields.text!==undefined) waive(now.body.text, its, who+'?')
          if(change.fields.title!==undefined) waive(now.title, its, who+'?')
        }
      }
      // A discard is final. Dropping a held restore leaves the note deleted, until this device brings it back.
      if(choice==='discard'){
        for(const token of tokens(its)) giveUp(token, '!')
        if(change.op==='restore' && now?.status==='deleted'){
          const stored=world.view.row('notes', item)
          const before=stored?.operation ? world.view.text('prev_'+stored.operation)?.text : ''
          for(const token of tokens([now.title, stored?.title, before].join(' '))) giveUp(token, who)
        }
      }
      say(who, 'resolve', choice, held.id)
      await device.resolve(held, choice)
      return
    }
    if(row.status==='deleted'){
      if(R()<.4){
        say(who, 'restore', id)
        await device.undo(id)
        for(const token of removed.get(who+'/'+id)??[]) takeBack(token, who)
      }
      return
    }
    if(note.bare) return
    const text=row.body.text, key=who+'/'+id
    if(what<.38){
      const its=[text, row.title].join(' ')
      waive(its, '', who)
      removed.set(key, tokens(its))
      say(who, 'delete', id)
      await device.remove(id)
    } else if(what<.55){
      const title=fresh('h', device)
      waive(row.title, '', who)
      const fields={title, ...R()<.3 && {pinned:!row.body.pinned}}
      say(who, 'title', id, fields)
      await device.edit(id, {op:'edit', fields})
    } else if(what<.6){
      const token=fresh('w', device), made='C'+t
      say(who, 'create', made, token)
      await device.edit(made, {op:'create', fields:{text:token+'\nq\nz\n', title:'c'}})
    } else {
      const past=shownBefore.get(key)??[]
      shownBefore.set(key, past)
      if(past.at(-1)!==text) past.push(text)
      if(past.length>1 && what<.75){
        const back=pick(past)
        if(back!==text){
          sessions.delete(who)
          waive(text, back, who)
          // Only a line that this puts back: one that stands in the text already is not typed by it.
          for(const token of tokens(back)) if(!tokens(text).includes(token)) retype(token, who)
          say(who, 'text back', id, back)
          await device.type(back, undefined, id)
          return
        }
      }
      // Typing: what is read now, or what was read some steps ago.
      let read=sessions.get(who)
      if(read && device.row(read.id) && device.row(read.id).row.status!=='deleted' && !device.row(read.id).bare) sessions.delete(who)
      else {
        read={id, text}
        if(R()<.25){ sessions.set(who, read); return }
      }
      const next=mutate(read.text, device)
      waive(read.text, next, who)
      say(who, 'type', read.id, next, 'on', read.text)
      await device.type(next, {text:read.text}, read.id)
    }
  }

  // A feed that changes the line of a device with nothing of its own: every row it holds is one that this
  // coordinator has had, so it sends nothing.
  const onlyBehind=(device, answer, line)=>{
    if(!answer.snapshot || line===null || answer.line===line) return false
    const known=seen=>seen && answer.ancestry.some(past=>past.line===seen.line && past.until>=seen.n)
    return !device.outbox().length && !device.held().length && device.replica.rows().every(row=>row.table==='held' || known(row.seen))
  }
  // Each value of a row that the copy takes for known has stood on this coordinator.
  const knownWasHeld=(device, answer, line)=>{
    if(!answer.snapshot || line===null || answer.line===line) return
    for(const {id, row, seen} of device.notes()){
      if(row.status==='deleted' || !seen || !answer.ancestry.some(past=>past.line===seen.line && past.until>=seen.n)) continue
      const waiting=device.outbox().filter(entry=>entry.id===id).map(entry=>entry.change.fields??{})
      const past=world.history.get(id)
      for(const [name,value] of Object.entries({title:row.title??null, text:row.body.text, pinned:row.body.pinned??null})){
        if(past?.[name].has(value) || waiting.some(fields=>name in fields && fields[name]===value)) continue
        if(name==='text' && past && tokens(value).every(token=>[...past.text].some(text=>text.includes(token)))) continue
        world.violations.push({kind:'known and never held', device:device.name, id, name, value})
      }
    }
  }

  // The link of one move: what is lost, and what the owner does before the answer is committed.
  const link=(device, {request=0, reply=0, between=0, answer=0, before=0, count=Infinity, feed=true}={})=>{
    let quiet=false
    return {
      async submit(entry){
        if(quiet){
          world.violations.push({kind:'a device that is only behind asks', device:device.name, entry})
          quiet=false
        }
        if(count--<=0 || R()<request) return unanswered
        const got=await world.deliver(device, entry)
        say(' sent', device.name, entry.operation, entry.change, 'on', entry.on, entry.line, '->', got)
        if(R()<reply) return unanswered
        if(R()<between){ sessions.delete(device.name); await act(device) }
        return got
      },
      async feed(position){
        if(!feed) return unanswered
        const got=await world.ws.feed(device.channel, position)
        if(R()<answer) return unanswered
        const waiting=device.outbox().length
        if(R()<before){ sessions.delete(device.name); await act(device) }
        // What the owner just added is theirs to send.
        if(device.outbox().length>waiting) quiet=false
        if(got.ok){
          const {line}=await device.store.load()
          knownWasHeld(device, got, line)
          // It holds over the later pages, which are no snapshot: the outbox goes out after the last one.
          quiet||=onlyBehind(device, got, line)
        }
        return got
      }
    }
  }

  const restoreNow=async()=>{
    await restore()
    say('RESTORE')
    // A token that is on no device and not in the backup cannot come back.
    const safe=[reachable(world)]
    for(const device of world.devices){
      for(const {row} of device.notes()) safe.push(row.title, row.body.text)
      const outbox=device.outbox()
      for(const entry of outbox) safe.push(JSON.stringify(entry.change))
      for(const held of device.replica.rows()){
        if(held.table==='held' && (!held.row.closed || outbox.some(entry=>entry.change.held===held.id)))
          safe.push(JSON.stringify(held.row.change))
      }
    }
    const all=safe.join(' ')
    for(const token of typed.keys()) if(!all.includes(token)) giveUp(token, '!')
  }

  const steps=6+Math.floor(R()*22)
  for(let i=0;i<steps;i++){
    const device=pick(behind && R()<.93 ? world.devices.slice(0,-1) : world.devices)
    const move=behind && R()<.06 ? .93 : R()
    if(move<.42) await act(device)
    else if(move<.68){
      if(device.outbox().length) await device.sync(link(device, {request:.2, reply:.2, between:.2, count:1, feed:false}))
    } else if(move<.88) await device.sync(link(device, {answer:.15, before:.15}))
    else if(move<.92){ restore=world.backup(); say('backup') }
    else if(move<.95 && restores) await restoreNow()
    else if(move<.97){ await world.newDeviceId(device); say('new device id', device.channel.device) }
    else await device.boot()
  }

  sessions.clear()
  say('SETTLE')
  for(let lap=0;lap<12;lap++){
    let moved=false
    for(const device of world.devices){
      for(const entry of device.outbox()) if(entry.refused){ await device.replica.drop(entry.operation); say(device.name, 'drop', entry.operation) }
      const {sent, received}=await device.sync(link(device))
      moved||=sent>0 || received>0
    }
    if(!moved && world.devices.every(device=>!device.outbox().length)) break
  }

  const lost=lostLines(world, seed, typed, given)
  const violations=[...world.violations, ...differences(world), ...piles(world)].map(found=>({seed, ...found}))
  for(const row of world.view.rows('notes')) say('note', row.id, row.status, row.title, row.body.text)
  for(const row of world.view.rows('held')) say('held', row.id, row.closed??'OPEN', row.change, 'on', row.on)
  await world.journal.close()
  return {lost, violations}
}

async function span(from, count, options){
  const lost=[], violations=[]
  for(let seed=from;seed<from+count;seed++){
    try{
      const found=await round(seed, options)
      lost.push(...found.lost)
      violations.push(...found.violations)
    } catch(error){
      violations.push({seed, kind:'threw', message:error.stack})
    }
  }
  return {lost, violations}
}

// A round shares nothing with another, so the seeds are split over some threads, each of which loads this file.
export async function rounds(from, count, options){
  const threads=Math.max(1, Math.min(8, availableParallelism()-1)), each=Math.ceil(count/threads)
  const parts=await Promise.all(Array.from({length:threads}, (_,i)=>new Promise((resolve, reject)=>{
    const worker=new Worker(new URL(import.meta.url),
      {workerData:{span:[from+i*each, Math.max(0, Math.min(each, count-i*each)), options]}})
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code=>reject(Error('a thread of rounds ended with '+code)))
  })))
  return {lost:parts.flatMap(part=>part.lost), violations:parts.flatMap(part=>part.violations)}
}

if(workerData?.span) parentPort.postMessage(await span(...workerData.span))
