// Contract 5.15, part 4: the inert HTML reader, over one synthetic document. The parser is the stand-in of dom.js.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {drawHtml, plainText, readHtml} from '../../web/html-reader.js'
import {FakeParser, fakeDocument} from './dom.js'
import {page} from './html-page.js'

const read = (text, more = {}) => readHtml(text, {DOMParser: FakeParser, ...more})
const KINDS = ['heading', 'paragraph', 'code', 'list', 'quote', 'table', 'figure']

test('tests/html-reader-ui.js, which source-preview-ui.js runs in the same browser: headings, lists, a table, many links, figures drawn with CSS, a script, a form and outside addresses. The structure shows, no request leaves the page, nothing runs, no figure is lost, and a cut at every 97th byte gives blocks', () => {
  const blocks = read(page)
  assert.deepEqual(
    blocks.map(block => block.kind),
    ['heading', 'paragraph', 'list', 'table', 'figure', 'figure', 'figure', 'figure', 'paragraph', 'quote', 'paragraph']
  )
  assert.deepEqual(blocks[0], {kind: 'heading', level: 1, runs: [{text: 'Release '}, {text: 'plan', em: true}]})
  const hosts = blocks[1].runs.filter(run => run.host).map(run => run.host)
  assert.deepEqual(
    hosts,
    Array.from({length: 12}, (_, n) => `site${n}.example`)
  )
  assert.ok(blocks[1].runs.some(run => run.strong && run.text === 'bold'))
  assert.ok(plainText([blocks[1]]).includes('words.\nSecond line. link 0 (site0.example), link 1'))
  assert.equal(plainText([blocks[2]]), '- one\n- two\n  1. deeper')
  assert.equal(plainText([blocks[3]]), 'Name\tCount\napples\t3\npears\t5')
  // No figure is lost: one drawn with CSS, one picture with words, one without any, one that is safe as it is.
  const figures = blocks.slice(4, 8)
  assert.deepEqual(
    figures.map(figure => figure.lost),
    [true, true, true, false]
  )
  assert.ok(plainText([figures[0]]).includes('Build') && plainText([figures[0]]).includes('Ship'))
  assert.ok(plainText([figures[0]]).includes('cannot be shown here'))
  assert.ok(plainText([figures[1]]).includes('Sales by month'))
  assert.equal(plainText([figures[3]]), 'Figure: Plain figure\na -> b')
  assert.equal(plainText([blocks[8]]), 'Your name')
  assert.equal(plainText([blocks[9]]), '> Quoted words')

  // What is drawn is made of the reader's own nodes: nothing that runs, asks or leads anywhere.
  const document = fakeDocument()
  drawHtml(document.body, blocks)
  const nodes = document.body.all()
  const allowed = 'h1 p ul ol li table thead tbody tr th td figure figcaption blockquote pre code em strong span #text'
  for (const node of nodes) {
    assert.ok(allowed.split(' ').includes(node.tag), node.tag)
    assert.deepEqual(
      Object.keys(node.attributes).filter(name => name !== 'scope'),
      []
    )
    assert.deepEqual(Object.keys(node.listeners), [])
    for (const name of ['href', 'src', 'action', 'onclick', 'srcset']) assert.equal(node[name], undefined)
  }
  const shown = document.body.textContent
  for (const word of ['Release', 'deeper', 'pears', 'Build', 'The flow', 'Quoted words', 'The end.'])
    assert.ok(shown.includes(word))
  for (const word of ['evil.example', 'window.ran', 'steal', 'secret', 'background', 'https:'])
    assert.ok(!shown.includes(word), word)
  assert.ok(!JSON.stringify(blocks).includes('evil.example'))

  // A ranged read ends and starts anywhere.
  for (let cut = 97; cut < page.length; cut += 97) {
    for (const part of [page.slice(0, cut), page.slice(cut)]) {
      const cutBlocks = read(part, {partial: true})
      assert.ok(cutBlocks.every(block => KINDS.includes(block.kind)))
      drawHtml(document.body, cutBlocks)
      assert.equal(typeof plainText(cutBlocks), 'string')
      assert.ok(!document.body.textContent.includes('window.ran'), `cut ${cut}`)
    }
  }
})

test('a range that starts inside a tag or a script shows neither', () => {
  assert.equal(plainText(read('lass="x">Hello</p><p>there</p>', {partial: true})), 'Hello\n\nthere')
  assert.equal(plainText(read('let a = 1 < 2\n</script><p>after</p>', {partial: true})), 'after')
})
