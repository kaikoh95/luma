// Run with node scripts/setup-card.js <private-install-url>. Uses local assets only.
import { isIPv4 } from 'node:net'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import QRCode from 'qrcode'
import icons from '../web/icons.js'

const [installer] = process.argv.slice(2)
const host = /^http:\/\/(100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}):9443\/install$/.exec(installer)?.[1]
if (process.argv.length !== 3 || !host || !isIPv4(host)) {
  console.error('Pass a private http:// Tailscale IPv4 install URL on port 9443 ending in /install.')
  process.exit(1)
}

const tailscale = 'https://tailscale.com/download'
const file = name => new URL('../' + name, import.meta.url)
const image = await readFile(file('web/orb.png'), 'base64')
const code = url => QRCode.toString(url, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' })
const [getTailscale, getLuma] = await Promise.all([code(tailscale), code(installer)])
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ offline: true })
  await page.setContent(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Luma · Set up a new device</title>
<style>
@page { size:A4; margin:0 }
* { box-sizing:border-box; margin:0 }
body { width:210mm; height:296mm; padding:12.5mm 15mm; color:#1c2c29; font:16.5px/1.48 "Helvetica Neue",Arial,sans-serif; letter-spacing:-.019em; -webkit-print-color-adjust:exact; display:flex; flex-direction:column; justify-content:space-between }
header { position:relative; isolation:isolate; padding-right:165px }
header p { max-width:470px; font-size:17px; color:#505f5a; text-wrap:balance }
.eyebrow { color:#087769; font-weight:650; font-size:13px; letter-spacing:.115em }
h1 { font-weight:590; margin:7px 0 9px; font-size:44px; letter-spacing:-.044em; line-height:1.16 }
.orb { position:absolute; right:26px; top:12px; width:110px; height:110px }
.orb::before { content:''; z-index:-1; position:absolute; inset:-54px -68px; background:radial-gradient(ellipse,#bbf4eb99 0%,#caf0fd39 45%,transparent 72%) }
.orb img { width:100%; filter:drop-shadow(0 8px 9px #4dd3c53d) }
.face { position:absolute; inset:36% 23% 32%; display:flex; align-items:center; justify-content:space-evenly }
.face i { display:block; height:36%; width:13%; background:#143c40; border-radius:60%; position:relative }
.face i::before { position:absolute; content:''; border-radius:50%; background:#ebfffb; width:38%; height:22%; top:15%; left:20% }
.face em { display:block; border:2px solid #143c40; border-top:none; width:17%; height:15%; border-radius:0 0 12px 12px; transform:translateY(6px) }
.star { position:absolute; background:#6bc8b7; width:18px; height:22px; clip-path:polygon(50% 0,60% 30%,70% 42%,100% 50%,70% 59%,60% 70%,50% 100%,39% 70%,30% 59%,0 50%,31% 41%,41% 30%) }
.one { top:20%; left:-17% }
.two { top:5%; right:0; width:13px; height:16px; background:#e4b948 }
.three { bottom:11%; right:-10%; width:12px; height:14px }
section { border-top:1px solid #d8e5df; padding-top:24px; display:flex; align-items:flex-start; gap:20px }
.copy { flex:1; min-width:0 }
h2 { display:flex; align-items:center; gap:12px; font-size:24px; font-weight:610; letter-spacing:-.043em; line-height:1.3; margin-bottom:12px }
h2 span { display:grid; place-items:center; background:#e2f5ef; color:#087769; width:33px; height:33px; border-radius:50%; font-weight:650; font-size:17px }
section p { color:#42524d }
strong { color:#203b35; font-weight:620 }
p+p { margin-top:9px }
a { color:#087769; text-decoration:none; display:inline-block; margin-top:12px; font-weight:590; letter-spacing:-.015em; border-bottom:1px solid #95cfc4; white-space:nowrap }
.qr { display:block; flex:none; width:162px; margin:8px 0 0; border:1px solid #dce8e4; border-radius:16px; padding:2px }
.qr svg { width:100%; display:block; border-radius:14px }
footer { display:flex; gap:16px; background:#eff8f4; border-radius:18px; padding:19px 23px; font-size:15.5px; color:#254d44; line-height:1.5 }
footer svg { flex:none; width:24px; height:24px; color:#087769 }
footer strong { display:block; margin-bottom:3px }
</style>
</head>
<body>
<header>
  <div aria-hidden="true" class="orb">
    <img src="data:image/png;base64,${image}" alt="">
    <div class="face"><i></i><em></em><i></i></div>
    <b class="star one"></b><b class="star two"></b><b class="star three"></b>
  </div>
  <div class="eyebrow">QUICK START</div>
  <h1>Set up Luma</h1>
  <p>Use the links or scan the codes in order. Keep the primary Mac awake with Tailscale running and Luma’s private web access on.</p>
</header>
<section>
  <div class="copy">
    <h2><span>1</span>Connect to Tailscale</h2>
    <p>Install Tailscale on the new device. For your own devices, sign in with the <strong>same Tailscale account</strong> as the primary Mac.</p>
    <p><strong>Joining someone else’s hub?</strong> Use your own account. Ask the owner to share only the hub Mac in Tailscale, then accept the invitation.</p>
    <p>Turn on Tailscale. If approval is required, ask the network admin to approve the new device.</p>
    <a href="${tailscale}">${tailscale}</a>
  </div>
  <a class="qr" href="${tailscale}" aria-label="Download Tailscale">${getTailscale}</a>
</section>
<section>
  <div class="copy">
    <h2><span>2</span>Install Luma</h2>
    <p>Open the private installer below and choose your platform. For iPhone, you’ll need Xcode on a Mac.</p>
    <p>For optional AI help, choose <strong>Copy prompt</strong>. Review it before pasting it into a trusted assistant.</p>
    <a href="${installer}">${installer}</a>
  </div>
  <a class="qr" href="${installer}" aria-label="Open the private Luma installer">${getLuma}</a>
</section>
<section>
  <div class="copy">
    <h2><span>3</span>Pair the installed app</h2>
    <p>On the primary Mac, the owner opens <strong>Accounts → Pair device</strong> for your Luma account, selects the Tailscale address and creates a fresh, one-use app invitation.</p>
    <p>Open Luma on the new device. Scan that pairing code or paste the invitation in the app. Confirm the account and device name before connecting.</p>
  </div>
</section>
<footer>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons.ShieldCheck}</svg>
  <div><strong>Keep invitations and pairing codes private.</strong>Never paste them into an AI chat. Leave public DNS, Tailscale Funnel, Serve and exit nodes off for this setup.</div>
</footer>
</body>
</html>`)
  await page.evaluate(() => document.fonts.ready)
  const fits = await page.evaluate(() => document.body.scrollHeight <= document.body.clientHeight &&
    document.body.scrollWidth <= document.body.clientWidth)
  if (!fits) throw new Error('Setup guide does not fit on one page.')
  const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, tagged: true })
  if ((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length !== 1)
    throw new Error('Expected a single PDF page.')
  await mkdir(file('tmp/'), { recursive: true })
  await writeFile(file('tmp/Luma-Setup.pdf'), pdf, { mode: 0o600 })
  console.log('Created tmp/Luma-Setup.pdf')
} finally {
  await browser.close()
}
