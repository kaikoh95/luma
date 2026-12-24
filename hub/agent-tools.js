// Chat artifacts are virtual files in a single private, versioned record.
// A requested artifact name never forms any part of an operating system path.
import {createHash,randomUUID} from 'node:crypto'
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,opendirSync,
  readSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setImmediate as yieldLoop} from 'node:timers/promises'
import {Problem,requireThat} from './core.js'
import {resultPage} from './agent-results.js'
import {groupedCode} from './pairing-code.js'

const maxBytes=64*1024, chatBytes=4*maxBytes, maxFiles=16, maxPreview=4096
const maxImportBytes=16384
// Allow a canonical base64 file (21,848 characters) plus the import fields.
export const importBodyLimit=23040
const sha=value=>createHash('sha256').update(value).digest('hex')
const invalid='Use the fields in the tool description.'
const privateStore='This chat workspace is unavailable. Check local storage.'
const cleanText='Use UTF-8 text without control characters.'
const redacted='[redacted]'
const check=(ok,message=invalid)=>requireThat(ok,400,message)
const object=v=>v && typeof v==='object' && !Array.isArray(v) && [Object.prototype,null].includes(Object.getPrototypeOf(v))
const printable=v=>typeof v==='string' && v.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(v)
const fieldSet=(o,keys)=>check(object(o) && Object.keys(o).every(key=>keys.includes(key)))
const range=(n,lo,hi)=>Number.isSafeInteger(n) && n>=lo && n<=hi
const stop=signal=>requireThat(!signal?.aborted,409,'The tool was stopped.')
const catalog=Object.freeze([
  ['files.list','List files','{offset?} List this chat’s artifacts with UTF-8 byte counts and SHA-256 digests. Use nextOffset for more files.'],
  ['files.write','Save text','{name,text,sha256?} Create a flat .txt, .md, .json or .csv file up to 64 KiB. Supply the current digest to overwrite. Recognized credentials are redacted.'],
  ['files.edit','Edit text','{name,find,replace,sha256?} Replace exactly one literal match. Optional digest checks the version.'],
  ['files.read','Read text','{name,offset?,limit?} Read up to 4096 UTF-16 units from a zero-based offset.'],
  ['files.search','Search files','{query,name?,offset?} Find literal text ignoring case in one or all files. One excerpt per matching line. Use nextOffset for more matches.'],
  ['files.verify','Verify file','{name,sha256} Match the saved UTF-8 bytes against a SHA-256 hex digest.'],
  ['math.calculate','Calculate','{expression} Evaluate decimal arithmetic with parentheses, + - * / % (remainder) and ^ (power).'],
  ['data.query','Query a table','{name,select?:string[],where?:{column,equals},sort?:string,descending?:boolean,limit?:number,aggregate?:count|sum|mean|min|max,column?:string,groupBy?:string,offset?:number,saveAs?:string} Filter flat JSON or CSV rows by exact value, sort, limit, then select or aggregate. Optional groupBy with aggregate. Supply column except for count. Page with nextOffset or save all results as new .csv or .json without offset.']
].map(([id,name,description])=>Object.freeze({id,name,description})))

