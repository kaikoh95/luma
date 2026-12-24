// Contract 6.3, THE LISTS: files of hub/ and site/ that nothing reaches any more and that wait for their deletion,
// each with the piece that deletes it. It goes last, with s6-old-browser.
export const orphansHub = Object.freeze({'hub/workflow-run.js': 's6-old-agent'})
