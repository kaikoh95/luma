// Contract H: what a card shows. Pure: it reads the view it is given and writes nothing.
import {contractVersion} from './engine-contract.js'
import {canonical,patchDigest,sha} from './engine-identity.js'

// Control characters but line feed and tab, and every format, private-use, unassigned, lone surrogate and
// bidirectional character. The tag block is named because part of it is unassigned or format.
const HIDDEN=/(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2028\u2029\u{e0000}-\u{e007f}]/u
// A markdown link or image: its label, then its address with one level of brackets, then an optional title.
const LINK=/!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+"[^"]*")?\s*\)/g

// A link with no host, such as a script address, stays as it is written, so that the owner reads it whole.
const inert=text=>text.replace(LINK,(written,label,address)=>{
  const host=URL.canParse(address)?new URL(address).host:''
  return host?`${label} (${host})`:written
})

// The table that holds the row of a target. A machine, a provider and an address have none.
const TABLES={note:'notes',draft:'drafts',media:'media','universe-entry':'universes',automation:'automations',chat:'chats',
  file:'files'}

const TARGET_FIELD={'universe-entry':'entry',run:'operation'}

const refusal={ok:false,code:'text_not_displayable',at:null,entries:[]}
const hidden=text=>HIDDEN.test(text.normalize('NFC'))

const nameOf=(view,{kind,id})=>{
  const held=TABLES[kind]?view.row(TABLES[kind],id):null
  if(!held) return null
  return {kind,author:held.author,at:0,value:held.title,
    source:{kind,id,revision:held.revision,sha:kind==='draft'?held.body.patchDigest:sha(held.body)},
    restrictedTo:held.restrictedTo,partial:false,omitted:0,sources:[]}
}

// An edge is named by its diagram and both ends, everything else by its title.
const choiceLabel=({kind,value})=>kind==='edge'?
  [value.diagram.title,value.from.label,value.label,value.to.label].filter(Boolean).join(' · '):value.title

export function createCards({registry,limits}){
  function show(text){
    return hidden(text)?{...refusal}:{ok:true,quote:inert(text.normalize('NFC'))}
  }

  function card(view,spec){
    const {action,target,input,requester,launch,prompt,candidates,references,chat,expires}=spec
    let refused=false
    const files=[]
    // Every string that the card quotes passes here, so that each long one is a file the press waits for.
    const named=(string,name)=>{
      if([...string].length>limits.inline){
        const bytes=Buffer.from(string)
        files.push({name:`${name}.txt`,bytes:bytes.length,sha:sha(bytes)})
      }
      return string
    }
    const quote=(text,name)=>{
      const answer=show(text)
      if(answer.ok) return named(answer.quote,name)
      refused=true
      return null
    }
    const quoted=(value,name)=>typeof value==='string'?quote(value,name):
      Array.isArray(value)?value.map((item,index)=>quoted(item,`${name}.${index}`)):
      value && typeof value==='object'?
        Object.fromEntries(Object.entries(value).map(([key,item])=>[key,quoted(item,`${name}.${key}`)])):value

    const row=action===null?null:registry.action(action)
    const draft=row?.effect==='draft'
    const body=prompt?null:['content','goal','text'].find(name=>input?.[name]!==undefined)
    const address=input?.address??null
    if(address!==null && hidden(address)) refused=true
    const machine=launch?.machine??(row?.family==='devices_run'?target.id:null)
    const route={provider:launch?.provider??null,model:launch?.model??null,effort:launch?.effort??null,mode:launch?.mode??null}
    const text=prompt?quote(prompt.text,'text'):body?quote(input[body],'text'):null
    const patch=draft?{digest:patchDigest(input),title:input.title===undefined?null:quote(input.title,'patch.title'),
      changes:quoted(input.changes??[],'patch.changes')}:null

    // What the card already shows elsewhere is not repeated in fields. The chat is never shown.
    const elsewhere=(name,value)=>name==='chat' || name===body || name==='address' ||
      (draft && (name==='title' || name==='changes')) ||
      (name==='machine' && value===machine) ||
      (Object.hasOwn(route,name) && value===route[name]) ||
      (name==='references' && value.every(item=>references.some(held=>held.kind===item.kind && held.id===item.id))) ||
      // The field that names the target, and no other one that happens to hold the same text.
      (name===(TARGET_FIELD[target.kind]??target.kind) && value===target.id)
    const fields=Object.keys(row?.input.properties??{})
      .filter(name=>input?.[name]!==undefined && !elsewhere(name,input[name]))
      .map(name=>{
        const value=input[name]
        if(typeof value==='string') return {name,value:quote(value,`fields.${name}`)}
        const json=canonical(value)
        if(hidden(json)) refused=true
        return {name,value:named(json,`fields.${name}`)}
      })

    const offered=prompt?.choices.length?prompt.choices.map(({id,label})=>({id,label})):
      candidates.map(item=>({id:item.source.id,label:choiceLabel(item)}))
    const choices=offered.map(({id,label})=>({id,label:quote(label,`choices.${id}`)}))

    const connection=requester.origin==='none'?null:view.connection(requester.origin.connection)
    const reported=connection?show(connection.reportedName):null

    const shown={
      patch,
      text,
      fields,
      files,
      addresses:address===null?[]:[address],
      references,
      machine,
      ...route,
      ceiling:{calls:launch?.budget.calls??0,wallMs:launch?.budget.wallMs??0,outputBytes:launch?.budget.outputBytes??0,
        hold:launch?.budget.hold??'none'}
    }
    if(refused) return {...refusal}
    const face={
      v:contractVersion,
      title:row?row.title:'Your answer is needed',
      label:connection?.label??null,
      agent:reported?.quote??null,
      action,
      target:{kind:target.kind,id:target.id,name:nameOf(view,target)},
      reads:requester.origin==='none'?'You':'You and the connected agent',
      ...shown,
      bytes:Buffer.byteLength(input?canonical(input):prompt?.text??''),
      choices,
      chatRevision:(chat===null?null:view.chat(chat)?.revision)??0,
      control:spec.class==='save'?'save-discard':spec.class==='start' || spec.class==='approval'?'press':
        action===null?'answer':choices.length?'choose':'press'
    }
    return {ok:true,card:{...face,expires},digest:sha(face),shown}
  }

  return {show,card}
}
