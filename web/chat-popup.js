// @ts-check
// Contract 5.14, part 9: the popup is the same chat in a smaller frame. It draws the view of web/chat-page.js from
// the same store, so turns, composer, call, place, folds and draft are those of the full chat.
import {chatView, styles} from './chat-page.js'
import {sheets} from './loading-shell.js'

/** What a shell waits for before it draws the popup. @param {any} document */
export const styled = document => sheets(document, styles)

/**
 * @param {any} host
 * @param {{store:any, shell:any, chat:string, parts?:any}} options parts is for a test, as in web/chat-page.js
 * @returns {{focus():void, dispose():void}}
 */
export function chatPopup(host, {store, shell, chat, parts = {}}) {
  const document = host.ownerDocument
  const root = document.createElement('section')
  root.className = 'luma-chat-popup'
  root.dataset.part = 'popup'
  root.setAttribute('aria-label', 'Chat')
  const bar = document.createElement('div')
  bar.className = 'luma-chat-popup-bar'
  const full = document.createElement('button')
  full.type = 'button'
  full.className = 'luma-chat-button'
  full.dataset.part = 'open-full'
  full.textContent = 'Open full chat'
  // The full chat takes the place from this view while it stands, and from what it kept when it is gone.
  full.addEventListener('click', () => shell.go('chat', chat))
  bar.append(full)
  const stage = document.createElement('div')
  stage.className = 'luma-chat-popup-body'
  root.append(bar, stage)
  host.append(root)
  const view = chatView(stage, {store, shell, chat, frame: 'popup', parts})
  return {
    focus: () => view.focus(),
    dispose() {
      view.dispose()
      root.remove()
    }
  }
}
