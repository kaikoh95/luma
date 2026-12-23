// Contract H: what a card shows. Pure: it reads the view it is given and writes nothing.
import {contractVersion} from './engine-contract.js'
import {patchDigest,sha} from './engine-identity.js'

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

const refusal={ok:false,code:'text_not_displayable',at:null,entries:[]}
const hidden=text=>HIDDEN.test(text.normalize('NFC'))

export function createCards({registry,limits}){
  function show(text){
    return hidden(text)?{...refusal}:{ok:true,quote:inert(text.normalize('NFC'))}
  }

  function card(view,spec){
    const {action,target,input,requester,launch,prompt,references,chat,expires}=spec
    let refused=false
    const quote=text=>{
      const answer=show(text)
      if(!answer.ok) refused=true
      return answer.quote??null
    }
    const quoted=value=>typeof value==='string'?quote(value):Array.isArray(value)?value.map(quoted):
      value && typeof value==='object'?Object.fromEntries(Object.entries(value).map(([name,item])=>[name,quoted(item)])):value
    const row=action===null?null:registry.action(action)
    const draft=row?.effect==='draft'
    const body=prompt?.text??input?.content??input?.goal??input?.text??null
    const address=input?.address??null
    if(address!==null && hidden(address)) refused=true
    const shown={
      patch:draft?{digest:patchDigest(input),title:input.title===undefined?null:quote(input.title),
        changes:quoted(input.changes??[])}:null,
      text:body===null?null:quote(body),
      files:[],
      addresses:address===null?[]:[address],
      references,
      provider:launch?.provider??null,
      model:launch?.model??null,
      effort:launch?.effort??null,
      mode:launch?.mode??null,
      ceiling:{calls:launch?.budget.calls??0,wallMs:launch?.budget.wallMs??0,outputBytes:launch?.budget.outputBytes??0,
        hold:launch?.budget.hold??'none'}
    }
    if(refused) return {...refusal}
    const from=requester.origin==='none'?null:view.connection(requester.origin.connection)
    const face={
      v:contractVersion,
      title:row?row.title:'Your answer is needed',
      label:from?.label??null,
      agent:null,
      action,
      target:{kind:target.kind,id:target.id,name:null},
      reads:'You',
      ...shown,
      bytes:Buffer.byteLength(JSON.stringify(input??prompt?.text??'')),
      choices:[],
      chatRevision:0,
      control:spec.class==='save'?'save-discard':'press'
    }
    return {ok:true,card:{...face,expires},digest:sha(face),shown}
  }

  return {show,card}
}
