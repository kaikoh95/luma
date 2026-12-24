// Chat artifacts are virtual files in a single private, versioned record.
// A requested artifact name never forms any part of an operating system path.
import {createHash} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {groupedCode} from './pairing-code.js'

const maxBytes=64*1024, maxFiles=16
const maxImportBytes=16384
const sha=value=>createHash('sha256').update(value).digest('hex')
const invalid='Use the fields in the tool description.'
const cleanText='Use UTF-8 text without control characters.'
const redacted='[redacted]'
const check=(ok,message=invalid)=>requireThat(ok,400,message)
const object=v=>v && typeof v==='object' && !Array.isArray(v) && [Object.prototype,null].includes(Object.getPrototypeOf(v))
const printable=v=>typeof v==='string' && v.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(v)
const fieldSet=(o,keys)=>check(object(o) && Object.keys(o).every(key=>keys.includes(key)))
const range=(n,lo,hi)=>Number.isSafeInteger(n) && n>=lo && n<=hi

// Best-effort filtering at the storage boundary, including after edits. This
// tool has no mechanism for retrieving values from an environment or key store.
const labels='(?:api[_ -]?key|password|passwd|secret|client[_ -]?secret|(?:access[_ -]?|refresh[_ -]?|auth[_ -]?)?token|private[_ -]?key)'
const sensitive=new RegExp('^'+labels+'$','i')
const pairingCodes=new RegExp(groupedCode,'gi')
const assignment=new RegExp('(\\b'+labels+'["\\x27]?\\s*[:=]\\s*)("[^"\\r\\n]*"|\\x27[^\\x27\\r\\n]*\\x27|[^\\s,;&}]+)','gi')
export function redact(text){
  return text
    .replace(/-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----|$)/gi,redacted)
    .replace(/(?:luma:\/\/pair\?|https?:\/\/[^\s/?#]{1,255}\/#join=)[^\s"'<>]+/gi,redacted)
    .replace(pairingCodes,redacted)
    .replace(/\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/gi,'Bearer '+redacted)
    .replace(/\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza)[A-Za-z0-9_-]{10,}/g,redacted)
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}\b/g,redacted)
    .replace(assignment,(_,prefix,value)=>prefix+(/^["']/.test(value)?value[0]+redacted+value[0]:redacted))
}
function filename(name){
  check(typeof name==='string' && Buffer.byteLength(name)<=96 && name===name.normalize('NFC') &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(txt|md|csv|json)$/iu.test(name) && !name.includes('..') &&
    !/^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])\s*\./i.test(name) && redact(name)===name,
    'Use a short, flat .txt, .md, .csv or .json name without a path.')
  return name
}
export function safeArtifactName(name){
  try{return filename(name)}catch(error){
    if(error instanceof Problem) return undefined
    throw error
  }
}
// Validate the complete batch before admitting a turn. Only its digests enter
// the retry signature. The texts travel directly to the private workspace.
export function checkedAttachments(items){
  check(Array.isArray(items) && items.length>0 && items.length<=maxFiles,'Choose up to 16 text files.')
  const names=new Set()
  let total=0
  return items.map(file=>{
    fieldSet(file,['name','text','sha256'])
    const name=filename(file.name),key=name.toLowerCase(),{text,sha256}=file
    check(!names.has(key),'Use a different name for each file.')
    names.add(key)
    bounded(text)
    const size=Buffer.byteLength(text)
    requireThat(size<=maxImportBytes,413,'Choose a text file up to 16 KiB.')
    total+=size
    requireThat(total<=2*maxImportBytes,413,'Choose up to 32 KiB of text at a time.')
    verify({text},sha256)
    check(filterFile(name,text)===text,'Remove sensitive values before adding this file.')
    return {name,text,sha256:sha256.toLowerCase()}
  })
}
function bounded(text){
  check(typeof text==='string',cleanText)
  requireThat(Buffer.byteLength(text)<=maxBytes,413,'A file can contain up to 64 KiB of UTF-8 text.')
  check(printable(text),cleanText)
}
function verify(file,digest){
  check(typeof digest==='string' && /^[a-f0-9]{64}$/i.test(digest),'Use a SHA-256 hex digest.')
  requireThat(file && sha(file.text)===digest.toLowerCase(),409,'File digest mismatch. Read the latest version first.')
}

const malformed='Use a CSV header and equal-width rows, or a JSON array of flat records.'
const scalar=v=>v===null || typeof v==='boolean' || Number.isFinite(v) || printable(v)
const column=v=>printable(v) && v.trim() && v.length<=96 && !['__proto__','constructor','prototype'].includes(v)
// Scan a record at a time. Only data.query and column filtering need a
// named header and the smaller table limits.
function* csvRows(text,message,maxFields=maxBytes+1){
  const source=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  let row=[],field='',quoted=false,closed=false
  for(let i=0;i<=source.length;i++){
    const c=source[i]
    if(quoted){
      if(c==='"'){
        if(source[i+1]==='"'){field+='"';i++}
        else{quoted=false;closed=true}
      }else{
        check(c!==undefined,message)
        field+=c
      }
    }else if(c===',' || c==='\n' || c===undefined){
      if(c===undefined && !row.length && !field && !closed) break
      check(row.length<maxFields,message)
      row.push(field)
      field=''
      closed=false
      if(c!==','){
        yield row
        row=[]
      }
    }else if(c==='"'){
      check(!closed && !field,message)
      quoted=true
    }else{
      check(!closed,message)
      field+=c
    }
  }
}
function csv(text){
  const rows=[]
  for(const row of csvRows(text,malformed,64)){
    check(rows.length<1001,malformed)
    rows.push(row)
  }
  const [cols,...items]=rows
  check(cols?.every(column) && new Set(cols).size===cols.length && items.every(r=>r.length===cols.length),malformed)
  return {cols,items}
}

