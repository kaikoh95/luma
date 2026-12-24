// Contract 6.3, THE LISTS: page files of web/ and site/public/ that nothing reaches any more and that wait for their
// deletion, each with the piece that deletes it.
export const orphansPages = Object.freeze({
  // Not for deletion: mender-27 shows it under a turn of v1 and takes this row out.
  'web/phone-preview.js': 's6-old-web-files',
  'web/agent.js': 's6-old-web-files',
  'web/workspace-clips.js': 's6-old-web-files',
  'site/public/workspace-agent-settings.js': 's6-old-portal-files',
  'site/public/workspace-agent.js': 's6-old-portal-files',
  'site/public/workspace-automations.js': 's6-old-portal-files',
  'site/public/workspace-organizer.js': 's6-old-portal-files',
  'site/public/workspace-progress.js': 's6-old-portal-files'
})
