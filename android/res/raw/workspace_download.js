// Invoked only for the single blob requested by the active Luma tab.
// No page script gains native methods or access to the chosen destination.
((slot, url) => {
  if (location.origin !== 'https://luma.kaikoh.io' ||
      !/^\/workspace(?:\/|$)/.test(location.pathname) ||
      !/^blob:https:\/\/luma\.kaikoh\.io\/[0-9a-f-]{36}$/.test(url)) return false
  const link = [...document.querySelectorAll('a[download]')].find(a => a.href === url)
  const entry = window[slot] = {info: null}
  setTimeout(() => { delete window[slot] }, 300000)
  void (async () => {
    try {
      const response = await fetch(url, {credentials: 'omit', redirect: 'error'})
      if (!response.ok) throw Error()
      const blob = await response.blob()
      if (!blob.size || blob.size > 32 * 1024 * 1024) throw Error()
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let name = link?.download || 'Luma-file'
      if (bytes.length <= 512 && String.fromCharCode(...bytes.subarray(0, 9)) === 'LumaKey1.')
        name = 'Luma.lumakey'
      else if (!link && blob.type === 'image/png') name = 'Luma-diagram.png'
      else if (!link && blob.type === 'application/json') name = 'Luma-diagram.json'
      else if (!link && blob.type.startsWith('text/plain')) name = 'Luma-note.txt'
      entry.info = {size: bytes.length, name}
      entry.read = (offset, length) => {
        let data = ''
        for (let i = offset; i < offset + length; i += 8192)
          data += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, offset + length)))
        return btoa(data)
      }
    } catch { entry.info = false }
  })()
  return true
})