// What keeps a text from being saved under a .json or .csv name, as the name of a sentence of the contract. A
// parser's own error can quote the file, so none is passed on.
export function brokenFormat(name,text){
  const source=text.replace(/^\uFEFF/,'')
  if(/\.json$/i.test(name)){
    try{JSON.parse(source)}catch{return 'badJson'}
  }else if(/\.csv$/i.test(name)){
    try{
      let width
      for(const row of csvRows(source,malformed)){
        width??=row.length
        check(row.length===width,malformed)
      }
      check(source.trim(),malformed)
    }catch(error){
      if(error instanceof Problem) return 'badCsv'
      throw error
    }
  }
  return null
}

export const numeric=v=>Number.isFinite(v) || (typeof v==='string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v) && Number.isFinite(Number(v)))
export function encodeCsv(cols,items){
  function field(value){
    let text=String(value??'')
    if(!numeric(text) && /^(?:[\t\r\n]|\s*[=+@-])/.test(text)) text="'"+text
    return /[",\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text
  }
  return [cols,...items].map(row=>row.map(field).join(',')).join('\n')+'\n'
}
export function filterFile(name,text){
  if(/\.csv$/i.test(name)){
    try{
      const {cols,items}=csv(text)
      if(cols.some(c=>sensitive.test(c.trim()))){
        const filtered=items.map(row=>row.map((v,i)=>sensitive.test(cols[i].trim())?redacted:redact(v)))
        return encodeCsv(cols.map(redact),filtered)
      }
    }catch{ /* An unfinished table can still be edited as text. */ }
  }
  return redact(text)
}
function table(file){
  if(/\.csv$/i.test(file.name)){
    const {cols,items}=csv(file.text)
    return {cols,rows:items.map(row=>Object.fromEntries(cols.map((k,i)=>[k,row[i]])))}
  }
  check(/\.json$/i.test(file.name),malformed)
  let rows
  try{rows=JSON.parse(file.text.replace(/^\uFEFF/,''))}catch{check(false,malformed)}
  check(Array.isArray(rows) && rows.length<=1000 && rows.every(object),malformed)
  const cols=Object.keys(rows[0]||{})
  check(cols.length<=64 && cols.every(column) && rows.every(row=>Object.keys(row).length===cols.length &&
    cols.every(c=>Object.hasOwn(row,c) && scalar(row[c]))),malformed)
  return {cols,rows}
}
function aggregateValue(rows,aggregate,key){
  if(aggregate==='count') return rows.length
  const values=rows.map(row=>row[key])
  check(values.length && values.every(numeric),'Choose a nonempty numeric column.')
  const numbers=values.map(Number)
  const value=aggregate==='max'?Math.max(...numbers):aggregate==='min'?Math.min(...numbers):
    numbers.reduce((sum,n)=>sum+n,0)/(aggregate==='mean'?numbers.length:1)
  check(Number.isFinite(value),'The result exceeds the numeric range.')
  return value
}
// The checked and masked table of one file, before anything is filtered or grouped.
export function maskedTable(file){
  let {cols,rows}=table(file)
  // Decoding CSV/JSON can expose escaped values. Filter each cell before
  // grouping and page sizing so the result stays valid JSON within budget.
  for(const c of cols){
    check(redact(c)===c,malformed)
    const masked=sensitive.test(c.trim())
    for(const row of rows){
      if(masked) row[c]=redacted
      else if(typeof row[c]==='string' && row[c]) row[c]=redact(row[c])
    }
  }
  return {cols,rows}
}
// The counts and sums of a table, for all its rows or for each value of one column.
export function tableSummary({cols,rows},{aggregate,column,groupBy}){
  const known=c=>check(cols.includes(c),'Choose an existing column.')
  check(['count','sum','mean','min','max'].includes(aggregate))
  if(aggregate==='count') check(column===undefined)
  else known(column)
  if(groupBy!==undefined){
    known(groupBy)
    check(groupBy!==aggregate,'Choose a group column with a different name from the aggregate.')
    const groups=Map.groupBy(rows,row=>row[groupBy])
    rows=Array.from(groups,([group,items])=>({[groupBy]:group,[aggregate]:aggregateValue(items,aggregate,column)}))
    cols=[groupBy,aggregate]
  }else{
    rows=[{[aggregate]:aggregateValue(rows,aggregate,column)}]
    cols=[aggregate]
  }
  return {cols,rows}
}

