// Contract D: the one list of the engine's parts, and one small stand-in for each. A stand-in says yes, keeps no
// rule of its part and returns entries in the forms of Contract J. It imports no Luma file: the caller hands the
// real modules in as lib = {contract, identity, operations, registry}.
import {createHash} from 'node:crypto'

const each=(names,args)=>Object.fromEntries(names.split(' ').map(name=>[name,args]))

// {<key>: {<function>: [argument names]}}. A part declares these without defaults, so that its count can be read.
export const shapes=deepFreeze({
  access:{stamp:['view','channel'],settings:['view'],find:['view','channel'],rights:['view','requester'],
    union:['view','connectionId'],stateOf:['view','connectionId'],applying:['view'],change:['view','change'],
    set:['view','setting'],may:['requester','right'],
    wider:['view','change']},
  isolation:{mayRead:['view','requester','item','readers']},
  operations:{identify:['request'],repeatOf:['view','request'],conflictOf:['view','request'],reserve:['view','request'],
    declineDigest:['request'],declined:['view','handoff'],delivered:['view','operation'],commitOf:['request']},
  limits:{admit:['key','door'],fits:['view','actor','ask','own'],reserve:['view','actor','ask','parent'],
    settle:['view','reservation','used'],enter:['connectionId','lane','signal'],turn:['chat','signal'],hold:['actorKey']},
  activity:{effect:['row'],read:['row'],usage:['row'],refused:['view','refusal'],list:['view','requester'],log:['code','ids']},
  gate:{check:['view','call']},
  cards:{show:['text'],card:['view','spec']},
  handoffs:{raise:['view','handoff'],answer:['view','answer'],withdraw:['view','handoff','how'],expire:['view'],
    replace:['view','handoff','card'],closeOf:['view','connectionId'],stale:['view','handoff'],waiting:['view','requester']},
  context:{build:['view','request'],lookUp:['view','request'],trace:['view','run']},
  routes:{choose:['request'],changed:['catalogue','route']},
  turns:{first:['view','request'],run:['RUN','CALLSPEC']},
  machine:{inspect:['view','request'],prepare:['view','request'],dispatch:['RUN','LAUNCH'],follow:['RUN','LAUNCH','after'],stop:['RUN','operation']},
  bridge:{open:['run'],find:['capability','peer'],close:['which','reason']},
  scheduler:{next:['view','run'],compile:['definition'],child:['view','request']},
  control:{...each('steer pause continue withdraw',['view','request']),recover:['view'],open:['view']},
  reconcile:{gather:['view','operation'],settle:['view','found']},
  engine:{...each('start steer pause continue stop withdraw answer reconcile',['request']),may:['operation'],applying:['request'],recover:[],close:[],change:['request']},
  contract:each('describe start inspect steer pause continue stop withdraw answer reconcile',['request']),
  channel:{serve:['parts','ports'],connect:['ports'],pair:['peers']},
  launcher:{run:['process']},
  codec:{receive:['message']}
})

// [] when the functions of real are those of shapes[key], else [{function, problem:'missing'|'extra'|'count'}].
export function sameShape(real,key){
  const wanted=shapes[key]
  if(!wanted) throw new Error('no such part: '+key)
  const found=Object.keys(real).filter(name=>typeof real[name]==='function')
  return [
    ...Object.keys(wanted).flatMap(name=>!found.includes(name)?[{function:name,problem:'missing'}]
      :real[name].length!==wanted[name].length?[{function:name,problem:'count'}]:[]),
    ...found.filter(name=>!wanted[name]).map(name=>({function:name,problem:'extra'}))
  ]
}

const textIn={type:'string',maxLength:64}
const object=(properties,required)=>({type:'object',properties,required,additionalProperties:false})
// The one result schema of every row (Contract R). It alone does not close its properties.
const resultSchema={type:'object',properties:{state:{type:'string',maxLength:16}},required:['state']}
const row=fields=>({version:1,result:resultSchema,second:'none',executors:['coordinator'],timeoutMs:30000,
  proof:['read_back'],size:'usual',limit:'live',door:{local:'yes',paired:'yes',hosted:'yes'},family:'none',freeText:[],
  exposure:{agent:'typed-tool',models:'all',reason:'A synthetic row of the stand-ins.'},...fields})

