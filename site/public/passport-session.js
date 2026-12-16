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
