// The panel of the mascot around the v1 chat (web/conductor.js, web/chat-popup.js).
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {fakeDocument} from './dom.js'

const source = readFileSync(new URL('../../web/conductor.js', import.meta.url), 'utf8')

// The file is run as a classic script with the few parts of a browser that it asks for.
function conductor(chats) {
  const document = fakeDocument({markup: true})
  const agent = document.createElement('div')
  agent.id = 'luma-agent'
  document.body.append(agent)
  document.addEventListener = () => {}
  const window = {addEventListener() {}}
  const run = new Function(
    'document',
    'window',
    'navigator',
    'matchMedia',
    source.replace("import icons from '/icons.js'", 'const icons={}').replaceAll(/^export /gm, '') +
      '\nreturn mountConductor'
  )
  const mount = run(document, window, {platform: 'Mac'}, () => ({matches: false}))
  const made = mount({chatFrame: () => chats, navigate() {}})
  return {document, made, panel: document.body.querySelector('#la-panel'), agent}
}

test('a state that repeats leaves the chat of the popup as it is: its heading and what is typed', () => {
  let drawn = false
  const on = conductor({
    release() {},
    mood: () => 'idle',
    popup({frame}) {
      if (!drawn) frame.innerHTML = '<h2>hllo</h2><textarea></textarea>'
      drawn = true
      frame.hidden = false
      return true
    }
  })
  const data = {scope: 'a', available: true}
  on.made.sync(data)
  on.agent.querySelector('button').onclick()
  const frame = on.panel.querySelector('.la-chat-frame')
  const [heading, box] = [frame.querySelector('h2'), frame.querySelector('textarea')]
  box.value = 'half a thought'
  on.made.sync(data)
  on.made.sync(data)
  assert.equal(heading.textContent, 'hllo')
  assert.equal(box.value, 'half a thought')
  assert.equal(frame.querySelector('h2'), heading)
})
