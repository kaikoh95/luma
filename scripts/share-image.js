// Render an Open Graph card from the same responsive illustration as the website.
import {chromium} from 'playwright'
import {existsSync,readFileSync} from 'node:fs'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({viewport:{width:1200,height:630},reducedMotion:'reduce'})
  await page.route('https://card.invalid/**',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
    if(!['index.html','site.css','orb.png','inter.woff2'].includes(file)) return route.abort()
    return route.fulfill({path:'site/public/'+file})
  })
  await page.goto('https://card.invalid/')
  await page.addStyleTag({content:`header,footer,.skip,section:not(.hero),.actions,.caption{display:none!important}
    body{background:radial-gradient(ellipse at 85% 20%,#e8fbf4,transparent 70%),linear-gradient(135deg,#fffff9,#ecf6f8)}
    .hero{display:grid!important;grid-template-columns:1.3fr 1fr!important;align-items:center!important;height:630px!important;margin:0 65px!important;width:1070px!important;padding:0!important}
    h1{font-size:70px!important;letter-spacing:-.065em!important}
    .intro>p{font-size:23px!important;max-width:490px!important;line-height:1.5!important}
    .eyebrow{font-size:17px!important}`})
  await page.evaluate(async()=>{
    document.querySelector('.intro>p').textContent='Pair computers and phones. Share files, schedule routines and choose where to run your next task.'
    await document.fonts.ready
  })
  await page.screenshot({path:'site/public/social.png'})
}finally{await browser.close()}
