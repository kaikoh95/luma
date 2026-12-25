// The page's bearer. It stands in this module and is written nowhere.
// The Mac app hands it over at each load. A browser trades the one-use code in
// its address for it, so a reload in a browser has none.
// Nothing here awaits at the top: the app may send events before.
const app = window.webkit?.messageHandlers?.lumaKey
let code = takeCode(),
  found,
  dead = false
const listeners = new Set()
// Where an earlier version kept it.
sessionStorage.removeItem('luma')

// Only code= leaves the hash. The rest belongs to the page.
function takeCode() {
  const parts = location.hash.slice(1).split('&'),
    at = parts.findIndex(part => part.startsWith('code='))
  if (at < 0) return null
  const [part] = parts.splice(at, 1),
    rest = parts.join('&')
  history.replaceState(history.state, '', location.pathname + location.search + (rest ? '#' + rest : ''))
  return part.slice(5)
}
const post = (path, body, headers) =>
  fetch('/v1/' + path, {
    method: 'POST',
    cache: 'no-store',
    headers: {'Content-Type': 'application/json', ...headers},
    body: JSON.stringify(body)
  })

async function ask() {
  if (app) return (await app.postMessage({}))?.key || null
  if (!code) return null
  // Only a 401 says the code is no good. Anything else may have left it unused.
  for (const wait of [600, 2000, 0]) {
    const response = await post('dashboard-key', {code}).catch(() => null)
    if (response?.ok) return (await response.json()).key || null
    if (response?.status === 401 || !wait) return null
    await new Promise(done => setTimeout(done, wait))
  }
}
export async function key() {
  if (dead) return null
  // A request to the app that failed is made again next time.
  found ??= ask().catch(error => {
    found = undefined
    throw error
  })
  const value = await found
  if (!value) lost()
  return dead ? null : value
}
// replace keeps the page that is left out of the history.
export async function go(path, {replace} = {}) {
  const load = to => (replace ? location.replace(to) : location.assign(to))
  if (app) return load(path)
  const bearer = await key()
  if (!bearer) return
  const response = await post('dashboard-code', {}, {Authorization: 'Bearer ' + bearer})
  if (response.status === 401) return lost()
  if (!response.ok) throw new Error('Unable to reach Luma.')
  load(path + '#code=' + (await response.json()).code)
}
// A page of the dashboard in a tab of its own, with a one-use code of its own. The tab is opened before anything
// is awaited, or a browser takes it for one that nobody asked for.
export async function openTab(path) {
  const tab = window.open('', '_blank')
  // The page itself goes where no tab opens, with a code of its own: a load alone would lose its key.
  if (!tab) return go(path)
  tab.opener = null
  try {
    const bearer = await key()
    if (!bearer) return tab.close()
    const response = await post('dashboard-code', {}, {Authorization: 'Bearer ' + bearer})
    if (response.status === 401) {
      tab.close()
      return lost()
    }
    if (!response.ok) throw new Error('Unable to reach Luma.')
    tab.location.replace(path + '#code=' + (await response.json()).code)
  } catch (error) {
    tab.close()
    throw error
  }
}
export function onLost(fn) {
  if (dead) fn()
  else listeners.add(fn)
}
export function lost() {
  if (dead) return
  dead = true
  for (const fn of listeners) fn()
  show()
}
function show() {
  const dialog = document.createElement('dialog'),
    body = document.createElement('div')
  const title = document.createElement('h2'),
    text = document.createElement('p')
  dialog.setAttribute('aria-labelledby', 'lost-title')
  body.style.cssText = 'display:grid;gap:14px;justify-items:start;padding:28px'
  title.style.margin = text.style.margin = '0'
  title.id = 'lost-title'
  title.textContent = 'Open the dashboard again'
  body.append(title, text)
  // The hub cannot open a browser on a Mac. Its menu does.
  if (app || navigator.platform.startsWith('Mac')) text.textContent = 'In the Luma menu, choose Open Web Dashboard'
  else {
    text.textContent = 'This tab no longer has access.'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn primary'
    button.textContent = 'Open dashboard'
    button.onclick = async () => {
      button.disabled = true
      const opened = await post('dashboard-open', {}).then(
        response => response.ok,
        () => false
      )
      text.textContent = opened
        ? 'Luma opened the dashboard in a new tab.'
        : 'Luma could not open it. Try again in a few seconds.'
      button.disabled = false
    }
    body.append(button)
  }
  dialog.append(body)
  document.body.append(dialog)
  document.querySelector('#desktop-loading')?.remove()
  // There is nothing to go back to, so it does not close.
  dialog.addEventListener('cancel', event => event.preventDefault())
  dialog.addEventListener('close', () => dialog.showModal())
  dialog.showModal()
}
