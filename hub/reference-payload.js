import {referencePrompt,promptLimit} from '../web/workflows.js'

// Allow room for a full-width UTF-8 note and the selected references. The
// task handlers still check the sender, grant, provider and each field.
export const referenceBytes=48*1024
export function hasReferences(op,data){
  const prompt=op==='ask' && data?.agent===true?data.text:
    op==='goals' && data?.op==='createAgent'?data.brief:
    op==='schedules' && data?.op==='createAgent'?data.prompt:
    op==='organizer' && data?.op==='insights'?data.instructions:undefined
  return referencePrompt(prompt) && prompt.length<=promptLimit(prompt)
}
