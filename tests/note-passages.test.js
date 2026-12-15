import test from 'node:test'
import assert from 'node:assert/strict'
import {passages,importTranscript} from '../web/note-passages.js'

const graphemes=new Intl.Segmenter('und',{granularity:'grapheme'})
function verify(text,{whole=true}={}){
  const rows=passages(text)
  const segments=whole && graphemes.segment(text)
  let cursor=0
  for(const {start,end} of rows){
    assert.equal(start,cursor)
    assert.ok(Number.isInteger(end) && end>start && end<=text.length && end-start<=4500)
    assert.ok(text.slice(start,end).isWellFormed())
    if(whole && start) assert.equal(segments.containing(start).index,start,'cut within a grapheme')
    cursor=end
  }
  assert.equal(cursor,text.length)
  assert.equal(rows.map(({start,end})=>text.slice(start,end)).join(''),text)
  return rows
}

test('original UTF-16 slices preserve whitespace, empty input and exact capacity',()=>{
  assert.deepEqual(verify(''),[])
  for(const source of [' \t\n\n','😊\r\nカフェ\u0301','a'.repeat(4498)+'🪴']){
    assert.deepEqual(verify(source),[{start:0,end:source.length}])
  }
  assert.throws(()=>passages(null),TypeError)
  for(const length of [4501,4502,8999,9000,9001,13501]){
    const rows=verify('字'.repeat(length))
    assert.equal(rows.length,Math.ceil(length/4500))
    assert.ok(rows.every(row=>row.end-row.start>2000))
  }
})

test('prefer paragraphs, then timestamp or speaker turns, before other nearby breaks',()=>{
  const pad=s=>s.padEnd(8000,'z')
  for(const sep of ['\r\n \t\r\n','\n\n','\r\r','\u2029']){
    const paragraph='a'.repeat(3520)+sep
    assert.equal(verify(pad(paragraph+'b'.repeat(410)+'\n[00:12] Next. '))[0].end,paragraph.length)
  }
  for(const turn of ['[00:42] Check this.', '1:02:03.123 Next.', '(13:22) Confirm.', 'Mira Chen: Water',
    '  Speaker 2: Room', '  王小月：地图','André – Fermer']){
    const first='a'.repeat(3680)+'\r\n'
    const source=pad((first+turn).padEnd(3999,'w')+'\nordinary line')
    assert.equal(verify(source)[0].end,first.length,turn)
  }
  const line='a'.repeat(3690)+'\n'
  assert.equal(verify(pad(line+'b'.repeat(298)+'. End. '))[0].end,line.length)
})

test('sentence punctuation keeps quotes and spaces, with word boundaries before hard cuts',()=>{
  for(const stop of ['.”  ','? ', '！', '。」', '؟', '।']){
    const prefix='字'.repeat(3620)+stop
    const raw=(prefix+'次'.repeat(310)+' word').padEnd(8000,'z')
    assert.equal(verify(raw)[0].end,prefix.length)
  }
  assert.equal(verify(('a'.repeat(3999)+'。」次').padEnd(8000,'字'))[0].end,4001)
  const prefix='字'.repeat(3710)+'\t '
  assert.equal(verify((prefix+'a'.repeat(270)+'3.14159').padEnd(8000,'x'))[0].end,prefix.length)
})

test('hard cuts protect surrogate pairs, joined emoji, flags, marks and CRLF with or without Segmenter',()=>{
  const check=()=>{
    for(const cluster of ['🎙️','g\u0301','🇸🇬','🧑🏾‍💻','👩‍👧‍👧','1️⃣','\r\n']){
      for(let skip=1;skip<cluster.length;skip++){
        const raw=('a'.repeat(2251-skip)+cluster).padEnd(4502,'z')
        assert.equal(verify(raw).length,2)
      }
    }
  }
  check()
  const original=Intl.Segmenter
  try{Intl.Segmenter=undefined;check()}finally{Intl.Segmenter=original}
})

test('long transcripts remain contiguous, deterministic and bounded even with dense separators',()=>{
  const length=160000
  for(const phrase of ['[02:01] Name: Ask again.\n\n','語。\n','\r\n',' ','.', '🧑🏽‍💻','🇸🇬','a'.repeat(3700)+'\n\n']){
    const raw=phrase.repeat(Math.floor(length/phrase.length)).padEnd(length,'x')
    const rows=verify(raw)
    assert.ok(rows.length>=36 && rows.length<=46)
    assert.ok(rows.every(p=>p.end-p.start>=900))
    assert.deepEqual(passages(raw),rows)
  }
  // A single grapheme can exceed the editor limit. Keep every code point.
  const huge='x'+'\u0301'.repeat(length-1)
  assert.equal(verify(huge,{whole:false}).length,36)
})

