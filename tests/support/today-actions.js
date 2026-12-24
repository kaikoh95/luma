// The closed list of what Luma can do today, each with the registry row that holds it (Contract R, TODAY ACTIONS).
// An ID in the group 'tool' is one that the build's reading tool prints with --ids. A device ID is the word of the
// action type in hub/planner.js:5-19, and an operation of a browser, Beam or a screen is the word of its op behind
// the group's name. The other IDs name what plan 12, Inventory, lists in words.
const group = (name, map) => Object.entries(map).map(([id, registry]) => ({id, group: name, registry}))
const same = ids => Object.fromEntries(ids.map(id => [id, id]))
// The operations of one dispatcher, by the row that holds them.
const area = (name, rows) =>
  Object.fromEntries(Object.entries(rows).flatMap(([row, ops]) => ops.map(op => [name + '.' + op, row])))

export const actions = Object.freeze(
  [
    ...group('tool', {
      ...same([
        'files.list',
        'files.read',
        'files.search',
        'files.write',
        'files.edit',
        'files.verify',
        'math.calculate',
        'data.query',
        'machines.inspect',
        'apps.search',
        'notes.search',
        'shortcuts.list',
        'agents.delegate',
        'luma.navigate'
      ]),
      'machines.act': 'machines.command',
      'notes.create': 'notes.draft.new',
      'workflows.create': 'workflows.save',
      'schedules.list': 'automations.list',
      'native.run': 'tasks.run',
      'sessions.list': 'machines.inspect',
      'sessions.create': 'devices.run.session',
      'live.tmux': 'machines.inspect',
      'live.resources': 'machines.inspect',
      'live.model': 'machines.inspect.providers',
      'live.tools': 'machines.inspect.providers',
      askUser: 'questions.answer',
      waitForUser: 'handoffs.take_over'
    }),
    // Today's data.query also saves the table it made, which is a row of its own.
    ...group('tool', {'data.query': 'data.save'}),
    // hub/planner.js:5-19, and the empty tmux session.
    ...group(
      'device',
      Object.fromEntries(
        [
          'timer',
          'launch',
          'volume',
          'window',
          'open_url',
          'browse',
          'maps',
          'clipboard',
          'reminder',
          'shortcut',
          'ask_ai',
          'session',
          'note'
        ].map(type => [type, 'devices.run.' + type])
      )
    ),
    // hub/desktop-task.js
    ...group('desktop', same(['desktop.inspect', 'desktop.activate'])),
    // hub/live-browser.js:201-235 and :356-462
    ...group('live-browser', {
      'browser.tabs': 'browser.list',
      'browser.inspect': 'browser.read',
      'browser.controls': 'browser.read',
      'browser.scroll': 'browser.read',
      'browser.open': 'browser.act',
      'browser.navigate': 'browser.act',
      'browser.history': 'browser.act',
      'browser.switch': 'browser.act',
      'browser.close': 'browser.act',
      'browser.click': 'browser.act',
      'browser.fill': 'browser.act',
      'browser.select': 'browser.act',
      'browser.handoff': 'handoffs.take_over'
    }),
    // hub/beam.js:255-420 and hub/beam-turn.js:68-90
    ...group('beam', {
      'beam.list': 'browser.list',
      'beam.state': 'beam.read',
      'beam.inspect': 'beam.read',
      'beam.open': 'beam.act',
      'beam.click': 'beam.act',
      'beam.fill': 'beam.act',
      'beam.release': 'beam.act',
      'beam.workflow': 'beam.read',
      'beam.replay': 'beam.replay',
      'beam.handback': 'handoffs.take_over',
      'beam.takeover': 'handoffs.take_over',
      'beam.private': 'handoffs.take_over',
      'beam.install': 'beam.manage',
      'beam.default': 'beam.manage',
      'beam.revoke': 'beam.manage',
      'beam.disconnect': 'beam.manage',
      'beam.record': 'beam.record',
      'beam.stopRecord': 'beam.record',
      'beam.saveWorkflow': 'beam.record'
    }),
    // hub/assist.js, hub/linux-screen.js and hub/windows-screen.js
    ...group('screen', {
      'screen.frame': 'screens.view',
      'screen.click': 'screens.control',
      'screen.scroll': 'screens.control',
      'screen.type': 'screens.control',
      'screen.key': 'screens.control',
      'screen.share': 'screens.control',
      'screen.phone_preview': 'phone.preview'
    }),
    // hub/assist.js:486-716 and hub/desktop-task.js:261-538: the screen itself, its goal queue and its reviewed plan.
    ...group(
      'screen',
      area('screen', {
        'screens.view': ['request'],
        'screens.control': ['goal', 'stopGoal', 'moveGoal', 'plan', 'run', 'discard', 'stop', 'upstream'],
        'handoffs.take_over': ['takeover', 'resumeGoal'],
        'approvals.answer': ['approve'],
        'trust.manage': ['access'],
        'settings.change': ['terminalAccess'],
        'sessions.control': ['terminalAttach', 'terminalDetach', 'terminalFrame', 'terminalInput']
      })
    ),
    // hub/goals.js:35-131
    ...group(
      'ui-command',
      area('goals', {
        'workflows.save': ['saveWorkflow', 'createAgent', 'retarget', 'revise'],
        'items.delete': ['removeWorkflow', 'remove'],
        'goals.routine': ['fromJob', 'create'],
        'automations.run': ['start', 'retry'],
        'approvals.answer': ['accept'],
        'luma.stop': ['cancel']
      })
    ),
    // hub/schedules.js:54-125
    ...group(
      'ui-command',
      area('schedules', {
        'workflows.activate': ['create', 'createAgent'],
        'schedules.change': ['edit', 'remove', 'skip', 'pause', 'resume'],
        'automations.run': ['run']
      })
    ),
    // hub/sessions.js:558-700
    ...group(
      'ui-command',
      area('chatSessions', {
        'luma.check': ['status', 'watch'],
        'chats.read.owner': ['history'],
        'luma.stop': ['stop'],
        'luma.pause': ['pause'],
        'questions.answer': ['respond'],
        'handoffs.take_over': ['takeover', 'browserSurface'],
        'chats.manage': ['archive', 'forget'],
        'browser.act': ['openSite'],
        'screens.view': ['browserPreview'],
        'phone.preview': ['phonePreview', 'requestPhoneScreen', 'phoneScreen', 'phoneFrame']
      })
    ),
    // hub/organizer.js:108-290
    ...group(
      'ui-command',
      area('organizer', {
        'notes.search': ['list'],
        'items.edit': ['create', 'edit', 'pin', 'toggle', 'draft'],
        'items.delete': ['remove'],
        'notes.publish': ['publish', 'sharePublicNote', 'revokePublicNote'],
        'notes.read': ['published', 'publicNoteStatus'],
        'settings.change': ['selectWriter'],
        'notes.preview': ['insights', 'previewStart', 'previewHistory', 'previewRead', 'previewDelete']
      })
    ),
    // hub/note-files.js:199 and hub/organizer.js:150-170
    ...group(
      'ui-command',
      area('attachment', {
        'files.import': ['write', 'cancel', 'uploadStatus'],
        'files.export': ['read'],
        'media.read': ['transcript'],
        'items.edit': ['saveTranscript'],
        'media.capture': ['transcribe', 'speechStatus', 'cancelSpeech']
      })
    ),
    // hub/agent.js:614-720 and hub/feature-routes.js:72
    ...group(
      'ui-command',
      area('agent', {
        'machines.inspect.providers': ['goalProviders', 'chatProviders'],
        'internal.relay': ['machinePoll', 'machineWatch'],
        'files.import': ['import'],
        'files.read': ['read'],
        'files.list': ['files'],
        'providers.manage': ['describe', 'check', 'scan', 'setChat', 'set'],
        'tools.manage': ['routes', 'add', 'remove']
      })
    ),
    // hub/cloud.js:579-640 and hub/server.js:479-545
    ...group(
      'ui-command',
      area('relay', {
        'trust.manage': ['devicePairing', 'shares', 'unpair'],
        'apps.search': ['catalog'],
        'approvals.answer': ['approve', 'resolve'],
        'settings.change': ['destinations', 'placement'],
        'automations.draft': ['outline'],
        'internal.relay': ['resources'],
        'universe.write': ['universeClassify', 'universeEnrollment']
      })
    ),
    // hub/remote-clips.js:26-89
    ...group(
      'ui-command',
      area('clips', {
        'clipboard.history': ['list', 'read'],
        'devices.run.clipboard': ['share'],
        'items.delete': ['delete'],
        'settings.change': ['set'],
        'files.import': ['begin', 'write', 'cancel']
      })
    ),
    // hub/server.js:394-545, hub/cloud.js:288-379 and hub/pool.js:68
    ...group(
      'ui-command',
      area('host', {
        'trust.manage': [
          'accounts',
          'invite',
          'inviteCancel',
          'browserAccess',
          'browserInvite',
          'trust',
          'cloudSignIn',
          'cloudSignOut',
          'cloudWorkspace'
        ],
        'settings.change': ['permissions', 'edit', 'pool', 'localWork'],
        'providers.manage': ['intelligence'],
        'coordinator.manage': ['move'],
        'screens.control': ['appTask']
      })
    ),
    // hub/universe-transfer.js:19-55
    ...group(
      'ui-command',
      area('localUniverse', {
        'universe.read': ['status', 'read'],
        'universe.write': ['delete', 'begin', 'cancel', 'chunk', 'commit'],
        'internal.relay': ['key']
      })
    ),
    // hub/workspace-terminal.js:15-53
    ...group(
      'ui-command',
      area('terminal', {
        'machines.inspect': ['inventory'],
        'devices.run.session': ['create'],
        'sessions.control': ['kill']
      })
    ),
    // What the app and the portal let the owner do (plan 12, Inventory).
    ...group('ui-command', {
      'chat.ask': 'luma.ask',
      'chat.steer': 'luma.steer',
      'chat.pause': 'luma.pause',
      'chat.continue': 'luma.continue',
      'chat.stop': 'luma.stop',
      'chat.status': 'luma.status',
      'chat.progress': 'luma.check',
      'chat.list': 'chats.list.own',
      'chat.open': 'chats.read.own',
      'chat.list_other': 'chats.list.owner',
      'chat.open_other': 'chats.read.owner',
      'chat.type': 'chats.type',
      'chat.manage': 'chats.manage',
      'chat.queue_follow_up': 'followups.queue',
      'question.answer': 'questions.answer',
      'card.answer': 'approvals.answer',
      'approval.standing': 'handoffs.standing_approval',
      'provider.answer_prompt': 'providers.answer_prompt',
      'provider.manage': 'providers.manage',
      'history.open': 'history.read',
      'file.import': 'files.import',
      'file.export': 'files.export',
      'session.control': 'sessions.control',
      'timer.list': 'timers.list',
      'timer.change': 'timers.change',
      'note.open': 'notes.read',
      'note.diagram_query': 'diagrams.query',
      'note.change': 'notes.draft.change',
      'note.save': 'notes.save',
      'note.publish': 'notes.publish',
      'note.writing_preview': 'notes.preview',
      'item.delete': 'items.delete',
      'media.transcript': 'media.read',
      'media.capture': 'media.capture',
      'page.read': 'web.read',
      'workflow.read': 'automations.read',
      'workflow.draft': 'automations.draft',
      'workflow.dry_run': 'automations.check',
      'workflow.run': 'automations.run',
      'workflow.save': 'workflows.save',
      'workflow.activate': 'workflows.activate',
      'schedule.change': 'schedules.change',
      'goal.routine': 'goals.routine',
      'universe.search': 'universe.search',
      'universe.read': 'universe.read',
      'universe.write': 'universe.write',
      'clipboard.history': 'clipboard.history',
      'tools.manage': 'tools.manage',
      'trust.manage': 'trust.manage',
      'settings.change': 'settings.change',
      'coordinator.manage': 'coordinator.manage'
    }),
    // hub/feature-routes.js:90-122 and hub/agent-connectors.js:86-139
    ...group('connector', {route: 'skills.use', 'connectors.call': 'connectors.call'}),
    // hub/server.js:385-582, hub/cloud.js:577-644 and hub/universe-transfer.js:23 (plan 12, Inventory)
    ...group('internal', {'internal.relay': 'internal.relay'})
  ].map(Object.freeze)
)
