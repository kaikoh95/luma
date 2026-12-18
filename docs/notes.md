# Notes and recordings

[Editor commands](#commands-while-writing) · [Record](#record-with-permission) · [Recover](#recover-an-interrupted-recording) · [Transcribe](#use-a-transcript) · [Writing tools](#use-the-writing-tools)

Open **Notes** on your coordinator or in the linked owner web workspace. Choose **New note** or **Edit** on a saved note. You can type while recording, paste a transcript or write without a microphone. Saving text updates the coordinator. A note can hold 5,000 characters.

If another device saves an edit first, your draft stays open and Luma refuses to overwrite the newer version. Choose **Save a copy** to retain both versions.

Each editor has a dedicated page. Choose a paragraph or heading level 1–6. Use underline, links, inline code, code blocks, lists, quotes and checkboxes, or switch to **Markdown** for source editing. Text autosaves after a short pause. Check **Draft saved** before quitting. **Publish** updates the version in your private notebook. It does not make a public link. Later edits stay in **Drafts** until you publish again. Use **View published** to compare the last published version, including its attachments. Use Command or Control + S to save immediately. A link to a saved note contains its ID and still requires owner access to that Constellation. If offline, keep the page open and reconnect. Unsaved text cannot be recovered from browser storage after closing the page.

## Commands while writing

Type `/` on a new line or after a space. Keep typing to narrow the menu, move with the arrow keys, then press Enter or tap an option. Escape closes the menu and keeps your text. Commands also work in Markdown mode. URLs and fenced code stay literal.

- **Checklist**, **Bulleted list**, **Numbered list**, **Heading** and **Quote** start a block. In rich text, Backspace at the beginning of a formatted line clears the marker. Enter on an empty list item returns to plain text.
- **Diagram** opens a Constellation canvas. Add people, Luma intelligence, named computers, phases, results or shapes. Select an object to label it and add **Instructions**. You can also move the ends of an arrow or bend its path. In the expanded preview, open **Instructions** to read the details. When you ask about a drawing, Luma can use the labels, object instructions and arrow directions in its answer. Resize a shape with its handle and zoom or fit the drawing to the view. Choose **Insert diagram** to save it in the note. Drawings in notes and messages are illustrations. Only a reviewed workflow can run. Click the drawing to edit it or choose **Delete diagram**. Use Undo to restore it. Markdown keeps the drawing as a `luma-diagram` block.
- In the editor or expanded view, choose **PNG** for an image of the whole drawing or **JSON** for a file another person or AI tool can read. Both work in Notes and chats. The JSON includes every object’s label, instructions and position. Arrows point from `from` to `to`. Lines have no direction. Check the contents before sharing.
- **Table** inserts a Markdown table. Type over the selected heading, then use Tab or Shift + Tab to move between cells.
- **Date** opens a calendar. Pick a day or choose **Today**. **Time** inserts the current local time.
- **Workflow** opens the saved prompt picker in Writing tools. Type `/workflow` or use the toolbar.
- **Ask AI** opens the writing tools when a writer is available. Review the model and prompt before generating a preview. You can also select text and choose **Ask AI about selection**.
- **Record audio** and **Record screen** open recording setup. Available inputs depend on your browser and operating system. Recording begins after you approve the sources.
- **Attach files** adds images, audio, video or other files to the note. Use the paperclip in the formatting toolbar, drop files or paste an image. The file card appears after the current line. In the reading view, choose **Preview** to load supported media. Files added with earlier versions appear at the end. Owners can attach up to 10 files per note, 32 MiB per file and 256 MiB across the notebook. The coordinator stores files separately. Writing tools receive only the text you choose. Clearing the text keeps your files. To remove one, select **Remove** and confirm.
- **Insert text file** reads UTF-8 text, Markdown or CSV locally. The inserted text becomes part of the saved note. The original file stays on this device. For a longer transcript, use **Review transcript** and select a passage.

## Find a note

Search across the coordinator’s notes by word, phrase or tag. Try `#Atlas budget` to find notes with the complete tag `#Atlas` and the word "budget". Terms can appear in any order. Search ignores case and accents. Select a tag in a note to search for it. Press Escape in the search field to clear it.

Pin a note to keep it above the other results. **Pinned** shows your pinned notes. **Open tasks** shows notes with at least one unchecked item. The number beside **Open tasks** counts individual unfinished items across all notes. Search narrows the displayed notes. Clear it and choose **All** if a new or edited note does not match your current view.

## Keep a checklist

- In the editor, select lines and choose **Insert checklist**, or type `- [ ] Send the map` on a separate line. Use `- [x]` for a finished item.
- For an AI suggestion, choose **Action items** under **Writing tools**. Check each owner, date and commitment against your notes. If the preview has regular bullets, choose **Convert list to checklist**. You can also select specific lines. **Undo formatting** restores the original preview.
- Add the reviewed text and save. Check an item on a saved note to update that line on the coordinator. If another person or device already changed the note, refresh and review the latest version first.

Checking a box records progress in the note. It never creates a schedule, sends a message or starts an Agent run. Fenced code blocks stay intact.

## From a checklist to a plan

Open a saved note card with unfinished items. Select **Plan a task**, choose a line, then edit the proposed text. Include any necessary context from the meeting. The review form starts with only your edited task, up to 1,500 characters. Check the wording, especially names, recipients and dates.

- **Review goal** opens an editable brief. Add a workflow if helpful, check the machine and provider, then choose **Start goal**.
- **Schedule Agent task** appears when the owner has enabled scheduling for Agent. Check the destination, time zone, first run, repeat interval and model access. Review the task and confirm the schedule to allow future runs.

If the note changes on another device while you choose a line, refresh before continuing. Cancel to leave the task in Notes. A saved goal or schedule is independent. Editing or checking off the original line does not change a saved plan, stop a schedule or mark a run as finished. Manage each schedule from **Schedules**.

## Record with permission

1. Tell everyone how the recording and any transcript will be used. Proceed only with their permission.
2. Choose **Record audio** for your microphone. On a supported browser, choose **Record screen** for a tab, window or display. Pick any supported combination of screen video, shared audio and microphone. To capture a meeting without video, turn off screen video and choose shared audio. Enable audio in the browser picker too. A tab or system source can capture playback even with headphones. Availability depends on the operating system, browser and selected source. Confirm permission, then start recording.
3. Choose **Insert timestamp** to mark a point in the note. You can also pause and resume. Capture can continue while using another app or tab, but a browser or device may suspend it.
4. Choose **Stop recording** and review playback. In the owner notebook, **Add to note** saves a recording at the insertion point with its draft transcript. Choose **Download** or **Save recording** for a separate copy. If saving fails, keep the review open and retry. Luma checks how much arrived before continuing.
5. Move the caret and use **/Record audio** or **/Record screen** again. Each recording has separate playback, download, transcript and removal controls. You can attach up to 10 files per note, 32 MiB each.

If a phone browser lacks screen capture, use its system screen recorder, then **/Add saved recording**. In the Mac app, **/Record screen** opens the entire display picker. After stopping, use **/Add saved recording** to choose the file in **Movies → Luma Recordings**.

For longer meetings, **Choose save file** in a supported browser streams to a new, empty file as you record. Pick a local folder outside cloud sync. Wait for confirmation after stopping. For recording directly into Notes, capture stops near the attachment limit. Longer files can stay on disk. Video can reach that limit within minutes. Both modes stop after two hours or earlier if storage runs low.

During playback, select an inserted timestamp and choose **Jump**. Use **Back 10 seconds** to replay a detail or adjust **Speed**. Seeking depends on the playable range of the recording. Playback never starts automatically. The marker list belongs to this take and clears when you discard it. Any timestamps inserted into saved note text remain as text.

### Recover an interrupted recording

With your permission, Luma saves each chunk supplied by the browser in encrypted storage on the recording device. Choosing **Add to note** sends the recording and its transcript to the coordinator. Once confirmed, Luma clears the temporary recovery copy. Referencing a note in a chat can send its recordings and saved transcripts to the selected provider. The live transcript draft disappears when you leave.

1. On that device, return to the same browser profile or Mac app and open a note in the same owner workspace. Select **Recover recording**.
2. Choose the recording by date and size. Select **Review recording**, then download and check playback. Larger recordings offer **Save recovered file**. Interruptions can leave the last few seconds missing or the file unplayable.
3. Once you have a good file, choose **Remove copy** and confirm, or **Discard** in review. Downloaded files stay in place. A confirmed Mac save or a completed direct file save clears the temporary recovery copy. Browsers cannot confirm ordinary downloads.

Recovery is available for seven days, subject to browser storage and available space. Luma clears expired chunks the next time this owner uses recording or recovery. Clearing site data, changing domains, losing access to the original pairing or closing a private browser session can make recovery unavailable. Older workspaces without encrypted recovery require **Choose save file** and a clean stop.

Moving the portal to another host leaves your files on the original recording device. Keep the same hostname and workspace access for browser recovery. Verify a downloaded copy before moving hosts or changing accounts.

### Record in the Mac app

On macOS 15 or later, click the Luma menu bar icon and choose **Record Meeting or Screen…**. Pick a window, app or display, decide whether to include system audio or your microphone, and check the suggested dated name. Luma writes to a private folder in **Movies → Luma Recordings** as it captures. Stop finalizes the file without another save dialog. If the Mac stops unexpectedly, check the **In progress** folder for partial media. An unfinished file may be unplayable. The floating control and Luma menu can stop recording. Screen video saves as MP4 and audio-only recording as M4A. Hiding the app stops native capture. Screen control is a separate permission.

## Use a transcript

Open **Transcript** under a saved recording. Enter text manually or choose **Transcribe on Mac** when available. This uses the coordinator’s installed speech language matching your browser language, including when working from a phone. The coordinator needs macOS 26 or later, a supported format with sound and an installed language. Review the result and choose **Save transcript**. Saving a transcript updates only that block. A public note link excludes attached media and transcripts. Text inserted into the note itself can be shared.

Choose **Import transcript** for a UTF-8 TXT, WebVTT, SRT or supported JSON export up to 2 MiB and 160,000 characters. A labelled transcript can retain speaker labels and source times. The importer does not infer identities from voices. Review names and edit mistakes. **Undo import** restores the previous text before further edits.

- The optional **Live transcript on this device** setting requires a supported browser and an installed speech language pack. Luma uses local processing only. An unavailable pack or a failed recognition request leaves recording and typing available. Review the text, select the section you want and choose **Insert transcript**.
- On macOS 26 or later, choose **File → Transcribe Recording…** in Luma. Select local audio or an MP4 with sound, up to 2 hours and 64 MB. You can also choose **Review for Transcription** after saving a supported Mac recording. Choose the language and confirm you have permission to transcribe everyone. Review the text before copying the part you want into a note. This depends on the Mac’s speech support and the format of the recording. Luma does not install language packs automatically.
- In any supported browser, you can paste text from a transcript you already have.

## Review a longer transcript

1. Keep the original in a file you control. On supported Macs, use **Save Text…** in the transcription window to save the edited transcript to a new local UTF-8 file.
2. In a note, type `/transcript`, choose **Review transcript** and paste up to 160,000 characters. This is a temporary working copy. It disappears when you leave the editor. Some emoji count as multiple characters.
3. Browse passages or highlight up to 4,500 characters. Compare the excerpt with the original. Choose **Insert into note** to add the exact text. The note still has a 5,000-character limit.
4. For an AI preview, choose **Ask AI about excerpt** or **Review in Writing tools**. Check the displayed excerpt, model and processing location. Select a tool and choose **Generate preview**. Only that passage goes into this request. The model cannot know what happened in the rest of the meeting.
5. Review the suggestion, add any useful text and save the note. Choose **Use note instead** to return to full-note previews.

Changing the transcript clears your staged excerpt. Keep names and dates in the passage if the model needs them. Check any proposed action or decision against its source before relying on it.

## Ask about part of a note

Highlight a passage and choose **Ask AI about selection**, or use **Ask AI** on a diagram or file. If your selection spans several items, tick the ones you want to include. Check the preview before sending. The original items stay in the note.

- Diagrams include the shapes, labels and connections. You can ask who hands a task to whom.
- For text files and PDFs with selectable text, trim the excerpt to 5,000 characters or fewer. The reader opens up to 64,000 characters and the first 100 PDF pages. Other file types show details only. Add a description or paste a transcript if the content matters.
- After recording, highlight part of the draft transcript and choose **Ask AI about selection**, or ask about the whole transcript. If there is no transcript, type or paste one. On a supported Mac, **File → Transcribe Recording…** can prepare text locally. Luma leaves the audio and video out of the request.

## Use the writing tools

Expand **Writing tools**. Choose the machine and provider for this preview. Select a model and effort level when the provider supports them. Leave the defaults to follow the settings on that machine. Update Luma on older paired computers if they cannot run previews. **Scan for models** refreshes the coordinator’s list. **Make default for Notes** saves your coordinator provider preference. **Follow Agent** restores automatic preference. External providers and native CLI accounts can incur charges.

| Tool | What to review |
| --- | --- |
| Meeting brief | An overview, decisions, next steps and unanswered questions |
| Action items | Commitments, with people and dates only where stated |
| Decisions | Agreements, reasons and unresolved issues |
| Tidy up | A clearer version of the original wording |
| Custom | Your own request for the selected text, note or excerpt |

Highlight text and choose **Ask AI about selection**, use the full note or select a transcript excerpt. Type `@` in the instructions to include a workflow, note, goal or schedule. Select a bold label to review it. Select **Generate preview**. The displayed model receives the chosen text, instructions and selected copies. Luma excludes audio, unrelated transcript text, unselected notes and chat history. External providers may charge or retain inputs. Model attempts appear under **Notes** in Usage. You can keep editing while the preview is generated.

Check names, numbers, assignments and deadlines against the original. Edit the preview or select part of it. Append, insert or replace the original selection. If you edit the note during generation, select the passage again before replacing it. You can undo an insertion, close the preview or copy it. Choose **Publish** to update the published version. Generated tasks do not create reminders, send messages or run actions.


### AI previews

Open **AI previews** in the note to check progress or reopen a result. The coordinator keeps the latest 10 runs per note and 100 overall. It saves the result, a short description of the request, machine, provider and status. Edits to preview text are temporary until inserted. Delete a finished run here to remove it from the list. Deleting a note removes its previews.

Switching pages inside the workspace keeps an active upload, recording or transcript open. Choose **Return to note** in the banner to resume editing. Stop a recording from the banner or the editor. Keep the tab open while recording, transferring a file or reviewing an unsaved transcript.

Once the coordinator accepts the request you can leave Notes or close the workspace. Keep the coordinator and selected machine running. If the coordinator restarts, interrupted work is marked and never automatically resubmitted. A changed note can still receive text from an earlier preview by insertion or copy.
