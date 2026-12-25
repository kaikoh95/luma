// @ts-check
// Backups (Contract 6.6, BACKUP; plan 06, Lost host). Two parts of a page: the section of Storage in the app, over
// the entries backup.*, and 'Open a backup' of a new, empty Luma. The recovery key is shown once, in the answer
// that made it, and is taken off the page when the owner says that it is kept.

const FAULTS = {
  folder_missing: 'The folder for backups is not there. Connect its drive, or choose another folder.',
  folder_full: 'The folder for backups is full. Make room there, or choose another folder.',
  folder_refused: 'Luma may not write into the folder for backups. Choose another folder.',
  backup_failed: 'The last backup could not be made. Try again.'
}
const CHECKS = {
  key_refused: 'That key does not open the last backup.',
  no_backup: 'There is no backup in the folder yet.',
  backup_damaged: 'The last backup is damaged. Make a new one.',
  bundle_newer: 'The last backup was written by a newer Luma.'
}
const OPENING = {
  key_refused: 'That key does not open this backup. Nothing was changed.',
  no_backup: 'There is no backup in that folder.',
  not_blank: 'This Luma already holds data. A backup opens on a new, empty Luma.',
  bundle_damaged: 'This backup is damaged. Nothing was changed. Try an earlier one.',
  bundle_newer: 'This backup was written by a newer Luma. Install the newest version.'
}
const ELSE = ' Everything else in Luma goes on.'

function tools(document) {
  /** @returns {any} */
  const make = (tag, name = '', text = '') => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (text) node.textContent = text
    return node
  }
  const button = (text, run, name = '') => {
    const node = make('button', name, text)
    node.type = 'button'
    node.addEventListener('click', run)
    return node
  }
  const field = (label, name) => {
    const input = make('input', name)
    input.type = 'text'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('aria-label', label)
    input.placeholder = label
    return input
  }
  const when = at => new Date(at).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})
  if (![...document.head.querySelectorAll('link')].some(one => one.getAttribute('href') === '/backup.css')) {
    const link = make('link')
    link.rel = 'stylesheet'
    link.setAttribute('href', '/backup.css')
    document.head.append(link)
  }
  /** @param {any} input */
  const boxed = input => {
    const box = make('label', 'field')
    box.append(input)
    return box
  }
  return {make, button, field, boxed, when}
}

/**
 * The section of the Storage page. It stays hidden where the entries do not answer, as on the portal.
 * @param {any} shell
 * @param {{document?: Document}} [parts]
 */
