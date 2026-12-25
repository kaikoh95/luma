# Notes and recordings

[Editor commands](#commands-while-writing) · [Record](#record-with-permission) · [Recover](#recover-an-interrupted-recording) · [Transcribe](#use-a-transcript) · [Writing tools](#use-the-writing-tools)

Open **Notes** on your coordinator or in the linked owner web workspace. Choose **New note** or **Edit** on a saved note. You can type while recording, paste a transcript or write without a microphone. Saving text updates the coordinator. A note holds up to 480,000 bytes of text, about 480,000 plain letters. The list shows only the start of a long note. A device that opens Notes keeps an encrypted copy, so saved edits wait there until the coordinator can be reached. Each member has a separate notebook.

Each [Universe](universe.md) has its own notes. The list shows those of the Universe named under the Luma circle, and a new note goes there. **Move to…** and **Copy to…** in a note’s menu [put it in another Universe](universe.md#move-copy-and-delete).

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
- **Ask AI** opens the writing tools when a writer is available. Review the model and prompt before generating a preview. To ask about a few words only, select them. A small **Ask Luma** button appears at the selection (or press Command or Control + J). Say what to do, or choose **Improve**, **Shorten**, **Fix spelling** or **Explain**. Only the selected words are sent, to the provider set in Writing tools. The answer stands in the same popup: **Replace**, **Insert below**, **Copy**, **Try again** or **Discard**. The note changes only on Replace or Insert below, and **Undo** takes it back. **Stop** stops waiting; a finished answer is still kept under AI previews.
- **Record audio** and **Record screen** open recording setup. Available inputs depend on your browser and operating system. Recording begins after you approve the sources.
- **Attach files** adds images, audio, video or other files to the note. Use the paperclip in the formatting toolbar, drop files or paste an image. The file card appears after the current line. In the reading view, choose **Preview** to load supported media. Owners can attach up to 10 files per note, 32 MiB per file and 256 MiB across the notebook. The coordinator stores files separately. Writing tools receive only the text you choose. Clearing the text keeps your files. To remove one, select **Remove** and confirm.
- **Insert text file** reads UTF-8 text, Markdown or CSV locally. The inserted text becomes part of the saved note. The original file stays on this device. For a longer transcript, use **Review transcript** and select a passage.

## Find a note

Search the notes of the chosen Universe by word, phrase or tag. Try `#Atlas budget` to find notes with the complete tag `#Atlas` and the word "budget". Terms can appear in any order. Search ignores case and accents. Select a tag in a note to search for it. Press Escape in the search field to clear it.

Pin a note to keep it above the other results. The list can show **All**, **Drafts**, **Pinned**, **Files**, **Recordings** or **Deleted** notes. A note with a checklist shows how many items are open. To delete a note, choose **Delete** on its card, or at the foot of the open note. Luma asks first. From the open note it then returns you to the list and offers **Undo** for a few seconds. **Restore** under **Deleted** brings a note back at any time. A new note that was never saved offers **Discard** once you have written something. Search narrows the displayed notes. Clear it and choose **All** if a new or edited note does not match your current view.

## Keep a checklist

- In the editor, select lines and choose **Insert checklist**, or type `- [ ] Send the map` on a separate line. Use `- [x]` for a finished item.
- For an AI suggestion, choose **Action items** under **Writing tools**. Check each owner, date and commitment against your notes. If the preview has regular bullets, choose **Convert list to checklist**. You can also select specific lines. **Undo formatting** restores the original preview.
- Add the reviewed text and save. Check an item on a saved note to update that line on the coordinator. If another person or device already changed the note, refresh and review the latest version first.

Checking a box records progress in the note. It never creates a schedule, sends a message or starts an Agent run. Fenced code blocks stay intact.

## From a checklist to a plan

Open a note that has unfinished items and choose **Plan a task**. Pick the open line, edit the task text (up to 1,500 characters), then choose **Review goal** or **Schedule Agent task**. Check names, recipients and dates, and add any context the task needs. A new goal or schedule opens with your text and a reference to the note. Nothing is saved until you save that form. A goal then needs **Start**, and a schedule **Activate**.

If the note changes on another device meanwhile, check it again before continuing. A saved goal or schedule is independent. Editing or checking off the original line does not change it.

## Record with permission

1. Tell everyone how the recording and any transcript will be used. Proceed only with their permission.
2. Choose **Record audio** for your microphone. On a supported browser, choose **Record screen** for a tab, window or display, and tick **Also record my microphone** if you want it. Enable audio in the browser picker too. Untick **Record the picture** to keep only the sound, for example of a meeting. The browser still asks you to share the screen, a window or a tab. Confirm permission, then start recording.
3. You can pause and resume. Capture can continue while using another app or tab, but a browser or device may suspend it.
4. Choose **Stop**. Luma keeps the recording on this device while it records, then saves it to the note. Each recording shows its state and has playback, **Export a copy** and **Delete**.
5. A note holds up to 10 files. A recording stops at two hours or about 55 MiB, whichever comes first. With the picture that is about 5 minutes, and with sound alone about 2 hours. Other files can be up to 32 MiB each.

If a phone browser lacks screen capture, use its system screen recorder, then **/Add saved recording**. In the Mac app, **/Record screen** opens the entire display picker. After stopping, use **/Add saved recording** to choose the file in **Movies → Luma Recordings**.

### Recover an interrupted recording

Luma keeps each part of a recording in encrypted storage on the recording device until the note has it. If saving could not finish, open a note in the same owner workspace on that device. The recording is listed with its state. Where it failed, Luma offers what you can do, such as restoring a deleted note, attaching it to another note or keeping it on the device. An interrupted recording is kept for seven days.

Recordings that an earlier version kept on a device can be played and exported there. Clearing site data, changing domains, losing access to the original pairing or closing a private browser session can make a copy on the device unavailable.

### Record in the Mac app

On macOS 15 or later, click the Luma menu bar icon and choose **Record Meeting or Screen…**. Pick a window, app or display, decide whether to include system audio or your microphone, and check the suggested dated name. Luma writes to a private folder in **Movies → Luma Recordings** as it captures. Stop finalizes the file without another save dialog. If the Mac stops unexpectedly, check the **In progress** folder for partial media. An unfinished file may be unplayable. The floating control and Luma menu can stop recording. Screen video saves as MP4 and audio-only recording as M4A. Hiding the app stops native capture. Screen control is a separate permission.

## Use a transcript

Open **Transcript** under a saved recording. Enter text manually or choose **Transcribe on Mac** when available. This uses the coordinator’s installed speech language matching your browser language, including when working from a phone. The coordinator needs macOS 26 or later, a supported format with sound and an installed language. Review the result and choose **Save transcript**. Saving a transcript updates only that block. A public note link excludes attached media and transcripts. Text inserted into the note itself can be shared.

Choose **Import transcript** for a UTF-8 TXT, WebVTT, SRT or supported JSON export up to 2 MiB and 160,000 characters. A labelled transcript can retain speaker labels and source times. The importer does not infer identities from voices. Review names and edit mistakes. **Undo import** restores the previous text before further edits.

- The optional live transcript while recording requires a supported browser and an installed speech language pack. Luma uses local processing only. It is a draft that is not saved with the recording. Choose **Ask AI about transcript** to use it, or transcribe the saved recording.
- On macOS 26 or later, choose **File → Transcribe Recording…** in Luma. Select local audio or an MP4 with sound, up to 2 hours and 64 MB. You can also choose **Review for Transcription** after saving a supported Mac recording. Choose the language and confirm you have permission to transcribe everyone. Review the text before copying the part you want into a note. This depends on the Mac’s speech support and the format of the recording. Luma does not install language packs automatically.
- In any supported browser, you can paste text from a transcript you already have.

## Review a longer transcript

1. Keep the original in a file you control. On supported Macs, use **Save Text…** in the transcription window to save the edited transcript to a new local UTF-8 file.
2. In a note, type `/transcript`, choose **Review transcript** and paste up to 160,000 characters. This is a temporary working copy. It disappears when you leave the editor. Some emoji count as multiple characters.
3. Browse passages or highlight up to 4,500 characters. Compare the excerpt with the original. Choose **Insert into note** to add the exact text.
4. For an AI preview, choose **Ask AI about excerpt** or **Review in Writing tools**. Check the displayed excerpt, model and processing location. Select a tool and choose **Generate preview**. Only that passage goes into this request. The model cannot know what happened in the rest of the meeting.
5. Review the suggestion, add any useful text and save the note. Choose **Use note instead** to return to full-note previews.

Changing the transcript clears your staged excerpt. Keep names and dates in the passage if the model needs them. Check any proposed action or decision against its source before relying on it.

## Use a note in a chat

A reference to a whole note in a chat sends its text and saved transcripts to the selected provider. A picture, recording, video or file goes only when you tick it.

## Ask about part of a note

Highlight words and choose **Ask Luma** at the selection. It answers in the same popup, as described under [Commands while writing](#commands-while-writing). Use **Ask AI** on a diagram or file. If your selection spans several items, tick the ones you want to include and check the preview before sending. The original items stay in the note.

- Diagrams include the shapes, labels and connections. You can ask who hands a task to whom.
- For text files and PDFs with selectable text, trim the excerpt to what you need. The reader opens up to 64,000 characters and the first 100 PDF pages. Other file types show details only. Add a description or paste a transcript if the content matters.
- After recording, highlight part of the draft transcript and choose **Ask AI about selection**, or ask about the whole transcript. If there is no transcript, type or paste one. On a supported Mac, **File → Transcribe Recording…** can prepare text locally. Luma leaves the audio and video out of the request.

## Use the writing tools

Expand **Writing tools**. The owner can choose the machine, model and effort for a preview, and the preview runs on what is shown. **Make default for Notes** keeps that choice for later, as **Models by feature** does, and **Follow Agent** removes it. **Scan for models** refreshes the list. External providers and native CLI accounts can incur charges.

| Tool | What to review |
| --- | --- |
| Meeting brief | An overview, decisions, next steps and unanswered questions |
| Action items | Commitments, with people and dates only where stated |
| Decisions | Agreements, reasons and unresolved issues |
| Tidy up | A clearer version of the original wording |
| Custom | Your own request for the selected text, note or excerpt |

Writing tools work on the whole note, or on a transcript excerpt you select. Type `@` in the instructions to include a workflow, note, goal or schedule. Select a bold label to review it. Select **Generate preview**. The displayed model receives the chosen text, instructions and selected copies. Luma excludes audio, unrelated transcript text, unselected notes and chat history. External providers may charge or retain inputs. Model attempts appear under **Notes** in Usage. You can keep editing while the preview is generated.

Check names, numbers, assignments and deadlines against the original. Edit the preview or select part of it. Append, insert or replace the original selection. If you edit the note during generation, select the passage again before replacing it. You can undo an insertion, close the preview or copy it. Choose **Publish** to update the published version. Generated tasks do not create reminders, send messages or run actions.


### AI previews

Open **AI previews** in the note to check progress or reopen a result. The coordinator keeps the latest 10 runs per note and 100 overall. It saves the result, a short description of the request, machine, provider and status. Edits to preview text are temporary until inserted. Delete a finished run here to remove it from the list. Deleting a note removes its previews.

Switching pages inside the workspace keeps an active upload, recording or transcript open. Choose **Return to note** in the banner to resume editing. Stop a recording from the banner or the editor. Keep the tab open while recording, transferring a file or reviewing an unsaved transcript.

Once the coordinator accepts the request you can leave Notes or close the workspace. Keep the coordinator running. If the coordinator restarts, interrupted work is marked and never automatically resubmitted. A changed note can still receive text from an earlier preview by insertion or copy.
