// Shared by the desktop and linked workspace. Treat the manifest as a
// snapshot. An edit between listing and opening a file requires a refresh.
const encoder=new TextEncoder()
const maxBytes=64*1024
const names=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'})
const searchable=s=>s.normalize('NFD').toLowerCase().replace(/\p{M}/gu,'')
const changed='This file changed. Refresh Chat files and open the latest version.'
const invalid='The file list could not be verified. Refresh Chat files and try again.'
function validName(name){
  return typeof name==='string' && name.length<=96 && name===name.normalize('NFC') &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(?:txt|md|csv|json)$/iu.test(name) &&
    !name.includes('..') && !/^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])\s*\./i.test(name) &&
    encoder.encode(name).length<=96
}
export function validFile(file){
  return validName(file?.name) && Number.isInteger(file.size) && file.size>=0 && file.size<=maxBytes &&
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

const unsafeText=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
async function hash(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
}

export async function verifyFile(file,result){
  if(!validFile(file) || result?.name!==file.name || result.sha256!==file.sha256) throw Error(changed)
  const {size,sha256}=file,{text}=result
  if(typeof text!=='string' || text.length>size ||
     unsafeText.test(text)) throw Error(changed)
  const bytes=encoder.encode(text)
  if(bytes.length!==size) throw Error(changed)
  if(await hash(bytes)!==sha256.toLowerCase())
    throw Error('The file could not be verified. Refresh Chat files and try again.')
  return text
}

// An import is a single bounded copy. Send exactly the reviewed bytes. The
// original File (which may point to a mutable file on disk) never leaves here.
const importBytes=16*1024
export async function prepareImport(file){
  // Finder may supply decomposed Unicode. Show the stored NFC name for review.
  const name=typeof file?.name==='string' && file.name.normalize('NFC')
  if(!validName(name)) throw Error('Choose a short .txt, .md, .csv or .json filename starting with a letter or number.')
  if(!Number.isInteger(file.size) || file.size<0 || file.size>importBytes)
    throw Error('Choose a file no larger than 16 KiB.')
  let bytes
  try{bytes=new Uint8Array(await file.arrayBuffer())}
  catch{throw Error('Could not read the file. Choose it again.')}
  if(bytes.length!==file.size || bytes.length>importBytes) throw Error('The file changed. Choose it again.')
  let text
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch{throw Error('Choose a file saved as UTF-8 text.')}
  if(unsafeText.test(text)) throw Error('Choose UTF-8 text without control characters.')
  if(!globalThis.crypto?.subtle) throw Error('Open the app or use HTTPS to verify this file.')
  return {name,size:bytes.length,base64:btoa(String.fromCharCode(...bytes)),sha256:await hash(bytes)}
}

export function importRequest({name,base64,sha256},chatId,turnId,revision){
  return {op:'import',chatId,turnId,revision,name,base64,sha256}
}

export function verifyImport(prepared,result){
  const file=result?.file
  if(!validFile(file) || file.name!==prepared.name || file.size!==prepared.size || file.sha256!==prepared.sha256)
    throw Error('Could not confirm this copy. Refresh Chat files before trying again.')
  return {name:file.name,size:file.size,sha256:file.sha256}
}

// Only request the table modules for a verified CSV or JSON preview. A
// slow load must never replace a different file or move focus back to a
// dialog the viewer already closed. The raw text works offline on its own.
export function previewTable(pre,name){
  if(!/\.(?:csv|json)$/i.test(name)) return
  let remove
  import('/table-preview.js').then(({mountTable})=>{
    if(!pre?.isConnected || !pre.closest('dialog[open]')) return
    const focused=document.activeElement===pre
    remove=mountTable(pre,name,pre.textContent)
    if(focused && pre.hidden) pre.previousElementSibling.focus({preventScroll:true})
  }).catch(()=>{if(pre) pre.hidden=false})
  return ()=>{
    pre=null
    remove?.()
    remove=null
  }
}
