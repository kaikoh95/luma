// The launcher under test is the Luma.sh text the packager ships, read from
// the packager's source. Each case runs it in a temporary folder against a
// stand-in for the bundled Node, so nothing here starts Luma or needs Linux.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// The packager holds the launcher as a bytes literal. With no backslash in
// it, the literal's text is the shipped file byte for byte.
const launcher=/^LINUX_LAUNCH = b"""([^\\]*?)"""$/m
  .exec(readFileSync(new URL('../scripts/package-coordinator.py',import.meta.url),'utf8'))?.[1]
const skip=process.platform==='win32' && 'The Linux launcher is a POSIX shell script'

// The loader's own line on Debian 12 and on Rocky 8 when libatomic is not installed. It exits 127.
const missing='./node: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory'
// Its line on Ubuntu 18.04, whose glibc is too old for Node.js 26. It exits 1.
const glibc="./node: /lib/aarch64-linux-gnu/libc.so.6: version `GLIBC_2.28' not found (required by ./node)"
const quote=text=>"'"+text.replaceAll("'","'\\''")+"'"
// A bundled Node that cannot start. Every call records its arguments, prints the message and fails.
const broken=(message,code)=>'echo "$*" >> "$calls"\nprintf "%s\\n" '+quote(message)+' >&2\nexit '+code+'\n'
// A bundled Node that starts. It answers --version and records how any other call reached it.
const working='[ "$1" = --version ] && { echo v26.13.0; exit 0; }\n'+
  'printf "%s\\n" "$# $*" "$(pwd -P)" "$(umask)" "${NODE_OPTIONS+set}" "${NODE_PATH+set}" "$$" >> "$calls"\nexit 7\n'

function launch(t,shell,node){
  assert.ok(launcher?.startsWith('#!/bin/sh\n'),'The packager no longer holds the launcher as a plain bytes literal')
  // Resolved, because the stand-in reports its working folder without symbolic links.
  const root=realpathSync(mkdtempSync(join(tmpdir(),'luma-launcher-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const calls=join(root,'calls')
  for(const folder of ['coordinator','elsewhere']) mkdirSync(join(root,folder))
  writeFileSync(join(root,'Luma.sh'),launcher)
  writeFileSync(join(root,'coordinator/node'),'#!/bin/sh\ncalls='+quote(calls)+'\n'+node,{mode:0o755})
  // Start from another folder with a wide umask and both Node variables set, so
  // the folder, the private umask and the clean environment can only be the launcher's doing.
  const mask=process.umask(0o022)
  try{
    const out=spawnSync(shell,[join(root,'Luma.sh')],{cwd:join(root,'elsewhere'),encoding:'utf8',timeout:10000,
      env:{PATH:process.env.PATH,NODE_OPTIONS:'--no-warnings',NODE_PATH:'/ignored'}})
    assert.ifError(out.error)
    return {out,root,calls:existsSync(calls)?readFileSync(calls,'utf8').split('\n').slice(0,-1):[]}
  }finally{
    process.umask(mask)
  }
}

// Debian and Ubuntu run /bin/sh as dash, Fedora and Red Hat as bash. macOS has both.
for(const shell of ['/bin/sh','/bin/dash'].filter(shell=>shell==='/bin/sh' || existsSync(shell))){
  test(shell+' launcher names libatomic and its packages when the bundled Node cannot load it',{skip},t=>{
    const {out,calls}=launch(t,shell,broken(missing,127))
    assert.equal(out.status,1,out.stderr)
    assert.equal(out.stdout,'')
    assert.match(out.stderr,/^[^\n]+\n$/)
    for(const part of [/\blibatomic library\b/,/\blibatomic1 on Debian and Ubuntu\b/,/\blibatomic on Fedora and Red Hat\b/])
      assert.match(out.stderr,part)
    assert.deepEqual(calls.filter(call=>call.includes('hub/server.js')),[])
  })

  test(shell+' launcher replaces itself with the bundled Node in its folder, privately and without Node variables',{skip},t=>{
    const {out,root,calls}=launch(t,shell,working)
    assert.equal(out.status,7,out.stderr)
    assert.equal(out.stdout+out.stderr,'')
    const [args,folder,mask,options,path,pid,...more]=calls
    // The same process ID shows that the launcher replaced itself and did not start a child.
    assert.deepEqual({args,folder,mask:parseInt(mask,8),options,path,pid:+pid,more},
      {args:'3 --disable-sigusr1 hub/server.js --open',folder:join(root,'coordinator'),mask:0o077,options:'',path:'',pid:out.pid,more:[]})
  })

  test(shell+' launcher leaves any other failure of the bundled Node as it is',{skip},t=>{
    const {out,calls}=launch(t,shell,broken(glibc,1))
    assert.equal(out.status,1,out.stderr)
    assert.equal(out.stderr,glibc+'\n')
    assert.equal(out.stdout,'')
    assert.equal(calls.at(-1),'--disable-sigusr1 hub/server.js --open')
  })

  test(shell+' launcher adds nothing when a signal ends the bundled Node',{skip},t=>{
    const {out}=launch(t,shell,'kill -KILL $$\n')
    assert.equal(out.signal,'SIGKILL')
    assert.equal(out.stdout+out.stderr,'')
  })
}
