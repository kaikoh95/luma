// Build an in-memory index from this dashboard's existing title list.
// Never read messages, drafts or a different sender's chat history.
const fold=text=>text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
const label=value=>typeof value==='string'?value.trim().slice(0,180):''
export function sessionSearch(sessions=[],threads=[]){
  const titles=new Map(),seen=new Map()
  for(const {id,title} of threads){
    if(typeof id==='string' && id) titles.set(id,titles.has(id)?'':label(title))
  }
  let last,words=[]
  return sessions.map(row=>{
    const here=row.here===true
    const title=here && row.category==='Chat'?titles.get(row.id)||'':''
    const group=(here?'here':'other')+'-'+row.id
    const nth=seen.get(group)||0
    seen.set(group,nth+1)
    const key=group+'-'+nth
    const fields=[title,label(row.category),label(row.model),label(row.execution?.model)]
    if(Array.isArray(row.models)) for(const model of row.models) fields.push(label(model?.model))
    const text=fold(fields.join(' '))
    return {row,key,title,match(query=''){
      if(last!==query){
        words=fold(label(query)).split(/\s+/).filter(Boolean)
        last=query
      }
      return words.every(word=>text.includes(word))
    }}
  })
}
