// The one modal of Luma, LumaModal.open and LumaModal.confirm of web/theme.js.
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import test from 'node:test'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

function world() {
  const document = fakeDocument({markup: true})
  globalThis.document = document
  const modal = loadModal(document)
  const opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  return {document, modal, opener, dialogs: () => document.body.querySelectorAll('dialog')}
}
const named = (sheet, name) => sheet.dialog.querySelectorAll('button').find(node => node.textContent === name)
const escape = sheet => sheet.dialog.dispatch('cancel')

test('open builds head, body and footer in order, with the title as its label', () => {
  const {modal, dialogs} = world()
  const sheet = modal.open({title: 'Add entry', intro: 'One line', size: 'large', form: true})
  assert.equal(dialogs().length, 1)
  assert.equal(sheet.dialog.open, true)
  assert.equal(sheet.dialog.getAttribute('aria-label'), 'Add entry')
  assert.equal(sheet.dialog.getAttribute('data-size'), 'large')
  assert.deepEqual(
    sheet.dialog.children.map(node => node.tag),
    ['header', 'form']
  )
  assert.deepEqual(sheet.form.children, [sheet.body, sheet.issue, sheet.footer])
  assert.equal(sheet.body.textContent, 'One line')
  assert.equal(document.activeElement, sheet.dialog.querySelector('h2'))
})

test('Escape, the cross and a click outside ask leave once, and a refusal keeps the dialog open', async () => {
  const {modal, dialogs} = world()
  let asked = 0
  let stay = true
  const sheet = modal.open({title: 'Edit', leave: async () => (asked++, !stay)})
  const cross = sheet.dialog.querySelector('header').querySelector('button')
  // A click outside reaches the dialog as cancel, like Escape.
  for (const press of [() => escape(sheet), () => cross.click(), () => escape(sheet)]) {
    const before = asked
    press()
    await flush()
    assert.equal(asked, before + 1)
    assert.equal(dialogs().length, 1)
  }
  stay = false
  cross.click()
  await flush()
  assert.equal(dialogs().length, 0)
})

test('the focus goes back to what a dialog was opened from, or to the dialog beneath', async () => {
  const {modal, opener, dialogs} = world()
  let closed = 0
  const first = modal.open({title: 'One', closed: () => closed++})
  const inside = document.createElement('button')
  first.body.append(inside)
  inside.focus()
  const second = modal.open({title: 'Two'})
  assert.ok(first.dialog.hasAttribute('data-under'))
  second.close()
  assert.equal(document.activeElement, inside)
  assert.ok(!first.dialog.hasAttribute('data-under'))
  modal.open({title: 'Three'})
  first.close()
  assert.equal(dialogs().length, 0)
  assert.equal(closed, 1)
  assert.equal(document.activeElement, opener)
})

test('Tab stays inside and wraps both ways', () => {
  const {modal} = world()
  const sheet = modal.open({title: 'Tab'})
  const [one, two] = [document.createElement('input'), document.createElement('button')]
  sheet.body.append(one, two)
  const tab = shiftKey => sheet.dialog.dispatch('keydown', {key: 'Tab', shiftKey})
  const cross = sheet.dialog.querySelector('header').querySelector('button')
  two.focus()
  tab(false)
  assert.equal(document.activeElement, cross)
  tab(true)
  assert.equal(document.activeElement, two)
})

test('confirm is true only after run succeeds, an error stays visible and a double press runs once', async () => {
  const {modal, dialogs} = world()
  let runs = 0
  let fail = true
  let answer
  let sheet
  void modal
    .confirm({
      title: 'Delete it?',
      action: 'Delete',
      danger: true,
      fill: shown => (sheet = shown),
      run: async () => {
        runs++
        await flush()
        if (fail) throw Error('It is in use.\nsecond line')
      }
    })
    .then(value => (answer = value))
  await flush()
  assert.deepEqual(
    sheet.footer.children.map(node => node.textContent),
    ['Cancel', 'Delete']
  )
  assert.equal(document.activeElement, named(sheet, 'Cancel'))
  named(sheet, 'Delete').click()
  named(sheet, 'Delete').click()
  await flush()
  await flush()
  assert.equal(runs, 1)
  assert.equal(sheet.issue.textContent, 'It is in use.')
  assert.equal(answer, undefined)
  assert.equal(dialogs().length, 1)
  fail = false
  named(sheet, 'Delete').click()
  await flush()
  await flush()
  assert.equal(answer, true)
  assert.equal(dialogs().length, 0)

  const no = modal.confirm({title: 'Sure?', action: 'Yes'})
  const shown = dialogs()[0]
  assert.deepEqual(
    shown.querySelector('footer').children.map(node => node.textContent),
    ['Cancel', 'Yes']
  )
  shown.querySelector('footer').children[0].click()
  assert.equal(await no, false)
})

test('a late close event of one sheet leaves the next one in the same dialog open', () => {
  const {document, modal} = world()
  const host = document.createElement('dialog')
  document.body.append(host)
  modal.open({title: 'Add member', host}).close()
  const next = modal.open({title: 'Pair', host})
  host.dispatch('close')
  assert.equal(next.dialog.open, true)
  assert.equal(host.getAttribute('aria-label'), 'Pair')
  next.close()
})

