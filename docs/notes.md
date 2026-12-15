# Notes and recordings

On your coordinator, open **Notes**. In the linked owner web workspace, open **Notes & timers**. Choose **New note** or **Edit** on a saved note. You can type while recording, paste a transcript or write without a microphone. Saving text updates the coordinator. A note can hold 5,000 characters.

If another device saves an edit first, your draft stays open and Luma refuses to overwrite the newer version. Choose **Save a copy** to retain both versions.

Each editor has a dedicated page. Use headings, emphasis, lists, quotes and checkboxes, or switch to **Markdown** for source editing. Check **Saved** before leaving. Text autosaves after a short pause. Use Command or Control + S to save immediately. A link to a saved note contains its ID and still requires owner access to that pool. If offline, keep the page open and reconnect. Unsaved text cannot be recovered from browser storage after closing the page.

## Commands while writing

Type `/` on a new line or after a space. Keep typing to narrow the menu, move with the arrow keys, then press Enter or tap an option. Escape closes the menu and keeps your text. Commands also work in Markdown mode. URLs and fenced code stay literal.

- **Checklist**, **Bulleted list**, **Numbered list**, **Heading** and **Quote** start a block. In rich text, Backspace at the beginning of a formatted line clears the marker. Enter on an empty list item returns to plain text.
- **Table** inserts a Markdown table. Type over the selected heading, then use Tab or Shift + Tab to move between cells.
- **Date** and **Time** use the current date and time on the device where you are writing.
- **Ask AI** opens the writing tools when a writer is available. Review the model and prompt before generating a preview. You can also select text and choose **Ask AI about selection**.
- **Record audio** and **Record screen** open recording setup. Available inputs depend on your browser and operating system. Recording begins after you approve the sources.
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

- **Review goal** opens a draft. Check the machine, choose the workflow, then preview the steps. Choose an AI option only if you want the model to see the text.
- **Schedule Agent task** appears when the owner has enabled scheduling for Agent. Check the destination, time zone, first run, repeat interval and model access. Review the task and confirm the schedule to allow future runs.

If the note changes on another device while you choose a line, refresh before continuing. Cancel to leave the task in Notes. A saved plan or schedule is independent. Editing or checking off the original line does not change a saved plan, stop a schedule or mark a run as finished. Manage each schedule from **Schedules**.

## Record with permission

1. Tell everyone how the recording and any transcript will be used. Proceed only with their permission.
2. Choose **Record audio** for your microphone. On a supported browser, choose **Record screen** for a tab, window or display. Pick any supported combination of screen video, shared audio and microphone. To capture a meeting without video, turn off screen video and choose shared audio. Enable audio in the browser picker too. A tab or system source can capture playback even with headphones. Availability depends on the operating system, browser and selected source. Confirm permission, then start recording.
3. Choose **Insert timestamp** to mark a point in the note. You can also pause and resume. Capture can continue while using another app or tab, but a browser or device may suspend it.
4. Choose **Stop recording** and review the result. Save a copy before leaving. In-memory capture stops near 64 MiB or after two hours. On supported browsers **Choose save file** streams to a new local file for up to two hours. Stop the recording to finalize the file.

During playback, select an inserted timestamp and choose **Jump**. Use **Back 10 seconds** to replay a detail or adjust **Speed**. Seeking depends on the playable range of the recording. Playback never starts automatically. The marker list belongs to this take and clears when you discard it. Any timestamps inserted into saved note text remain as text.

**Only the note text is saved to the coordinator.** The audio and draft transcript are temporary. Discarding or leaving the editor, signing out, reloading or changing pools can remove them. Downloaded files stay on the device where you saved them. Closing the Mac window stops capture. No camera or screen permission is needed.

### Record in the Mac app

On macOS 15 or later, click the Luma menu bar icon and choose **Record Meeting or Screen…**. Pick a window, app or display, decide whether to include system audio or your microphone, and choose a new file. The floating control and Luma menu can stop recording. Screen video saves as MP4 and audio-only recording as M4A. Hiding the app stops native capture. Screen control is a separate permission.

## Use a transcript

Choose **Import transcript** for a UTF-8 TXT, WebVTT, SRT or supported JSON export up to 2 MiB and 160,000 characters. A labelled transcript can retain speaker labels and source times. The importer does not infer identities from voices. Review names and edit mistakes. **Undo import** restores the previous text before further edits.

- The optional **Live transcript on this device** setting requires a supported browser and an installed speech language pack. Luma uses local processing only. An unavailable pack or a failed recognition request leaves recording and typing available. Review the text, select the section you want and choose **Insert transcript**.
- On macOS 26 or later, click the Luma menu bar icon and choose **Transcribe Recording…**. Select local audio or an MP4 with sound, up to 2 hours and 64 MB. You can also choose **Review for Transcription** after saving a supported Mac recording. Choose the language and confirm you have permission to transcribe everyone. Review the text before copying the part you want into a note. This depends on the Mac’s speech support and the format of the recording. Luma does not install language packs automatically.
- In any supported browser, you can paste text from a transcript you already have.

## Review a longer transcript

1. Keep the original in a file you control. On supported Macs, use **Save Text…** in the transcription window to save the edited transcript to a new local UTF-8 file.
2. In a note, expand **Review a transcript** and paste up to 160,000 characters. This is a temporary working copy. It disappears when you leave the editor. Some emoji count as multiple characters.
3. Browse passages or highlight up to 4,500 characters. Compare the excerpt with the original. Choose **Insert into note** to add the exact text. The note still has a 5,000-character limit.
4. For an AI preview, choose **Review in Writing tools**. Check the displayed excerpt, model and processing location. Select a tool and consent to sending the excerpt. Only that passage goes into this request. The model cannot know what happened in the rest of the meeting.
5. Review the suggestion, add any useful text and save the note. Choose **Use note instead** to return to full-note previews.

Changing the transcript clears your staged excerpt and consent. Keep names and dates in the passage if the model needs them. Check any proposed action or decision against its source before relying on it.

## Use the writing tools

Expand **Writing tools**. Check the displayed coordinator and model. Choose **Scan for models** to refresh its list. Choose a provider for this preview or **Make default for Notes** on that coordinator. **Follow Agent** restores automatic preference. External providers and native CLI accounts can incur charges.

| Tool | What to review |
| --- | --- |
| Meeting brief | An overview, decisions, next steps and unanswered questions |
| Action items | Commitments, with people and dates only where stated |
| Decisions | Agreements, reasons and unresolved issues |
| Tidy up | A clearer version of the original wording |
| Custom | Your own request for the selected text, note or excerpt |

Highlight text and choose **Ask AI about selection**, use the full note or select a transcript excerpt. Add instructions if needed. Confirm and select **Generate preview**. The displayed model receives the chosen text and instructions. Luma excludes audio, unrelated transcript text, other notes and chat history. External providers may charge or retain inputs. Model attempts appear under **Notes** in Usage. You can keep editing while the preview is generated.

Check names, numbers, assignments and deadlines against the original. Edit the preview or select part of it. Append, insert or replace the original selection. If you edit the note during generation, select the passage again before replacing it. You can undo an insertion, discard the preview or copy it. Choose **Save note** to commit the text. Generated tasks do not create reminders, send messages or run actions.
