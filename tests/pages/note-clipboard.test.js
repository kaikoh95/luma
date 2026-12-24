import {test} from 'node:test'
import assert from 'node:assert/strict'
import {indexBlocks} from '../../web/note-blocks.js'
import {fromClipboard, toClipboard} from '../../web/note-clipboard.js'

// A stand-in for the browser's DOMParser, for the plain markup these tests pass in.
const entities = {amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0'}
const decoded = text => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => entities[name])
const element = (localName, attributes = {}) => ({
  nodeType: 1,
  localName,
  childNodes: [],
  getAttribute: name => attributes[name] ?? null,
  get textContent() {
    return this.childNodes.map(node => node.textContent).join('')
  }
})
class DOMParser {
  parseFromString(markup) {
    const body = element('body'),
      open = [body]
    for (const [token, closing, name, rest] of markup.matchAll(/<!--[\s\S]*?-->|<(\/?)([\w-]+)([^>]*)>|[^<]+|</g)) {
      if (token.startsWith('<!--')) continue
      if (!name) open.at(-1).childNodes.push({nodeType: 3, textContent: decoded(token)})
      else if (closing) {
        const at = open.findLastIndex(node => node.localName === name.toLowerCase())
        if (at > 0) open.length = at
      } else {
        const attributes = {}
        for (const [, key, value] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attributes[key] = decoded(value ?? '')
        const node = element(name.toLowerCase(), attributes)
        open.at(-1).childNodes.push(node)
        if (!['br', 'img', 'hr', 'input', 'meta'].includes(node.localName)) open.push(node)
      }
    }
    return {body}
  }
}

const ids = () => {
  let n = 0
  return () => 'k' + ++n
}
const copy = (text, more = {}) =>
  toClipboard({
    text,
    INDEX: indexBlocks(text, {newId: ids(), revision: 1}),
    from: 0,
    to: text.length,
    workspace: 'ws-one',
    files: [],
    ...more
  })
const paste = (data, more = {}) => fromClipboard({workspace: 'ws-one', fits: () => true, DOMParser, ...data, ...more})

const drawing = '```luma-diagram\ncanvas 960 600\nA box 0 0 132 64 "a"\n```\n'
const note =
  '# Trip\n\nSome **bold** words.\n\n- one\n- two\n  - deeper\n[ ] pack\n[x] book\n\n' +
  '| a | b |\n| --- | --- |\n| 1 | <2> |\n\n```js\nif (a < b) run()\n```\n\n' +
  drawing

test('a range of text, list, task, table, code, diagram and file: plain is the source text, and the way back gives the same text', () => {
  const files = [{id: 'media_1', name: 'map.png', kind: 'image', anchor: 6}]
  const data = copy(note, {files})
  assert.equal(data.plain, note)
  const back = paste(data)
  assert.equal(back.text, note)
  assert.deepEqual(back.files, [{id: 'media_1', anchor: 6, kind: 'image', name: 'map.png'}])
  assert.deepEqual(back.missing, [])
})

test('the private fragment holds the workspace, the text and each file’s ID, anchor, kind and name, and nothing else', () => {
  const files = [
    {id: 'media_1', name: 'map.png', kind: 'image', anchor: 8, url: 'http://127.0.0.1:9043/f?key=secret'},
    {id: 'media_2', name: 'before', kind: 'file', anchor: 2},
    {id: 'media_3', name: 'loose', kind: 'file', anchor: null}
  ]
  const data = copy('0123456789', {from: 4, files})
  assert.deepEqual(JSON.parse(data.luma), {
    v: 1,
    workspace: 'ws-one',
    text: '456789',
    files: [{id: 'media_1', anchor: 4, kind: 'image', name: 'map.png'}]
  })
})

test('html has no script, no style, no image address, no ID and no address of Luma', () => {
  const reference = '[Plan](luma:ref/1/eyJpZCI6Im5vdGVfOSJ9)'
  const text = [
    '<script>alert(1)</script> <style>b{}</style>',
    '![photo](https://example.com/p.png)',
    reference +
      ' and @Universe[01234567-89ab-cdef-0123-456789abcdef;Name;Place] and @Note[Old;v=' +
      'a'.repeat(43) +
      ']',
    '[portal](https://luma.kaikoh.io/notes/1) [local](http://127.0.0.1:9043/x) [home](http://192.168.1.4/x)',
    '[signed](https://user:pass@example.com/) [fine](https://example.com/a)'
  ].join('\n')
  const {html} = copy(text, {files: [{id: 'media_9', name: 'a.png', kind: 'image', anchor: 0}]})
  assert.doesNotMatch(html, /<script|<style|<img| style=| id=|\ssrc=/)
  assert.doesNotMatch(html, /luma:|luma\.kaikoh|127\.0\.0\.1|192\.168|user:pass|01234567|media_9|aaaaaaaa/)
  assert.match(html, /<a href="https:\/\/example\.com\/a">fine<\/a>/)
  assert.match(html, /Plan/)
  assert.match(html, /^<div data-luma-note>.*<figure><figcaption>a\.png<\/figcaption><\/figure><\/div>$/s)
})

test('html shows headings, lists, tasks, tables and code', () => {
  const {html} = copy(note)
  assert.match(html, /<h1>Trip<\/h1>/)
  assert.match(html, /<strong>bold<\/strong>/)
  assert.match(html, /<ul><li>one<\/li><li>two<ul><li>deeper<\/li><\/ul><\/li><li>☐ pack<\/li><li>☑ book<\/li><\/ul>/)
  assert.match(html, /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>&lt;2&gt;/)
  assert.match(html, /<pre><code class="language-js">if \(a &lt; b\) run\(\)<\/code><\/pre>/)
})

test('a range that starts inside a fence is code in html', () => {
  const text = '```\n# not a heading\n**as is**\n```\nafter'
  const {html} = copy(text, {from: 4})
  assert.equal(html, '<div data-luma-note><pre><code># not a heading\n**as is**</code></pre><p>after</p></div>')
})

test('another workspace: files are missing, each named, and the text stays', () => {
  const files = [
    {id: 'media_1', name: 'map <1>.png', kind: 'image', anchor: 0},
    {id: 'media_2', name: 'talk.m4a', kind: 'audio', anchor: 4}
  ]
  const back = paste(copy('words', {files}), {workspace: 'ws-two'})
  assert.equal(back.text, 'words')
  assert.deepEqual(back.files, [])
  assert.deepEqual(back.missing, [
    {kind: 'image', name: 'map <1>.png'},
    {kind: 'audio', name: 'talk.m4a'}
  ])
})

test('a file that the destination does not take is missing and named', () => {
  const files = [
    {id: 'media_1', name: 'a', kind: 'file', anchor: 0},
    {id: 'media_2', name: 'b', kind: 'video', anchor: 1}
  ]
  const back = paste(copy('words', {files}), {fits: file => file.id === 'media_1'})
  assert.deepEqual(back.files, [{id: 'media_1', anchor: 0, kind: 'file', name: 'a'}])
  assert.deepEqual(back.missing, [{kind: 'video', name: 'b'}])
})

test('without the own type: Luma’s own html gives way to the plain source, html from outside with structure is read, and every other paste is the plain text unchanged', () => {
  const source = '# Head\r\n\r\n' + drawing
  const {plain, html} = copy(source)
  assert.equal(paste({plain, html}).text, source)
  assert.equal(paste({plain: 'Head bold', html: '<h1>Head</h1><p><b>bold</b></p>'}).text, '# Head\n\n**bold**')
  const markdown = '# Title\n    indented **as typed**\n'
  const editor = '<div style="color:red"><div><span># Title</span></div><div><span>indented</span></div></div>'
  assert.equal(paste({plain: markdown, html: editor}).text, markdown)
  assert.equal(paste({plain: 'just this'}).text, 'just this')
})

test('the own type that any page can write wrongly counts as absent', () => {
  const good = {v: 1, workspace: 'ws-one', text: 'abc', files: [{id: 'm', anchor: 3, kind: 'file', name: 'n'}]}
  const read = data => paste({plain: 'plain', luma: typeof data === 'string' ? data : JSON.stringify(data)}).text
  assert.equal(read(good), 'abc')
  const bad = [
    '{',
    'null',
    {...good, v: 2},
    {...good, text: 1},
    {...good, workspace: 7},
    {...good, files: {}},
    {...good, files: [null]},
    {...good, files: [{...good.files[0], anchor: 4}]},
    {...good, files: [{...good.files[0], anchor: -1}]},
    {...good, files: [{...good.files[0], id: 2}]},
    {...good, files: [{...good.files[0], kind: null}]},
    {...good, files: [{...good.files[0], name: 5}]}
  ]
  assert.deepEqual(
    bad.map(read),
    bad.map(() => 'plain')
  )
})

test('a missing workspace on either side is another workspace, and the destination is not asked about its files', () => {
  const files = [{id: 'media_1', name: 'a', kind: 'file', anchor: 0}]
  const fits = () => assert.fail('asked')
  const none = paste(copy('words', {files, workspace: null}), {workspace: null, fits})
  assert.deepEqual(none.files, [])
  assert.deepEqual(none.missing, [{kind: 'file', name: 'a'}])
  assert.deepEqual(paste(copy('words', {files}), {workspace: undefined, fits}).missing, [{kind: 'file', name: 'a'}])
})

test('a file is named where only Luma’s own html is left', () => {
  const files = [{id: 'media_1', name: 'map.png', kind: 'image', anchor: 0}]
  const {plain, html} = copy('words', {files})
  const back = paste({plain, html})
  assert.equal(back.text, 'words')
  assert.deepEqual(back.missing, [{kind: 'file', name: 'map.png'}])
})

test('rich text from outside becomes headings, lists, links, tables and code, and what it cannot hold is named', () => {
  const html = `<html><head><meta charset="utf-8"><style>p{color:red}</style></head><body><!--StartFragment-->
    <h2>Plan</h2>
    <p><span style="color:red">Read </span><a href="https://example.com/a(1)">the guide</a> <b>now </b>and <em>soon</em>.</p>
    <ol><li>first<ul><li><code>x</code></li></ul></li><li><p>second</p></li></ol>
    <table><tbody><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>
    <pre><code>one\n  two</code></pre>
    <img src="https://example.com/x.png" alt="chart"><iframe src="https://example.com"></iframe>
    <p><button title="go"><div>Send it</div></button></p>
    <p><a href="javascript:alert(1)">here</a></p><script>alert(1)</script>
    </body></html>`
  const back = paste({plain: 'x', html})
  assert.equal(
    back.text,
    '## Plan\n\nRead [the guide](https://example.com/a%281%29) **now** and *soon*.\n\n' +
      '1. first\n  - `x`\n2. second\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```\none\n  two\n```\n\nSend it\n\nhere'
  )
  assert.deepEqual(back.files, [])
  assert.deepEqual(back.missing, [
    {kind: 'picture', name: 'chart'},
    {kind: 'frame', name: null},
    {kind: 'form', name: 'go'},
    {kind: 'link', name: null}
  ])
  assert.deepEqual(paste({html: '<img src="x">'}).missing, [{kind: 'picture', name: null}])
})

test('a reference stays a reference and a CRLF text keeps its line ends', () => {
  const text = 'See [Plan](luma:ref/1/eyJ2IjoxfQ)\r\n\r\n[ ] then\r\n```\r\ncode\r\n```\r\n'
  const data = copy(text)
  assert.equal(data.plain, text)
  assert.equal(paste(data).text, text)
})
