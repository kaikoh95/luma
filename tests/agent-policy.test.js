// Validate actual macOS file boundaries using temporary, synthetic inputs.
// No vendor applications, user files, sign-in or network access are needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {nativeCommand} from '../hub/agent-workers.js'

for(const id of ['codex','gemini','claude']){
  test('Mac '+id+' policy isolates ordinary files, rules and past sessions',{skip:process.platform!=='darwin'},async t=>{
    const base=realpathSync(mkdtempSync(join(tmpdir(),'luma-policy-')))
    t.after(()=>rmSync(base,{force:true,recursive:true}))
    const work=join(base,'work'),home=join(base,'home'),root=join(base,'package')
    for(const folder of [work,root,join(home,'Documents'),join(home,'.codex','sessions')]) mkdirSync(folder,{recursive:true})
    const personal=join(home,'Documents','personal.txt'),past=join(home,'.codex','sessions','other.jsonl')
    for(const file of [personal,past]) writeFileSync(file,'fixture')
    const binary=realpathSync(process.execPath)
    const cmd=await nativeCommand(id,{home,root,file:binary,script:join(root,'fixture.js')},work,{type:'object'})
    const index=cmd.args.indexOf('-p')
    const script=`
      const fs=require('node:fs')
      const [personal,past,policy]=process.argv.slice(1)
      const works=fn=>{try{fn();return true}catch{return false}}
      const scratch=works(()=>{fs.writeFileSync('scratch','ok');fs.readFileSync('scratch')})
      process.stdout.write(JSON.stringify([scratch,works(()=>fs.readFileSync(personal)),
        works(()=>fs.writeFileSync(personal,'changed')),works(()=>fs.readFileSync(past)),
        works(()=>fs.writeFileSync(policy,'changed'))]))
    `
    const policy=join(work,id==='codex'?'schema.json':'policy.json')
    if(id==='claude') writeFileSync(policy,'{}')
    const actual=execFileSync(cmd.file,[...cmd.args.slice(0,index+2),binary,'-e',script,personal,past,policy],
      {cwd:work,env:cmd.env,timeout:9000,encoding:'utf8'})
    assert.deepEqual(JSON.parse(actual),[true,false,false,false,false])
  })
}
