// The runner of the per-OS proof gates (Contract 5.7):
// node tests/gates/run.js [--only <gate>] [--must <gate>,<gate>] [--write] [--smoke]
// The only writer of hub/connector-gate-results.js.
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {release,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {gates,RESULTS,SYSTEMS} from '../../hub/connector-gates.js';

// What a program's own process runs. The order comes over the channel, so a program
// can print what it likes without being taken for an answer. It never gets a fault.
const CHILD=`process.once('message',async({url,folder,smoke})=>{
  const log=line=>{process.send({log:String(line)});};
  const answer=await (await import(url)).default({folder,log,smoke,fault:null});
  process.send({answer},()=>process.exit(0));
});`;

// A note holds no path and no long hexadecimal text.
const REFUSED=[/(^|[\s"'`(=:[])(~|\.\.?)?\/\S/,/\\\S/,/\S\/\S*\.[A-Za-z0-9]+\b/,/[0-9a-f]{16,}/i];
const wellFormed=answer=>answer!==null&&typeof answer==='object'&&Object.keys(answer).sort().join()==='note,result'
  &&RESULTS.includes(answer.result)&&typeof answer.note==='string';
const failed=note=>({result:'failed',note,broken:true});

async function ask(program,{smoke,timeout,log}){
  if(!existsSync(program))return {result:'not run',note:'there is no program for this gate',broken:true};
  const folder=mkdtempSync(join(tmpdir(),'luma-gate-'));
  try{
    return await new Promise(done=>{
      const child=spawn(process.execPath,['--input-type=module','--eval',CHILD],{stdio:['ignore','ignore','inherit','ipc']});
      let answer,late=false;
      const timer=setTimeout(()=>{late=true;child.kill('SIGKILL');},timeout);
      child.on('message',message=>{if('log' in message)log(message.log);else answer=message;});
      child.on('error',()=>{clearTimeout(timer);done(failed('the program could not be started'));});
      child.on('close',code=>{
        clearTimeout(timer);
        if(late)done(failed('the time ran out'));
        else if(code!==0||!answer)done(failed('the program crashed'));
        else if(!wellFormed(answer.answer))done(failed('the answer had another form'));
        else if(REFUSED.some(pattern=>pattern.test(answer.answer.note)))done(failed('the note was refused'));
        else done({result:answer.answer.result,note:answer.answer.note.replace(/\s+/g,' ').trim()});
      });
      child.send({url:pathToFileURL(program).href,folder,smoke});
    });
  }finally{rmSync(folder,{recursive:true,force:true});}
}

// The whole file from its data, so that one form is kept whatever changed.
export function formatResults(results){
  const system=name=>`  ${name}: {\n${Object.keys(results[name]).sort().map(gate=>`    ${JSON.stringify(gate)}: ${JSON.stringify(results[name][gate])},\n`).join('')}  },\n`;
  return `// The record of the per-OS proof gates. Only tests/gates/run.js writes this file.\nexport const results = {\n${SYSTEMS.map(system).join('')}};\n`;
}

async function write(file,system,answers,today){
  const {results}=await import(`${pathToFileURL(file)}?${Date.now()}-${Math.random()}`);
  const os=process.platform==='darwin'?execFileSync('/usr/bin/sw_vers',['-productVersion'],{encoding:'utf8',timeout:10000}).trim():release();
  const entries={...results[system]};
  // On macOS a program that answered has signed its copy of Node with no identity, as
  // mac/build.sh does by itself. No other entry names a signature.
  for(const [gate,{result,note,broken}] of answers){
    const build=system==='macos'&&!broken?'ad-hoc':null;
    entries[gate]={result,at:today,build,os,node:process.versions.node,note};
  }
  writeFileSync(`${file}.tmp`,formatResults({...results,[system]:entries}));
  renameSync(`${file}.tmp`,file);
}

function parse(args){
  const options={only:null,must:[],write:false,smoke:false};
  for(let at=0;at<args.length;at++){
    if(args[at]==='--write')options.write=true;
    else if(args[at]==='--smoke')options.smoke=true;
    else if(args[at]==='--only'&&Object.hasOwn(gates,args[at+1]))options.only=args[++at];
    else if(args[at]==='--must'&&args[at+1])options.must=args[++at].split(',');
    else return null;
  }
  return options;
}

export async function run(args,{
  programs=fileURLToPath(new URL('.',import.meta.url)),
  file=fileURLToPath(new URL('../../hub/connector-gate-results.js',import.meta.url)),
  system={darwin:'macos',win32:'windows'}[process.platform]??'linux',
  timeout=170000,
  today=new Date().toISOString().slice(0,10),
  print=line=>console.log(line),
  log=line=>console.error(line),
}={}){
  const options=parse(args);
  if(!options){print('usage: node tests/gates/run.js [--only <gate>] [--must <gate>,<gate>] [--write] [--smoke]');return 1;}
  // windows-pipe concerns Windows alone, so no other system is asked for it.
  const names=options.only?[options.only]:Object.keys(gates).filter(name=>name!=='windows-pipe'||system==='windows');
  const answers=new Map();
  let code=0;
  for(const name of names){
    const answer=await ask(join(programs,`${name}.js`),{smoke:options.smoke,timeout,log});
    answers.set(name,answer);
    if(answer.broken)code=1;
    print(`${name} ${system} ${answer.result}: ${answer.note}`);
  }
  for(const name of options.must){
    if((answers.get(name)?.result??'not run')!=='not run')continue;
    print(`--must: ${name} said not run`);
    code=1;
  }
  if(options.write&&!options.smoke)await write(file,system,answers,today);
  return code;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))process.exitCode=await run(process.argv.slice(2));
