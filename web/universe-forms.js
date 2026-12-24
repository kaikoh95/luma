// @ts-check
// Today's dialogs of the Universe page (Contract 5.21, THE PAGE): the entry, its editor, the theme, the line, the
// machine and a new Universe. They are the functions of web/universe-page.js as they stood, over the page they
// were taken from: page holds what those functions shared.
import icons from './icons.js'
import {notePreview} from './note-rich.js'
import {noteEditor} from './note-editor.js'
import {newUniverse, planetDesigns, universeName, universeReferences} from './universe-client.js'
import {universeId, universeOriginalLimit} from './universe-crypto.js'

/** @returns {any} */
export function el(tag, text = '', attrs = {}) {
  const node = document.createElement(tag)
  node.textContent = text
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}
/** @returns {any} */
export function button(name, run) {
  const node = el('button', name, {type: 'button'})
  node.onclick = run
  return node
}
/** @returns {any} */
export function control(title, field) {
  const label = el('label')
  label.append(el('span', title), field)
  field.setAttribute('aria-label', title)
  return label
}
// The window, with what the two shells put on it.
/** @returns {any} */
const shell = () => window
const sourceKinds = new Set(['notes', 'chats', 'workflows'])
const nodeId = id => id === 'system' || id === 'intelligence' || universeId.test(id)
/** @param {any} button @param {string} name */
export function addIcon(button, name) {
  const icon = el('span', '', {'aria-hidden': 'true'})
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
    icons[name] +
    '</svg>'
  button.prepend(icon)
}

