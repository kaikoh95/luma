// Shared by the desktop and linked workspace. Treat the manifest as a
// snapshot. An edit between listing and opening a file requires a refresh.
const encoder=new TextEncoder()
const maxBytes=64*1024
const names=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'})
const searchable=s=>s.normalize('NFD').toLowerCase().replace(/\p{M}/gu,'')
const changed='This file changed. Refresh Chat files and open the latest version.'
const invalid='The file list could not be verified. Refresh Chat files and try again.'
export function validFile(file){
  const name=file?.name
  return typeof name==='string' && name.length<=96 && name===name.normalize('NFC') &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(?:txt|md|csv|json)$/iu.test(name) &&
    !name.includes('..') && !/^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])\s*\./i.test(name) &&
    encoder.encode(name).length<=96 && Number.isInteger(file.size) && file.size>=0 && file.size<=maxBytes &&
    typeof file.sha256==='string' && /^[a-f0-9]{64}$/i.test(file.sha256)
}

export function fileList(files,query=''){
  if(!Array.isArray(files) || files.length>16) throw Error(invalid)
  const seen=new Set(),list=[],search=searchable(query.trim())
  let total=0
  for(const file of files){
    if(!validFile(file) || seen.has(file.name)) throw Error(invalid)
    const {name,size,sha256}=file
    total+=size
    if(total>4*maxBytes) throw Error(invalid)
    seen.add(name)
    if(searchable(name).includes(search)) list.push({name,size,sha256})
  }
  return list.sort((a,b)=>names.compare(a.name,b.name))
}

export async function verifyFile(file,result){
  if(!validFile(file) || result?.name!==file.name || result.sha256!==file.sha256) throw Error(changed)
  const {size,sha256}=file,{text}=result
  if(typeof text!=='string' || text.length>size ||
     /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text)) throw Error(changed)
  const bytes=encoder.encode(text)
  if(bytes.length!==size) throw Error(changed)
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==sha256.toLowerCase())
    throw Error('The file could not be verified. Refresh Chat files and try again.')
  return text
}
