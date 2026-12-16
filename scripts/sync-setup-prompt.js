// Keep the public landing page self-contained and independent of the local app.
import {readFileSync,writeFileSync} from 'node:fs'
import {releasePage} from '../web/release.js'
const docs=readFileSync(new URL('../docs/install.md',import.meta.url),'utf8')
const page=new URL('../site/public/index.html',import.meta.url)
const prompt=docs.split('## Ask an AI assistant for help')[1]?.match(/\x60{3}text\n([\s\S]+?)\n\x60{3}/)?.[1]
const html=readFileSync(page,'utf8')
const block=/(<pre id="setup-prompt"[^>]*>)[\s\S]*?(<\/pre>)/
if(!prompt?.startsWith('Help me install the latest Luma release from GitHub.\n'+releasePage+'\n') ||
    prompt.split(releasePage).length!==2 || !block.test(html)) throw Error('Check the install guide, latest release link and public prompt.')
const escaped=prompt.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const output=html.replace(block,(_,start,end)=>start+escaped+end)
if(process.argv.includes('--check')){
  if(html!==output) throw Error('Update the public prompt with node scripts/sync-setup-prompt.js')
}else writeFileSync(page,output)
