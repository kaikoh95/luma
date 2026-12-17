import {hostedPassport,logoutURL} from '../public/passport-session.js'

export function headers(res,login,supabase,workspace,origin,privacy=false){
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Referrer-Policy',login?'strict-origin':'no-referrer')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Strict-Transport-Security','max-age=86400')
  res.setHeader('Cross-Origin-Opener-Policy',login?'same-origin-allow-popups':'same-origin')
  res.setHeader('Permissions-Policy','camera=(), geolocation=(), display-capture='+(workspace?'(self)':'()')+', microphone='+(workspace?'(self), on-device-speech-recognition=(self)':'()'))
  const gis=login&&!supabase?' https://accounts.google.com/gsi/':''
  const logout=(login||workspace||privacy) && hostedPassport(origin,supabase)?' '+logoutURL:''
  const connect=login&&supabase?' '+supabase.url+'/auth/v1/':gis
  res.setHeader('Content-Security-Policy',`default-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; font-src 'self'; manifest-src 'self'; script-src 'self'${gis}; worker-src ${workspace?"'self'":"'none'"}; style-src 'self'${gis?" 'unsafe-inline'":''}${gis}; img-src 'self' data:${workspace?' blob:; media-src blob:':''}; connect-src 'self'${workspace?' blob:':''}${connect}${logout}; frame-src ${gis||"'none'"}`)
}
