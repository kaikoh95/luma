// Read-only preview of the same bounded CSV and flat records as Agent data.query.
// A failed parse always leaves the original text available to the caller.
const maxBytes=65536
const printable=s=>!(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u.test(s))
function validColumns(columns){
  return columns.length>0 && columns.length<=64 && new Set(columns).size===columns.length &&
    columns.every(c=>c.trim() && c.length<=96 && printable(c) && !['__proto__','constructor','prototype'].includes(c))
}

function csv(text){
  const source=text.replace(/\r\n?/g,'\n')
  let columns,row=[],field='',quoted=false,closed=false
  const rows=[]
  for(let i=0;i<=source.length;i++){
    const c=source[i]
    if(quoted){
      if(c===undefined) return null
      if(c!=='"') field+=c
      else if(source[i+1]==='"'){field+='"';i++}
      else{quoted=false;closed=true}
    }else if(c===',' || c==='\n' || c===undefined){
      if(c===undefined && !row.length && !field && !closed) break
      if(row.length>=64) return null
      row.push(field)
      field=''
      closed=false
      if(c===',') continue
      if(!columns){
        if(!validColumns(row)) return null
        columns=row
      }else{
        if(rows.length>=1000 || row.length!==columns.length) return null
        rows.push(row)
      }
      row=[]
    }else if(closed) return null
    else if(c==='"'){
      if(field) return null
      quoted=true
    }else field+=c
  }
  return columns?{columns,rows}:null
}

// JSON.parse rounds long integers before the user sees the table. Keep those
// files in text view and treat such CSV cells as labels rather than quantities.
const safeNumber=n=>Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))
const isRecord=value=>value!==null && typeof value==='object' && !Array.isArray(value)
function json(text){
  let records
  try{records=JSON.parse(text)}catch{return null}
  if(!Array.isArray(records) || !records.length || records.length>1000 || !records.every(isRecord)) return null
  const columns=Object.keys(records[0])
  if(!validColumns(columns)) return null
  const rows=[]
  for(const record of records){
    if(Object.keys(record).length!==columns.length) return null
    const row=[]
    for(const key of columns){
      if(!Object.hasOwn(record,key)) return null
      const value=record[key]
      if(value!==null && typeof value!=='boolean' && !safeNumber(value) &&
        !(typeof value==='string' && printable(value))) return null
      row.push(String(value??''))
    }
    rows.push(row)
  }
  // JSON.parse collapses duplicate keys, including escape-equivalent names.
  // A flat array has exactly one unquoted colon per surviving field.
  let quoted=false,fields=0
  for(let i=0;i<text.length;i++){
    if(quoted && text[i]==='\\') i++
    else if(text[i]==='"') quoted=!quoted
    else if(!quoted && text[i]===':') fields++
  }
  return fields===columns.length*rows.length?{columns,rows}:null
}

export function parseTable(name,text){
  if(typeof name!=='string' || !/\.(csv|json)$/i.test(name) || typeof text!=='string' ||
    text.length>maxBytes || !printable(text) || new TextEncoder().encode(text).length>maxBytes) return null
  const source=text.replace(/^\uFEFF/,'')
  return /\.csv$/i.test(name)?csv(source):json(source)
}

const fold=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const numeric=s=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) && safeNumber(Number(s))
const validIndex=(i,list)=>Number.isInteger(i) && i>=0 && i<list.length
const collator=new Intl.Collator(undefined,{sensitivity:'base'})

export function tableView({columns,rows},{query='',exact=false,column=-1,descending=false}={}){
  if(query.length>maxBytes) return []
  const needle=fold(query.trim())
  const indices=[]
  rows.forEach((row,i)=>{
    if(!needle || row.some(value=>exact?fold(value)===needle:fold(value).includes(needle))) indices.push(i)
  })
  if(!validIndex(column,columns)) return indices
  const numbers=indices.every(i=>!rows[i][column].trim() || numeric(rows[i][column]))
  const keys=[]
  for(const i of indices){
    const value=rows[i][column]
    keys[i]=!value.trim()?null:numbers?Number(value):value
  }
  return indices.sort((a,b)=>{
    const left=keys[a],right=keys[b]
    if(left===null || right===null) return Number(left===null)-Number(right===null)
    const order=numbers?left-right:collator.compare(left,right)
    return descending?-order:order
  })
}

// Add the shortest decimal representations exactly, rounding once for display.
// Finite doubles have exponents >= -324 and at most 16 fractional digits
// in scientific notation, so this scale stays bounded even for extreme inputs.
function units(value){
  const [digits,power]=value.toExponential().split('e')
  const [whole,fraction='']=digits.split('.')
  return BigInt(whole+fraction)*10n**BigInt(340+Number(power)-fraction.length)
}

export function columnSummary({columns,rows},indices,column){
  if(!validIndex(column,columns) || !indices.length || indices.length>rows.length) return null
  let count=0,total=0n,min=Infinity,max=-Infinity
  for(const i of indices){
    if(!validIndex(i,rows)) return null
    const text=rows[i][column]
    if(!text.trim()) continue
    if(!numeric(text)) return null
    const n=Number(text)
    total+=units(n)
    count++
    min=Math.min(min,n)
    max=Math.max(max,n)
  }
  const sum=Number(total+'e-340')
  return count && safeNumber(sum)?{count,sum,min,max,missing:indices.length-count}:null
}
