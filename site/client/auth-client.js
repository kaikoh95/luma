import {AuthClient} from '@supabase/auth-js'
import {createPassport} from './passport.js'

const home='https://luma.kaikoh.io/'
const recoveryURL=home+'?auth=recovery'
const lifetime=30*60*1000
const unavailable='Sign-in is unavailable. Try again later.'
const linkError='This link has expired or was opened in a different browser. Start again and open the newest link in the same browser within 30 minutes.'
const storageError='Allow browser storage for Luma, then try again.'
const verifierPattern=/^[A-Za-z0-9._~-]{43,128}(?:\/recovery)?$/

// Show only known delivery and registration errors. Provider diagnostics
// can contain personal information and request details.
class EmailError extends Error {}
const emailErrors=new Map([
  ['signup_disabled','Registration is closed. Sign in with an existing account.'],
  ['email_provider_disabled','Email sign-in is unavailable. Choose another sign-in method.'],
  ['email_address_not_authorized','Confirmation email is unavailable for this address. Try another sign-in method.'],
  ['over_email_send_rate_limit','Too many emails were requested. Wait a few minutes before trying again.'],
  ['over_request_rate_limit','Too many attempts. Wait a few minutes and try again.'],
  ['weak_password','Choose a longer password that you haven’t used before.']
])

// Only the single-use PKCE verifier may survive navigation. Email links often
// open in another tab. Google always comes back to the tab that started sign-in.
function verifiers(project,returnPanel){
  const key='luma.auth.pkce.'+project
  const area=google=>google?sessionStorage:localStorage
  function expire(store,saved,delay){
    setTimeout(()=>{
      try{if(store.getItem(key)===saved) store.removeItem(key)}catch{}
    },delay)
  }
  function read(google){
    try{
      const store=area(google), saved=store.getItem(key)
      if(!saved) return
      const {value,expires,workspace,panel}=JSON.parse(saved), remaining=expires-Date.now()
      if(typeof value==='string' && verifierPattern.test(value) &&
         Number.isSafeInteger(expires) && remaining>0 && remaining<=lifetime){
        expire(store,saved,remaining)
        return {value,workspace:workspace===true,panel}
      }
      store.removeItem(key)
    }catch{ /* Missing or disabled storage cannot complete a redirect. */ }
  }
  function clear(){
    for(const google of [true,false]) try{area(google).removeItem(key)}catch{}
  }
  read(true)
  read(false)
  return {
    clear,
    save(google,value){
      if(typeof value!=='string' || !verifierPattern.test(value)) throw new Error()
      const store=area(google)
      // A local panel name travels with this one-time verifier. It never
      // enters the provider URL. Password recovery has its own destination.
      const panel=value.endsWith('/recovery')?null:returnPanel()
      const saved=JSON.stringify({value,expires:Date.now()+lifetime,workspace:!!panel,panel:panel||undefined})
      store.setItem(key,saved)
      expire(store,saved,lifetime)
    },
    consume(){
      const google=read(true), email=read(false)
      clear()
      return {...(google||email),google:!!google}
    }
  }
}

function validateProject({url,publishableKey}={}){
  if(typeof url!=='string' || !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.supabase\.co$/.test(url) ||
     typeof publishableKey!=='string' || !/^sb_publishable_[A-Za-z0-9_-]{8,128}$/.test(publishableKey) ||
     location.origin+'/'!==home || !globalThis.crypto?.subtle)
    throw new Error(unavailable)
}

// The workspace can start the shared redirect. Only home handles callbacks,
// email credentials and account changes.
export async function startWorkspacePassport(config,panel){
  validateProject(config)
  if(!/^\/workspace(?:\/|$)/.test(location.pathname)) throw new Error(unavailable)
  const passport=createPassport(config,home,()=>panel)
  if(!passport.enabled) throw new Error(unavailable)
  verifiers(new URL(config.url).hostname,()=>panel).clear()
  passport.clear()
  try{await passport.start()}
  catch(error){passport.clear();throw error}
}

