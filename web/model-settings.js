// Only the coordinator dashboard imports this module. Credentials live in a
// password field until submitted to the coordinator, never in the chat state.
const providers={
  openai:['OpenAI · GPT','OpenAI'],
  anthropic:['Anthropic · Claude','Claude'],
  gemini:['Google · Gemini','Gemini'],
  xai:['xAI · Grok','Grok'],
  'ollama-custom':['Ollama · Custom server','Custom AI']
}
export const providerBadge=info=>providers[info?.provider]?.[1]||(info?.provider==='ollama'?'Ollama':'On-device AI')
const external=id=>Object.hasOwn(providers,id)
const validModel=name=>typeof name==='string' && /^[a-z0-9][a-z0-9_./:@-]{0,199}$/i.test(name) && !name.includes('..') && !name.includes('//')
const prices={input:'Input',output:'Output',cached:'Cached input',cacheWrite:'Cache writes'}
const sameRates=(a,b)=>Object.keys(prices).every(k=>a?.[k]===b?.[k])

// The coordinator enforces this again before a request leaves the machine.
function connection(raw){
  if(!/^https?:\/\//i.test(raw) || /[\s?#\\@\p{C}]/u.test(raw) || raw.length>512) return
  let url
  try{url=new URL(raw)}catch{return}
  const host=url.hostname
  if(!host || url.username || url.password) return
  if(url.protocol==='https:' || host==='localhost' || host==='[::1]' || /^127(?:\.\d+){3}$/.test(host)) return {secure:true}
  const [a,b]=host.split('.').map(Number)
  const lan=/^\d+\.\d+\.\d+\.\d+$/.test(host) && (a===10 || a===192 && b===168 ||
    a===172 && b>=16 && b<=31 || a===100 && b>=64 && b<=127)
  if(lan || /^\[f[cd][a-f0-9]{2}:/.test(host) || /^[a-z\d-]+$/.test(host) || /\.(local|lan)$/.test(host) || host==='host.docker.internal') return {secure:false}
}

export function modelPicker({root,api,dialog,icon,state,refresh}){
  const el=id=>root.querySelector('#'+id)
  const snapshot=()=>{
    const {profile,intelligence:live={},canThink}=state()
    const intelligence=live.base||live
    const provider=intelligence.provider||(profile.ollama?'ollama':'commands')
    return {provider,model:intelligence.model||(provider==='ollama'?profile.ollama:'')||'',enabled:!!(canThink&&profile.intelligence)}
  }
  let initial=snapshot(),configs={},revision=0,disposed=false,pricesEdited=false
  const live=()=>!disposed && dialog.open && root.isConnected
  const explicit=typeof state().intelligence?.appleAvailable==='boolean'
  const apple=state().intelligence?.appleAvailable===true
  const legacyApple=!explicit && state().intelligence?.defaultProvider==='apple'
  const fallback=legacyApple?'Apple Intelligence':'Built-in commands'
  const initialChoice=()=>external(initial.provider) || apple && initial.provider==='apple'?initial.provider:'local'
  const read=data=>api('intelligence',data)
  const discovery=state().agent?.canConfigure===true
  root.innerHTML=`<details id="model-manual" ${discovery?'':'open'}>
    <summary>Manual AI provider <span class="meta" id="model-current"></span></summary>
    <p id="model-agent-path" ${discovery?'':'hidden'}>To use an AI you already have, open Agent settings and choose Models by feature.</p>
    ${state().intelligence?.route?'<p class="setup-notice">Chat uses a separate model. Reset it in Models by feature to use this provider.</p>':''}
    <div class="row"><label for="model-provider">AI provider</label>
      <button type="button" class="model-link" id="forget-provider" hidden>Forget provider</button></div>
    <select id="model-provider"><option value="local">On this computer</option></select>
    <div id="forget-confirm" hidden>
      <p id="forget-info"></p><div class="row"><button type="button" id="forget-yes" class="btn danger">Forget provider</button>
      <button type="button" id="forget-no" class="btn">Cancel</button></div>
    </div>
    <div id="local-fields">
      <div class="row"><label for="local-model">Ollama model</label>
        <button type="button" class="model-link" id="find-models" aria-controls="local-model model-status">${icon('RefreshCw')}Refresh list</button></div>
      <select id="local-model" aria-describedby="model-status"></select>
    </div>
    <div id="provider-fields" hidden>
      <div id="endpoint-field" hidden>
        <label for="provider-endpoint">Ollama server URL</label>
        <input type="url" id="provider-endpoint" maxlength="512" placeholder="https://server.example/ollama/api" autocomplete="off" spellcheck="false" autocapitalize="off" aria-describedby="endpoint-hint">
        <p id="endpoint-hint">Proxy paths, /api and /v1 are supported. HTTP is limited to this computer or a private network.</p>
      </div>
      <label for="provider-key" id="key-label">API key</label>
      <input type="password" id="provider-key" maxlength="2048" autocomplete="off" autocorrect="off" spellcheck="false" autocapitalize="off" aria-describedby="key-info">
      <p id="key-info"></p>
      <div class="row"><label for="provider-model">Model ID</label>
        <button type="button" id="discover-models" class="model-link" aria-controls="available-models model-status">${icon('RefreshCw')}Find models</button></div>
      <input id="provider-model" placeholder="Type a model ID or find models" maxlength="200" spellcheck="false" autocomplete="off" autocapitalize="off">
      <select id="available-models" aria-label="Discovered models" hidden></select>
    </div>
    <p id="model-status" role="status"></p>
    <details id="model-prices" hidden><summary>Optional pricing · USD per million tokens</summary>
      <p>Enter input and output rates together. Cache rates are optional. These estimates don’t limit charges.</p>
      <div class="price-fields">${Object.entries(prices).map(([key,title])=>`<div>
        <label for="rate-${key}">${title}</label><input id="rate-${key}" type="number" min="0" max="1000000" step="any" inputmode="decimal" placeholder="Unset"></div>`).join('')}</div>
    </details>
    <label class="toggle"><input type="checkbox" id="ai">Use AI for regular chat, writing and requests</label>
    <p id="model-scope"></p>
    <div id="model-approval" hidden>
      <label class="toggle"><input type="checkbox" id="model-consent"><span id="consent-copy"></span></label>
    </div>
    <p id="model-error" role="alert"></p></details>`
  const manual=el('model-manual')
  const provider=el('model-provider'),local=el('local-model'),find=el('find-models')
  const model=el('provider-model'),endpoint=el('provider-endpoint'),key=el('provider-key')
  const discover=el('discover-models'),available=el('available-models')
  const ai=el('ai'),consent=el('model-consent'),status=el('model-status'),error=el('model-error')
  const forget=el('forget-provider'),confirm=el('forget-confirm'),pricing=el('model-prices')
  const current=()=>configs[provider.value]
  const custom=()=>provider.value==='ollama-custom'
  const address=()=>endpoint.value.trim()
  const storedKey=()=>current()?.hasKey && (!custom() || address()===current().endpoint)
  const rate=k=>el('rate-'+k)
  const rates=()=>Object.fromEntries(Object.keys(prices).filter(k=>rate(k).value!=='').map(k=>[k,Number(rate(k).value)]))
  if(apple) provider.add(new Option('Apple Intelligence · On device','apple'))
  for(const [id,[title]] of Object.entries(providers)) provider.add(new Option(title,id))
  function clearError(){
    error.textContent=''
    root.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid')
  }
  function fail(field,message){
    clearError()
    manual.open=true
    const ref=field.closest('label')||field
    ref.after(error)
    field.setAttribute('aria-invalid','true')
    error.textContent=message
    field.focus({preventScroll:true})
    field.scrollIntoView({block:'center'})
    return false
  }
  function options(models,selected){
    local.replaceChildren(new Option(fallback+' · Default',''))
    for(const name of new Set([initial.provider==='ollama'?initial.model:'',...models,selected]))
      if(name) local.add(new Option('Ollama · '+name,name))
    local.value=selected
    local.title=local.selectedOptions[0].text
  }
  function setPrices(values){
    for(const k of Object.keys(prices)) rate(k).value=values?.[k]??''
  }
  function needsConsent(){
    return external(provider.value) && (provider.value!==initial.provider || model.value.trim()!==initial.model ||
      custom() && address()!==current()?.endpoint || key.value.trim()!=='' ||
      !sameRates(rates(),current()?.rates) || ai.checked && !initial.enabled)
  }
  function update(){
    clearError()
    consent.checked=false
    el('model-approval').hidden=!needsConsent()
    if(!external(provider.value)){
      el('model-scope').textContent=ai.disabled?'Built-in commands work without a model. Choose a provider to add AI.':
        'The selected AI runs on this coordinator. Turn it off for built-in commands only.'
      return
    }
    el('model-scope').textContent='Applies to your account’s linked devices and automated tasks. Requests may include installed app names for matching. Guests use built-in commands.'
    const secure=!custom() || connection(address())?.secure
    key.disabled=!secure
    key.placeholder=!secure?'Requires HTTPS or loopback':storedKey()?'Saved on coordinator · leave blank to reuse':custom()?'Optional for this server':'Enter your API key'
    el('key-info').textContent=!secure?(connection(address())?'HTTP traffic on a private network is unencrypted. No key can be sent.':'Enter an HTTPS or loopback address to use a key.'):
      storedKey()?'A saved key is available. Enter a new key to replace it or forget the provider to remove it.':'The coordinator stores your key privately when you save.'
  }
  function resetList(){
    revision++
    available.hidden=true
    available.replaceChildren()
    discover.disabled=find.disabled=false
    status.textContent='Find models contacts the provider. You can also enter a model ID directly.'
  }
  function switchProvider(){
    resetList()
    const active=initial.provider==='apple'?'Apple Intelligence':initial.provider==='commands'?fallback:
      providers[initial.provider]?.[0]||providerBadge(initial)
    el('model-current').textContent='· '+active+(!initial.enabled && initial.provider!=='commands'?' (off)':'')
    const remote=external(provider.value),saved=current(),native=provider.value==='apple'
    el('local-fields').hidden=remote || native
    el('provider-fields').hidden=pricing.hidden=!remote
    el('endpoint-field').hidden=!custom()
    forget.hidden=!remote || !saved
    confirm.hidden=true
    key.value=''
    model.value=saved?.model||''
    endpoint.value=custom()?saved?.endpoint||'':''
    setPrices(saved?.rates)
    pricing.open=false
    pricesEdited=false
    const selected=initial.provider==='ollama'?initial.model:''
    options([],selected)
    ai.disabled=!remote && !native && !legacyApple && !selected
    ai.checked=!ai.disabled && (provider.value===initialChoice()?initial.enabled:true)
    if(native) status.textContent='Apple Intelligence is available on this Mac. Save settings to use it for regular chat.'
    else if(!remote) status.textContent='Ollama lists installed models on this computer.'
    else el('consent-copy').textContent='I agree to send prompts and recent context to '+(custom()?'this Ollama server':providers[provider.value][0])+' and accept possible API charges.'
    update()
  }
  function credentials(){
    const data={provider:provider.value}
    if(custom()){
      if(!connection(address())) return fail(endpoint,'Enter an HTTPS address or a local HTTP server without credentials, a query or a fragment.')
      data.endpoint=address()
    }
    const value=key.value.trim()
    if(value){
      if(key.disabled || !/^[!-~]{1,2048}$/.test(value)) return fail(key,'Use a valid key without spaces over HTTPS or loopback.')
      data.apiKey=value
    }else if(!custom() && !storedKey()) return fail(key,'Enter an API key for this provider.')
    else if(custom() && current()?.hasKey && !storedKey())
      return fail(endpoint,'Enter a new key for this address or forget the previous provider before connecting without a key.')
    return data
  }
  async function list(){
    const remote=external(provider.value),config=remote?credentials():{}
    if(!config) return
    clearError()
    const version=++revision,button=remote?discover:find
    button.disabled=true
    available.hidden=true
    status.textContent=remote?'Requesting the model list…':'Checking Ollama on this computer…'
    try{
      const {models}=await read({op:'list',...config})
      if(version!==revision || !live()) return
      const names=[...new Set(models.filter(n=>validModel(n) && !(config.apiKey && n.includes(config.apiKey))))]
      if(remote){
        available.replaceChildren(new Option('Choose a discovered model',''),...names.map(n=>new Option(n,n)))
        available.hidden=!names.length
        status.textContent=names.length?'Choose a model above or type a different model ID.':'No models listed. Enter your model ID directly.'
        if(names.length) available.focus()
      }else{
        options(names,local.value)
        status.textContent=local.value && !names.includes(local.value)?'The selected model is missing. Choose another model or the default.':
          names.length?`Found ${names.length} local model${names.length===1?'':'s'}. Choose a model above and save your settings.`:
          'No installed local models found. You can still use '+fallback+'.'
      }
    }catch{
      if(version===revision && live()) status.textContent=remote?'Couldn’t list models. Check the connection and key or enter the model ID directly.':
        'Couldn’t reach Ollama. Start it on this computer and check again, or choose '+fallback+'.'
    }finally{if(version===revision) button.disabled=false}
  }
  provider.onchange=switchProvider
  local.onchange=()=>{
    local.title=local.selectedOptions[0].text
    ai.disabled=!legacyApple && !local.value
    ai.checked=!ai.disabled && (initialChoice()==='local' && local.value===(initial.provider==='ollama'?initial.model:'')?initial.enabled:true)
    update()
  }
  ai.onchange=update
  pricing.oninput=()=>{pricesEdited=true;update()}
  endpoint.oninput=()=>{key.value='';resetList();update()}
  key.oninput=()=>{resetList();update()}
  model.oninput=()=>{
    available.value=model.value
    if(!pricesEdited) setPrices(model.value.trim()===current()?.model?current().rates:null)
    update()
  }
  available.onchange=()=>{if(available.value){model.value=available.value;model.oninput()}}
  discover.onclick=find.onclick=list
  forget.onclick=()=>{
    clearError()
    confirm.hidden=false
    el('forget-info').textContent='Remove this provider’s saved settings and key from the coordinator? '+(provider.value===initial.provider?'This switches back to '+fallback+'.':'Your active model stays the same.')
    el('forget-no').focus()
  }
  el('forget-no').onclick=()=>{confirm.hidden=true;forget.focus()}
  el('forget-yes').onclick=async()=>{
    const id=provider.value
    if(!external(id) || !current()) return
    key.value=''
    root.inert=true
    try{
      await read({op:'remove',provider:id})
      await refresh(true)
      if(!live()) return
      delete configs[id]
      provider.selectedOptions[0].text=providers[id][0]
      initial=snapshot()
      provider.value=initialChoice()
      switchProvider()
      status.textContent=providers[id][0]+' settings removed.'
    }catch{if(live()) fail(forget,'Couldn’t forget this provider. Check the coordinator and try again.')}
    finally{root.inert=false;if(live()) provider.focus()}
  }
  async function save(){
    if(root.inert || !live()) return false
    clearError()
    const selected=provider.value,remote=external(selected),enabled=ai.checked
    const prior=initial.provider==='ollama'?initial.model:''
    const changed=remote?needsConsent():selected!==initialChoice() || selected==='local' && prior!==local.value
    if((changed || enabled!==initial.enabled) && JSON.stringify(initial)!==JSON.stringify(snapshot()))
      return fail(provider,'The active model changed. Reopen Settings to review it.')
    if(!changed) return {intelligence:ai.disabled || enabled===initial.enabled?undefined:enabled}
    let data={op:'set',enabled,model:local.value}
    if(selected==='apple') data={op:'set',provider:'apple',enabled}
    else if(selected==='local' && !local.value && explicit) data={op:'set',provider:'commands',enabled:false}
    if(remote){
      const settings=credentials()
      if(!settings) return false
      if(!validModel(model.value.trim()) || (settings.apiKey && model.value.includes(settings.apiKey)))
        return fail(model,'Enter a valid model ID without spaces.')
      const cost=rates()
      for(const k of Object.keys(prices)){
        if(!rate(k).validity.valid || (Object.keys(cost).length && (k==='input'||k==='output') && cost[k]===undefined)){
          pricing.open=true
          return fail(rate(k),'Enter both input and output prices between 0 and 1,000,000, or clear all rates.')
        }
      }
      if(!consent.checked) return fail(consent,'Review and accept data sharing and possible charges before saving.')
      data={...data,...settings,model:model.value.trim(),consent:true,rates:Object.keys(cost).length?cost:null}
    }
    root.inert=true
    revision++
    try{
      await read(data)
      key.value=''
      return {}
    }catch(err){
      root.inert=false
      if(!live()) return false
      discover.disabled=find.disabled=false
      if(remote) return fail(model,'Couldn’t save this provider. Check your settings and try again when current tasks finish.')
      manual.open=true
      status.textContent=err.message==='Wait for the current AI task to finish.'?err.message:
        selected==='apple'?'Apple Intelligence is unavailable. Check this Mac’s settings or choose another provider.':
          'Ollama is unavailable. Check the installed models or choose the default.'
      if(selected==='apple') provider.focus()
      else local.focus()
      return false
    }finally{root.inert=false}
  }
  provider.value=initialChoice()
  provider.disabled=true
  switchProvider()
  if(external(initial.provider)) root.inert=true
  read({op:'describe'}).then(data=>{
    if(!live()) return
    configs=data.configs||{}
    for(const option of provider.options) if(configs[option.value]) option.text+=' · Saved'
    if(external(initial.provider)) switchProvider()
  }).catch(()=>{
    if(!live()) return
    for(const option of provider.options) if(external(option.value)) option.disabled=true
    status.textContent='Saved providers are unavailable. You can still switch to a local model.'
  }).finally(()=>{provider.disabled=false;root.inert=false})
  return {save,destroy(){key.value='';disposed=true;revision++}}
}