test('a question can be closed while its action still waits for an answer', async () => {
  const {modal, dialogs} = world()
  let finish
  const answer = modal.confirm({title: 'Delete?', action: 'Delete', run: () => new Promise(done => (finish = done))})
  const dialog = dialogs()[0]
  const press = name =>
    dialog
      .querySelectorAll('button')
      .find(node => node.textContent === name)
      .click()
  press('Delete')
  press('Cancel')
  assert.equal(await answer, false)
  assert.equal(dialogs().length, 0)
  finish()
  await flush()
})

test("no modal's body has flex: 1 or a 0% basis", () => {
  const folder = new URL('../../web/', import.meta.url)
  for (const file of readdirSync(folder).filter(name => name.endsWith('.css'))) {
    const rules = readFileSync(new URL(file, folder), 'utf8').matchAll(
      /([^{}]*(?:modal|dialog|sheet)[\w-]*-body[^{}]*)\{([^}]*)\}/g
    )
    for (const [, selector, body] of rules)
      assert.doesNotMatch(
        body,
        /(^|;)\s*flex:\s*(1\b|[\d.]+\s+[\d.]+\s+0)|flex-basis:\s*0/,
        file + ' ' + selector.trim()
      )
  }
})

test('a sheet takes over a dialog of the page, and the next one replaces it without stacking', async () => {
  const {document, modal, opener} = world()
  const host = document.createElement('dialog')
  document.body.append(host)
  modal.open({title: 'One', host})
  const second = modal.open({title: 'Two', host})
  assert.equal(host.getAttribute('aria-label'), 'Two')
  assert.equal(host.querySelectorAll('header').length, 1)
  escape(second)
  await flush()
  assert.equal(host.open, false)
  assert.equal(host.parentNode, document.body)
  assert.equal(document.activeElement, opener)
})

test('a page that closes its own dialog keeps the focus where it put it', () => {
  const {document, modal} = world()
  const host = document.createElement('dialog')
  const elsewhere = document.createElement('input')
  document.body.append(host, elsewhere)
  modal.open({title: 'One', host})
  elsewhere.focus()
  host.close()
  assert.equal(document.activeElement, elsewhere)
})

test('what a shell is given is named by its label, or by the heading it starts with', () => {
  const {document, modal} = world()
  const labelled = document.createElement('div')
  labelled.setAttribute('aria-label', 'Source')
  assert.equal(modal.titleOf(labelled), 'Source')
  const headed = document.createElement('div')
  headed.append(document.createElement('h2'))
  headed.firstElementChild.textContent = 'Chat files'
  assert.equal(modal.titleOf(headed), 'Chat files')
  assert.equal(headed.children.length, 0)
  assert.equal(modal.titleOf(headed), 'Luma')
})

test('what a drawn body ends with stands in the footer: Cancel, the others, the danger, the primary last', () => {
  const {modal} = world()
  const sheet = modal.open({title: 'New goal'})
  const content = sheet.body.ownerDocument.createElement('div')
  content.innerHTML =
    '<form id="goal"><input><div class="row"><button type="submit" class="btn primary">Start goal</button>' +
    '<button type="button" class="btn">Save draft</button><button type="button" class="btn" data-do="close">Cancel</button>' +
    '<button type="button" class="btn danger">Remove</button></div></form>'
  sheet.body.append(content)
  sheet.actions()
  assert.deepEqual(
    sheet.footer.children.map(node => node.textContent),
    ['Cancel', 'Save draft', 'Remove', 'Start goal']
  )
  // The submit button left its form and still sends it.
  assert.equal(sheet.footer.children.at(-1).getAttribute('form'), 'goal')
})

test('a sheet shows the picture and the subtitle it is given, and hands out the node of its title', () => {
  const {document, modal} = world()
  const icon = document.createElement('img')
  const sheet = modal.open({title: 'Note preview', size: 'wide', icon, subtitle: 'Saved today'})
  const head = sheet.dialog.querySelector('header')
  assert.equal(head.children[0], icon)
  assert.equal(head.children[1], sheet.name)
  assert.deepEqual(
    sheet.name.childNodes.map(node => node.textContent),
    ['Note preview', 'Saved today']
  )
})

test('the button and the field have their base rules in theme.css alone', () => {
  const bare = /^(\.btn|:is\(button,a\)\.btn|\.field)$/
  const found = new Set()
  for (const folder of ['../../web/', '../../site/public/']) {
    const at = new URL(folder, import.meta.url)
    for (const file of readdirSync(at).filter(name => name.endsWith('.css'))) {
      const css = readFileSync(new URL(file, at), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const [, selector] of css.matchAll(/([^{}]+)\{/g))
        if (bare.test(selector.trim())) found.add(`${file} ${selector.trim()}`)
    }
  }
  assert.deepEqual([...found].sort(), ['theme.css .field', 'theme.css :is(button,a).btn'])
})
