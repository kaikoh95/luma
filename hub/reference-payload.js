import {referencePrompt,promptLimit} from '../web/workflows.js'

// Allow room for a full-width UTF-8 note and the selected references. The
// task handlers still check the sender, grant, provider and each field.
export const referenceBytes=48*1024
// Size the serialized request for the relay and encrypted chat history.
export const chatRequestBytes=64*1024
export const chatEnvelopeBytes=96*1024
export function hasReferences(op,data){
  if(op==='goals' && data?.op==='saveWorkflow' && Array.isArray(data.graph?.nodes)) return true
  if(op==='ask' && data?.agent===true && data.luma===true && Array.isArray(data.attachments) &&
    data.attachments.length>0 && data.attachments.length<=16) return true
  const prompt=op==='ask' && data?.agent===true?data.text:
    op==='goals' && data?.op==='createAgent'?data.brief:
    op==='schedules' && data?.op==='createAgent'?data.prompt:
    op==='organizer' && ['insights','previewStart'].includes(data?.op)?data.instructions:undefined
  return referencePrompt(prompt) && prompt.length<=promptLimit(prompt)
}
