// A made-up product in one file, the KINDFILE of Contract 5.4, over plain text notes: a read, a draft and a save.
// Everything is synthetic.
import {limits} from '../../hub/engine-contract.js'
import {bodyAt,draftDigest} from '../../hub/engine-products.js'
import {sha} from '../../hub/engine-identity.js'

const tables={note:'notes',draft:'drafts'}
const no=code=>({ok:false,code})

export function sampleKind({clock}){
  const item=(view,{kind,id})=>Object.hasOwn(tables,kind)?view.row(tables[kind],id)??null:null

  const precheck=(view,{target})=>target.id==='new' || item(view,target)?{ok:true}
    :{...no('not_found'),place:null,candidates:[],at:null}

  function read(view,{input,allowed}){
    const row=item(view,{kind:'note',id:input.note})
    if(!row || !allowed(row)) return no('not_found')
    const made={kind:'note',author:row.draftedBy??row.author,at:clock.now(),value:{title:row.title,text:row.body.text},
      source:{kind:'note',id:row.id,revision:row.revision,sha:sha(row.body)},restrictedTo:row.restrictedTo,
      partial:false,omitted:0,sources:[]}
    return {ok:true,data:[made],omitted:0,cursor:null,evidence:{kind:'revision',ref:row.id,sha:sha(row.body)}}
  }

  const inputOf=(view,command)=>command.input??JSON.parse(view.text(command.textId).text)

  // A draft of the text of one note that is there.
  function stage(view,command,note,author){
    const input=inputOf(view,command), patchDigest=draftDigest(input)
    const {account,workspace,withheld,restrictedTo,title}=note
    const value={kind:'draft',id:'draft_'+command.operation.slice(3),revision:1,title,account,workspace,withheld,
      restrictedTo,draftedBy:null,draftOf:'none',ownerOfChat:'none',universe:'none',status:'known',author,
      operation:command.operation,digest:command.digest,
      body:{note:note.id,base:note.revision,title:null,content:input.content??null,changes:[],patchDigest,
        expires:clock.now()+limits.drafts.days*86400000}}
    return {ok:true,changes:[{table:'drafts',id:value.id,value}],revision:null,
      evidence:{kind:'digest',ref:note.id,sha:patchDigest},data:[]}
  }

  function save(view,command,draft,author){
    const note=item(view,{kind:'note',id:draft.body.note})
    if(note?.revision!==draft.body.base) return no('stale_revision')
    const row={...note,revision:note.revision+1,author,operation:command.operation,digest:command.digest,
      body:{...note.body,text:draft.body.content??note.body.text}}
    return {ok:true,changes:[{table:'notes',id:row.id,value:row},{table:'drafts',id:draft.id,value:null}],
      revision:row.revision,evidence:{kind:'revision',ref:row.id,sha:sha(row.body)},data:[]}
  }

  function change(view,{command,item:held,author}){
    if(!held) return no('not_found')
    return command.action==='notes.save'?save(view,command,held,author):stage(view,command,held,author)
  }

  const carrying=(view,operation)=>Object.values(tables).flatMap(table=>view.rows(table))
    .find(row=>row.operation===operation)??null
  const standing=row=>row.kind==='draft'?{revision:null,sha:row.body.patchDigest}
    :{revision:row.revision,sha:sha(row.body)}
  function readBack(view,{operation}){
    const row=carrying(view,operation)
    return row && standing(row)
  }
  function find(view,operation){
    const row=carrying(view,operation)
    if(!row) return null
    const found=standing(row)
    return {target:{kind:row.kind,id:row.id,revision:found.revision},...found,digest:row.digest}
  }

  function at(view,ref){
    const row=item(view,ref), found=row && bodyAt(view,ref)
    return found && {...row,...found}
  }

  return Object.freeze({name:'sample',kinds:Object.keys(tables),
    actions:['notes.read','notes.draft.change','notes.save'],item,precheck,read,change,readBack,find,at})
}
