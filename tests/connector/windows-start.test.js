// Contract 5.28, the start and the relay on Windows, read as text. This is no run: nothing of Windows is compiled or
// started here. A broken start would end the coordinator of today's people, so the start of today is held by its
// hash, and the second start may have no caller until the connector is turned on.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync} from 'node:fs'

const folder = new URL('../../windows/', import.meta.url)
const text = name => readFileSync(new URL(name, folder), 'utf8')

test('no run: Launcher and Open of Coordinator.cs are the text they were before the second start', () => {
  const code = text('Coordinator.cs')
  const today = code.slice(
    code.indexOf('static class Coordinator {'),
    code.indexOf('\n\n    public sealed record Piped')
  )
  assert.equal(
    createHash('sha256').update(today).digest('hex'),
    '3f29cbcc45ad226d0ccc9500a913a127a611390aa34d3da91f369d6f292b2fd4'
  )
})

test('no run: LauncherWithPipe has no caller in the Windows app', () => {
  const uses = readdirSync(folder)
    .filter(name => name.endsWith('.cs'))
    .map(name => text(name).split('LauncherWithPipe(').length - 1)
  assert.equal(
    uses.reduce((sum, count) => sum + count, 0),
    1
  )
})

test('no run: TaskRelay.cs sends the word connector as connectorSend and every other word as send', () => {
  const code = text('TaskRelay.cs')
  const list = code.match(/string\[\] Operations = \[([^\]]*)\]/)[1].split(',')
  assert.equal(list.length, 12)
  assert.equal(list.at(-1), '"connector"')
  assert.ok(code.includes('op=op=="connector" ? "connectorSend" : "send"'))
})