// Three synthetic rows under the names that the engine's order of a draft and its Save goes by.
export const rows=deepFreeze([
  row({id:'notes.read',title:'Read a note',line:'Reads one note.',input:object({note:textIn},['note']),effect:'read',
    scope:'notes:read',target:'note',review:{connection:'none',owner:'none'},cancel:'none',retry:'safe'}),
  row({id:'notes.draft.change',title:'Draft a change',line:'Stages a change to a note.',
    input:object({note:textIn,content:{type:'string',maxLength:61440}},['note','content']),effect:'draft',
    scope:'notes:draft',target:'note',review:{connection:'none',owner:'when-asked'},cancel:'before-effect',retry:'keyed',
    family:'notes_draft',freeText:['content']}),
  row({id:'notes.save',title:'Save a draft',line:'Saves a staged change.',input:object({draft:textIn},['draft']),
    effect:'commit',scope:'notes:write',target:'draft',review:{connection:'press',owner:'none'},cancel:'before-effect',
    retry:'keyed'})
])

const account='11111111-1111-4111-8111-111111111111', constellation='22222222-2222-4222-8222-222222222222',
  workspace='33333333-3333-4333-8333-333333333333', machineId='44444444-4444-4444-8444-444444444444',
  noteId='55555555-5555-4555-8555-555555555555'
const start=1800000000000
const luma={kind:'luma',id:'none',label:'none'}, provided={kind:'provider',id:'synthetic',label:'none'}
// The ports of Contract P: a refusal that is set for one comes back as it was set.
const portNames=new Set(['link','models','products','web','catalogue','presence','authority'])
// The entries of Contract W that start nothing.
const startsNothing=new Set(['describe','inspect','steer','pause','continue','stop','withdraw','reconcile'])
const zeroAsk={runs:0,dispatches:0,calls:0,wallMs:0,outputBytes:0,money:null,raises:0,asks:0,drafts:0,draftBytes:0,
  addresses:0,fetches:0,webBytes:0,localMs:0}
// Contract Q: all six switches, and 'press' is the one value of step 2.
const switches=deepFreeze({version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',
  own_note_save:'press',web_address:'press'})
const noUsage={input:0,cacheRead:0,cacheWrite:0,output:0,reasoning:0,source:'provider'}
// The functions whose yes holds ok, and so can be answered with a refusal.
const answersOk=new Set(['access.stamp','access.change','access.set','limits.admit','limits.fits','limits.hold',
  'gate.check','cards.show','cards.card','handoffs.raise','handoffs.answer','context.lookUp','routes.choose',
  'turns.first','machine.prepare','bridge.find','scheduler.child','control.steer','control.pause','control.continue',
  'control.withdraw','engine.change','stamp'])

