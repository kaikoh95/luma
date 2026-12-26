# Install Luma

[Copy the AI setup prompt](#ask-an-ai-assistant-for-help) · [Install on iPhone or Android with an agent](mobile.md#install-with-an-agent) · [Open the web workspace](https://luma.kaikoh.io/workspace)

1. Pick one computer to run Luma. This **coordinator** manages your machines, permissions and results.
2. [Download its package](#choose-your-package) and [verify the checksum](#verify-the-download) before opening it.
3. [Start Luma](#start-your-coordinator). Open **Constellation** to see connected computers, people and resource use. On the coordinator's page, choose **Resource settings** to rename the main computer. Luma keeps 15% of CPU, 15% of memory and 10% of storage free; amounts set in an earlier version still count and can be reset there.
4. [Find the AI tools already on your computer](#discover-ai-on-this-computer) and choose a provider.
5. To work from another computer or phone, [connect it](#connect-another-device). Keep the coordinator awake with Luma running for remote and scheduled work.

Already set up? [Update to 1.0.0](#update-to-luma-100), [back up Luma](#back-up-luma), [return to your workspace](#return-to-your-web-workspace) or [move your coordinator](move-coordinator.md).

## Choose your package

Open [Install Luma](https://luma.kaikoh.io/install) or choose **Settings → Install Luma** in either the app or portal. Select the new computer’s platform. **Copy link** and **Show QR** share the public release. Pairing requires a separate invitation.

The [latest release](https://github.com/kaikoh95/luma/releases/latest) includes the required runtimes. Downloads need no login or VPN.

| Device | Download or source | Requirements |
| --- | --- | --- |
| [Mac](../mac/README.md) | [Luma-macOS-arm64.dmg](https://github.com/kaikoh95/luma/releases/latest/download/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/luma/releases/latest/download/Luma-macOS-arm64.zip) | Apple silicon, macOS 14 or later |
| [Windows](../windows/README.md) | [Luma-Windows-x64.zip](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Windows-x64.zip) | Windows x64 |
| Linux x64 | [Luma-Linux-x64.tar.gz](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Linux-x64.tar.gz) | Desktop Linux, `uname -m` returns `x86_64` |
| Linux arm64 | [Luma-Linux-arm64.tar.gz](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Linux-arm64.tar.gz) | Desktop Linux, `uname -m` returns `aarch64` |
| [iPhone](mobile.md) | [iOS project](../ios/) | iOS 17+, Mac with Xcode 26.1+ and your Apple Account |
| [Android](mobile.md) | [Android project](../android/) | Android 8+, Android Studio or Gradle and the Android SDK |

Linux requires kernel 4.18+, glibc 2.28+, the `libatomic` runtime library and `xdg-open` for automatic browser launch. The library’s package is `libatomic1` on Debian and Ubuntu and `libatomic` on Fedora and RHEL.

## Update Luma on a Mac

When a newer release is out, **Machines** shows it to the owner: an amber arrow beside a machine in the sidebar, and its version and **Update** on its row in **Constellation** and on its page. Press **Update** for each Mac, the main one or a paired one. If something runs there, choose **Stop and update** or **Later**. Luma downloads and checks the new version, closes and opens again. If it did not work, Luma is as it was and **Update** is still there. On Windows and Linux, **Download** opens the latest release. A paired machine on an older version needs one update by hand first. To know of a new version, Luma asks GitHub for the latest release when it starts, when its window comes to the front, when you open **Constellation** or a machine, and once a day. It sends no version and no ID.

This needs a signed app in a folder that you can write to, such as Applications, on an Apple silicon Mac. A power cut in the middle of the change can leave the earlier app in `/Applications/.Luma-update/old.app` and a copy of your data in `Luma.before-update` beside the Luma folder. Nothing is lost, and the next update removes both.

## Update to Luma 1.0.0

Update the main computer first, then your other computers and phones. Luma 1.0.0 has no way back to an earlier app.

1. **Stop the old Luma.**
   - **Mac** — If you use the [login helper](mac-login.md), pause it. Choose **Luma → Quit Luma** (⌘Q). Closing the window leaves Luma running.
   - **Windows** — Closing the window or browser leaves the coordinator running. Restart the computer, or sign out and in, and do not start the old Luma again.
   - **Linux** — Press **Ctrl+C** in the terminal that runs `./Luma.sh`. Stop any service you set up to restart it.
2. **Keep a copy.** Copy the whole Luma folder to another disk, or check that a Time Machine backup has ended.

   | System | Luma folder |
   | --- | --- |
   | Mac | `~/Library/Application Support/Luma` |
   | Windows | `%LOCALAPPDATA%\Luma\Hub` |
   | Linux | `$XDG_DATA_HOME/luma` when that is set to an absolute path, otherwise `~/.local/share/luma` |

   If you set `LUMA_HOME`, copy that folder.
3. **Install the newest version** from the [same release and checksum list](#verify-the-download).
   - **Mac** — Replace Luma in Applications and open it. Check **Settings → Mac permissions**. An ad hoc build can require new approval. If you build locally, [reuse your signing identity](../mac/README.md#keep-mac-permissions-across-local-builds).
   - **Windows** — Extract the ZIP into a new folder, open `Luma.exe` and choose **Start coordinator**. If you turned on [screen links](../windows/README.md#optional-screen-links), choose **Disable links** in the old app first.
   - **Linux** — Extract the new archive and run `./Luma.sh`.
   - **iPhone and Android** — [Build and install the app again](mobile.md#update-the-phone-app) from the 1.0.0 source.
4. **Do not open an old app on this folder again.**

If Luma says another Luma is still running, end it or restart the computer, then open Luma again.

### The first start

Luma brings your notes, chats, workflows, keys, settings and sign-ins into 1.0.0. A page titled **Luma is getting ready** shows how far it is, then opens Home. Closing Luma in the meantime loses nothing. Paired devices are told to wait.

If it cannot finish, the page says why and what to do next. For example, it says how much free space it needs. If the data is damaged or the file of the earlier version cannot be read, put your copy of the Luma folder back, or [open a backup](#open-a-backup).

Afterwards, open **Storage → From before the update**. It shows what came across, what stayed behind and why. If a browser holds web chats of its own, open Luma in that browser. It asks before it brings locked chats across.

### The folder from before

The first start over earlier data makes a folder named `before-v1-` and the date inside the Luma folder, for example `before-v1-2026-12-29`. A later folder of the same day ends in `-2`. It keeps the earlier data as it stood: `keys.json`, the earlier folders, and `report.json` with the counts. Sign-in credentials, provider keys and device keys are not copied there. They stay in place. Things that you delete later are still in this folder, and an item that Luma could not bring across exists only there. Luma never deletes it.

To put it back, quit Luma, open a terminal in the runtime folder and run the command for your system with your folder’s name.

| System | Runtime folder | Command |
| --- | --- | --- |
| Mac | `/Applications/Luma.app/Contents/Resources` | `./node hub/first-start.js --put-back "$HOME/Library/Application Support/Luma/before-v1-2026-12-29"` |
| Windows (PowerShell) | `coordinator`, beside `Luma.exe` | `.\node.exe hub\first-start.js --put-back "$env:LOCALAPPDATA\Luma\Hub\before-v1-2026-12-29"` |
| Linux | `coordinator`, beside `Luma.sh` | `./node hub/first-start.js --put-back "$HOME/.local/share/luma/before-v1-2026-12-29"` |

This repairs an import. It does not take you back to an old app. It moves the 1.0.0 data to `engine-aside-` and the date without deleting it, and puts the earlier keys and folders back. The next start of Luma imports them again, so work done since the first start is not in the new import.

## Back up Luma

Backups are off until you switch them on. In the Luma app or local dashboard, open **Storage → Backups**, enter the full path of a folder, preferably on another disk, and choose **Use this folder**. Luma shows a **recovery key** once. Keep it somewhere safe, away from the backups. Without it a backup cannot be opened.

While Luma runs, it makes one backup a day and keeps the last seven that it made. **Back up now** makes one at once, **Check the last backup** opens the newest one with your key and writes nothing, and **New recovery key** replaces the key. Backups made before keep opening with the earlier key.

A backup holds your Luma data, files, local Universe and household settings. It does not hold provider sign-ins, system permissions, device pairings or anything done after it was made.

### Open a backup

Only an empty Luma, with no notes, chats, workflows, goals, schedules or Universes of its own, can open a backup.

1. If the Luma you have cannot open, quit it and rename its [Luma folder](#update-to-luma-100). Do not delete it. Then open Luma, which starts empty.
2. Open **Constellation**, choose **Change coordinator** on the coordinator's row and choose **Open a backup here**.
3. Enter the full path of the backup, or of the folder that holds your backups, and the recovery key. Choose **Open the backup**.
4. Quit Luma and open it again. It uses the backup from this start.

Then pair your devices again, sign in to your AI providers and grant system permissions. Connections wait for your approval.

## Verify the download

Open the [latest release](https://github.com/kaikoh95/luma/releases/latest) and download the installer and checksum list from the **same release**. Only the latest release keeps its downloads. If an update arrives mid-download, reopen the link and download both files again.

- Mac DMG and [optional icons](https://github.com/kaikoh95/luma/releases/latest/download/Luma-App-Icons.zip) — [Luma-Extras-SHA256SUMS](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Extras-SHA256SUMS)
- Mac ZIP, Windows ZIP and Linux archives — [SHA256SUMS](https://github.com/kaikoh95/luma/releases/latest/download/SHA256SUMS)

In your downloads folder, run the matching command with your exact filename.

**macOS**

```sh
shasum -a 256 Luma-macOS-arm64.dmg
```

**Windows PowerShell**

```powershell
Get-FileHash -Algorithm SHA256 .\Luma-Windows-x64.zip
```

**Linux**

```sh
sha256sum Luma-Linux-x64.tar.gz
```

Compare all 64 hexadecimal characters with the entry for your file. **Stop if the checksum is missing or differs.** The public Mac build is self-signed by the maintainer’s Mac and has no Apple notarization, so macOS may block it the first time. With a matching checksum you can open **System Settings → Privacy & Security** and choose **Open Anyway**. Stop if macOS says the app is damaged or contains malware. The Windows build is unsigned. Stop if Windows blocks it. Keep system protections enabled.

## Start your coordinator

**Updating?** Follow [Update to Luma 1.0.0](#update-to-luma-100). Keep Luma in Applications on a Mac.

- **Mac** — Open the DMG, drag Luma to Applications and eject the image. For the ZIP, extract it and move Luma to Applications. Open Luma. Closing its window keeps it running. Click its Dock icon to return. To have it open when you log in, see [Open Luma at Mac login](mac-login.md).
- **Windows** — Extract the entire ZIP, keeping `coordinator` beside `Luma.exe`. Open `Luma.exe` and choose **Start coordinator**. To receive Windows app actions or sync the PC clipboard, [pair the Windows app](#open-the-receiving-app) separately.
- **Linux** — Extract the archive under your home folder. In the extracted folder, run `./Luma.sh` as your normal user. Keep that terminal open. Press **Ctrl+C** there to stop hosting.

Keep the owner dashboard URL private. It authorizes local access. To test a device action, choose the coordinator, send `Note first test`, review it and check **Notes**.

## Connect another device

Select a machine under **Machines** to open its page. To chat on it, choose it under **Run on** in the message box. To manage access or disconnect a computer, open **Constellation** in the sidebar. Solid lines connect accounts to their computers. Dashed lines show shared access. Select a person or computer to highlight its connections. Drag a node or focus it and use the arrow keys. Pinch or use **+** and **−** to zoom, select the percentage to fit, or drag the bottom handle to resize. **Reset** restores the layout. Moving a node never changes access.

| Where you want to use Luma | Choose |
| --- | --- |
| Another computer on your trusted network | [Direct Wi-Fi](#direct-wi-fi) |
| A phone, browser or computer across networks | [Encrypted Luma sync](#encrypted-luma-sync-across-networks) |
| A direct connection away from home | [Optional Tailscale](#optional-tailscale) |

Pair only trusted devices. **Invitations are single-use and expire in five minutes.** Keep the invitation open until the new computer connects. Send codes and links only to the intended person. Never paste them into chat.

### Direct Wi-Fi

1. Connect both computers to the same trusted network.
2. On the main computer open **Constellation → Pair → More options → Phone app**. For your own computer, select the reachable Wi-Fi address under **Direct connection** and choose **Create private link**. No portal account is required.
3. Choose **Copy pairing link** and [paste it on the receiving computer](#open-the-receiving-app). For someone else, [invite them](sharing.md#invite-someone).

### Encrypted Luma sync across networks

1. Press **Pair** in Luma on the coordinator and **Pair** in your signed-in portal. Type either code on the other side. It works once, for five minutes. This signs the computer in and pairs the browser. Then choose **Settings → Account → Save browser key** and store the encrypted `.lumakey` file privately.
2. To add another browser later, press **Pair** in it and type one code.
3. To add your own computer, press **Pair** on it and in a browser or on the Mac that already works with the coordinator, then type one code. The **+** beside **Machines** opens the same sheet.

**Pairing your own computer grants owner access**, including shared clipboard history. For another person, [invite them by email](sharing.md#invite-someone). Each installed app of theirs needs its own code.

### Optional Tailscale

Use the coordinator’s Tailscale IPv4 address in the [direct pairing steps](#direct-wi-fi). For a private browser, choose **Settings → Install Luma → Private network options**, enable private web access and choose **Link browser**. The browser pairing is tied to its Tailscale address. [Tailscale setup](tailscale.md)

### Use your own domain

[Host your own portal](self-hosting.md) and build clients for that domain. Direct Wi-Fi works without a portal.

## Open the receiving app

- **Desktop dashboard** — Press **Pair** (or **+** beside **Machines**). Type the six groups of four characters, or paste a private link, into the field of the sheet. A computer paired to your own account lends the main computer its AI; turn that off under **Linked coordinator**.
- **Windows app** — Enter the pairing code or private link on the welcome screen, name the PC and choose **Connect to coordinator**. Leave Luma running.

Choose the new machine in **New chat** and try `Set a 5 minute timer`. Check **History** and the receiving machine before retrying a timed-out request.

## On your phone

To receive actions, [build and sign the iOS or Android app](mobile.md) from the same repository. Pair it with the coordinator. Keep the app active while using phone features. Local model support depends on the phone. The coordinator can plan tasks even on phones without a local model.

Open the [web workspace](https://luma.kaikoh.io/workspace) in your browser. Sign in with the account you [linked](#encrypted-luma-sync-across-networks). A browser can send requests and view results. Only installed machines receive device actions.

## Return to your web workspace

Sign in with the same verified identity. In a new browser, open the locked Constellation and use **Choose key file** to select your saved `.lumakey` file. The browser checks it locally. [Save another copy or recover access](portal-accounts.md#the-browser-key).

If you have multiple Constellations, select one from the sidebar profile menu. Choose a machine under **Run on**. A matching email through another sign-in provider can represent a different account.

- Open **Chats** to continue a recent conversation on your signed-in coordinator or linked owner portal. Keep the coordinator online. For earlier local work, choose **Manage Luma sync → Sync to my account** on the coordinator.
- Bookmark [Usage](https://luma.kaikoh.io/workspace/usage) or [Schedules](https://luma.kaikoh.io/workspace/schedules). Check the Constellation before starting work.
- **Sign out** ends this login. **Settings → Remove Constellation access for this account** revokes the link across browsers. If the coordinator is offline, ask its owner to remove the pairing under **Constellation → People** too.

New web pairings use a browser key by default. Existing links keep their settings. The coordinator stores encrypted access details and web chats. The portal keeps account and routing records and serves the workspace code. Use one you trust. For standard links, the portal operator can decrypt access details and web chats. [Account privacy](portal-accounts.md)

## Discover AI on this computer

Open **Settings → Luma intelligence** on your main computer or in your linked workspace. **Scan again** looks for the tools on your machines. Choose the **Planner** and **Machine agents**, set choices under **Models by feature** or **For each machine**, and set each program’s permission mode. Add or change provider keys under **Connections** in Luma on the main computer. Luma asks you to **Allow** a provider before it uses one that receives your content.

A scan does not install tools, sign you in or grant access. Your provider’s rates and limits still apply. [Set up Luma intelligence](agent.md#choose-the-model-and-tools)

## Choose a local model

Choose an available model before you send your first message. To use Ollama, LM Studio or llama.cpp, start its server, load a model and scan again. Apple Intelligence is optional on supported Macs.

In **Settings → Luma intelligence**, choose the model for each feature. In a chat, pick its model below the message box. A local server may forward requests externally. [Providers, privacy and costs](ai.md)

## Permissions and approvals

- Supported actions on **your own machines** can run immediately from a paired sender. Other accounts need both a grant and review. Each Apple Shortcut needs review.
- For suggested notes and timers, **Approve & run** works across your paired computers. **Send for review** leaves the decision to the destination. Other accounts still need approval there.
- On Mac, review **Settings → Mac permissions** for timer notifications, Accessibility and Screen Recording. Pairing does not grant system permissions.
- **Screen control** starts off. Enable requests only for trusted accounts and close private windows first. [Screen access and stopping a session](control.md#work-together-on-screen)

### Full control on Mac

Your own pairings need no setup: see [full control](control.md#full-control-without-going-to-the-mac). **Stop Sharing** ends a session. **Stop control** under **Luma → Mac permissions** removes it for one pairing.

### Attach to an existing tmux session

Use tmux 3.4+ on a Mac or Linux desktop, with the default server under the same user as Luma. Windows cannot host tmux in Luma.

1. As owner, open **Advanced**, choose a machine and expand **tmux sessions** to load its sessions. The coordinator and its linked owner workspace can use the coordinator’s tmux directly.
2. Your own pairings and your own linked computer can use **New session**, **End** and **Attach** without sharing the screen. Another account's linked coordinator needs **Constellation → People → Linked account · tmux access** on the desktop, or **Allow tmux attachment** when the host approves a session.
3. Choose **Attach**. Attach another session on the same machine to collapse the first. Select its name above the terminal to switch back. Only the expanded session receives your typing. The active pane may be off screen on the host. Input can run commands as that user. Avoid secrets. Agent screen actions are blocked while attached.
4. Focus the output to type, or tap **Keyboard**. Modifiers apply to the next key. **Fn** has F1–F12 and navigation keys. Use **Device keyboard** for your input language. **Tab** and **Shift+Tab** go to the terminal. Press **Esc** then **Tab** to move focus out.
5. **Detach** leaves the session running without Luma. **End** closes the session for everyone.

The keyboard follows the selected machine. Choose **Mac** in the layout menu to use ⌘ and ⌥ from another device. Terminal apps can interpret these shortcuts differently. Some treat modified Return as Return.

| Mac keys | Terminal action |
| --- | --- |
| ⌘ ← / → · ⌘ ↑ / ↓ | Start or end of line · Page up or down |
| ⌥ ← / → | Previous or next word |
| ⌘ ⌫ · ⌥ ⌫ | Erase to the start of the line · Erase one word |
| ⌘ A / C / V | Select visible output, copy selection or paste from this device |
| ⌃ C · ⌃ Space | Interrupt · Send Control-Space |

Use the on-screen keys for shortcuts reserved by your browser or operating system.

Choose **Paste** to insert text from the phone or computer you're using. If the browser blocks clipboard access, paste into the field and choose **Insert text**. Review text with line breaks or tabs first. Luma replaces them with spaces and leaves **Enter** to you. Each paste accepts up to 16,000 UTF-8 bytes.

## Use Clipboard across devices

Check **Clipboard → Manage** before copying sensitive items. New supported desktop pairings enable sync by default. Existing opt-outs remain. Clipboard says whether your computer is sharing and when the last copy came, and updates by itself while it is open. In the portal or a paired browser of your own, copy text, preview media or download files, and press **Paste** to share the text of the browser’s clipboard while sharing is on for that computer. The browser asks its own permission.

Use an installed app to delete items. [Paired phones](mobile.md#sync-copied-items) support file transfers over a direct connection and Luma sync. Windows file uploads require a direct connection. **Keep shared history** defaults to 90 days. Shortening retention deletes older clips. The coordinator allows 32 MiB per file and 256 MiB of attachments per account.

### Check an incoming copy

Enable automatic text sharing on the sending computer, then copy a new harmless phrase. On a Mac the Luma app takes each new copy itself, also with its window closed, for this Mac and for a coordinator it is linked to. Copies marked concealed or temporary by an app or password manager, and Luma’s pairing codes and links, are never taken. A copy that holds a private key, a signed token, a key that shows its maker (GitHub, AWS, OpenAI, Anthropic, Slack, Google, GitLab), a password, secret, token or API key written with its value, a login inside an address, a one-time-password address or a card number stays on the Mac: Clipboard shows that one copy was kept, with **Share**. Only the last such copy is kept, in memory. **Share** sends it only where it was on its way. A password copied on its own, with nothing around it that says so, cannot be told apart from other text and is shared. On Windows, select an older item with **Windows + V** to make it current.

## Known limits

- **A reloaded dashboard tab** in a browser asks you to open the dashboard again. Open it from Luma.
- **System proxy:** a tab that Luma opens for a task loads no pages on a network that needs a system proxy.
- **Self-hosted portal with direct Google sign-in:** an owner who is signed in must sign out and in again on the second visit.
- **Linux** needs the `libatomic` library. Install `libatomic1` on Debian and Ubuntu, or `libatomic` on Fedora and RHEL.
- **A Developer ID Mac build** keeps the key of your data in the Mac’s Keychain. That data opens on another computer only by a [move](move-coordinator.md), or by a [backup](#back-up-luma) and its recovery key. A copied folder alone does not open there.

## Ask an AI assistant for help

Copy this prompt into your assistant, or choose **Settings → Install Luma → Copy AI prompt** in Luma.

```text
Help me install the latest Luma release from GitHub.

Confirm my operating system and processor. If Luma is already installed, ask whether to skip to setup. Ask before downloading, opening an app or changing files. Keep system protections enabled. Stop if installation is blocked.

Leave sign-in, pairing codes, signing, permissions and approvals to me. Never request private links or credentials, read secrets, change network settings or start remote control. Ask before starting a model or sending a test prompt.

On a phone or tablet, open https://luma.kaikoh.io/workspace. Use Luma in your browser. No installation needed, you just need to pair the machines you want to control.

To receive actions on a phone, build and sign the iOS or Android app from https://github.com/kaikoh95/luma/blob/main/docs/mobile.md. Use my own developer signing identity. I will handle signing and pairing. Use the phone’s access screen to discover actions and on-device AI. Only offer models the phone reports as ready.

https://github.com/kaikoh95/luma/releases/latest

Open that link once and record the published tag. Get only the matching installer and checksum list from that same tag. Compare the SHA-256 with the exact filename’s entry before extracting or opening the file. Stop if anything is missing or the hash differs.

Apple silicon · macOS 14 or later · Luma-macOS-arm64.dmg · Luma-Extras-SHA256SUMS
Windows x64 · Unsigned development build · Luma-Windows-x64.zip · SHA256SUMS
Linux x64 · Kernel 4.18+ · glibc 2.28+ · libatomic · Luma-Linux-x64.tar.gz · SHA256SUMS
Linux arm64 · Kernel 4.18+ · glibc 2.28+ · libatomic · Luma-Linux-arm64.tar.gz · SHA256SUMS

Open the DMG, drag Luma to Applications and eject the disk image.
Open Luma from Applications and check for its Dock icon. This development build is self-signed by the maintainer’s Mac and has no Apple notarization. Stop if macOS blocks it.

On Windows, extract the entire ZIP under your user profile. Keep the coordinator folder beside Luma.exe.
Open Luma.exe. Choose Start coordinator to host a dashboard here, or Connect to coordinator to join an existing one. Stop if Windows blocks this build.

On Linux, check uname -m. Choose x64 for x86_64 or arm64 for aarch64. Extract the archive under your home directory.
Run ./Luma.sh in the extracted folder as a regular user. Keep the terminal open. Automatic browser launch needs xdg-open.

Check that Luma opens. I can use one computer without an account. Ask whether to run tasks here or join another computer.

To add my own computer, show me Pair on the main computer or in my linked workspace at https://luma.kaikoh.io/workspace. For someone else, select their membership under People in Constellation. For direct Wi-Fi pairing, choose More options → Create private link on the trusted network.

On the new machine, show me Pair, or Connect to coordinator on Windows. I will enter the code or private link myself within five minutes.

Open Settings → Luma intelligence → Scan again, in the app or the web workspace.

Look for installed tools like Codex, Claude Code and Gemini CLI. List available models separately, including Ollama, LM Studio or llama.cpp models. Detection does not confirm sign-in.

Explain which machine runs the model, where actions happen and what the provider receives. Include usage limits and costs for repeated requests.

Let me choose the provider, model, effort and permissions from the available options. Review tools, connectors and existing skills. In Models by feature, help me review Notes and Schedules. Use Apple Intelligence only if I choose it.

Review permissions on each device. On a Mac, choose Luma → Mac permissions… for notifications, Accessibility and Screen Recording. Pairing does not grant these permissions.

Open a chat and show me Call Luma without starting it.
```
