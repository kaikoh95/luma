// Run before the header can paint. The shared identity provider returns to /.
// Only the normal sign-in client can verify it and choose a workspace page.
(() => {
  // Cover only the account-dependent content, even before deferred site.js runs.
  const root = document.documentElement
  root.setAttribute('data-account-loading','')
  document.addEventListener('DOMContentLoaded', () => {
    // Leave the public download page usable if the deferred script failed.
    if (!document.querySelector('#account[aria-busy]')) root.removeAttribute('data-account-loading')
  }, {once:true})
  if (location.pathname !== '/') return
  const query = new URLSearchParams(location.search)
  if (!query.has('code') && !query.has('error') && !/^#sign(in|up)-workspace(-|$)/.test(location.hash)) return
  document.documentElement.setAttribute('data-signing-in','')
  for (const href of ['/session-view.css','/conductor.css']) {
    const sheet = document.createElement('link')
    sheet.rel = 'stylesheet'
    sheet.href = href
    sheet.setAttribute('blocking','render')
    document.head.append(sheet)
  }
})()
