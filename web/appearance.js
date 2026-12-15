// Set the surface before the first paint, including in the Mac WebKit host.
(() => {
  // Text editors match :focus-visible even on touch. Quiet only a directly
  // chosen field until blur or keyboard navigation. Other focus stays native.
  function quietField(field){
    if(field?.matches('[contenteditable=plaintext-only],textarea,select,input:not([type]),input:is([type=text],[type=email],[type=password],[type=url],[type=search],[type=tel],[type=number])'))
      field.toggleAttribute('data-quiet-focus',true)
  }
  document.addEventListener('pointerdown',({target})=>{
    const field=target.closest('[contenteditable=plaintext-only]')||target.closest('label')?.control||target
    quietField(field)
    // Scrolling or a cancelled press may never give this field focus.
    if(field.hasAttribute('data-quiet-focus')) requestAnimationFrame(()=>{
      if(document.activeElement!==field) field.removeAttribute('data-quiet-focus')
    })
  },true)
  window.addEventListener('click',({detail,target})=>{
    // A control can move focus to a composer. Keep dialog prompts prominent.
    const field=document.activeElement
    if(detail && (target===field || !field?.closest('dialog'))) quietField(field)
  })
  const clearQuietFocus=()=>document.activeElement?.removeAttribute('data-quiet-focus')
  document.addEventListener('focusout',({target})=>target.removeAttribute('data-quiet-focus'),true)
  document.addEventListener('keydown',e=>{
    if(e.key==='Tab' || e.key==='Escape' ||
      (!e.target?.closest?.('textarea,input,[contenteditable=plaintext-only]') && /^(Enter|Arrow|Home|End|Page)/.test(e.key))) clearQuietFocus()
  },true)
  document.addEventListener('focusin',({target})=>{
    if(target.matches('#input[autofocus]')) quietField(target)
  },{once:true,capture:true})
  for(const event of ['lumaFocus','lumaHistory']) window.addEventListener(event,clearQuietFocus,true)
})()