const read=(extension,text)=>importTranscript(new File([text],'generated.'+extension))
test('caption import keeps real VTT speaker labels, cue ranges and inline times',async()=>{
  const vtt=[
    '\uFEFFWEBVTT - Test', 'Language: en', '',
    'NOTE This metadata is not a speaker', '',
    'STYLE', '::cue {opacity:1}', '',
    'cue-7', '00:01:02.345 --> 00:01:05.100 align:start',
    '<v.color1 Mia &amp; Lee><i>Meet</i> here.</v><v Sam>On <00:01:04.500> it.</v>', '',
    '00:08.000 --> 00:09.110','<v 王小月>好。','&lt;v Unknown&gt;','',
    '00:09.120 --> 00:12.040','No label here.'
  ].join('\r\n')
  assert.equal(await read('VTT',vtt),[
    '[00:01:02.345 – 00:01:05.100] Mia & Lee: Meet here.',
    'Sam: On [00:01:04.500] it.',
    '[00:08.000 – 00:09.110] 王小月: 好。','<v Unknown>',
    '[00:09.120 – 00:12.040] No label here.'
  ].join('\n'))
  const srt='1\n00:00:00,125 --> 00:00:02,312\n[Guest] <b>First</b>\nagain.\n\n2\n00:00:02,400 --> 00:00:03,222\nMira: Next.'
  assert.equal(await read('srt',srt),'[00:00:00,125 – 00:00:02,312] [Guest] First\nagain.\n[00:00:02,400 – 00:00:03,222] Mira: Next.')
})

test('plain meeting exports are preserved without speaker guesses or HTML parsing',async()=>{
  const exports=['00:02:11\tLee:\tCheck notes.\r\n00:02:12\tUnattributed.',
    'Mira Chen (00:14)\nThe first point.\n\nSpeaker 2 00:30\nNext.',
    '  [00:03] 说话人 1：你好！\rSpeaker 02: 🪴\n<img src=x> &amp;\n']
  for(const raw of exports) assert.equal(await read('txt',raw),raw.replace(/\r\n?/g,'\n'))
  assert.equal((await read('txt','A'.repeat(160000))).length,160000)
})

test('JSON segments accept explicit labels and seconds, millisecond or clock fields',async()=>{
  const rows=[{speaker:'Mira',start:0,end:7.125,text:'First.'},
    {speaker_id:0,start_ms:7265010,end_ms:7266230,transcript:'Next.'},
    {speaker_label:'SPEAKER_02',start:'01:05',text:'Okay.'},
    {text:'Unlabeled.'}]
  for(const data of [rows,{segments:rows},{utterances:rows}]){
    const raw=await read('json',JSON.stringify(data))
    assert.equal(raw,'[00:00:00 – 00:00:07.125] Mira: First.\n[02:01:05.010 – 02:01:06.230] 0: Next.\n[01:05] SPEAKER_02: Okay.\nUnlabeled.')
  }
})

test('reject malformed data and physical and text limits without returning partial or private content',async()=>{
  for(const [ext,raw] of [
    ['txt','\n\t'],['txt','x\u0000y'],['txt','a'.repeat(160001)],['txt',new Uint8Array([255,254])],
    ['mp4','video'],['vtt','WEBVTT\n\n00:10.000 --> 00:11.500\nFirst\n\nMissing cue'],
    ['srt','1\n00:10,000 --> 00:09,000\nInvalid'],['vtt','WEBVTT\n\n00:61.000 --> 01:20.000\nBad'],
    ['json','{"private"'],['json','{"segments":[]}'],['json','[{"text":"First."},{}]'],
    ['json','[{"text":"Hello","speaker":{"name":"private"}}]'],['json','[{"text":"Time","start":-1}]'],
    ['json',JSON.stringify([{text:'valid'},{text:'a'.repeat(160000)}])],
    ['json',JSON.stringify([{text:'bad\u0000'}])]
  ]) await assert.rejects(read(ext,raw),error=>!error.message.includes('private'))
  await assert.rejects(importTranscript({name:'large.vtt',size:2*1024*1024+1,arrayBuffer(){throw Error('read')}}),/2 MiB/)
  await assert.rejects(importTranscript({name:'denied.txt',size:2,arrayBuffer(){throw Error('private path')}}),/UTF-8/)
})
