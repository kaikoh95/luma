// Completion checks describe the receipts Luma can actually verify. They
// never authorize a tool, and never accept a checklist from a model.
import {safeArtifactName} from './agent-tools.js'

const tools=new Map([
  ['machines.act',['action','Run the requested machine action with machines.act and wait for a receipt.']],
  ['machines.inspect',['inspection','Use machines.inspect for current device information.']],
  ['math.calculate',['calculation','Use math.calculate for the arithmetic.']]
])
const saves=/\b(save|create|write|export|generate|make|produce|update|edit|store|put|rename|append|record)\b/i
const edits=/\b(edit|update|overwrite|append)\b/i
const calculator=/\b(?:use|using|with) (?:the |a )?(?:calculator|math\.calculate)\b/i
// Consume quoted names in one match so "quarterly summary.csv" does not
// accidentally require a second, unrelated file named summary.csv.
const names=/(?:^|[\s,;(])(?:(["'\x60])([\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*\.(?:txt|md|csv|json))\1|([\p{L}\p{N}][\p{L}\p{M}\p{N}_.-]*\.(?:txt|md|csv|json)))(?=$|[\s,;!?)\]]|\.(?:\s|$))/giu

export function requiredChecks(text,initial,{machine,inspection,calculation}={}){
  const keys=new Set()
  if(machine) keys.add('machines.act')
  if(inspection) keys.add('machines.inspect')
  // A filename such as "Weekly update.md" is data. Verbs in the
  // surrounding request still require the original deliverable receipts.
  const request=text.replace(names,' ')
  if(calculation || calculator.test(request)) keys.add('math.calculate')
  if(saves.test(request) || edits.test(request)){
    const edit=edits.test(request)
    for(const match of text.matchAll(names)){
      const name=match[2]||match[3]
      if(edit || !initial.some(f=>f.name===name)) keys.add('file:'+name)
    }
  }
  return keys
}

const file=key=>key.slice(5)
export const missingChecks=(keys,proofs)=>[...keys].filter(key=>!proofs.has(key))
  .map(key=>tools.get(key)?.[1]||'Create or update '+file(key)+' in the workspace.')

export function checkSummary(keys,proofs){
  if(!keys.size) return
  const items=[]
  let verified=0
  for(const key of keys){
    const done=proofs.has(key)
    if(done) verified++
    if(items.length>=8) continue
    const kind=tools.get(key)?.[0]||'save'
    const name=kind==='save' && safeArtifactName(file(key))
    items.push({kind,verified:done,...(name?{name}:{})})
  }
  return {total:keys.size,verified,items}
}

// A named sequence can contain the same tool several times. Each step
// earns its own check only after the destination returns a receipt.
export function actionChecks(total,verified){
  return {total,verified,items:Array.from({length:Math.min(total,8)},(_,i)=>({kind:'action',verified:i<verified}))}
}
