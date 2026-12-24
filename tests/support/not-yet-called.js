// Contract 6.3, THE LISTS: built files that wait for a caller, each with the piece that will call it. What such a
// file imports waits with it. The piece that calls a file takes its line out.
export const notYetCalled = Object.freeze({
  'hub/assembly.js': 's6-switch',
  'hub/start-page.js': 's6-switch',
  'web/start.html': 's6-switch',
  'web/start.js': 's6-switch',
  'hub/engine-transfer.js': 's6-backup',
  'hub/workspace-bundle.js': 's6-backup',
  'hub/universe-carry.js': 's6-backup',
  // The switch DRAWN waits for Kai's word (Contract 5.18, 9).
  'hub/schedule-forms.js': 's6-answers',
  // No task of step 6 names its caller: main says which piece it is.
  'web/universe-names.js': 'main'
})

// Imports of a file that its piece has not merged yet, each with that piece.
export const notYetThere = Object.freeze({
  'hub/connector-hosted.js': 's5i-host'
})
