# Luma 1.0.0

Draft. Luma 1.0 is a new build of Luma. It is the only one: there is no way back to an earlier app.

## Before you update

1. Stop the old Luma.
2. Copy your Luma folder to another disk, or check that a Time Machine backup has ended.
3. Update your main computer first, then linked computers.
4. Do not open an old app on the same folder again.

See [updating](install.md) for each system.

## Your data

At its first start, Luma brings your data across and shows how far it is. It keeps a dated folder, `before-v1-…`, with what it brought across as it was before. **Storage** shows what came across and anything that stayed behind. What a browser has already lost cannot be brought back.

## New

- **Connected agents.** Claude Code, Codex, Gemini CLI and other programs can connect to Luma, with access you grant item by item. See [connecting a program](connector.md).
- **Backups.** Switch them on under **Storage**. A new, empty Luma can open one with its recovery key.
- **Moving computers.** **Change coordinator** carries notes, chats, workflows, files and the local Universe across.
- **Approve for this chat.** A note card your own chat raises can cover the same kind of save for the rest of that chat.
- **Household members** have their own chats, notes and goals.

## Changed

- A schedule is made in **Workflows**, and you switch it on before it runs.
- A recording stays on your device while you record, then saves to its note. It can run for two hours.
- Mentioning a whole note sends its text and transcripts. A picture, recording, video or file goes only when you tick it.
- A shared note shows its last published version. Readers see text, code and whole diagrams, not your instructions.
- Model settings are in **Settings → Luma intelligence**.
- In the Windows app, a paused task cannot be resumed. Send a new message to go on.
- After a move, each phone and computer pairs again.
- Linked computers need 1.0 too. The web portal shows your pages once your main computer runs 1.0.
- Removing a member also deletes their chats, the files in them and their notes.

## Known limits

- A dashboard tab that you reload in a browser asks you to open the dashboard again from Luma.
- A tab that Luma opens for a task loads no pages on a network that needs a system proxy.
- On a self-hosted portal with direct Google sign-in, sign out and in again on your second visit.
- Linux needs `libatomic`.
- On a Mac app signed with a Developer ID, your data opens on another computer only by a move, or by a backup and its recovery key.
- Until this computer's safety checks have passed, a connected program cannot be given standing approval, and Windows has no connection for programs.
