import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {headers} from '../../site/lib/headers.js'

const script=await readFile(new URL('../res/raw/workspace_download.js',import.meta.url),'utf8')
const browser=await chromium.launch()
try {
  const page=await browser.newPage()
  const workspace='https://luma.kaikoh.io/workspace/notes'
  const responseHeaders={}
  headers({setHeader(name,value){responseHeaders[name]=value}},false,null,true,'https://luma.kaikoh.io')
  await page.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',headers:responseHeaders,body:'<html></html>'}))
  await page.goto(workspace)
  for(const [bytes,mime,name,suggested] of [
    [Buffer.from('LumaKey1.fixture.example'),'application/octet-stream','','Luma.lumakey'],
    [Buffer.from('{"kind":"workflow"}'),'application/json','','Luma-diagram.json'],
    [Buffer.from([137,80,78,71,13,10,26,10]),'image/png','','Luma-diagram.png'],
    [Buffer.alloc(426123,171),'application/octet-stream','note attachment.pdf','note attachment.pdf']
  ]){
    const url=await page.evaluate(({data,mime,name})=>{
      const blob=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:mime})
      const url=URL.createObjectURL(blob)
      if(name){
        const link=document.createElement('a')
        link.href=url
        link.download=name
        document.body.append(link)
      }
      return url
    },{data:bytes.toString('base64'),mime,name})
    assert.equal(await page.evaluate(script+'("testDownload",'+JSON.stringify(url)+')'),true)
    await page.waitForFunction(()=>window.testDownload.info!==null,null,{timeout:5000})
    assert.deepEqual(await page.evaluate('window.testDownload.info'),{name:suggested,size:bytes.length})
    const blocks=[]
    for(let offset=0;offset<bytes.length;offset+=192*1024){
      const size=Math.min(192*1024,bytes.length-offset)
      const chunk=await page.evaluate(({offset,size})=>window.testDownload.read(offset,size),{offset,size})
      blocks.push(Buffer.from(chunk,'base64'))
    }
    assert.deepEqual(Buffer.concat(blocks),bytes)
    await page.evaluate(url=>{delete window.testDownload;URL.revokeObjectURL(url)},url)
  }
  assert.equal(await page.evaluate(script+'("testDownload","https://luma.kaikoh.io/workspace")'),false)
  await page.goto('https://kaikoh.io/')
  assert.equal(await page.evaluate(script+'("testDownload","blob:https://luma.kaikoh.io/00000000-0000-0000-0000-000000000000")'),false)
  console.log('PASS  Android workspace browser key, diagram and note export under the portal content policy.')
} finally { await browser.close() }