export function backupPanel(shell, parts = {}) {
  const document = parts.document ?? globalThis.document
  const {make, button, field, boxed, when} = tools(document)
  const root = make('section', 'backup')
  root.setAttribute('aria-label', 'Backups')
  root.hidden = true
  const says = make('p', 'backup-says')
  const facts = make('p', 'backup-facts')
  const fault = make('p', 'backup-fault')
  fault.setAttribute('role', 'alert')
  const told = make('p', 'backup-told')
  told.setAttribute('role', 'status')
  const keyBox = make('div', 'backup-key')
  const acts = make('div', 'backup-acts')
  const folder = field('Folder for backups, as a full path', 'backup-folder')
  const secret = field('Recovery key', 'backup-secret')
  const folderBox = boxed(folder),
    secretBox = boxed(secret)
  root.append(make('h2', '', 'Backups'), says, facts, fault, keyBox, acts, told)

  /** @type {any} */
  let state = null
  let disposed = false,
    busy = false,
    checking = false
  /** @type {any} */
  let question = null

  // Shown once. It stands nowhere after the press.
  function showKey(key) {
    const code = make('code', 'backup-key-text', key)
    keyBox.replaceChildren(
      make('strong', '', 'Your recovery key'),
      code,
      make(
        'p',
        '',
        'Write it down and keep it away from this computer. Luma shows it once and keeps no copy. Without it no backup opens.'
      ),
      button('I have kept it', () => keyBox.replaceChildren())
    )
  }

  async function run(entry, input, after) {
    if (busy) return
    busy = true
    told.textContent = ''
    draw()
    try {
      const answer = await shell.engine.call(entry, input)
      if (disposed) return
      if (answer?.state) state = answer.state
      if (answer?.key) showKey(answer.key)
      after?.(answer)
    } catch (error) {
      if (!disposed)
        told.textContent =
          error?.code === 'folder_missing'
            ? 'That folder is not there. Give the full path of a folder that exists.'
            : 'That did not work. Try again.'
    } finally {
      busy = false
      if (!disposed) draw()
    }
  }

  // One question before the key is replaced.
  function askKey(from) {
    if (question) return
    question = true
    void (
      /** @type {any} */ (window).LumaModal.confirm({
        title: 'New recovery key',
        intro: 'Make a new recovery key? Backups made until now open only with the key you have now.',
        action: 'Make a new key',
        from,
        fill: sheet => {
          question = sheet
        }
      }).then(yes => {
        question = null
        if (yes && !disposed) void run('backup.key', {})
      })
    )
  }

  function draw() {
    if (!state) return
    root.hidden = false
    const {on, last} = state
    says.textContent = on
      ? `Luma makes a backup each day while it runs and keeps the last seven, in “${state.folder}”. It removes nothing else there.`
      : state.folder
        ? `Backups are off. The folder is “${state.folder}”.`
        : 'Backups are off. Choose a folder, on another disk if you can, and Luma gives you a recovery key.'
    facts.textContent = [
      last ? 'Last backup: ' + when(last.at) : 'No backup yet',
      last?.checked ? 'Last opened as a check: ' + when(last.checked) : last ? 'Never opened as a check' : '',
      state.keyIn === 'keychain'
        ? 'This data opens on another computer only by a move, or by a backup and its recovery key'
        : ''
    ]
      .filter(Boolean)
      .join(' · ')
    fault.textContent = state.fault ? (FAULTS[state.fault] ?? FAULTS.backup_failed) + ELSE : ''

    const use = button(state.folder && !on ? 'Switch on' : 'Use this folder', () => {
      const path = folder.value.trim()
      void run('backup.choose', {folder: path || null}, () => (folder.value = ''))
    })
    const made = []
    if (state.folder) {
      made.push(
        button(
          'Back up now',
          () =>
            void run('backup.now', {}, answer => {
              told.textContent = answer.ok ? 'The backup is made.' : ''
            })
        ),
        button('Check the last backup', () => {
          checking = !checking
          draw()
        })
      )
      const again = button('New recovery key', () => askKey(again))
      made.push(again)
      if (on) made.push(button('Switch off', () => void run('backup.off', {})))
    }
    const check = checking
      ? [
          secretBox,
          button('Open it as a check', () => {
            const key = secret.value.trim()
            secret.value = ''
            void run('backup.check', {secret: key}, answer => {
              checking = !answer.ok
              told.textContent = answer.ok
                ? 'The backup of ' + when(answer.at) + ' opened whole.'
                : (CHECKS[answer.code] ?? FAULTS[answer.code] ?? 'The backup could not be opened.')
            })
          })
        ]
      : []
    acts.replaceChildren(folderBox, use, ...made, ...check)
    for (const node of acts.childNodes) if (node !== folderBox && node !== secretBox) node.disabled = busy
  }

  async function refresh() {
    try {
      const found = await shell.engine.call('backup.state', {})
      if (disposed) return
      state = found
      draw()
    } catch {
      // Where the entries do not answer, the page has no such section.
    }
  }
  void refresh()

  return {
    element: root,
    refresh,
    dispose() {
      disposed = true
      question?.close()
      root.remove()
    }
  }
}

/**
 * 'Open a backup' on the first page of a new, empty Luma.
 * @param {{document?: Document,
 *   open: (asked: {from: string, secret: string}) => Promise<{backupAt: number, lost: string[], locked: string[]}>,
 *   done?: () => void}} parts open calls openBackup of hub/backup-doors.js. done goes on into Luma.
 */
export function openBackupForm({document = globalThis.document, open, done}) {
  const {make, button, field, boxed, when} = tools(document)
  const root = make('section', 'backup backup-open')
  root.setAttribute('aria-label', 'Open a backup')
  const from = field('Folder of the backup, as a full path', 'backup-folder')
  const secret = field('Recovery key', 'backup-secret')
  const told = make('p', 'backup-told')
  told.setAttribute('role', 'status')
  const go = button('Open the backup', async () => {
    go.disabled = true
    told.textContent = 'Luma is opening the backup.'
    try {
      const answer = await open({from: from.value.trim(), secret: secret.value.trim()})
      secret.value = ''
      const lost = make('ul', 'backup-lost')
      for (const line of answer.lost) lost.append(make('li', '', line))
      root.replaceChildren(
        make('h2', '', 'The backup of ' + when(answer.backupAt) + ' is open'),
        make('p', '', 'Connected agents stay off until you resume each one. Each phone and computer pairs again.'),
        make('p', '', 'A backup cannot bring back:'),
        lost,
        ...(done ? [button('Go on', done)] : [])
      )
    } catch (error) {
      told.textContent =
        OPENING[error?.code ?? error?.message] ?? 'The backup could not be opened. Nothing was changed. Try again.'
      go.disabled = false
    }
  })
  root.append(
    make('h2', '', 'Open a backup'),
    make('p', '', 'A backup and its recovery key open your data on this computer.'),
    boxed(from),
    boxed(secret),
    go,
    told
  )
  return root
}