/** @param {any} page */
export function universeForms(page) {
  const {
    root,
    status,
    storage,
    navigate,
    link,
    runtime,
    spaces,
    devices,
    references,
    mentionReferences,
    recordingKey,
    classify,
    load,
    change,
    perform,
    availableMachines
  } = page
  function close() {
    if (page.dialog?.open) page.dialog.close()
    page.dialog?.remove()
    page.dialog = undefined
  }
  function modal(title, cancel) {
    close()
    const element = (page.dialog = el('dialog', '', {class: 'universe-modal', 'aria-label': title}))
    shell().LumaModal.header(element, title)
    element.addEventListener(
      'close',
      () => {
        if (page.dialog !== element) return
        page.dialog = undefined
        element.remove()
        if (cancel) cancel()
      },
      {once: true}
    )
    root.append(element)
    element.showModal()
    return element
  }
  function action(title, run) {
    const control = button(title, perform(run))
    return control
  }
  function editMachine(id) {
    const machine = page.graph.machines.find(m => m.id === id)
    const sheet = modal(machine?.name || 'Unavailable machine')
    sheet.append(el('p', 'These entries apply only to tasks on this machine.'))
    for (const entry of page.graph.entries.filter(e => e.machine === id))
      sheet.append(button(entry.title, () => navigate(entry.id)))
    if (page.mode !== 'view' && availableMachines().some(m => m.id === id))
      sheet.append(button('Add entry', () => edit(undefined, undefined, undefined, id)))
  }
  function editEdge(edge) {
    const label = el('input', '', {maxlength: '80', placeholder: 'Optional label'})
    label.value = edge.label || ''
    const arrow = edge.kind === 'arrow'
    const sheet = withForm(
      arrow ? 'Edit arrow' : 'Edit line',
      [
        control('Label', label),
        el(
          'small',
          arrow
            ? 'Knowledge flows from the source to the destination.'
            : 'Lines show a relationship without passing knowledge.'
        )
      ],
      async () => {
        change(data => {
          data.edges.find(e => e.id === edge.id).label = universeName(label.value, 80)
        })
      }
    )
    const remove = button('Remove connection', () => {
      change(data => {
        data.edges = data.edges.filter(e => e.id !== edge.id)
      })
      close()
    })
    remove.className = 'universe-danger'
    sheet.querySelector('footer').prepend(remove)
    label.focus()
  }
  function withForm(title, fields, save) {
    const sheet = modal(title),
      form = el('form'),
      issue = el('p', '', {role: 'alert'})
    const submit = el('button', 'Save', {type: 'submit', class: 'universe-primary'})
    const actions = el('footer', '', {class: 'universe-form-actions'})
    const cancel = button('Cancel', () => sheet.close())
    cancel.className = 'universe-secondary'
    actions.append(cancel, submit)
    form.append(...fields, issue, actions)
    // An unsaved field: what dirty() of the mount answers for.
    for (const type of ['input', 'change'])
      form.addEventListener(type, () => {
        sheet.touched = true
      })
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled) return
      submit.disabled = true
      issue.textContent = ''
      try {
        await save()
        if (page.dialog === sheet) close()
      } catch (err) {
        issue.textContent = err.message
      } finally {
        submit.disabled = false
      }
    }
    sheet.append(form)
    return sheet
  }
  function edit(entry, learned, copy, machineId) {
    const title = el('input', '', {required: '', maxlength: '120'})
    const initial = entry || learned || copy
    title.value = copy ? copy.title + ' copy' : initial?.title || ''
    title.placeholder = 'Give this entry a name'
    const writeup = el('div', '', {class: 'universe-writeup'})
    const file = el('input', '', {type: 'file', multiple: '', 'aria-label': 'Attach a file or recording'})
    const fileButton = button('Attach files', () => file.click())
    fileButton.className = 'universe-secondary'
    file.hidden = true
    const files = el('div', '', {class: 'universe-files'})
    const filenames = el('span')
    const selectedFiles = []
    function addFiles(items) {
      if (items.some(f => f.size > universeOriginalLimit)) throw Error('Choose attachments up to 25 MiB each.')
      selectedFiles.push(...items)
      filenames.replaceChildren()
      for (const item of selectedFiles) {
        const remove = button(item.name + ' ×', () => {
          selectedFiles.splice(selectedFiles.indexOf(item), 1)
          remove.remove()
        })
        remove.className = 'universe-secondary'
        remove.setAttribute('aria-label', 'Remove ' + item.name)
        filenames.append(remove)
      }
    }
    file.onchange = () => {
      try {
        addFiles([...file.files])
      } catch (err) {
        sheet.querySelector('[role=alert]').textContent = err.message
      }
      file.value = ''
    }
    files.append(file, fileButton, filenames)
    const machine = el('select')
    machine.append(new Option('All machines in this Universe', ''))
    for (const item of availableMachines()) machine.append(new Option(item.name, item.id))
    const scope = machineId || initial?.machine || ''
    if (scope && ![...machine.options].some(o => o.value === scope))
      machine.append(new Option('Unavailable machine', scope))
    machine.value = scope
    const always = el('input', '', {type: 'checkbox'})
    always.checked = entry?.apply === 'always'
    const topics = el('div', '', {class: 'universe-topics'})
    const chosen = new Set(initial?.themes || [])
    for (const theme of page.graph.themes) {
      const toggle = button(theme.title, () => {
        if (chosen.has(theme.id)) chosen.delete(theme.id)
        else chosen.add(theme.id)
        toggle.setAttribute('aria-pressed', String(chosen.has(theme.id)))
      })
      toggle.setAttribute('aria-pressed', String(chosen.has(theme.id)))
      topics.append(toggle)
    }
    const details = el('section', '', {class: 'universe-entry-details'})
    const follow = control('Use as a standing instruction', always)
    follow.className = 'universe-toggle'
    const heading = el('div', '', {class: 'universe-theme-heading'})
    heading.append(el('strong', 'Themes'))
    const suggest = button('Suggest theme', async () => {
      const draft = {title: title.value.trim(), text: editor.value.slice(0, 1800), space: page.graph.id}
      if (!draft.title && !draft.text.trim()) {
        hint.textContent = 'Add a title or write something first.'
        return
      }
      suggest.disabled = true
      hint.textContent = 'Asking Luma Intelligence…'
      try {
        const result = await classify(entry?.id, draft)
        if (!result?.theme) throw Error('No suggestion available. Check the provider in Universe settings.')
        const match = page.graph.themes.find(t => t.title.toLowerCase() === result.theme.toLowerCase())
        const accept = button(result.theme, () => {
          if (match) {
            if (!chosen.has(match.id)) topics.children[page.graph.themes.indexOf(match)].click()
          } else {
            themeName.value = result.theme
            themeName.parentElement.hidden = false
          }
          hint.textContent = 'Theme selected. Save to apply.'
        })
        accept.className = 'universe-secondary'
        hint.replaceChildren(el('span', match ? 'Suggested theme' : 'Create a theme'), accept)
      } catch (err) {
        hint.textContent = err.message
      } finally {
        suggest.disabled = false
      }
    })
    addIcon(suggest, 'Sparkles')
    if (classify) heading.append(suggest)
    const hint = el('div', '', {class: 'universe-hint', role: 'status'})
    details.append(heading, topics, hint)
    if (!page.graph.themes.length) topics.append(el('small', 'No themes yet.'))
    const themeName = el('input')
    themeName.value = learned?.theme || ''
    const newGroup = control('New theme', themeName)
    newGroup.hidden = !learned
    details.append(
      newGroup,
      control('Use on', machine),
      follow,
      el('small', 'Apply this instruction to matching tasks on the selected machines, even without an @ mention.')
    )
    const removeOriginal = el('input', '', {type: 'checkbox'})
    const inputs = [control('Title', title), writeup]
    if (!learned) inputs.push(files)
    if (entry?.original) {
      const remove = control('Remove attachments', removeOriginal)
      remove.className = 'universe-toggle'
      inputs.push(remove)
    }
    inputs.push(details)
    const sheet = withForm(
      entry ? 'Edit ' + entry.title : learned ? 'Review lesson' : 'Add entry',
      inputs,
      async () => {
        if (editor.busy) throw Error('Finish the current recording or transfer before saving.')
        if (always.checked && !editor.value.trim()) throw Error('Write the instructions to follow.')
        const preserve = entry && always.checked === (entry.apply === 'always')
        const data = {
          title: universeName(title.value),
          kind: entry?.kind || (selectedFiles.length ? 'File' : 'Note'),
          text: editor.value,
          source: entry?.source || '',
          tags: initial?.tags || [],
          machine: machine.value,
          themes: [...chosen],
          related: entry?.related || [],
          use: preserve ? entry.use : always.checked ? 'instruction' : 'reference',
          apply: preserve ? entry.apply : always.checked ? 'always' : 'mention',
          scope: preserve ? entry.scope : '',
          global: preserve ? !!entry.global : always.checked
        }
        if (!data.title) throw Error('Enter a title.')
        if (themeName.value.trim()) data.newTheme = universeName(themeName.value)
        if (entry?.learning) data.learning = {...entry.learning, edited: true}
        if (entry) {
          await page.client.edit(entry.id, data, selectedFiles, {removeOriginal: removeOriginal.checked})
          if (selectedFiles[0] || removeOriginal.checked) void page.client.clean().catch(() => {})
        } else if (learned)
          await page.client.change(current => {
            if (!current.proposals.some(row => row.id === learned.id))
              throw Error('This proposal was already reviewed.')
            delete data.newTheme
            if (themeName.value.trim()) {
              let theme = current.themes.find(row => row.title.toLowerCase() === themeName.value.trim().toLowerCase())
              if (!theme) {
                theme = {id: crypto.randomUUID(), title: universeName(themeName.value)}
                current.themes.push(theme)
              }
              if (!data.themes.includes(theme.id)) data.themes.push(theme.id)
            }
            current.entries.push({
              ...data,
              id: crypto.randomUUID(),
              design: planetDesigns[crypto.getRandomValues(new Uint32Array(1))[0] % planetDesigns.length],
              createdAt: new Date().toISOString(),
              source: learned.source || data.source
            })
            current.proposals = current.proposals.filter(row => row.id !== learned.id)
          })
        else await page.client.add(data, selectedFiles)
        await load()
      }
    )
    sheet.classList.add('universe-editor')
    /** @type {any} */
    const options = {
      text: initial?.text || '',
      references: mentionReferences,
      recordingKey,
      addFiles,
      attachFiles: () => file.click(),
      close: () => sheet.close(),
      save: () => sheet.querySelector('form').requestSubmit()
    }
    const editor = noteEditor(writeup, options)
    sheet.addEventListener('close', () => editor.dispose(), {once: true})
    title.focus()
  }
  function themeEditor(theme) {
    const title = el('input', '', {required: '', maxlength: '120'})
    title.value = theme?.title || ''
    const sheet = withForm(theme ? 'Manage theme' : 'Add theme', [control('Name', title)], async () => {
      const name = universeName(title.value)
      if (!name) throw Error('Enter a theme name.')
      await page.client.change(current => {
        if (!theme) {
          if (current.themes.some(row => row.title.toLowerCase() === name.toLowerCase()))
            throw Error('A theme already has this name.')
          current.themes.push({id: crypto.randomUUID(), title: name})
          return
        }
        const stored = current.themes.find(row => row.id === theme.id)
        if (!stored) throw Error('This theme was removed. Reload Universe.')
        if (current.themes.some(row => row !== stored && row.title.toLowerCase() === name.toLowerCase()))
          throw Error('A theme already has this name.')
        stored.title = name
      })
      await load()
    })
    if (theme) {
      const remove = button('Delete theme', () => {
        const confirm = modal('Delete ' + theme.title + '?')
        confirm.append(
          el('p', 'Entries will stay in this Universe.'),
          action('Delete theme', async () => {
            await page.client.change(data => {
              data.themes = data.themes.filter(t => t.id !== theme.id)
              for (const entry of data.entries) entry.themes = entry.themes.filter(id => id !== theme.id)
              const key = 'theme:' + theme.id
              data.edges = data.edges?.filter(e => e.from !== key && e.to !== key)
              if (data.layout) delete data.layout[key]
              if (data.sizes) delete data.sizes[key]
            })
            await load()
          })
        )
      })
      remove.className = 'universe-danger'
      sheet.querySelector('footer').prepend(remove)
    }
  }
  function membership(members) {
    const group = el('fieldset', '', {class: 'universe-members'})
    group.append(
      el('legend', 'Machines'),
      el('small', 'Luma uses this Universe for tasks and learning on the selected machines.')
    )
    const choices = devices().map(device => {
      const box = el('input', '', {type: 'checkbox'})
      box.checked = !members || members.includes(device.id)
      const label = control(device.name, box)
      label.className = 'universe-toggle'
      group.append(label)
      return {id: device.id, box}
    })
    return {
      group,
      read() {
        const ids = choices.filter(item => item.box.checked).map(item => item.id)
        if (!ids.length) throw Error('Choose at least one paired machine.')
        return [...ids, ...(members || []).filter(id => !choices.some(item => item.id === id))]
      }
    }
  }
  function createSpace() {
    const name = el('input', '', {required: '', maxlength: '120', placeholder: 'Project or team name'})
    const machines = membership()
    const form = withForm(
      'Create Universe',
      [
        control('Universe name', name),
        machines.group,
        el('p', 'Selected machines share this knowledge. Your existing Universes stay separate.')
      ],
      async () => {
        const title = universeName(name.value)
        if (!title) throw Error('Enter a Universe name.')
        const id = crypto.randomUUID(),
          members = machines.read()
        await storage.change(root => {
          root.universes ??= []
          root.universes.push({...newUniverse(), id, name: title, members})
        })
        page.selected = id
        const url = new URL(location.href)
        url.searchParams.set('space', id.slice(0, 8))
        window.history.replaceState(window.history.state, '', url)
        page.opened = undefined
        await load()
      }
    )
    form.querySelector('[type=submit]').textContent = 'Create Universe'
    name.focus()
  }
  function detail(id) {
    if (!nodeId(id)) return
    const entry = page.graph.entries.find(row => row.id === id)
    const sheet = modal(
      entry?.title || {system: 'System', intelligence: 'Luma Intelligence'}[id] || 'Entry unavailable',
      () => navigate('')
    )
    if (id === 'system') {
      sheet.append(el('p', 'Luma Intelligence guidance on features and how to use them.'))
      return
    }
    if (id === 'intelligence') {
      sheet.append(
        el(
          'p',
          'Luma Intelligence uses entries you mention and standing instructions you’ve enabled for this Universe.'
        )
      )
      return
    }
    if (!entry) {
      sheet.append(el('p', 'This entry may have been removed.'))
      return
    }
    if (entry.learning) {
      const info = el('details', '', {class: 'universe-entry-details'})
      info.append(
        el('summary', entry.learning.action + ' by Luma · ' + new Date(entry.learning.date).toLocaleDateString()),
        el('p', entry.learning.evidence)
      )
      if (entry.learning.previous && !entry.learning.edited && page.mode !== 'view')
        info.append(
          action('Restore previous text', async () => {
            await page.client.change(data => {
              const saved = data.entries.find(row => row.id === entry.id)
              if (saved?.learning?.turn !== entry.learning.turn || saved.learning.edited)
                throw Error('The entry changed. Reopen it first.')
              saved.text = saved.learning.previous
              saved.learning.edited = true
            })
            await load()
          })
        )
      sheet.append(info)
    }
    if (entry.text) {
      const content = el('div', '', {class: 'universe-content'})
      sheet.append(content)
      void notePreview(content, entry.text)
    }
    if (entry.source) {
      const [kind, sourceId] = entry.source.split('/')
      if (sourceKinds.has(kind) && universeId.test(sourceId))
        sheet.append(
          el('a', 'Open source', {
            href: link('').replace(/universes\/?$/, '') + kind + (kind === 'notes' ? '/' + sourceId : '')
          })
        )
      else sheet.append(el('p', 'Source · ' + entry.source))
    }
    const machine = page.graph.machines.find(row => row.id === entry.machine)
    if (machine) sheet.append(el('p', 'Machine · ' + machine.name + (machine.former ? ' · Formerly paired' : '')))
    const themes = page.graph.themes.filter(row => entry.themes.includes(row.id))
    if (themes.length) {
      const chips = el('div', '', {class: 'universe-meta'})
      chips.append(el('strong', 'Themes'), ...themes.map(t => el('span', t.title)))
      sheet.append(chips)
    }
    for (const related of page.graph.entries.filter(row => entry.related.includes(row.id))) {
      const a = el('a', related.title, {href: link(related.id)})
      sheet.append(a)
    }
    if (entry.use === 'instruction')
      sheet.append(el('p', entry.scope ? 'Follow for ' + entry.scope : 'Standing instruction'))
    for (const original of [entry.original, ...(entry.files || [])].filter(Boolean)) {
      const native = !!shell().webkit?.messageHandlers?.lumaClipboard
      const download = action(
        entry.files?.length ? 'Download ' + original.name : native ? 'Prepare original' : 'Download original',
        async () => {
          const file = await page.client.original(id, original.id)
          if (page.dialog !== sheet) return
          const href = URL.createObjectURL(file.blob)
          const clean = file.name
            .replace(/[\\/:]/g, '_')
            .replace(/^\.+|\.+$/g, '')
            .trim()
          const name = Array.from(clean).slice(0, 56).join('') || 'Original'
          const a = el('a', native ? 'Download original' : '', {
            href,
            download: native ? name : file.name,
            'data-universe-original': ''
          })
          if (native) {
            download.replaceWith(a)
            sheet.addEventListener('close', () => URL.revokeObjectURL(href), {once: true})
            a.focus()
          } else {
            a.click()
            setTimeout(() => URL.revokeObjectURL(href), 30000)
          }
        }
      )
      sheet.append(download)
    }
    if (page.destination && page.mode !== 'view')
      sheet.append(
        button('Copy to another Universe', () => {
          const other = !spaces
            ? runtime?.local
              ? 'Linked workspace'
              : 'This computer'
            : spaces.active === 'local'
              ? 'Linked workspace'
              : spaces.localLabel || 'This computer'
          const confirmation = modal('Copy ' + entry.title + '?', () => navigate(id))
          confirmation.append(
            el(
              'p',
              'Copy this entry to ' + other + '. This keeps the original and adds the copy as reference material.'
            ),
            action('Copy entry', async () => {
              const destination = await page.destination()
              if (!destination?.unlocked()) throw Error('Open ' + other + ' to unlock it, then try again.')
              const originals = await Promise.all(
                [entry.original, ...(entry.files || [])].filter(Boolean).map(f => page.client.original(id, f.id))
              )
              if (page.disposed || page.dialog !== confirmation) return
              const file = originals.map(f => new File([f.blob], f.name, {type: f.type}))
              await destination.add(
                {
                  title: entry.title,
                  kind: entry.kind,
                  text: entry.text,
                  tags: entry.tags,
                  source: 'Universe ' + (spaces ? spaces[spaces.active] : page.identity || ''),
                  related: [],
                  themes: [],
                  use: 'reference',
                  apply: 'mention',
                  scope: ''
                },
                file,
                {unique: true}
              )
              if (page.disposed || page.dialog !== confirmation) return
              close()
              navigate('')
              status.textContent = 'Copied to ' + other + '.'
            })
          )
        })
      )
    if (page.mode === 'view') return
    const footer = el('footer', '', {class: 'universe-form-actions'})
    const remove = button('Delete', () => confirmRemoval(entry)),
      modify = button('Edit', () => edit(entry))
    remove.className = 'universe-danger'
    modify.className = 'universe-primary'
    addIcon(modify, 'Pencil')
    footer.append(remove, modify)
    sheet.append(footer)
  }
  function confirmRemoval(entry) {
    const sheet = modal('Delete ' + entry.title + '?', () => navigate(entry.id))
    const dependent = row => page.graph.edges?.some(edge => edge.from === entry.id && edge.to === row.id)
    const affected = page.graph.entries.filter(
      row => dependent(row) || row.related.includes(entry.id) || universeReferences(row.text).includes(entry.id)
    )
    const external = references(entry.id)
    sheet.append(
      el(
        'p',
        affected.length || external.length
          ? 'Affected references are listed below.'
          : 'No references were found in the loaded workspace.'
      )
    )
    const list = el('ul')
    for (const name of [...affected.map(row => row.title), ...external]) list.append(el('li', name))
    if (list.children.length) sheet.append(list)
    sheet.append(
      action('Delete entry', async () => {
        await page.client.change(current => {
          const existing = current.entries.find(row => row.id === entry.id)
          if (!existing) return
          const now = current.entries.filter(
            row => row.related.includes(entry.id) || universeReferences(row.text).includes(entry.id)
          )
          if (now.some(row => !affected.some(old => old.id === row.id)))
            throw Error('References changed. Reopen this confirmation.')
          for (const file of [existing.original, ...(existing.files || [])]) if (file) current.garbage.push(file.id)
          current.edges = current.edges?.filter(edge => edge.from !== entry.id && edge.to !== entry.id)
          if (current.layout) delete current.layout[entry.id]
          current.entries = current.entries.filter(row => row !== existing)
          for (const row of current.entries) row.related = row.related.filter(id => id !== entry.id)
        })
        close()
        navigate('')
        await load()
        await page.client.clean()
      })
    )
  }
  return {close, modal, action, withForm, edit, themeEditor, editMachine, editEdge, membership, createSpace, detail}
}
