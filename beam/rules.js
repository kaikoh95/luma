// The service and the extension apply the same destination rules independently.
const hostname=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
const privateField=/token|password|passcode|secret|credential|(?:^|[_-])key|auth|session|otp|ticket|^code$|^state$|config|signin|signature/i
const privateValue=/(?:^|[=/?#&])(?:sk-|github_pat_|gh[pousr]_|eyJ)[\w.-]+|^\d{5,8}$|^[\w+/=-]{24,}$/i
export function beamAddress(raw){
  try{
    if(typeof raw!=='string' || raw.length>1500 || /[\\\s\p{C}]/u.test(raw)) return
    const url=new URL(raw)
    if(url.protocol!=='https:' || url.username || url.password || url.port || !hostname.test(url.hostname) ||
      /\.(?:local|internal|localhost|lan|home|arpa|onion)$/i.test(url.hostname)) return
    const parts=decodeURIComponent(url.pathname).split('/').filter(Boolean)
    const fields=[...url.searchParams,...new URLSearchParams(url.hash.slice(1))]
    if(fields.some(([key,value])=>privateField.test(key)||privateValue.test(value)) ||
      parts.some(part=>privateField.test(part)||privateValue.test(part)) ||
      (url.hash && privateValue.test(decodeURIComponent(url.hash.slice(1))))) return
    return url
  }catch{}
}
