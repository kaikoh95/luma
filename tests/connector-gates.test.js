import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

// The names, systems, words and sentences as Contract 5.7 writes them.
const GATES=['press-needs-presence','peer-observed','local-bearer-not-readable','socket-private','windows-pipe'];
const SYSTEMS=['macos','windows','linux'];
const RESULTS=['passed','failed','not run'];
const SENTENCES=['On this computer a press stops only an agent that stays inside its tools.','A run on this computer can use every local connection.','Another program of this user may be able to act as the dashboard.','Another user of this computer has not been ruled out.'];
const FIELDS=['result','at','build','os','node','note'];

const gatesModule=()=>import('../hub/connector-gates.js');
const runner=()=>import('./gates/run.js');
const load=async file=>(await import(`${pathToFileURL(file)}?${Math.random()}`)).results;

test('five gates for three systems stand in the file. A missing one, another word and an unknown gate count as not run',async()=>{
  const {createGates,gates}=await gatesModule();
  const {results}=await import('../hub/connector-gate-results.js');
  assert.deepEqual(Object.keys(gates),GATES);
  assert.ok(Object.isFrozen(gates)&&Object.values(gates).every(Object.isFrozen));
  assert.deepEqual(Object.keys(results),SYSTEMS);
  for(const system of SYSTEMS){
    assert.deepEqual(Object.keys(results[system]).sort(),[...GATES].sort(),system);
    for(const gate of GATES){
      assert.deepEqual(Object.keys(results[system][gate]),FIELDS,`${system} ${gate}`);
      assert.ok(RESULTS.includes(results[system][gate].result),`${system} ${gate}`);
      assert.equal(createGates({system}).result(gate),results[system][gate].result);
    }
  }
  const odd={macos:{'peer-observed':{result:'Passed'},'socket-private':{},'windows-pipe':null,'made-up':{result:'passed'}}};
  const made=createGates({system:'macos',results:odd});
  for(const gate of [...GATES,'made-up','constructor','__proto__'])assert.equal(made.result(gate),'not run',gate);
  for(const results of [{},{macos:null}]){
    const none=createGates({system:'macos',results});
    assert.equal(none.result('peer-observed'),'not run');
    assert.deepEqual(none.sentences(),SENTENCES);
  }
});

test('sentences, standing and door for each mix of results, windows without windows-pipe among them',async()=>{
  const {createGates}=await gatesModule();
  for(const system of SYSTEMS)for(let mix=0;mix<3**GATES.length;mix++){
    const words=GATES.map((gate,at)=>RESULTS[Math.floor(mix/3**at)%3]);
    const results={[system]:Object.fromEntries(GATES.map((gate,at)=>[gate,{result:words[at]}]))};
    const made=createGates({system,results}),label=`${system} ${words}`;
    assert.deepEqual(made.sentences(),SENTENCES.filter((_,at)=>words[at]!=='passed'),label);
    assert.equal(made.standing(),words[0]==='passed',label);
    assert.equal(made.door(),system!=='windows'||words[4]==='passed',label);
  }
});

// Made-up gate programs: each is the body of its default export.
function world(programs){
  const root=mkdtempSync(join(tmpdir(),'luma-gates-test-'));
  writeFileSync(join(root,'package.json'),'{"type":"module"}');
  for(const [gate,body] of Object.entries(programs))writeFileSync(join(root,`${gate}.js`),`export default async ({folder,log,smoke,fault})=>{${body}};\n`);
  return root;
}
const says=(result,note='made up')=>`return ${JSON.stringify({result,note})};`;
async function gatesRun(root,args,options={}){
  const {run}=await runner();
  const lines=[],logged=[];
  const code=await run(args,{programs:root,system:'macos',print:line=>lines.push(line),log:line=>logged.push(line),...options});
  return {code,lines,logged};
}
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};

