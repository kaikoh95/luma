// Set the surface before the first paint, including in the Mac WebKit host.
(() => {
  const preference=matchMedia('(prefers-color-scheme: dark)')
  function apply() {
    const choice=localStorage.getItem('appearance')
    const theme=choice==='light'||choice==='dark'?choice:preference.matches?'dark':'light'
    document.documentElement.dataset.theme=theme
  }
  apply()
  preference.addEventListener('change',apply)
  addEventListener('storage',apply)
  addEventListener('lumaTheme',apply)
})()
