// Package the exact files exposed by the self-hosted web server. Never
// publish the source tree or a directory containing deployment state.
import {mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import qr from 'qrcode'
import {assets,origin,screens} from '../server.js'

export function buildPortal(out) {
  const {pages,version}=assets(true)
  const directory=join(out,'static')
  rmSync(directory,{force:true,recursive:true})
  mkdirSync(directory,{recursive:true})
  for(const [path,{files,type}] of pages){
    const filename=path==='/'?'index.html':path.slice(1)+(type==='html'?'.html':'')
    if(!/^[a-z0-9-]+[.][a-z0-9]+$/i.test(filename)) throw Error('Invalid public path')
    writeFileSync(join(directory,filename),files.identity)
  }
  const release=pages.get('/').files.identity.toString().match(/href="(https:\/\/github\.com\/[\w-]+\/[\w.-]+\/releases\/latest)\/download\//)?.[1]
  if(!release) throw Error('Missing public release')
  writeFileSync(join(directory,'_headers'),`/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Strict-Transport-Security: max-age=86400
  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'
/release-qr.png
  Cache-Control: public,max-age=86400
`)
  writeFileSync(join(out,'generated.js'),[
    'export const origin='+JSON.stringify(origin),
    'export const version='+JSON.stringify(version),
    'export const screens=new Map('+JSON.stringify([...screens])+')'
  ].join('\n'))
  return qr.toFile(join(directory,'release-qr.png'),release,{margin:2,width:500,errorCorrectionLevel:'M'})
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  await buildPortal(fileURLToPath(new URL('../build/cloud',import.meta.url)))
}
