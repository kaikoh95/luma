import {sensitive} from './agent-handoffs.js'

export const nativeOutcomeInstructions=[
  'End the final reply with one line: LUMA_OUTCOME {"status":"verified","observed":"what you read back after the action, or the source of the requested read"}.',
  'Use verified only for the requested result you observed. An accepted command or opened app confirms only that step. If the user asked for several results, observe each one before reporting completion.',
  'Use status unavailable with observed explaining the specific limitation if you only inspected and are certain you sent no input or action. Try another authorized route when it can verify the result. Use status uncertain if you may have acted without being able to verify. Do not repeat input after an ambiguous result. Observe the current state first.',
  'Put the user-facing answer above that line. Keep observed short and exclude credentials and private input. A LUMA_WAIT request and a LUMA_OUTCOME report belong to separate replies.'
].join(' ')

export function nativeOutcome(text){
  const lines=text.trimEnd().split(/\r?\n/)
  const last=lines.at(-1)
  if(!last?.startsWith('LUMA_OUTCOME ')) return {status:'uncertain',reply:text.trim()}
  const reply=lines.slice(0,-1).join('\n').trim()
  if(lines.slice(0,-1).some(line=>line.startsWith('LUMA_OUTCOME '))) return {status:'uncertain',reply:''}
  let result
  try{result=JSON.parse(last.slice('LUMA_OUTCOME '.length))}catch{}
  const {status,observed}=result||{}
  if(!reply || !['verified','unavailable','uncertain'].includes(status) || Object.keys(result).length!==2 ||
    typeof observed!=='string' || !observed.trim() || observed.length>400 || !observed.isWellFormed() ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(observed) || sensitive(observed)) return {status:'uncertain',reply}
  return {status,reply,observed:observed.trim()}
}
