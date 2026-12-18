# Move a coordinator to another computer

The Constellation owner can move an existing coordinator using a private backup of its **stopped profile**. Schedule downtime. The Constellation will be offline until the new computer starts. **Only one copy may ever run at a time.**

The move keeps memberships, pairing records, linked web workspaces, web chat history, saved notes, paused schedules and included attachments and Agent files. Recordings attached to saved notes and their saved transcripts move with the attachments. Device-only chat history, unsaved drafts and unattached recordings stay on their original devices.

**Check Universes before you move.** The move tool excludes local Universes and their device-bound keys. If you depend on one, pause the move and keep the source profile intact. Copying the graph alone cannot unlock it. Account Universes use a separate encrypted store. Verify access and recovery before retiring the previous computer.

Keep the same portal address and login provider. Leave DNS, the tunnel and the portal service alone. If the website itself is moving, follow [Move portal hosts](self-hosting.md#move-hosts) separately.

## Before stopping

1. Install the same trusted Luma release for each computer's platform. Both runtimes must include `hub/move-coordinator.js` and use the same portal origin. Leave the destination coordinator stopped.
2. On the current coordinator, open **Constellation → Change coordinator**. Choose the destination or **Another computer**. In the linked owner portal, **Constellation → Change coordinator** opens the same guide with **View prompt**, **Copy prompt** and **Copy all prompts**. Copying is optional and never moves files. Keep private data, credentials, pairing links and command logs out of chat and cloud tools.
3. Ask everyone to finish changes. Check that notes say **Saved**. On each recording device, [recover unfinished media](notes.md#recover-an-interrupted-recording), save and verify playback, or deliberately discard it. Leave unattached recordings, recovery storage and `.recording-local` on that device.
4. Finish or cancel active chats, goals, requests and timers. Pause schedules, end screen sharing, detach Luma terminals and cancel or let invitations expire. On the current coordinator choose **Check readiness** and resolve every outstanding check.
5. Pause automatic launch and recovery on both computers. Quit any running coordinator on each. Leave other devices idle until verification.

| Platform | Stop hosting | Runtime folder | Default private profile |
| --- | --- | --- | --- |
| Mac | If using the [login helper](mac-login.md), run `./scripts/luma-login-macos.sh pause` from its source checkout first. Choose **Quit Luma** with ⌘Q. Closing the window leaves Luma running. | `/Applications/Luma.app/Contents/Resources` | `~/Library/Application Support/Luma` |
| Windows | Closing the app or browser leaves the coordinator running. Save work, disable any custom startup task, sign out of Windows and sign back in without starting Luma. | The extracted `coordinator` folder beside `Luma.exe` | `%LOCALAPPDATA%\Luma\Hub` |
| Linux | Press Ctrl+C in the terminal running `./Luma.sh`. Pause any service you set up to restart it. | The extracted `coordinator` folder beside `Luma.sh` | `$XDG_DATA_HOME/luma` for an absolute data directory, otherwise `~/.local/share/luma` |

## Run the move tool locally

Use the normal profile owner's account. Open Terminal or PowerShell **in the runtime folder**, separate from the profile. For a matching source installation with dependencies installed, use the repository root and its supported Node runtime. If the launcher uses `LUMA_HOME`, use that same profile path for maintenance on that computer.

| Runtime | Example for the source |
| --- | --- |
| Mac or Linux bundle | `./node hub/move-coordinator.js prepare` |
| Windows bundle in PowerShell | `.\node.exe .\hub\move-coordinator.js prepare` |
| Source | `node hub/move-coordinator.js prepare` |

Use the appropriate command on each computer, replacing the last word as directed. Stop on any error. The tool needs the local coordinator port 9043 free. A busy port means you should verify what is running before proceeding.

### 1. Prepare the original

Run **`prepare`**, then **`check`**. Preparation marks this profile for transfer and blocks normal startup. Keep the original offline and unmodified. Leave the private `.move-source` marker on the original computer.

### 2. Transfer only the prepared files

Use your own trusted, encrypted backup and private transfer method. Include only these entries at the profile root.

- `coordinator-move.json` and `luma.json`
- `hub.key` and `hub.pem` together if present. A cloud-only Constellation may have neither. Stop if only one exists.
- `attachments/`, `agent-workspaces/` and `web-workspaces/` with their contents if present

This backup can grant access to your Constellation. Keep it out of shared folders, source control, cloud agents and logs. Exclude every other entry, including hidden files at the profile root. Do not copy links or edit the contents.

On the destination, protect any existing profile separately and set it aside before restoring. Never merge profiles. Restore into an empty, owner-only profile directory. On Mac and Linux, use the destination owner's account, private directories (0700) and files (0600). On Windows, restrict access to the owner's profile.

### 3. Verify and adopt on the destination

Run **`check`** against the restored profile. It verifies the prepared contents and portal, but cannot prove who supplied the backup. If it fails, keep both copies stopped and restore a complete trusted backup. After a successful check, run **`adopt`** on the destination only. Then start Luma there normally.

- Open the existing linked Constellation in the portal and verify notes, recent web chats, files and account permissions. Review **History** before repeating any work.
- Check the machine list. A destination that was already paired may also appear under its old device identity. Verify which entry is the coordinator before removing stale pairings. Windows native actions may still require the separate paired companion.
- Review network access and reconnect direct devices to the new reachable address. If needed, create [fresh private links](install.md#direct-wi-fi). Recheck screen permissions, sharing, saved destinations, clipboard sync and [AI providers](ai.md).
- Review targets, time zones, next runs and permissions before resuming individual schedules. Restore automatic startup and recovery only on the new coordinator. Keep the old profile offline.

## Cancel or move back

**Before the new copy has ever started**, keep it stopped, isolate any restored or adopted copy so it cannot launch, and run **`cancel`** on the original. Restart only the original and review paused schedules and automatic recovery.

**After the new copy has run**, never cancel or restart the stale original. To return, prepare a fresh move from the current coordinator into an empty profile. Preserve both private backups until you have verified the result. If you cannot establish which copy is current, stop both and reconcile the latest state before proceeding.