export function createAuth(config,returnPanel=()=>location.hash==='#signin-workspace'?'chat':null){
  const {url,publishableKey,google,email,passkeys}=config||{}
  const allowSignup=email===true && config.signup!==false
  const allowRecovery=email===true && config.recovery!==false
  validateProject(config)
  if(location.pathname!=='/') throw new Error(unavailable)

  const project=new URL(url), pkce=verifiers(project.hostname,returnPanel)
  const passport=createPassport(config,home,returnPanel)
  const memory=new Map()
  let busy=false, recovering=false, signedInUntil=0, redirect=null
  // auth-js only uses a supplied storage adapter with persistSession enabled.
  // The adapter is private to this page. An empty key also disables the SDK's
  // cross-tab session broadcasts. Only its fixed PKCE slot is copied out.
  const verifierKey='-code-verifier'
  const client=new AuthClient({
    url:project.origin+'/auth/v1',headers:{apikey:publishableKey},
    flowType:'pkce',experimental:{passkey:passkeys===true},
    autoRefreshToken:false,detectSessionInUrl:false,persistSession:true,storageKey:'',
    storage:{
      getItem:key=>memory.get(key)??null,
      removeItem:key=>{memory.delete(key)},
      setItem(key,value){
        if(key===verifierKey && redirect!==null){
          try{pkce.save(redirect,JSON.parse(value))}
          catch{throw new Error(storageError)}
        }
        memory.set(key,value)
      }
    },
    fetch:(url,options)=>fetch(url,{...options,redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'})
  })
  async function attempt(enabled,message,action){
    if(!enabled) throw new Error(unavailable)
    if(busy) throw new Error('Finish the current sign-in step first.')
    busy=true
    try{return await action()}
    catch(e){
      if(redirect!==null) pkce.clear()
      if(e instanceof EmailError) throw e
      throw new Error(e?.message===storageError?storageError:message)
    }finally{
      redirect=null
      busy=false
    }
  }
  function reset(){
    pkce.clear()
    passport.clear()
  }
  function begin(useGoogle){
    reset()
    redirect=useGoogle
  }
  function result({data,error}){
    if(error || !data) throw new Error()
    return data
  }
  function emailResult(reply){
    const message=emailErrors.get(reply.error?.code)
    if(message) throw new EmailError(message)
    return result(reply)
  }
  function success({session}){
    if(typeof session?.access_token!=='string' || !session.access_token) throw new Error()
    recovering=false
    signedInUntil=session.expires_at*1000
    reset()
    return {accessToken:session.access_token}
  }
  const supportsPasskeys=()=>passkeys===true && !!globalThis.PublicKeyCredential &&
    typeof navigator.credentials?.get==='function' && typeof navigator.credentials?.create==='function'
  const canRegister=()=>supportsPasskeys() && !recovering && signedInUntil>Date.now()
  return {
    passport:()=>attempt(passport.enabled,'Sign-in could not start. Allow browser storage and try again.',async()=>{
      reset()
      try{await passport.start()}
      catch(error){passport.clear();throw error}
    }),
    google:()=>attempt(google===true,'Google sign-in could not start. Try again.',async()=>{
      begin(true)
      // Signing out of Luma leaves Google signed in. Always let the visitor
      // choose which Google account to use on the next explicit sign-in.
      const data=result(await client.signInWithOAuth({provider:'google',options:{
        redirectTo:home,skipBrowserRedirect:true,queryParams:{prompt:'select_account'}
      }}))
      const destination=new URL(data.url)
      if(destination.origin!==project.origin || destination.pathname!=='/auth/v1/authorize' ||
         destination.searchParams.get('prompt')!=='select_account' ||
         destination.searchParams.get('redirect_to')!==home ||
         destination.searchParams.get('code_challenge_method')!=='s256') throw new Error()
      location.assign(destination.href)
    }),
    emailSignIn:(address,password)=>attempt(email===true,'Check your email and password and confirm your email before signing in.',async()=>{
      return success(emailResult(await client.signInWithPassword({email:address.trim(),password})))
    }),
    signUp:(address,password)=>attempt(allowSignup,'Could not create an account. Check your email and use a stronger password.',async()=>{
      begin(false)
      const data=emailResult(await client.signUp({email:address.trim(),password,options:{emailRedirectTo:home}}))
      return data.session?success(data):{pending:true}
    }),
    forgot:address=>attempt(allowRecovery,'Could not request a reset link. Wait a moment and try again.',async()=>{
      begin(false)
      emailResult(await client.resetPasswordForEmail(address.trim(),{redirectTo:recoveryURL}))
    }),
    async callback(){
      const here=new URL(location.href), query=here.searchParams
      const fragment=new URLSearchParams(here.hash.slice(1))
      const markers=['auth','code','error','error_code','error_description','access_token','refresh_token','token_type']
      if(!markers.some(k=>query.has(k)||fragment.has(k))) return null
      if(here.origin+'/'!==home || here.pathname!=='/' || here.username || here.password) throw new Error(linkError)
      try{history.replaceState(null,'',home)}catch{throw new Error(linkError)}
      const pending=passport.pending()
      if(query.has('state') || pending){
        return attempt(true,'Sign-in was cancelled or expired. Start again in this tab.',async()=>{
          if(here.hash){passport.clear();throw new Error()}
          const tokens=await passport.exchange(query,pending)
          const data=result(await client.setSession(tokens))
          return {...success(data),passportRefresh:data.session.refresh_token,workspace:!!pending.panel,panel:pending.panel}
        })
      }
      return attempt(true,linkError,async()=>{
        const code=query.get('code'), recovery=query.get('auth')==='recovery'
        if((recovery && !allowRecovery) || here.hash || !code || !/^[a-zA-Z0-9._~-]{1,1024}$/.test(code) ||
           query.size!==(recovery?2:1)) throw new Error()
        const saved=pkce.consume()
        if(!saved.value || (saved.google?google:email)!==true ||
           recovery!==saved.value.endsWith('/recovery')) throw new Error()
        memory.set(verifierKey,JSON.stringify(saved.value))
        const data=result(await client.exchangeCodeForSession(code))
        if(recovery || data.redirectType==='recovery'){
          if(!allowRecovery) throw new Error()
          signedInUntil=0
          recovering=true
          return {recovery:true}
        }
        return {...success(data),workspace:saved.workspace,panel:saved.panel}
      })
    },
    setPassword:password=>attempt(allowRecovery && recovering,'Could not update your password. Try a stronger password or request a new link.',async()=>{
      if(typeof password!=='string' || !password) throw new Error()
      emailResult(await client.updateUser({password}))
      return success(result(await client.getSession()))
    }),
    canRegister,
    async registerPasskey(){
      if(!canRegister()) throw new Error('Sign in again in this tab to add a passkey.')
      return attempt(true,'Passkey setup did not finish. Try again on a supported device.',async()=>{
        result(await client.registerPasskey())
      })
    },
    passkeySignIn:()=>attempt(supportsPasskeys(),'Passkey sign-in did not finish. Try again or choose another sign-in method.',async()=>{
      return success(result(await client.signInWithPasskey()))
    }),
    signOut:()=>attempt(true,'Could not confirm sign-out with the sign-in provider.',async()=>{
      signedInUntil=0
      recovering=false
      reset()
      try{
        const {error}=await client.signOut({scope:'local'})
        if(error) throw new Error()
      }finally{memory.clear()}
    })
  }
}
