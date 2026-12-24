// Contract 6.6, BACKUP: the section of the Storage page and 'Open a backup', over stand-ins of the entries.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {backupPanel, openBackupForm} from '../../web/backup.js'
import {fakeDocument, flush} from './dom.js'

const KEY = 'k'.repeat(43)
const OFF = {on: false, folder: null, last: null, keyIn: 'file', fault: null}
const button = (root, text) => root.all().find(node => node.tag === 'button' && node.textContent === text)
const field = (root, name) => root.all().find(node => node.className === name)

test('the recovery key is shown once', async () => {
  const document = fakeDocument(),
    calls = []
  let state = OFF
  const shell = {
    engine: {
      async call(entry, input) {
        calls.push([entry, input])
        if (entry === 'backup.state') return state
        if (entry === 'backup.choose') {
          state = {...OFF, on: true, folder: 'drive'}
          return {state, key: KEY}
        }
        throw Object.assign(Error('invalid_input'), {code: 'invalid_input'})
      }
    }
  }
  const panel = backupPanel(shell, {document})
  document.body.append(panel.element)
  await flush()
  assert.match(panel.element.textContent, /Backups are off/)

  field(panel.element, 'backup-folder').value = '/Volumes/Drive/drive'
  button(panel.element, 'Use this folder').click()
  await flush()
  assert.deepEqual(calls.at(-1), ['backup.choose', {folder: '/Volumes/Drive/drive'}])
  assert.equal(panel.element.textContent.includes(KEY), true)
  assert.ok(button(panel.element, 'Switch off'))

  // It leaves the page with the press, and a later look at the state does not bring it back.
  button(panel.element, 'I have kept it').click()
  await panel.refresh()
  assert.equal(document.body.textContent.includes(KEY), false)
})

test('after a restore connections wait for the owner, and the page says what a backup cannot bring', async () => {
  const document = fakeDocument(),
    asked = []
  const lost = ['work after the backup', 'device pairings: each device is enrolled again', 'provider sign-ins']
  let refuse = 'key_refused'
  const form = openBackupForm({
    document,
    async open(given) {
      asked.push(given)
      if (refuse) throw Object.assign(Error(refuse), {code: refuse})
      return {epoch: 2, backupAt: 1_900_000_000_000, lost, locked: []}
    }
  })
  document.body.append(form)
  field(form, 'backup-folder').value = '/Volumes/Drive/drive'
  field(form, 'backup-secret').value = KEY

  button(form, 'Open the backup').click()
  await flush()
  assert.match(form.textContent, /does not open this backup\. Nothing was changed/)

  refuse = null
  field(form, 'backup-secret').value = KEY
  button(form, 'Open the backup').click()
  await flush()
  assert.deepEqual(asked.at(-1), {from: '/Volumes/Drive/drive', secret: KEY})
  for (const line of lost) assert.equal(form.textContent.includes(line), true, line)
  assert.match(form.textContent, /Connected agents stay off until you resume each one/)
  assert.equal(form.textContent.includes(KEY), false)
})
