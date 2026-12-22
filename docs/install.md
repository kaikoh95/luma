# Install Luma

[Copy the AI setup prompt](#ask-an-ai-assistant-for-help) · [Install on iPhone or Android with an agent](mobile.md#install-with-an-agent) · [Open the web workspace](https://luma.kaikoh.io/workspace)

1. Pick one computer to run Luma. This **coordinator** manages your machines, permissions and results.
2. [Download its package](#choose-your-package) and [verify the checksum](#verify-the-download) before opening it.
3. [Start Luma](#start-your-coordinator). Open **Constellation** to see connected computers, people and resource use. Choose **Resource settings** to rename the main computer or adjust reserves.
4. [Find the AI tools already on your computer](#discover-ai-on-this-computer) and choose a provider.
5. To work from another computer or phone, [connect it](#connect-another-device). Keep the coordinator awake with Luma running for remote and scheduled work.

Already set up? [Return to your workspace](#return-to-your-web-workspace) or [move your coordinator](move-coordinator.md).

## Choose your package

Open [Install Luma](https://luma.kaikoh.io/install) or choose **Settings → Install Luma** in either the app or portal. Select the new computer’s platform. **Copy link** and **Show QR** share the public release. Pairing requires a separate invitation.

The [latest release](https://github.com/kaikoh95/luma/releases/latest) includes the required runtimes. Downloads need no login or VPN.

**Remotes → Browsers** opens public HTTPS links in the selected machine’s default browser when it supports opening links. The tab stays in your usual browser. Use **Beams** to connect a supported profile for Luma controls. Choose **Inside Luma** for a temporary profile with a remote preview and **Hand to Luma**. Some sites limit access from temporary browsers.

| Device | Download or source | Requirements |
| --- | --- | --- |
| [Mac](../mac/README.md) | [Luma-macOS-arm64.dmg](https://github.com/kaikoh95/luma/releases/latest/download/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/luma/releases/latest/download/Luma-macOS-arm64.zip) | Apple silicon, macOS 14 or later |
| [Windows](../windows/README.md) | [Luma-Windows-x64.zip](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Windows-x64.zip) | Windows x64 |
| Linux x64 | [Luma-Linux-x64.tar.gz](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Linux-x64.tar.gz) | Desktop Linux, `uname -m` returns `x86_64` |
| Linux arm64 | [Luma-Linux-arm64.tar.gz](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Linux-arm64.tar.gz) | Desktop Linux, `uname -m` returns `aarch64` |
| [iPhone](mobile.md) | [iOS project](../ios/) | iOS 17+, Mac with Xcode 26.1+ and your Apple Account |
| [Android](mobile.md) | [Android project](../android/) | Android 8+, Android Studio or Gradle and the Android SDK |

Linux requires kernel 4.18+, glibc 2.28+, the `libatomic` runtime library and `xdg-open` for automatic browser launch. The library’s package is `libatomic1` on Debian and Ubuntu and `libatomic` on Fedora and RHEL.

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

Compare all 64 hexadecimal characters with the entry for your file. **Stop if the checksum is missing or differs, or if your system blocks the app.** The Mac build is ad hoc signed without Apple notarization. The Windows build is unsigned. Keep system protections enabled.

## Start your coordinator

**Updating a Mac?** Keep Luma in Applications. Check **Settings → Mac permissions** before changing an existing grant. Ad hoc builds can require new approval. If you build locally, [reuse your signing identity](../mac/README.md#keep-mac-permissions-across-local-builds).

- **Mac** — Open the DMG, drag Luma to Applications and eject the image. For the ZIP, extract it and move Luma to Applications. Open Luma. Closing its window keeps it running. Click its Dock icon to return.
- **Windows** — Extract the entire ZIP, keeping `coordinator` beside `Luma.exe`. Open `Luma.exe` and choose **Start coordinator**. To receive Windows app actions or sync the PC clipboard, [pair the Windows app](#open-the-receiving-app) separately.
- **Linux** — Extract the archive under your home folder. In the extracted folder, run `./Luma.sh` as your normal user. Keep that terminal open. Press **Ctrl+C** there to stop hosting.

Keep the owner dashboard URL private. It authorizes local access. To test a device action, choose the coordinator, send `Note first test`, review it and check **Notes**.

## Connect another device

Select an online computer under **Machines** to chat on it. Selecting an offline computer opens **Constellation**. To manage access or disconnect a computer, open **Constellation** in the sidebar. Solid lines connect accounts to their computers. Dashed lines show shared access. Select a person or computer to highlight its connections. Drag a node or focus it and use the arrow keys. Pinch or use **+** and **−** to zoom, select the percentage to fit, or drag the bottom handle to resize. **Reset** restores the layout. Moving a node never changes access.

| Where you want to use Luma | Choose |
| --- | --- |
| Another computer on your trusted network | [Direct Wi-Fi](#direct-wi-fi) |
| A phone, browser or computer across networks | [Encrypted Luma sync](#encrypted-luma-sync-across-networks) |
| A direct connection away from home | [Optional Tailscale](#optional-tailscale) |

Pair only trusted devices. **Invitations are single-use and expire in five minutes.** Keep the invitation open until the new computer connects. Send codes and links only to the intended person. Never paste them into chat.

### Direct Wi-Fi

1. Connect both computers to the same trusted network.
2. On the main computer open **Constellation → Add a computer → More options**. For your own computer, select the reachable Wi-Fi address under **Direct connection** and choose **Create private link**. No portal account is required.
3. Choose **Copy pairing link** and [paste it on the receiving computer](#open-the-receiving-app). For someone else, use a [member invitation](sharing.md#pair-then-grant-access).

### Encrypted Luma sync across networks

1. In the coordinator’s sidebar profile menu, choose **Sign in or create account**. Check the account and compare the code in your browser.
2. Choose **Pair this workspace** on the computer and confirm in your browser. Keep **Require a browser key** checked and choose **Save key file**. Store the encrypted `.lumakey` file privately. Signing in alone grants no machine access.
3. For your own computer, open **Constellation → Add a computer → My computer** in the app or linked owner portal. The **+** beside **Machines** opens the same dialog.
4. [Enter the pairing code](#open-the-receiving-app) on the new computer. The private link works too, including when an older version shows only a link. Both redeem the same invitation.

**My computer grants owner access**, including shared clipboard history. For another person, [add a member under People](sharing.md#pair-then-grant-access) and create a separate invitation for each app or web workspace.

### Optional Tailscale

Use the coordinator’s Tailscale IPv4 address in the [direct pairing steps](#direct-wi-fi). For a private browser, choose **Settings → Install Luma → Private network options**, enable private web access and choose **Link browser**. The browser pairing is tied to its Tailscale address. [Tailscale setup](tailscale.md)

### Use your own domain

[Host your own portal](self-hosting.md) and build clients for that domain. Direct Wi-Fi works without a portal.

## Open the receiving app

- **Desktop dashboard** — Select **+** beside **Machines**, then **I have a code**. Enter the six groups of four characters or paste the private link. Check **Computer name**. Choose **Connect with AI** to let the owner run chats and goals with this computer’s AI, or **Connect only** to keep AI sharing off.
- **Windows app** — Enter the pairing code or private link on the welcome screen, name the PC and choose **Connect to coordinator**. Leave Luma running.

Choose the new machine in **New chat** and try `Set a 5 minute timer`. Check **History** and the receiving machine before retrying a timed-out request.

## On your phone

To receive actions, [build and sign the iOS or Android app](mobile.md) from the same repository. Pair it with the coordinator. Keep the app active while using phone features. Local model support depends on the phone. The coordinator can plan tasks even on phones without a local model.

Open the [web workspace](https://luma.kaikoh.io/workspace) in your browser. Sign in with the account you [linked](#encrypted-luma-sync-across-networks). A browser can send requests and view results. Only installed machines receive device actions.

## Return to your web workspace

Sign in with the same verified identity. In a new browser, open the locked Constellation and use **Choose key file** to select your saved `.lumakey` file. The browser checks it locally. [Save another copy or recover access](portal-accounts.md#require-a-browser-key).

If you have multiple Constellations, select one from the sidebar profile menu. Choose a machine under **Run on**. A matching email through another sign-in provider can represent a different account.

- Open **Chats** to continue a recent conversation on your signed-in coordinator or linked owner portal. Keep the coordinator online. For earlier local work, choose **Manage Luma sync → Sync to my account** on the coordinator.
- Bookmark [History](https://luma.kaikoh.io/workspace/history), [Usage](https://luma.kaikoh.io/workspace/usage) or [Schedules](https://luma.kaikoh.io/workspace/schedules). Check the Constellation before starting work.
- **Sign out** ends this login. **Settings → Remove Constellation access for this account** revokes the link across browsers. If the coordinator is offline, ask its owner to remove the pairing under **Constellation → People** too.

New web pairings use a browser key by default. Existing links keep their settings. The coordinator stores encrypted access details and web chats. The portal keeps account and routing records and serves the workspace code. Use one you trust. For standard links, the portal operator can decrypt access details and web chats. [Account privacy and older pairings](portal-accounts.md)

## Discover AI on this computer

Open **Settings → Luma intelligence** on your main computer or in your linked workspace.

| Where | Choose | Review |
| --- | --- | --- |
| Main computer | **Scan this computer** | **On this computer** |
| Web workspace | **Models by feature → Scan coordinator** | **On the coordinator** |

Choose a provider, then review the available models, effort and permissions. A scan does not install tools, sign you in or grant access. Your provider’s rates and limits still apply. **Check connection** sends a test request. [Set up Luma intelligence](agent.md#choose-the-model-and-tools)

## Choose a local model

Choose an available model before you send your first message. To use Ollama, LM Studio or llama.cpp, start its server, load a model and scan again. Apple Intelligence is optional on supported Macs.

Choose the agent provider in **Settings → Luma intelligence**. Set a fallback under **Models by feature**. For Notes, open **Writing tools**. In **New goal**, choose the machine first, then use its default provider or choose another one for this goal. [Host goals on a paired computer](agent.md#workflows-and-goals). A local server may forward requests externally. [Providers, privacy and costs](ai.md)

## Permissions and approvals

- Supported actions on **your own machines** can run immediately from a paired sender. Other accounts need both a grant and review. Each Apple Shortcut needs review.
- For suggested notes and timers, **Approve & run** works across your paired computers. **Send for review** leaves the decision to the destination. Other accounts still need approval there.
- On Mac, review **Settings → Mac permissions** for timer notifications, Accessibility and Screen Recording. Pairing does not grant system permissions.
- **Screen control** starts off. Enable requests only for trusted accounts and close private windows first. [Screen access and stopping a session](control.md#work-together-on-screen)

### Set up full control on Mac

In **Luma → Mac permissions**, select an owner pairing under **Full control**. Review the required permissions and choose **Confirm with macOS** only if you want future sessions to start without a local prompt. A web workspace grant applies to every signed-in browser on that account. Agent access is separate. **Stop Sharing** ends a session. **Require approval** removes the ongoing grant.

### Attach to an existing tmux session

Use tmux 3.4+ on a Mac or Linux desktop, with the default server under the same user as Luma. Windows cannot host tmux in Luma.

1. As owner, open **Advanced**, choose a machine and expand **tmux sessions** to load its sessions. The coordinator and its linked owner workspace can use the coordinator’s tmux directly.
2. For ongoing access on a paired desktop, turn on **Constellation → People → Linked account · tmux access** there. This allows the owner to use **New session**, **End** and **Attach** without sharing the screen. For one session, choose **Request control** and have the host select **Allow tmux attachment** instead.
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

Check **Clipboard → Manage** before copying sensitive items. New supported desktop pairings enable sync by default. Existing opt-outs remain. In the portal, open **Clipboard → Refresh** to copy text, preview media or download files from enabled senders on your account.

Use an installed app to add or delete items. [Paired phones](mobile.md#sync-copied-items) support file transfers over a direct connection and Luma sync. Windows file uploads require a direct connection. **Keep shared history** defaults to 90 days. Shortening retention deletes older clips. The coordinator allows 32 MiB per file and 256 MiB of attachments per account.

### Check an incoming copy

Enable automatic text sharing on the sending computer, then copy a new harmless phrase. On Windows, select an older item with **Windows + V** to make it current. A linked Mac captures new copies only while its linked view is open. Check **Clipboard** in the same Constellation.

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
Open Luma from Applications and check for its Dock icon. This development build is ad hoc signed without Apple notarization. Stop if macOS blocks it.

On Windows, extract the entire ZIP under your user profile. Keep the coordinator folder beside Luma.exe.
Open Luma.exe. Choose Start coordinator to host a dashboard here, or Connect to coordinator to join an existing one. Stop if Windows blocks this build.

On Linux, check uname -m. Choose x64 for x86_64 or arm64 for aarch64. Extract the archive under your home directory.
Run ./Luma.sh in the extracted folder as a regular user. Keep the terminal open. Automatic browser launch needs xdg-open.

Check that Luma opens. I can use one computer without an account. Ask whether to run tasks here or join another computer.

To add my own computer, show me Machines → + → My computer on the main computer or in my linked workspace at https://luma.kaikoh.io/workspace. For someone else, select their membership under People in Constellation. For direct Wi-Fi pairing, choose More options → Create private link on the trusted network.

On the new machine, show me Machines → + → I have a code, or Connect to coordinator on Windows. I will enter the code or private link myself within five minutes.

On the coordinator, open Settings → Luma intelligence → Scan this computer. In the web workspace, use Settings → Luma intelligence → Models by feature → Scan coordinator.

Expand “On this computer” in the app or “On the coordinator” on the web. Look for installed tools like Codex, Claude Code and Gemini CLI. List available models separately, including Ollama, LM Studio or llama.cpp models. Detection does not confirm sign-in.

Explain which machine runs the model, where actions happen and what the provider receives. Include usage limits and costs for repeated requests.

Let me choose the provider, model, effort and permissions from the available options. Review tools, connectors and existing skills. In Models by feature, help me choose a fallback and review Notes and Schedules. Use Apple Intelligence only if I choose it.

Review permissions on each device. On a Mac, choose Luma → Mac permissions… for notifications, Accessibility and Screen Recording. Pairing does not grant these permissions.

Show me Check connection after I save. It sends a test prompt that may incur charges. Leave that button to me. Select the Luma mascot and show me the voice controls without starting the microphone.
```
