// Synthetic drawings in the grammar of web/diagram.js, for the reader of the grammar and the pieces that change and
// list drawings. drawings: blocks that the parser of today takes. refused: blocks it refuses, each with the line of
// the block (from 1) that it fails at. notes: texts that hold several drawings, with the blocks in their order.

export const block=(rows,eol='\n')=>['```luma-diagram','canvas 960 600',...rows,'```'].join(eol)

// A grid of boxes for a list of [own ID, label] pairs, then the arrows as [own ID, from, to, label].
export const drawing=(nodes,arrows=[])=>block([
  ...nodes.map(([id,label],i)=>id+' box '+i%7*135+' '+Math.floor(i/7)*90+' 100 50 '+JSON.stringify(label)),
  ...arrows.map(([id,from,to,label=''])=>id+' arrow '+from+' -> '+to+' '+JSON.stringify(label))])

const release=drawing([['A','Build'],['B','QA'],['C','Release']],[['D','B','C','passed'],['E','B','A','failed']])
const hosting=drawing([['A','QA'],['B','Canary'],['C','Release']],[['D','A','B','passed'],['E','A','C','passed']])
const kinds=['box','text','oval','circle','diamond','human','luma','machine','phase','result']

export const drawings=[
  {name:'a release with a failed branch',source:release},
  {name:'duplicate labels',source:drawing([['A','QA'],['B','QA'],['C','Release'],['D','Build']],
    [['E','A','C','passed'],['F','B','D','failed']])},
  {name:'a loop and a node with no way out',source:drawing([['A','Draft'],['B','Review'],['C','Done']],
    [['D','A','B'],['E','B','A','again'],['F','B','C','ok']])},
  {name:'an arrow to a point and no node',source:block(['A box 0 0 100 50 "Start"','B arrow A -> 400,300 "out"',
    'C arrow 500,300 -> A "in"'])},
  {name:'a line between two nodes',source:block(['A box 0 0 100 50 "Left"','B box 300 0 100 50 "Right"',
    'C line A -- B "beside"'])},
  {name:'every kind of node, a platform, a circle and bends',source:block([
    ...kinds.map((kind,i)=>'N'+i+' '+kind+' '+i%5*190+' '+(100+Math.floor(i/5)*150)+' 80 80 '+
      (kind==='machine'?'linux ':'')+'"'+kind+'"'),
    'A arrow N0 -> N1 via 100,40 "bent"','L line N2 -- 20,500 via 270,0 ""'])},
  {name:'multiline instructions and a multiline text',source:block([
    'A box 0 0 200 100 "Ship" instructions '+JSON.stringify('First line.\nSecond line.')])},
  {name:'a private link in a label',source:drawing([['A','https://private.example.invalid/plan?key=synthetic'],
    ['B','Notes']],[['C','A','B']])},
  {name:'CRLF, odd spacing and escaped quotes',source:'\n  '+block(['A box 007 08 100 050 "Say \\"go\\" \\\\ now"  ',
    'B box 300 0 100 50 "\\u00e9 🦦" instructions "a \\"quoted\\" word"\t','C arrow A -> B ""'],'\r\n')+'  \r\n'},
  {name:'arrows drawn before their nodes',source:block(['C arrow A -> B "next"','B box 300 0 100 50 "Two"',
    'A box 0 0 100 50 "One"'])},
  {name:'the same IDs as the release',source:hosting}
]

const node='A box 0 0 100 50 "Start"'
export const refused=[
  {name:'an unknown shape',source:block([node,'B hexagon 200 0 100 50 "?"']),line:4},
  {name:'a missing endpoint',source:block([node,'B arrow A -> Z ""']),line:4},
  {name:'an end that is an edge',source:block([node,'B arrow A -> 1,1 ""','C arrow A -> B ""']),line:5},
  {name:'an ID used twice',source:block([node,node]),line:4},
  {name:'a row without a label',source:block(['A box 0 0 100 50']),line:3},
  {name:'a multiline label',source:block([node,'B box 200 0 100 50 "two\\nlines"']),line:4},
  {name:'an unknown line',source:block([node,'group "x"']),line:4},
  {name:'another canvas',source:'```luma-diagram\ncanvas 800 600\n'+node+'\n```',line:2},
  {name:'no closing fence',source:'```luma-diagram\ncanvas 960 600\n'+node,line:3},
  {name:'no rows',source:block([]),line:3},
  {name:'another fence',source:'```mermaid\nflowchart LR\n```',line:1},
  {name:'a picture',source:'![A drawn flow](flow.png)',line:1},
  {name:'81 rows',source:block(Array.from({length:81},(_,i)=>
    String.fromCharCode(65+i%26)+Math.floor(i/26)+' box 0 0 50 50 ""')),line:83},
  {name:'over 8,000 characters',source:block(Array.from({length:20},(_,i)=>
    'A'+i+' box 0 0 50 50 "" instructions '+JSON.stringify('x'.repeat(400)))),line:1}
]

export const notes=[
  {name:'two drawings in one note',blocks:[release,hosting],
    text:'# Release plan\n\n'+release+'\n\nThe hosting follows.\n\n'+hosting+'\n'}
]
