// The real modal of web/theme.js over a document of tests/pages/dom.js. The file is run as a classic script with
// the few parts of a browser that it asks for while it loads.
import {readFileSync} from 'node:fs'

const source = readFileSync(new URL('../../web/theme.js', import.meta.url), 'utf8')

export function loadModal(document, window = {}) {
  const page = {
    documentElement: {dataset: {}, toggleAttribute() {}, removeAttribute() {}},
    createElement: tag => document.createElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    get body() {
      return document.body
    },
    get activeElement() {
      return document.activeElement
    }
  }
  window.addEventListener ??= () => {}
  const run = new Function(
    'window',
    'document',
    'matchMedia',
    'customElements',
    'HTMLElement',
    'HTMLDialogElement',
    'MutationObserver',
    'addEventListener',
    'localStorage',
    source
  )
  run(
    window,
    page,
    () => ({matches: false, addEventListener() {}}),
    {define() {}},
    class {},
    class {},
    class {
      observe() {}
    },
    () => {},
    null
  )
  return window.LumaModal
}