test('the runner over made-up programs in a temporary folder: passed, failed, not run, a crash, a hang and a wrong answer. A hang is ended by its PID. --must turns a not run of a named gate into exit 1 with its name',async()=>{
  const answered=world({'press-needs-presence':says('passed'),'peer-observed':says('failed'),
    'local-bearer-not-readable':`const {statSync}=await import('node:fs');return {result:statSync(folder).isDirectory()&&fault===null&&smoke===false?'not run':'failed',note:'needs a thing'};`,
    'socket-private':`log('a line');return {result:'passed',note:'made up'};`});
  const broken=world({'press-needs-presence':`throw new Error('crash');`,
    'peer-observed':`log(process.pid);setInterval(()=>{},1000);await new Promise(()=>{});`,
    'local-bearer-not-readable':says('ok'),'socket-private':`process.exit(0);`});
  try{
    const good=await gatesRun(answered,[]);
    assert.equal(good.code,0);
    assert.deepEqual(good.lines,['press-needs-presence macos passed: made up','peer-observed macos failed: made up','local-bearer-not-readable macos not run: needs a thing','socket-private macos passed: made up']);
    assert.deepEqual(good.logged,['a line']);

    const bad=await gatesRun(broken,[],{timeout:5000});
    assert.equal(bad.code,1);
    assert.deepEqual(bad.lines.map(line=>line.split(':')[0]),GATES.slice(0,4).map(gate=>`${gate} macos failed`));
    assert.equal(bad.logged.length,1);
    assert.equal(alive(Number(bad.logged[0])),false);

    const must=await gatesRun(answered,['--must','socket-private,local-bearer-not-readable']);
    assert.equal(must.code,1);
    assert.equal(must.lines.at(-1),'--must: local-bearer-not-readable said not run');
    assert.equal((await gatesRun(answered,['--must','socket-private,peer-observed'])).code,0);

    const one=await gatesRun(answered,['--only','socket-private']);
    assert.deepEqual([one.code,one.lines],[0,['socket-private macos passed: made up']]);
    const missing=await gatesRun(answered,['--only','windows-pipe']);
    assert.deepEqual([missing.code,missing.lines],[1,['windows-pipe macos not run: there is no program for this gate']]);
    for(const args of [['--only','made-up'],['--fault','chain'],['--must']])assert.equal((await gatesRun(answered,args)).code,1,String(args));
  }finally{rmSync(answered,{recursive:true,force:true});rmSync(broken,{recursive:true,force:true});}
});

test('--write changes the entries of one system only and keeps the form. --smoke writes nothing. A note with a path or a long hexadecimal text is refused',async()=>{
  const shipped=readFileSync(new URL('../hub/connector-gate-results.js',import.meta.url),'utf8');
  const root=world({'press-needs-presence':says('passed'),'peer-observed':`return {result:smoke?'not run':'passed',note:'made up'};`,
    'local-bearer-not-readable':says('not run'),'socket-private':says('failed','owner and/or mode')});
  const file=join(root,'results.js');
  writeFileSync(file,shipped);
  try{
    const before=await load(file);
    await gatesRun(root,['--smoke','--write'],{file});
    assert.equal(readFileSync(file,'utf8'),shipped);
    await gatesRun(root,[],{file});
    assert.equal(readFileSync(file,'utf8'),shipped);

    assert.equal((await gatesRun(root,['--write'],{file,today:'2001-02-03'})).code,0);
    const first=readFileSync(file,'utf8'),after=await load(file);
    assert.deepEqual([after.windows,after.linux],[before.windows,before.linux]);
    assert.deepEqual(after.macos['windows-pipe'],before.macos['windows-pipe']);
    const entry=after.macos['socket-private'];
    assert.deepEqual(Object.keys(entry),FIELDS);
    assert.deepEqual([entry.result,entry.at,entry.build,entry.node,entry.note],['failed','2001-02-03','ad-hoc',process.versions.node,'owner and/or mode']);
    assert.ok(typeof entry.os==='string'&&entry.os);
    for(const system of SYSTEMS)assert.deepEqual(Object.keys(after[system]),[...GATES].sort(),system);
    await gatesRun(root,['--write'],{file,today:'2001-02-04'});
    assert.equal(readFileSync(file,'utf8'),first.replaceAll('2001-02-03','2001-02-04'));

    await gatesRun(root,['--write','--only','peer-observed'],{file,today:'2001-02-05'});
    const only=await load(file);
    assert.equal(only.macos['peer-observed'].at,'2001-02-05');
    assert.equal(only.macos['socket-private'].at,'2001-02-04');

    for(const note of ['held in /private/tmp/x','read ~/key','in C:\\Users\\x','see hub/connector.js','(/tmp)','key 0123456789abcdef0123456789abcdef']){
      writeFileSync(join(root,'socket-private.js'),`export default async()=>(${JSON.stringify({result:'passed',note})});\n`);
      const refused=await gatesRun(root,['--write','--only','socket-private'],{file});
      assert.equal(refused.code,1,note);
      assert.ok(!refused.lines.join().includes(note),note);
      const written=(await load(file)).macos['socket-private'];
      assert.equal(written.result,'failed',note);
      assert.ok(!written.note.includes(note),note);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('a record names a signature only for a program that answered, and only on macOS',async()=>{
  const root=world({'press-needs-presence':says('passed'),'peer-observed':says('not run'),'local-bearer-not-readable':`throw new Error('crash');`});
  const file=join(root,'results.js');
  writeFileSync(file,readFileSync(new URL('../hub/connector-gate-results.js',import.meta.url),'utf8'));
  try{
    await gatesRun(root,['--write'],{file});
    const builds=Object.entries((await load(file)).macos).map(([gate,entry])=>[gate,entry.build]);
    // socket-private has no program here.
    assert.deepEqual(Object.fromEntries(builds),{'press-needs-presence':'ad-hoc','peer-observed':'ad-hoc','local-bearer-not-readable':null,'socket-private':null,'windows-pipe':null});
    await gatesRun(root,['--write','--only','press-needs-presence'],{file,system:'linux'});
    assert.equal((await load(file)).linux['press-needs-presence'].build,null);
  }finally{rmSync(root,{recursive:true,force:true});}
});
