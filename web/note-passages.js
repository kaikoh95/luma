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