// Best-effort filtering at the storage boundary, including after edits. This
// tool has no mechanism for retrieving values from an environment or key store.
const labels='(?:api[_ -]?key|password|passwd|secret|client[_ -]?secret|(?:access[_ -]?|refresh[_ -]?|auth[_ -]?)?token|private[_ -]?key)'
const sensitive=new RegExp('^'+labels+'$','i')
const pairingCodes=new RegExp(groupedCode,'gi')
const assignment=new RegExp('(\\b'+labels+'["\\x27]?\\s*[:=]\\s*)("[^"\\r\\n]*"|\\x27[^\\x27\\r\\n]*\\x27|[^\\s,;&}]+)','gi')
function redact(text){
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
const metadata=({name,text})=>({name,size:Buffer.byteLength(text),sha256:sha(text)})
function item(files,name){
  const found=files.get(filename(name))
  requireThat(found,404,'No such file in this chat.')
  return found
}
function verify(file,digest){
  check(typeof digest==='string' && /^[a-f0-9]{64}$/i.test(digest),'Use a SHA-256 hex digest.')
  requireThat(file && sha(file.text)===digest.toLowerCase(),409,'File digest mismatch. Read the latest version first.')
}
function put(files,name,text,digest){
  filename(name)
  const previous=files.get(name)
  if(digest!==undefined) verify(previous,digest)
  else requireThat(!previous,409,'This file exists. Use its current SHA-256 digest to overwrite it.')
  bounded(text)
  const filtered=filterFile(name,text)
  bounded(filtered)
  const file={name,text:filtered}
  files.set(name,file)
  requireThat(files.size<=maxFiles && [...files.values()].reduce((sum,f)=>sum+Buffer.byteLength(f.text),0)<=chatBytes,
    413,'Each chat can hold 16 files and 256 KiB of text.')
  const artifact=metadata(file)
  return {artifact,text:'Saved '+name+' · '+artifact.size+' bytes · SHA-256 '+artifact.sha256+
    (filtered!==text?' · Sensitive values were redacted.':'')}
}
function importedText(base64,sha256){
  const large='Choose a text file up to 16 KiB.'
  check(typeof base64==='string','Choose a text file.')
  requireThat(base64.length<=4*Math.ceil(maxImportBytes/3),413,large)
  const bytes=Buffer.from(base64,'base64')
  check(bytes.toString('base64')===base64,'Invalid file encoding.')
  requireThat(bytes.length<=maxImportBytes,413,large)
  check(typeof sha256==='string' && /^[a-f0-9]{64}$/i.test(sha256),'Provide a SHA-256 digest.')
  requireThat(sha(bytes)===sha256.toLowerCase(),409,'File digest mismatch. Select the file again.')
  // Preserve a leading BOM, CRLF and the precise bytes the sender verified.
  try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch{throw new Problem(400,cleanText)}
}
function identity({self,chatId}={}){
  check(typeof self==='string' && /^[\w-]{1,96}$/.test(self) && typeof chatId==='string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(chatId),'Choose a valid chat.')
  return sha(self).slice(0,32)+'-'+sha(JSON.stringify([self,chatId]))
}

const inspect=path=>lstatSync(path,{bigint:true,throwIfNoEntry:false})
const same=(a,b)=>a && b && a.dev===b.dev && a.ino===b.ino
const validFile=st=>st?.isFile() && st.nlink===1n && st.size<=BigInt(chatBytes*2+8192)
const safe=ok=>requireThat(ok,503,privateStore)
const recordName=/^[0-9a-f]{32}-[0-9a-f]{64}\.json$/
function storage(dir){
  const base=resolve(dir),root=join(base,'agent-workspaces')
  let parent,folder
  function directory(create=false){
    const current=inspect(base)
    safe(current?.isDirectory() && (!parent || same(parent,current)))
    parent=current
    let st=inspect(root)
    if(!st && create && !folder){
      mkdirSync(root,{mode:0o700})
      st=inspect(root)
    }
    if(!st && !folder) return false
    safe(st?.isDirectory() && (!folder || same(folder,st)))
    folder=st
    return true
  }
  function quota(key){
    let sender=0,total=0,entries=0
    const handle=opendirSync(root)
    try{
      for(let entry;(entry=handle.readSync());){
        safe(++entries<=1024)
        if(!recordName.test(entry.name)) continue
        total++
        if(entry.name.startsWith(key.slice(0,33))) sender++
      }
    }finally{handle.closeSync()}
    requireThat(sender<64 && total<256,413,'Workspace limit reached. Remove an older chat first.')
  }
  function load(key){
    const files=new Map(),path=join(root,key+'.json')
    const before=directory()?inspect(path):undefined
    if(before){
      safe(validFile(before))
      const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0))
      try{
        const opened=fstatSync(fd,{bigint:true})
        safe(validFile(opened) && same(before,opened))
        const data=Buffer.alloc(Number(opened.size)+1)
        let length=0
        while(length<data.length){
          const n=readSync(fd,data,length,data.length-length,length)
          if(!n) break
          length+=n
        }
        safe(length===data.length-1)
        const row=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(data.subarray(0,length)))
        safe(row.version===1 && row.key===key && Array.isArray(row.files) && row.files.length<=maxFiles)
        let bytes=0
        for(const {name,text} of row.files){
          bounded(text)
          bytes+=Buffer.byteLength(text)
          safe(!files.has(filename(name)) && bytes<=chatBytes && filterFile(name,text)===text)
          files.set(name,{name,text})
        }
      }finally{closeSync(fd)}
    }
    function unchanged(){
      directory(true)
      const st=inspect(path)
      safe(!st || validFile(st))
      requireThat(before?same(before,st) && st.ctimeNs===before.ctimeNs:!st,409,'Workspace changed. Refresh first.')
    }
    function commit(signal,validate){
      unchanged()
      if(!before) quota(key)
      const tmp=join(root,randomUUID()+'.tmp')
      const fd=openSync(tmp,'wx',0o600)
      let staged
      try{
        try{
          staged=fstatSync(fd,{bigint:true})
          writeFileSync(fd,JSON.stringify({version:1,key,files:[...files.values()]}))
          fsyncSync(fd)
        }finally{closeSync(fd)}
        stop(signal)
        unchanged()
        const latest=inspect(tmp)
        safe(validFile(latest) && same(staged,latest))
        validate?.()
        renameSync(tmp,path)
      }finally{
        try{if(directory() && same(staged,inspect(tmp))) unlinkSync(tmp)}catch{}
      }
    }
    function forget(){
      if(before){unchanged();unlinkSync(path)}
    }
    return {files,commit,forget}
  }
  return load
}

