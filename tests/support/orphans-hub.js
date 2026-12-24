// Contract 6.3, THE LISTS: files of hub/ and site/ that nothing reaches any more and that wait for their deletion,
// each with the piece that deletes it. It goes last, with s6-old-browser.
export const orphansHub = Object.freeze({
  'hub/agent-live.js': 's6-old-browser',
  'hub/browser-controls.js': 's6-old-browser',
  'hub/live-browser.js': 's6-old-browser',
  'hub/reader-tabs.js': 's6-old-browser'
})
