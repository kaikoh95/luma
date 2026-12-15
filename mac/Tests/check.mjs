import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
const helper = process.env.LUMA_ACTION_BIN || "bin/luma-action"
const {apps,browsers} = JSON.parse(execFileSync(helper, ["--catalog"]))
assert.ok(apps.length > 0 && browsers.length > 0)
assert.ok(browsers.every(name => apps.includes(name)))
assert.equal(new Set(apps.map(name => name.toLowerCase())).size, apps.length)
const browser = browsers[0]
const ordinary = apps.find(name => !browsers.includes(name))
const url = 'https://example.org/reading?q=notes'


let count = 0
function check(input, valid) {
  const reply = JSON.parse(execFileSync(helper, ['--check'], { input }))
  assert.equal(reply.ok, valid, input.slice(0, 100))
  assert.equal(typeof reply.result, 'string')
  count++
}
for (const [action, values] of Object.entries({
  launch: [apps[0],apps.at(-1),ordinary,browser.toLowerCase()],
  browse: browsers.map(name=>JSON.stringify({browser:name,url})), volume: ['0', '100', '99'], window: ['left', 'right', 'center', 'maximize'],
  open_url: ['https://example.org/a?b=1#c'], maps: ['Café de Flore & Musée'],
  clipboard: ['保留\nthis line  '], shortcut: ['Arrive at Work', '🌻']
})) {
  for (const value of values) check(JSON.stringify({action, value}), true)
}
for (const [action, values] of Object.entries({
  launch: ['--invalid','/Applications/Unknown.app','arbitrary app',browser+' --arg',url,browser+'; open Something'],
  browse: [JSON.stringify({browser:ordinary,url}),JSON.stringify({browser,url:'http://example.org'}),
    JSON.stringify({browser,url:'https://someone@example.org'}),JSON.stringify({browser:'./unknown.app',url}),
    JSON.stringify({browser,url:'file:///tmp/readme'}),url,'{}'],
  volume: ['-1', '1.5', '101', '0x50', '∞', ''], window: ['close', 'top'],
  open_url: ['http://example.org', 'file:///tmp/draft', 'javascript:void(0)',
    'https://', 'https://username@example.org', 'https://example.org/\na'],
  maps: ['  '], clipboard: ['\0'], shortcut: ['--help', 'one\ntwo', 'z'.repeat(101)],
  unknown: ['test']
})) {
  for (const value of values) check(JSON.stringify({action, value}), false)
}
check('{', false)
check('{"action":"volume","value":55}', false)
check(JSON.stringify({action:'clipboard',value:'x'.repeat(32769)}), false)
console.log(`${count} helper validation cases passed without executing actions.`)