// Small recursive descent grammar. There are no variables, functions, string
// operands or evaluation of host-language code.
function calculate(expression){
  const help='Use finite numbers, parentheses and arithmetic operators only.'
  check(typeof expression==='string' && expression.length<=256,help)
  const tokens=expression.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\S/g)||[]
  let i=0
  function finite(n){check(Number.isFinite(n),help);return n}
  function unary(){
    const token=tokens[i++]
    if(token==='-' || token==='+') return (token==='-'?-1:1)*unary()
    let value
    if(token==='('){
      value=sum()
      check(tokens[i++]===')',help)
    }else value=finite(Number(token))
    if(tokens[i]==='^'){i++;value=finite(value**unary())}
    return value
  }
  function product(){
    let result=unary()
    while(['*','/','%'].includes(tokens[i])){
      const op=tokens[i++],value=unary()
      result=finite(op==='*'?result*value:op==='/'?result/value:result%value)
    }
    return result
  }
  function sum(){
    let result=product()
    while(['+','-'].includes(tokens[i])) result=finite(result+(tokens[i++]==='+'?1:-1)*product())
    return result
  }
  const result=sum()
  check(i===tokens.length,help)
  return String(result)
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

// Check the saved bytes, including any redactions. Never pass a parser's
// error to the caller because it can contain excerpts of the file.
export function validateSavedFormat(name,text){
  const format=typeof name==='string' && /\.(json|csv)$/i.exec(name.slice(-5))?.[1].toLowerCase()
  if(!format) return null
  bounded(text)
  if(format==='json'){
    try{JSON.parse(text.replace(/^\uFEFF/,''))}
    catch{throw new Problem(400,'Save one complete JSON value. Check quotes, brackets and trailing commas.')}
  }else{
    const message='Save at least one CSV row with equal field counts. Quote fields containing commas or line breaks and double any embedded quotes.'
    check(text.trim().length>0,message)
    let width
    for(const row of csvRows(text,message)){
      width??=row.length
      check(row.length===width,message)
    }
  }
  return format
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
function query(files,input,budget){
  fieldSet(input,['name','select','where','sort','descending','limit','aggregate','column','groupBy','offset','saveAs'])
  const {where,sort,descending=false,limit=1000,aggregate,column:key,groupBy,offset,saveAs}=input
  check(offset===undefined || (budget!==undefined && saveAs===undefined),'Use offset only when paging a preview.')
  let {cols,rows}=maskedTable(item(files,input.name))
  const known=c=>check(cols.includes(c),'Choose an existing column.')
  check(range(limit,1,1000) && typeof descending==='boolean' && (sort!==undefined || !descending))
  if(where!==undefined){
    fieldSet(where,['column','equals'])
    known(where.column)
    check(scalar(where.equals))
    rows=rows.filter(row=>row[where.column]===where.equals)
  }
  if(sort!==undefined){
    known(sort)
    const number=rows.every(r=>numeric(r[sort]))
    rows.sort((a,b)=>{
      const left=number?Number(a[sort]):String(a[sort]),right=number?Number(b[sort]):String(b[sort])
      return (descending?-1:1)*(left<right?-1:left>right?1:0)
    })
  }
  rows=rows.slice(0,limit)
  if(aggregate!==undefined){
    check(input.select===undefined)
    ;({cols,rows}=tableSummary({cols,rows},{aggregate,column:key,groupBy}))
  }else{
    check(key===undefined && groupBy===undefined)
    if(input.select!==undefined){
      const selected=input.select
      check(Array.isArray(selected) && range(selected.length,1,64) && new Set(selected).size===selected.length)
      for(const c of selected) known(c)
      cols=selected
      rows=rows.map(row=>Object.fromEntries(cols.map(c=>[c,row[c]])))
    }
  }
  if(saveAs===undefined && budget!==undefined) return resultPage('rows',rows,offset,budget)
  const output=JSON.stringify(rows)
  if(saveAs!==undefined){
    check(/\.(csv|json)$/i.test(filename(saveAs)),'Save a new .csv or .json file.')
    const data=/\.csv$/i.test(saveAs)?encodeCsv(cols,rows.map(r=>cols.map(k=>r[k]))):output
    return put(files,saveAs,data)
  }
  check(output.length<=maxPreview,'Result too long. Limit the rows, select fewer columns or supply saveAs.')
  return {text:redact(output)}
}

function ordered(files){
  return [...files.keys()].sort().map(name=>files.get(name))
}
// Count matching lines without building an array of every line or snippet.
// Match in the original text so case folding cannot move the excerpt.
function* matchingLines(files,query){
  const phrase=new RegExp(query.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&'),'iu')
  for(const {name,text} of files){
    const separator=/\r\n?|\n/g
    let start=0,line=1
    while(start<text.length){
      const end=separator.exec(text)
      const value=text.slice(start,end?.index)
      const at=value.search(phrase)
      if(at!==-1) yield {name,line,value,at}
      if(!end) break
      start=separator.lastIndex
      line++
    }
  }
}
function fileExcerpt({name,line,value,at}){
  const start=Math.max(0,at-20)
  const snippet=value.slice(start,start+160).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'')
  return {name,line,snippet}
}
function execute(files,id,input,budget){
  check(object(input))
  const {name,sha256}=input
  switch(id){
    case 'files.list':
      fieldSet(input,budget?['offset']:[])
      if(budget) return resultPage('files',ordered(files),input.offset,budget,metadata)
      return {text:JSON.stringify(ordered(files).map(metadata))}
    case 'files.write':
      fieldSet(input,['name','text','sha256'])
      return put(files,name,input.text,sha256)
    case 'files.edit': {
      fieldSet(input,['name','find','replace','sha256'])
      const file=item(files,name),{find,replace}=input
      if(sha256!==undefined) verify(file,sha256)
      bounded(find)
      bounded(replace)
      check(find.length>0)
      const index=file.text.indexOf(find)
      requireThat(index!==-1 && index===file.text.lastIndexOf(find),409,'Choose one unique, exact text match.')
      return put(files,name,file.text.slice(0,index)+replace+file.text.slice(index+find.length),sha(file.text))
    }
    case 'files.verify': {
      fieldSet(input,['name','sha256'])
      const file=item(files,name)
      verify(file,sha256)
      const artifact=metadata(file)
      return {text:'Verified '+name+' · SHA-256 '+artifact.sha256,artifact}
    }
    case 'files.read': {
      fieldSet(input,['name','offset','limit'])
      const file=item(files,name),{offset=0,limit=maxPreview}=input
      check(range(offset,0,file.text.length) && range(limit,1,maxPreview) && !/[\udc00-\udfff]/.test(file.text[offset]))
      let text=file.text.slice(offset,offset+limit)
      if(!text.isWellFormed()) text=text.slice(0,-1)
      check(text.length || file.text.length===offset,'Increase the limit to read a complete character.')
      return {text,artifact:metadata(file)}
    }
    case 'files.search': {
      fieldSet(input,budget?['query','name','offset']:['query','name'])
      check(printable(input.query) && input.query.trim() && input.query.length<=128 && !/[\r\n]/.test(input.query))
      const lines=matchingLines(name===undefined?ordered(files):[item(files,name)],input.query)
      if(budget) return resultPage('matches',lines,input.offset,budget,fileExcerpt)
      const matches=[]
      for(const hit of lines){
        matches.push(fileExcerpt(hit))
        if(matches.length>20 || JSON.stringify(matches).length>maxPreview) return {text:JSON.stringify(matches.slice(0,-1))}
      }
      return {text:JSON.stringify(matches)}
    }
    case 'math.calculate':
      fieldSet(input,['expression'])
      return {text:calculate(input.expression)}
    case 'data.query': return query(files,input,budget)
    default: check(false,'Choose a supported tool.')
  }
}

export function agentTools(dir){
  const load=storage(dir),queue=new Map()
  // Keep mutations and forget ordered across a yield. Other chats can proceed
  // independently. Recheck cancellation before committing a staged change.
  async function access(context,signal,call,validate){
    check(object(context))
    const key=identity(context)
    const pending=(queue.get(key)||Promise.resolve()).then(async()=>{
      stop(signal)
      try{
        validate?.()
        const workspace=load(key)
        const result=call(workspace)
        if(result?.changed){
          await yieldLoop()
          stop(signal)
          validate?.()
          workspace.commit(signal,validate)
        }
        return result?.value
      }catch(error){
        if(error instanceof Problem) throw error
        throw new Problem(503,privateStore)
      }
    })
    const settled=pending.then(()=>{},()=>{})
    queue.set(key,settled)
    try{return await pending}finally{if(queue.get(key)===settled) queue.delete(key)}
  }
  return {
    catalog,
    async run(context,id,input,{signal,verifyFormat=false,budget}={}){
      return access(context,signal,({files})=>{
        const value=execute(files,id,input,budget===1250 || budget===5200?budget:undefined)
        const changed=id==='files.write' || id==='files.edit' || (id==='data.query' && !!value.artifact)
        if(changed && verifyFormat===true){
          const {name}=value.artifact
          validateSavedFormat(name,files.get(name).text)
        }
        return {value,changed}
      })
    },
    // An explicit owner upload is create-only and is never a model tool.
    async importFile(context,{name,base64,sha256},validate){
      const text=importedText(base64,sha256)
      const [artifact]=await this.attach(context,[{name,text}],null,validate)
      return artifact
    },
    async attach(context,items,signal,validate){
      check(typeof validate==='function')
      return access(context,signal,({files})=>{
        const value=items.map(({name,text})=>{
          const folded=filename(name).toLowerCase()
          requireThat(![...files.keys()].some(existing=>existing.toLowerCase()===folded),
            409,'That file already exists. Choose another name.')
          const {artifact}=put(files,name,text)
          check(files.get(name).text===text,'Remove sensitive values before adding this file.')
          return artifact
        })
        return {value,changed:true}
      },validate)
    },
    async files(context){return access(context,null,({files})=>({value:ordered(files).map(metadata)}))},
    async read(context,name){return access(context,null,({files})=>({value:item(files,name).text}))},
    async forget(context){await access(context,null,({forget})=>forget())}
  }
}
