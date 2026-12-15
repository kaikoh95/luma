// Stable wire identity retained for clients and saved plans from Luma 0.3.
// Never infer the machine's OS or action support from this identifier.
export const baseId='mac'
export function platformFor(os=process.platform){
  return ({darwin:'macos',win32:'windows',linux:'linux'})[os]||'other'
}
export function defaultName(platform){
  return ({macos:'Mac',windows:'Windows PC',linux:'Linux host'})[platform]||'Coordinator'
}
