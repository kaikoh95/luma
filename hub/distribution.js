import { createHash } from 'node:crypto'
import { createReadStream,existsSync,statSync,lstatSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { requireThat } from './core.js'

const names={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip',android:'Luma-Android-debug.apk',ios:'Luma-iOS-source.zip'}

// Only the four published binaries/source archives can leave the installation folder.
export function downloads(directory) {
  const cache=new Map()
  async function item(platform){
    const name=names[platform],path=join(directory,name)
    if(!existsSync(path)||!lstatSync(path).isFile()) return null
    const stats=statSync(path)
    const key=[stats.ino,stats.size,stats.mtimeMs,stats.ctimeMs].join('-')
    if(cache.get(name)?.key===key) return cache.get(name).promise
    const promise=(async()=>{
      const hash=createHash('sha256')
      for await(const chunk of createReadStream(path)) hash.update(chunk)
      return {platform,name,size:stats.size,sha256:hash.digest('hex'),url:'/releases/'+name}
    })()
    cache.set(name,{key,promise})
    try {return await promise} catch(e) {cache.delete(name);throw e}
  }
  return async function serve(path,res){
    if(path==='/releases/manifest.json') return {files:(await Promise.all(Object.keys(names).map(item))).filter(Boolean)}
    const platform=Object.keys(names).find(k=>path==='/releases/'+names[k])
    const file=platform && await item(platform)
    requireThat(file,404,'That build is not available on this Mac.')
    res.writeHead(200,{'Content-Type':platform==='android'?'application/vnd.android.package-archive':'application/zip',
      'Content-Length':file.size,'Content-Disposition':'attachment; filename="'+file.name+'"',
      'Content-Security-Policy':"default-src 'none'; sandbox"})
    await pipeline(createReadStream(join(directory,file.name)),res)
  }
}
