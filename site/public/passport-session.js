// This origin is fixed even when a self-hosted build changes its portal URL.
export const logoutURL='https://kaikoh.io/api/auth/passport-logout'
export function hostedPassport(origin,project){
  return origin==='https://luma.kaikoh.io' && !!project?.passportClientId
}

// A second Luma tab may offer sign-in as soon as the local cookie is cleared.
// Wait for the shared sign-out before starting a new authorization request.
export function sequence(work){
  return navigator.locks ? navigator.locks.request('luma.passport',work) : work()
}

export async function readSession(options){
  const read=async()=>{
    const response=await fetch('/api/session',options)
    return {response,data:response.ok?await response.json():null}
  }
  const current=await read()
  if(!current.data?.renew) return current
  const signal=options.signal
  return sequence(async()=>{
    signal?.throwIfAborted()
    // Use the current cookies after acquiring the lock. Another tab might
    // have already renewed, signed out, or signed into a different account.
    const renewed=await fetch('/api/session',{
      method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json'},body:'{"renew":true}',signal
    })
    if(!renewed.ok) return {response:renewed,data:null}
    return read()
  })
}

export function signOut(local){
  return sequence(async()=>{
    const result=await local()
    if(!result.passport) return true
    try{
      const response=await fetch(logoutURL,{
        method:'POST',credentials:'include',cache:'no-store',redirect:'error',referrerPolicy:'strict-origin',
        headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(12000)
      })
      return response.status===204
    }catch{return false}
  })
}
