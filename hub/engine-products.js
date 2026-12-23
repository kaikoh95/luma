// The one door to the files of the products (Contract 5.4). It hands each function of the product port of Contract M
// to the file of its kind and holds no rule of a product.
import {sha} from './engine-identity.js'

const unsupported=Object.freeze({ok:false,code:'unsupported'})

export function createProducts({kinds}){
  const byKind=new Map(), byAction=new Map()
  const name=(map,key,file)=>{
    if(map.has(key) && map.get(key)!==file) throw new Error('kind_taken')
    map.set(key,file)
  }
  for(const file of kinds){
    for(const kind of file.kinds) name(byKind,kind,file)
    for(const action of file.actions) name(byAction,action,file)
  }
  return Object.freeze({
    item:(view,ref)=>byKind.get(ref.kind)?.item(view,ref)??null,
    at:(view,ref)=>byKind.get(ref.kind)?.at(view,ref)??null,
    precheck:(view,request)=>byAction.get(request.row.id)?.precheck(view,request)??{ok:true},
    read:(view,request)=>byAction.get(request.action)?.read(view,request)??{...unsupported},
    change:(view,args)=>byAction.get(args.command.action)?.change(view,args)??{...unsupported},
    readBack:(view,request)=>byKind.get(request.target.kind)?.readBack(view,request)??null,
    find(view,operation){
      for(const file of kinds){
        const found=file.find(view,operation)
        if(found) return found
      }
      return null
    }
  })
}

// What a draft is pinned by: every field of the input that the owner is shown, in canonical form. A product file
// takes it for the patchDigest of the draft that it stages.
export function draftDigest(input){
  const {key,separate_from,chat,...shown}=input
  return sha(shown)
}

const tables={note:'notes',draft:'drafts',media:'media',universe:'universes','universe-entry':'universes',
  automation:'automations',chat:'chats',file:'files',schedule:'schedules',goal:'goals'}

// A revision read again, from what is kept anyway: the present row, or the text that an edit kept of the body before
// it. An edit that changed nothing can bear the same revision and kept no text, so it is never asked.
export function bodyAt(view,{kind,id,revision}){
  const row=view.row(tables[kind],id)
  if(row?.revision===revision) return {body:row.body,revision}
  for(const edit of view.rows('edits')){
    if(edit.item!==id || edit.revision!==revision+1 || !['applied','merged'].includes(edit.outcome)) continue
    // A device's edit keeps the text under its operation, a save of the engine under it without the prefix.
    const kept=view.text('prev_'+edit.id)??view.text('prev_'+edit.id.replace(/^op_/,''))
    if(kept) return {body:JSON.parse(kept.text),revision}
  }
  return null
}
