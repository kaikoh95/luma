// Run before the header can paint. The shared identity provider returns to /.
// Only the normal sign-in client can verify it and choose a workspace page.
(() => {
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