export function doubles({lib,allow=true,answers={}}){
  const {contract,identity,registry}=lib
  const {limits}=contract
  const book=registry.createRegistry(rows)
  const replies=new Map(), recorded=new Map(), names=new Set()

  // Every function of a part or a port passes here: it is recorded, and a reply that was set takes its place.
  function wrap(name,fn){
    names.add(name)
    const later=fn.constructor.name==='AsyncFunction'
    const double=(...args)=>{
      if(!recorded.has(name)) recorded.set(name,[])
      recorded.get(name).push(args)
      const set=replies.has(name)
      if(!set && !allow){
        if(name==='isolation.mayRead') return 'not_found'
        if(name==='access.may') return false
        if(name==='engine.may') return {ok:false,state:'blocked',code:'unsupported'}
        if(answersOk.has(name)) return refused(name,{ok:false,code:'unsupported'})
      }
      if(!set) return fn(...args)
      const value=replies.get(name)
      const given=typeof value==='function'?value(...args):value
      const reply=portNames.has(name.split('.')[0])?given:refused(name,given)
      return later?Promise.resolve(reply):reply
    }
    return Object.defineProperty(double,'length',{value:fn.length})
  }
  const refused=(name,reply)=>reply?.ok!==false?reply:{ok:false,at:null,entries:[],
    ...(name==='gate.check'?{check:null,operation:null,candidates:[],raise:null}:{}),...reply}
  const wrapAll=(key,part)=>Object.fromEntries(Object.entries(part).map(([name,fn])=>[name,wrap(key+'.'+name,fn)]))

  // PORTS
  const clock=fakeClock(start)
  let drawn=0
  const random=bytes=>{
    const out=[]
    for(let have=0;have<bytes;have+=32) out.push(createHash('sha256').update('doubles '+drawn++).digest())
    return Buffer.concat(out).subarray(0,bytes)
  }
  const newId=prefix=>identity.newId(prefix,random)
  const secret=Buffer.alloc(32,7)
  const note=deepFreeze({kind:'note',id:noteId,revision:1,title:'Synthetic note',account,workspace,
    author:{kind:'owner',id:account,label:'none'},draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
    ownerOfChat:'none',universe:'none',status:'known',operation:null,digest:null,
    body:{text:'A synthetic line.',diagrams:[],published:null}})
  const route=deepFreeze({id:'route-synthetic',provider:'synthetic',connection:'connection-synthetic',type:'api',
    host:machineId,model:'synthetic-model',effort:null,holds:['reasoning-only','machine-run'],permissions:['default'],
    takes:{images:false,audio:false,tools:true,schema:true},context:100000,price:'unpriced',cap:'enforced',bridge:false,
    relaysPrompts:false,reportedMode:null,revision:'r1',seenAt:start,found:'yes',ready:'yes',allowed:'yes',
    available:'yes',reason:null})
  const shaOfText=text=>identity.sha(Buffer.from(text))
  const textRow=(id,text,author)=>({table:'texts',id,value:{id,author,text,bytes:Buffer.byteLength(text),sha:shaOfText(text)}})
  const rowsOf=view=>['notes','drafts'].flatMap(table=>view.rows(table)??[])
  const rowSha=item=>item.kind==='draft'?item.body.patchDigest:identity.sha(item.body)

  const link={async send(to,message){
    return {ok:true,...{launch:{state:'started'},do:{state:'in-hand'},poll:{state:'ended',events:[]},stop:{state:'ended'},
      answer:{repeated:false},lookup:{found:'none',value:null},withdraw:{state:'withdrawn'},acknowledge:{}}[message.op]}
  }}
  const models={
    async *call(request,signal){ yield {type:'usage',...noUsage}; yield {type:'reply',text:'A synthetic reply.',use:[]} },
    kept(call){ return null }
  }
  const products={
    item(view,{kind,id}){
      return view.row(kind==='draft'?'drafts':'notes',id)??(id===note.id?note:null)
    },
    precheck(view,request){ return {ok:true} },
    read(view,request){
      const held=view.row('notes',note.id)??note
      return {ok:true,data:[{kind:'note',author:held.author,at:clock.now(),
        value:{title:held.title,text:held.body.text,diagrams:[]},
        source:{kind:'note',id:held.id,revision:held.revision,sha:rowSha(held)},restrictedTo:'none',partial:false,
        omitted:0,sources:[]}],evidence:{kind:'revision',ref:held.id,sha:rowSha(held)},omitted:0,cursor:null}
    },
    // It splits nothing and applies no patch: the body it is given is replaced and the row carries the operation.
    change(view,{command,item,author}){
      const carried={operation:command.operation,digest:command.digest,author}
      const staged=book.action(command.action)?.effect==='draft'
      const given=item?.kind==='draft'?item.body:command.input
      const held=(item?.kind==='draft'?view.row('notes',item.body.note):item)??note
      let table='notes', value={...held,...carried,revision:held.revision+1,
        body:given?.body??{...held.body,text:given?.content??held.body.text}}
      if(staged){
        const patch={title:null,content:given?.content??null,changes:[]}
        table='drafts'
        value={...note,...carried,kind:'draft',id:'draft_'+command.operation.slice(3),revision:1,body:{note:held.id,
          base:held.revision,...patch,patchDigest:identity.sha(patch),expires:clock.now()+604800000}}
      }
      const changes=[{table,id:value.id,value}]
      if(item?.kind==='draft') changes.push({table:'drafts',id:item.id,value:null})
      const sha=rowSha(value)
      return {ok:true,changes,revision:staged?null:value.revision,evidence:{kind:'revision',ref:value.id,sha},data:[]}
    },
    readBack(view,{operation}){
      const item=rowsOf(view).find(found=>found.operation===operation)
      return item?{revision:item.kind==='draft'?null:item.revision,sha:rowSha(item)}:null
    },
    find(view,operation){
      const item=rowsOf(view).find(found=>found.operation===operation)
      if(!item) return null
      const revision=item.kind==='draft'?null:item.revision
      return {target:{kind:item.kind,id:item.id,revision},revision,sha:rowSha(item),digest:item.digest}
    }
  }
  const web={
    async fetch(address){ const text='A synthetic page.'; return {ok:true,text,bytes:Buffer.byteLength(text),sha:shaOfText(text),at:clock.now()} },
    counts(){ return {fetches:recorded.get('web.fetch')?.length??0} }
  }
  const catalogue={
    routes(machine){ return machine===null || machine===machineId?[route]:[] },
    list(){ return [machineId] },
    machine(id){ return id===machineId?{hosts:true,shared:false,class:'desktop',account,online:true,name:'Synthetic machine',
      platform:null,load:null,actions:[],sessions:null,seenAt:null}:null },
    consented(machine,provider){ return true },
    installed(machine,provider){ return {ok:true,reason:null} },
    async refresh(machine){}
  }
  const presence={check(channel){ return {ok:true,proofClass:channel.proof??'os-prompt'} }}
  let epoch=1
  const revocations=[]
  const authority={epoch(){ return epoch },revocations(){ return [...revocations] },
    raise(){ return ++epoch },revoke(revocation){ revocations.push(revocation) }}
  const ports={clock,random,newId,secret,machineId,link:wrapAll('link',link),models:wrapAll('models',models),
    products:wrapAll('products',products),web:wrapAll('web',web),catalogue:wrapAll('catalogue',catalogue),
    presence:wrapAll('presence',presence),authority:wrapAll('authority',authority)}

  // PARTS
  const requester=contract.requester({kind:'coordinator',id:machineId,account:{id:account,standing:'owner'},constellation,
    workspace,machine:machineId,grant:'none',origin:'none',author:{kind:'owner',id:account,label:'none'}})
  const ref=from=>({kind:from.kind,id:from.id,account:from.account.id,machine:from.machine,grant:from.grant,origin:from.origin})
  const actorKey=from=>from.kind==='connection'?'connection:'+from.id
    :from.origin!=='none'?'connection:'+from.origin.connection:from.kind+':'+from.id
  const rights=()=>({scopes:new Set(contract.scopes??[]),actions:new Set(rows.map(item=>item.id)),targets:new Map(),
    providers:'all',universes:'all',automations:'all',revision:book.revision})
  const connection=(id)=>({v:contract.contractVersion,id,account,confirmedBy:account,constellation,door:'local',device:'none',
    label:'synthetic',reportedName:'synthetic',scopes:[],registryRevision:book.revision,grantRevision:1,limits,
    switches,approved:{by:account,at:start,surface:'app'},lastUse:start,base:'active',holds:[]})
  const reservedEntry=(actor,ask,parent)=>{
    const reservation=newId('resv_')
    return {reservation,entry:{type:'limit.reserved',actor,reservation,parent,...zeroAsk,...ask}}
  }
  const result=()=>contract.result({v:contract.contractVersion,state:'done',proof:null,
    ids:{operation:null,run:null,chat:null,receipt:null,cursor:null,omitted:0},steps:[],waiting:null,problem:null,
    next:null,repeated:null,error:false,data:[]})
  const answering=keys=>Object.fromEntries(Object.keys(shapes[keys]).map(name=>[name,async request=>result()]))

  const access={
    stamp(view,channel){ return {ok:true,requester} },
    settings(view){ return {connections:true,hosted:false} },
    find(view,channel){ return null },
    rights(view,from){ return rights() },
    union(view,connectionId){ return rights() },
    stateOf(view,connectionId){ return {state:'active',code:null} },
    applying(view){ return {entries:[],changed:[]} },
    change(view,{id,record}){
      return {ok:true,entries:[{type:'connection',record:record??view.connection(id)??connection(id)}]}
    },
    set(view,{name,value}){ return {ok:true,entries:[{type:'setting',name,value}]} },
    may(from,right){ return true },
    wider(view,change){ return false }
  }

  const isolation={mayRead(view,from,item,readers){ return item?true:'not_found' }}

  const limitsPart={
    admit(key,door){ return {ok:true} },
    fits(view,actor,ask,own){ return {ok:true} },
    reserve(view,actor,ask,parent){
      const {reservation,entry}=reservedEntry(actor,ask,parent)
      return {reservation,entries:[entry]}
    },
    settle(view,reservation,used){ return {entries:[{type:'limit.settled',reservation,used,bound:used===null}]} },
    async enter(connectionId,lane,signal){ return ()=>{} },
    async turn(chat,signal){ return ()=>{} },
    hold(key){ return {ok:true,release(){}} }
  }

  const written=(kind,activityRow)=>({entries:[{type:'activity',kind,row:activityRow}]})
  const activity={
    effect(activityRow){ return written('effect',activityRow) },
    read(activityRow){ return written('read',activityRow) },
    usage(activityRow){ return written('usage',activityRow) },
    refused(view,{connection:from,door}){
      return written('refused',{connection:from,action:'none',target:'none',state:'denied',receipt:'none',
        route:door==='paired'?'relay':door==='hosted'?'hosted':'direct',count:1,address:null})
    },
    list(view,from){ return [] },
    log(code,ids){}
  }

  // At 'admit' and 'arrive' it reserves for what starts something. Else it says yes and writes nothing.
  const gate={check(view,call){
    const from=call.requester, item=book.action(call.action)
    const behind=from.kind==='connection'?from.id:from.origin==='none'?'none':from.origin.connection
    const admission=call.admission??{via:call.channel?.via??'app',connection:behind,grant:from.grant,
      epoch:ports.authority.epoch(),registry:book.revision,switches:behind==='none'?null:switches,standing:from.account.standing,
      constellation:from.constellation,review:!!call.review,at:clock.now()}
    const answer={ok:true,admission,rights:rights(),operation:call.operation,digest:null,keySha:null,target:null,
      needs:'none',needsApprover:false,raise:null,reservation:null,entries:[],changes:[]}
    if(call.point!=='admit' && call.point!=='arrive'){
      const known=view.operation(call.operation)
      return known?{...answer,digest:known.digest,keySha:known.keySha,target:known.target}:answer
    }
    const kind=from.kind==='connection'?'connection':'client'
    const byKey=call.key?(kind==='connection'?[kind,from.id,call.key]:[kind,from.account.id,from.workspace,call.key]):null
    if(startsNothing.has(call.entry)){
      const known=view.operation(call.operation)
      const operation=call.entry==='steer' && byKey?identity.operationId(secret,byKey):call.operation
      return {...answer,operation,digest:known?.digest??null,target:known?.target??null}
    }
    const version=item?.version??1
    let target=item?book.targetOf(item,call.input):{kind:'none',id:'none',revision:null}
    if(call.base!==null && call.base!==undefined) target={...target,revision:call.base}
    const digest=identity.operationDigest(secret,{action:call.action,version,target,input:call.input})
    // A read is not reserved, but for a keyed one such as web_read (Contract K, READS).
    if(item?.effect==='read' && item.retry!=='keyed') return {...answer,operation:call.fresh??newId('op_'),digest,target}
    const origin=call.origin?(call.origin[0]==='step'?[...call.origin,digest]:call.origin):byKey
    const operation=origin?identity.operationId(secret,origin):call.fresh??newId('op_')
    const keySha=call.key?identity.keyed(secret,'key',call.key):null
    const input=textRow('text_'+operation.slice(3),identity.canonical(call.input),from.author)
    const head={run:call.run,operation}
    answer.entries.push({type:'operation.reserved',...head,action:call.action,version,target,digest,input:input.id,
      chat:call.chat??null,origin:origin?.[0]??'none',keySha,minted:!!call.minted,separateFrom:call.separateFrom??null,
      deadline:call.deadline??null,base:call.base??null,commit:null,admission})
    if(call.ask){
      const {reservation,entry}=reservedEntry(actorKey(from),call.ask,null)
      answer.reservation=reservation
      answer.entries.push({...entry,...head})
    }
    return {...answer,operation,digest,keySha,target,changes:[input]}
  }}

  const cards={
    show(text){ return {ok:true,quote:text} },
    card(view,spec){
      const {action,target,launch}=spec
      const machine=launch?.machine??(action?.startsWith('devices.run.')?target.id:null)
      const shown={patch:null,text:null,fields:[],files:[],addresses:[],references:spec.references??[],machine,
        provider:launch?.provider??null,
        model:launch?.model??null,effort:launch?.effort??null,mode:launch?.mode??null,
        ceiling:{calls:limits.dispatch.calls,wallMs:limits.dispatch.wallMs,outputBytes:limits.dispatch.outputBytes,hold:'none'}}
      const face={v:contract.contractVersion,title:'A synthetic card',label:null,agent:null,action,
        target:{kind:target.kind,id:target.id,name:null},reads:'synthetic',...shown,bytes:0,choices:[],chatRevision:0,
        control:'press'}
      return {ok:true,card:{...face,expires:spec.expires??clock.now()+limits.cardMs},digest:identity.sha(face),shown}
    }
  }

  const raisedEntry=(handoff,given,card,candidates)=>({type:'handoff.raised',run:given.run,step:given.step,
    operation:given.operation,handoff,class:given.class,reason:given.reason,target:given.target,digest:given.digest,card,
    pinned:given.pinned,candidates,decline:given.decline,prompt:given.prompt?.id??given.prompt??null,expires:given.expires,
    control:given.control,private:given.private,answerers:given.answerers})
  // The card and the candidates of a raise go into texts.
  const raise=given=>{
    const handoff=newId('hand_')
    const card=textRow(newId('text_'),identity.canonical(given.card),luma)
    const candidates=given.candidates?.length?textRow(newId('text_'),identity.canonical(given.candidates),luma):null
    return {handoff,entries:[raisedEntry(handoff,given,card.id,candidates?.id??null)],
      changes:candidates?[card,candidates]:[card]}
  }
  const headOf=record=>record?{run:record.run,step:record.step,operation:record.operation}:{}
  const closed=(view,handoff,how)=>({type:'handoff.closed',...headOf(view.handoff(handoff)),handoff,how})
  const handoffs={
    raise(view,given){ return {ok:true,...raise(given)} },
    answer(view,{handoff,digest,decision,choice,text,requester:by,channel}){
      const sealed=text===null || text===undefined?null:textRow(newId('text_'),text,by.author)
      return {ok:true,handoff,first:true,entries:[{type:'handoff.answered',...headOf(view.handoff(handoff)),handoff,decision,
        digest,by:ref(by),surface:channel.via,proofClass:channel.proof??'none',choice:choice??null,text:sealed?.id??null}],
        changes:sealed?[sealed]:[]}
    },
    withdraw(view,handoff,how){ return {entries:[closed(view,handoff,how)]} },
    expire(view){ return {entries:[],runs:[]} },
    replace(view,handoff,next){
      const made=raise({...view.handoff(handoff),...next})
      return {...made,entries:[closed(view,handoff,'replaced'),...made.entries]}
    },
    closeOf(view,connectionId){ return {entries:[],runs:[]} },
    stale(view,handoff){ return false },
    waiting(view,from){ return view.waiting({}) }
  }

  const instructions='A synthetic instruction of the stand-ins.'
  const context={
    build(view,{text}){
      const parts=[{name:'wrapper',text:instructions,trusted:true},{name:'other',text:text??'',trusted:false}]
      return {parts,instructions:'reasoning-1',tools:[],manifest:[],left:[],learn:true,restrictedTo:'none',
        bytes:Object.fromEntries(parts.map(part=>[part.name,Buffer.byteLength(part.text)]))}
    },
    lookUp(view,{kind,id}){
      if(kind!=='tool' || !id) return {ok:true,summaries:[]}
      return {ok:true,schema:{name:id.replaceAll('.','_'),title:'A synthetic tool',description:'A synthetic tool.',
        inputSchema:object({},[]),annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
        actions:[id]}}
    },
    trace(view,run){ return [] }
  }

  const routes={
    choose(request){ return {ok:true,route:request.catalogue?.[0]??route,why:'synthetic'} },
    // given is a ROUTE, or the explicit form that names one by its ID.
    changed(list,given){
      const held=list.find(item=>item.id===(given.id??given.route))??null
      return {same:held!==null,route:held}
    }
  }

  const turns={
    first(view,{run,input}){
      const built=context.build(view,{text:input?.text})
      const bytes=built.bytes
      const caps={calls:limits.dispatch.calls,outputBytes:limits.dispatch.outputBytes,wallMs:limits.dispatch.wallMs}
      const call={call:newId('call_'),run,purpose:'reasoning-only',route,instructions:built.instructions,parts:built.parts,
        tools:built.tools,schema:null,caps,manifest:built.manifest,bytes,learn:built.learn}
      const {connection:from,provider,type,model,effort,host,revision}=route
      return {ok:true,call,entries:[{type:'call.intended',run,call:call.call,purpose:call.purpose,
        route:{connection:from,provider,type,model,effort,host,revision},parts:bytes,
        transportBytes:Buffer.byteLength(identity.canonical({call:call.call,parts:call.parts})),
        restrictedTo:built.restrictedTo,caps,attempt:1}]}
    },
    async run(RUN,spec){
      const reply=textRow(newId('text_'),'A synthetic reply.',provided)
      return {state:'done',code:null,reply:reply.id,entries:[{type:'call.settled',run:RUN.id,call:spec.call,
        outcome:'answered',kept:false,usage:noUsage,reply:reply.id,partial:false}],changes:[reply]}
    }
  }

  // A driver's stand-in sends nothing and records nothing. It ends as reported.
  const reported=()=>({state:'reported',code:null,reply:null,entries:[],changes:[]})
  const machine={
    inspect(view,request){ return {ok:true,data:[],evidence:null,omitted:0,cursor:null} },
    prepare(view,{run,step,operation,launchId,attempt,requester:from,goal,needsApprover,approver,choice}){
      const host=choice?.machine??machineId
      const sealed=textRow(newId('text_'),goal,from.author)
      const held=view.run(run)
      const budget={calls:limits.dispatch.calls,wallMs:limits.dispatch.wallMs,outputBytes:limits.dispatch.outputBytes,hold:'hard'}
      const launch={v:contract.contractVersion,operation:launchId,run,step,machine:host,provider:route.provider,
        connection:route.connection,action:'tasks.run',version:1,target:{kind:'machine',id:host,revision:null},
        digest:identity.sha({goal}),requester:ref(from),actor:ref(from),workspace:from.workspace,goal,continuity:null,
        inputs:[],model:route.model,effort:null,mode:'default',permission:'default',routeRevision:route.revision,budget,
        epoch:ports.authority.epoch(),deadline:clock.now()+budget.wallMs,lostContactMs:limits.lostContactMs,needsApprover,
        approver,bridge:'none',resultTo:{chat:held?.chat??newId('chat_'),turn:held?.turn??null}}
      return {ok:true,launch,entries:[{type:'launch.intended',run,step,operation,launch:{...launch,goal:sealed.id},attempt,
        label:null}],changes:[sealed]}
    },
    async dispatch(RUN,launch){ return reported() },
    async follow(RUN,launch,after){ return reported() },
    async stop(RUN,operation){ return {state:'stopped'} }
  }

  const opened=new Map()
  const bridge={
    open({run,launch}){
      const capability=random(32).toString('base64url')
      opened.set(capability,{run,launch})
      return {capability}
    },
    find(capability,peer){ return {ok:true,...opened.get(capability)??{run:null,launch:null}} },
    close(which,reason){
      return which.run?[which.run]:[...opened.values()].filter(held=>!which.launch || held.launch===which.launch).map(held=>held.run)
    }
  }

  const scheduler={
    next(view,run){ return {end:{state:'done',code:null}} },
    compile(definition){ return {steps:[],digest:identity.sha(definition),revision:definition.revision} },
    child(view,{scopes,budget,expiry}){ return {ok:true,requester,scopes,ask:budget,deadline:expiry} }
  }

  const controlled=(view,operation,state,entries,changes=[])=>{
    const run=view.operation(operation)?.run??null
    return {ok:true,state,entries:entries.map(entry=>({run,operation,...entry})),changes,start:null}
  }
  const control={
    steer(view,{operation,requester:from,text,own}){
      const sealed=textRow(own?'text_'+own.slice(3):newId('text_'),text,from.author)
      return controlled(view,operation,'running',[{type:'steered',text:sealed.id,applied:'next'}],[sealed])
    },
    pause(view,{operation,requester:from}){ return controlled(view,operation,'running',[{type:'paused',by:ref(from)}]) },
    continue(view,{operation,requester:from}){
      const answer=controlled(view,operation,'running',[{type:'continued',by:ref(from)}])
      return {...answer,start:view.operation(operation)?.run??null}
    },
    withdraw(view,{operation}){
      return controlled(view,operation,'stopped',
        view.waiting({operation}).map(record=>closed(view,record.id,'withdrawn')))
    },
    recover(view){ return {entries:[],reconcile:[],resume:[]} },
    open(view){ return [] }
  }

  // gather finds one receipt that says done, and settle writes it.
  const reconcile={
    async gather(view,operation){
      const known=view.operation(operation)
      const receipt={v:contract.contractVersion,id:newId('rcpt_'),operation,action:known?.action??'notes.save',
        version:known?.version??1,target:known?.target??{kind:'note',id:noteId,revision:1},
        digest:known?.digest??identity.sha({operation}),run:known?.run??null,step:known?.step??null,epoch:ports.authority.epoch(),
        executor:{kind:'coordinator',machine:machineId},attempt:1,outcome:'done',proof:'read_back',revision:null,
        evidence:{kind:'digest',ref:operation,sha:identity.sha({operation})},approver:null,requester:ref(requester),at:clock.now()}
      return {operation,by:'receipt',state:'done',receipt,report:null,reply:null,at:clock.now()}
    },
    settle(view,{operation,state,receipt}){
      return {state,code:null,reply:null,entries:receipt?[{type:'effect.settled',run:receipt.run,step:receipt.step,operation,receipt}]:[],changes:[]}
    }
  }

  const engine={...answering('engine'),may(operation){ return {ok:true} },
    async change(request){ return {ok:true,connection:null} },async recover(){},close(){}}
  const channel={
    serve(parts,given){},
    connect(given){ return {close(){}} },
    pair(peers){
      const boxes=[[],[]]
      return [0,1].map(end=>({send(line){ boxes[1-end].push(line) },lines(){ return [...boxes[end]] },close(){},drop(nth){}}))
    }
  }
  const launcher={async run(process){ return 0 }}
  const codec={async receive(message){ return null }}

  const made={access,isolation,limits:limitsPart,activity,gate,cards,handoffs,context,routes,turns,machine,bridge,scheduler,
    control,reconcile,engine,contract:answering('contract'),channel,launcher,codec}
  const parts=Object.fromEntries(Object.entries(made).map(([key,part])=>[key,wrapAll(key,part)]))
  parts.stamp=wrap('stamp',channelOf=>({ok:true,requester}))
  parts.toolCall=wrap('toolCall',async call=>result())

  function set(name,reply){
    if(!names.has(name)) throw new Error('no such function: '+name)
    replies.set(name,reply)
  }
  for(const [name,reply] of Object.entries(answers)) set(name,reply)

  return {parts,ports,set,calls:name=>recorded.get(name)??[]}
}

// The smallest clock of Contract P: nothing runs until advance.
function fakeClock(at,offset=0){
  let now=at
  const timers=new Set()
  const clock={
    now:()=>now+offset,
    sleep(ms,signal){
      if(signal?.aborted) return Promise.resolve()
      return new Promise(resolve=>{
        const timer={due:now+ms,run:resolve}
        timers.add(timer)
        signal?.addEventListener('abort',()=>{ timers.delete(timer); resolve() },{once:true})
      })
    },
    every(ms,fn){
      const timer={due:now+ms,period:ms,run:fn}
      timers.add(timer)
      return ()=>timers.delete(timer)
    },
    async advance(ms){
      const end=now+ms
      for(;;){
        const [next]=[...timers].filter(timer=>timer.due<=end).sort((a,b)=>a.due-b.due)
        if(!next) break
        now=next.due
        if(next.period) next.due+=next.period
        else timers.delete(next)
        await next.run()
      }
      now=end
    },
    skew:ms=>({...clock,now:()=>clock.now()+ms})
  }
  return clock
}

function deepFreeze(value){
  if(value && typeof value==='object'){
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}
