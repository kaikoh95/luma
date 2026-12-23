// Made-up note texts for the note baselines. The same seed gives the same bytes on every run.
export const noteFixtureNames=['note-1k','note-133k','note-266k','paragraph-100k','note-mixed']

const words=('the a of and to in on for with from over near after before under until while '+
  'river garden window letter morning evening market station bridge village harbour meadow lantern '+
  'paper table ladder basket copper timber quiet early small bright steady gentle plain narrow '+
  'walked carried opened measured painted gathered waited returned counted folded mended watched').split(' ')

// mulberry32
function random(seed){
  return below=>{
    seed=(seed+0x6D2B79F5)|0
    let n=Math.imul(seed^(seed>>>15),1|seed)
    n=(n+Math.imul(n^(n>>>7),61|n))^n
    return Math.floor((n^(n>>>14))>>>0)%below
  }
}

// One paragraph of exactly `length` characters: letters, single spaces and full stops.
function paragraph(next,length){
  let out='',sentence=0
  while(true){
    let word=words[next(words.length)]
    if(!sentence) word=word[0].toUpperCase()+word.slice(1)
    if(out.length+word.length+3>length) break
    sentence++
    const stop=sentence>=6+next(10)
    out+=(out?' ':'')+word+(stop?'.':'')
    if(stop) sentence=0
  }
  if(out.endsWith('.')) out=out.slice(0,-1)
  // Lengthen the last word so that the closing full stop lands on the exact length.
  return out+'s'.repeat(length-1-out.length)+'.'
}

function prose(seed,length){
  const next=random(seed),lines=[]
  let left=length
  while(left>381){
    const size=80+next(221)
    lines.push(paragraph(next,size))
    left-=size+1
  }
  if(left>300){
    const first=Math.floor((left-1)/2)
    lines.push(paragraph(next,first))
    left-=first+1
  }
  lines.push(paragraph(next,left))
  return lines.join('\n')
}

// The end of the line in `ends` closest to the middle of a text of this length.
const nearest=(ends,length)=>ends.reduce((best,end)=>Math.abs(end-length/2)<Math.abs(best-length/2)?end:best)

function lineEnds(text){
  const ends=[]
  for(let end=text.indexOf('\n');end>=0;end=text.indexOf('\n',end+1)) ends.push(end)
  return ends
}

const diagrams=[
  ['```luma-diagram','canvas 960 600','A human 105 128 258 139 "Owner"','B human 540 128 258 139 "Reviewer"','```'],
  ['```luma-diagram','canvas 960 600','A human 120 340 258 139 "Writer"','B human 560 340 258 139 "Reader"','```']
]

const unicode=[
  'Crème brûlée at the café was naïve but très agréable, señor.',
  'Meeting notes in two scripts: 今天天气很好，我们在河边散步。',
  'こんにちは、朝の市場はとても静かです。 한국어 메모도 있습니다.',
  'Packed for the trip 🧳 and the weather looks kind ☀️🌿.'
]

function mixed(seed){
  const next=random(seed),lines=[],prosePlaces=[]
  const short=()=>paragraph(next,30+next(40))
  const add=(...more)=>lines.push(...more,'')
  const plain=()=>{
    prosePlaces.push(lines.length)
    add(paragraph(next,80+next(221)))
  }
  let size=0,round=0,diagram=0
  while(size<19500){
    plain()
    plain()
    add(...[0,1,2].map(()=>'- '+short()))
    add(unicode[round%unicode.length])
    add(...[1,2,3].map(n=>n+'. '+short()))
    add('- [ ] '+short(),'- [x] '+short())
    if(round%3===1) add('```js','const total = '+next(1000),'console.log(total)','```')
    size=lines.reduce((sum,line)=>sum+line.length+1,0)
    if(diagram<2 && size>6000*(diagram+1)) add(...diagrams[diagram++])
    round++
  }
  plain()
  lines.pop()

  // Offsets are counted with one character per line ending, as the editor holds the text.
  let offset=0
  const ends=lines.map(line=>(offset+=line.length+1)-1)
  const middle=nearest(prosePlaces.map(place=>ends[place]),offset-1)
  const text=lines.map((line,i)=>i===lines.length-1?line:line+(i%3===0?'\r\n':'\n')).join('')
  return {text,middle}
}

function build(name){
  if(name==='note-1k') return {text:prose(1,1000)}
  if(name==='note-133k') return {text:prose(2,132911)}
  if(name==='note-266k'){
    const half=prose(2,132911)
    return {text:half+'\n'+half.slice(0,-1)}
  }
  if(name==='paragraph-100k') return {text:paragraph(random(3),100_000),middle:50_000}
  if(name==='note-mixed') return mixed(4)
  throw new Error('Unknown note fixture: '+name)
}

export function noteFixture(name){
  const {text,middle=nearest(lineEnds(text),text.length)}=build(name)
  return {name,text,characters:text.length,lines:text.split(/\r\n?|\n/).length,middle,recording:name==='note-mixed'}
}
