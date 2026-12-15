// Original textarea offsets. Each end is exclusive and is the next start.
// Balance the remaining pages so even a transcript just over the limit
// leaves room for a useful second passage.
const limit=4500
const newline=/[\r\n\u2028\u2029]/
const closing=/[\p{Pe}\p{Pf}"']/u
const turn=/^[ \t]*(?:[\[(]?\d{1,3}:\d{2}|[\p{L}\p{N}][\p{L}\p{N}\p{M} .'’_()-]{0,60}(?:[:：]|[ \t][–—]))/u

function priority(text,at){
  const previous=text[at-1]
  if(newline.test(previous)){
    if(previous==='\r' && text[at]==='\n') return 0
    let i=at-(previous==='\n' && text[at-2]==='\r'?2:1)
    while(text[i-1]===' ' || text[i-1]==='\t') i--
    if(previous==='\u2029' || newline.test(text[i-1])) return 5
    return turn.test(text.slice(at,at+96))?4:3
  }
  if(/\s/.test(text[at]) || closing.test(text[at]) && !/\s/.test(previous)) return 0
  // Keep the closing quote and the separating whitespace with the sentence.
  let end=at
  while(/\s/.test(text[end-1]) && !newline.test(text[end-1])) end--
  let i=end
  while(i>end-6 && closing.test(text[i-1])) i--
  const stop=text[i-1]
  if(/[。！？؟۔।॥…]/.test(stop) || end<at && /[.!?]/.test(stop)) return 2
  return end<at || /[，、；]/.test(stop)?1:0
}

// Older browsers without Intl.Segmenter still keep common clusters together.
// Scan only the current window, including a lookahead past the hard cap.
function fallback(text,start,at){
  const window=text.slice(start,start+limit+2)
  for(const part of window.matchAll(/\r\n|(?:\p{Regional_Indicator}{2}|.)(?:[\p{M}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]|\u200d.)*/gsu)){
    if(start+part.index+part[0].length>at) return {index:start+part.index,segment:part[0]}
  }
}

function boundary(text,segments,start,at){
  const {index,segment}=segments?.containing?.(at) ?? fallback(text,start,at)
  if(index===at) return at
  const next=index+segment.length
  if(next<=start+limit && (index<=start || next-at<at-index)) return next
  if(index>start && segment.length<=limit) return index
  // One pathological grapheme can itself exceed the note limit. Preserve all
  // code points and still make progress, even inside a very long mark run.
  return /[\uD800-\uDBFF]/.test(text[at-1]) && /[\uDC00-\uDFFF]/.test(text[at])?at-1:at
}

export function passages(text){
  if(typeof text!=='string') throw new TypeError('Expected transcript text.')
  if(text.length<=limit) return text.length?[{start:0,end:text.length}]:[]
  const segments=typeof Intl.Segmenter==='function'?
    new Intl.Segmenter('und',{granularity:'grapheme'}).segment(text):null
  const pages=[]
  let start=0
  while(text.length-start>limit){
    const remaining=text.length-start
    const size=Math.round(remaining/Math.ceil(remaining/limit))
    const target=start+size,ceiling=Math.min(start+limit,text.length-900)
    let cut=target,rank=0
    for(let i=start+Math.floor(size*0.8);i<=ceiling;i++){
      const candidate=priority(text,i)
      if(candidate>rank || candidate===rank && Math.abs(i-target)<Math.abs(cut-target)){
        cut=i
        rank=candidate
      }
    }
    const end=boundary(text,segments,start,cut)
    pages.push({start,end})
    start=end
  }
  pages.push({start,end:text.length})
  return pages
}

// Imports are text-only. Use the supplied speaker labels and clocks, never
// infer a speaker from identifiers, word order or a list of participants.
export const transcriptLimit=160000
const maxFile=2*1024*1024
const tooLong='The transcript limit is 160,000 characters. Nothing was added.'
const invalidText=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/u
const badCaptions='Check the caption times and cue text, or paste the transcript as plain text.'
const badJSON='Use a JSON array or a segments or utterances list with text, optional speaker and optional start and end times in seconds.'
const clockPattern=/^(?:(\d{1,5}):)?([0-5]\d):([0-5]\d)(?:[.,](\d{1,3}))?$/

function clockMs(value){
  const match=clockPattern.exec(value)
  if(!match) return NaN
  const [,h=0,m,s,fraction='']=match
  return ((+h*60 + +m)*60 + +s)*1000 + Number(fraction.padEnd(3,'0'))
}
function speakerLabel(value){
  const name=String(value).trim()
  return name?name+(/[:：]$/.test(name)?' ':': '):''
}
// Decode caption escapes only after interpreting the source's cue tags.
// Leave unrecognised markup as literal text. Never use an HTML parser.
function captionText(body){
  const entities={amp:'&',lt:'<',gt:'>',nbsp:'\u00a0',quot:'"',apos:"'"}
  return body.replace(/<([^<>\n]{1,512})>/g,(all,tag,at)=>{
    const label=/^v(?:\.[^. \t]+)*[ \t]+(.+)$/i.exec(tag)
    if(label) return (at && body[at-1]!=='\n'?'\n':'')+speakerLabel(label[1])
    if(!Number.isNaN(clockMs(tag))) return '['+tag+']'
    if(/^br\s*\/?$/i.test(tag)) return '\n'
    return /^\/?(?:v|c|i|b|u|ruby|rt|lang|font)(?:[. \t].*)?$/i.test(tag)?'':all
  }).replace(/&(amp|lt|gt|nbsp|quot|apos);/g,(_,key)=>entities[key]).trim()
}
function captions(raw,add){
  const blocks=raw.trim().split(/\n[ \t]*\n/)
  for(const [i,block] of blocks.entries()){
    const lines=block.trim().split('\n')
    if(!i && /^WEBVTT(?:[ \t]|$)/.test(lines[0])){
      lines.shift()
      if(!lines.some(line=>line.includes('-->'))) continue
    }
    if(!lines[0] || /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(lines[0])) continue
    // Cue identifiers (including SRT counters) are not speaker identities.
    const k=lines[0].includes('-->')?0:1
    const timing=/^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+.*)?$/.exec(lines[k]?.trim())
    if(!timing || !(clockMs(timing[2])>=clockMs(timing[1]))) throw Error(badCaptions)
    const body=lines.slice(k+1).join('\n')
    if(/(?:^|\n)[ \t]*\d[\d:.,]{1,20}[ \t]+-->/.test(body)) throw Error(badCaptions)
    const words=captionText(body)
    if(!words) throw Error(badCaptions)
    add('['+timing[1]+' – '+timing[2]+'] '+words)
  }
}

function segmentTime(segment,key){
  const millis=segment[key+'_ms'],seconds=segment[key]
  if(millis==null && seconds==null) return null
  if(millis!=null && seconds!=null) throw Error(badJSON)
  const value=millis??seconds
  if(typeof value==='string' && Number.isFinite(clockMs(value))) return value
  if(typeof value!=='number' && !(typeof value==='string' && /^\d+(?:\.\d+)?$/.test(value))) throw Error(badJSON)
  const ms=Math.round(Number(value)*(millis!=null?1:1000))
  if(value<0 || !Number.isSafeInteger(ms) || ms>=360000000000) throw Error(badJSON)
  const two=n=>String(Math.floor(n)).padStart(2,'0')
  return [two(ms/3600000),two(ms/60000%60),two(ms/1000%60)].join(':')+(ms%1000?'.'+String(ms%1000).padStart(3,'0'):'')
}
function segments(raw,add){
  let data
  try{data=JSON.parse(raw)}catch{throw Error(badJSON)}
  const rows=Array.isArray(data)?data:data?.segments??data?.utterances
  if(!Array.isArray(rows) || !rows.length) throw Error(badJSON)
  for(const row of rows){
    const words=row?.text??row?.transcript
    if(typeof words!=='string' || !words.trim()) throw Error(badJSON)
    const who=row.speaker??row.speaker_label??row.speaker_id??''
    if(typeof who!=='string' && !Number.isSafeInteger(who) || /[\r\n]/.test(who)) throw Error(badJSON)
    const start=segmentTime(row,'start'),end=segmentTime(row,'end')
    if(end && (!start || clockMs(end)<clockMs(start))) throw Error(badJSON)
    const when=start?'['+start+(end?' – '+end:'')+'] ':''
    add(when+speakerLabel(who)+words.trim().replace(/\r\n?/g,'\n'))
  }
}
export async function importTranscript(file){
  const kind=/\.(txt|vtt|srt|json)$/i.exec(file?.name)?.[1].toLowerCase()
  if(!kind) throw Error('Choose a TXT, VTT, SRT or JSON transcript.')
  if(file.size>maxFile) throw Error('Choose a transcript of 2 MiB or less.')
  let raw
  try{raw=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n')}
  catch{throw Error('Couldn’t read the file. Choose a UTF-8 text export.')}
  if(invalidText.test(raw)) throw Error('Choose a plain UTF-8 transcript without binary data.')
  const lines=[]
  let length=0
  function add(line){
    length+=line.length+(lines.length?1:0)
    if(length>transcriptLimit) throw Error(tooLong)
    if(invalidText.test(line)) throw Error('Check the text and speaker labels in the transcript.')
    lines.push(line)
  }
  if(kind==='txt') add(raw)
  else if(kind==='json') segments(raw,add)
  else captions(raw,add)
  const result=lines.join('\n')
  if(!result.trim()) throw Error('No transcript text was found in this file.')
  return result
}
