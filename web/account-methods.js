// One presentation for the desktop dashboard and both web account pages.
// Only the account site can change sign-in methods. Links never include profile data.
const options=[
  ['passkey','Passkey','Use your fingerprint, face or device PIN.','Add passkey','Manage passkeys',
    '<path d="M4 11a8 8 0 0 1 16 0v3M7 19c1-2 1-4 1-8a4 4 0 0 1 8 0c0 4-.3 7-1 10M12 11c0 5-.3 8-1.5 11M4 15l-.5 2m16.5 0-.4 2"/>'],
  ['password','Email and password','Get an email link to set or change your password.','Set password','Change password',
    '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 6 7.8 6a2 2 0 0 0 2.4 0L21 6"/>'],
  ['google','Google','Use Google to sign in to Luma.','Link Google','Manage Google',
    '<path d="M14 14a6.5 6.5 0 1 0-4-4l-8 8v4h4v-3h3v-3h3z"/><circle cx="16.5" cy="7.5" r="1"/>']
]
const svg=body=>'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+body+'</svg>'
export function showMethods(panel,methods,unknown='Unavailable'){
  const list=panel.querySelector('ul')
  if(!list.children.length){
    for(const [id,name,hint,,,symbol] of options){
      const row=document.createElement('li')
      row.dataset.method=id
      row.innerHTML=svg(symbol)+'<div><div class="method-title"><strong>'+name+'</strong><span class="method-state"></span></div>'+
        '<p>'+hint+'</p></div><a href="https://kaikoh.io/account#'+id+'" target="_blank" rel="noopener noreferrer">'+
        '<span></span>'+svg('<path d="M6 18 18 6M7 6h11v11"/>')+'</a>'
      list.append(row)
    }
  }
  for(const [id,name,,setup,manage] of options){
    const row=list.querySelector('[data-method="'+id+'"]')
    const state=row.querySelector('.method-state'),link=row.querySelector('a')
    const ready=methods?.[id]
    const known=typeof ready==='boolean'
    state.toggleAttribute('data-ready',ready===true)
    state.textContent=methods===undefined?'Checking…':!known?unknown:
      id==='google'?(ready?'Linked':'Not linked'):(ready?'Set up':'Not set up')
    const label=known?(ready?manage:setup):'Manage'
    link.querySelector('span').textContent=label
    link.setAttribute('aria-label',(known?label:'Manage '+name)+' on kaikoh.io (opens in your browser)')
  }
  list.setAttribute('aria-busy',String(methods===undefined))
}
