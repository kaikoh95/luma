# Luma

Use Luma on **Mac, Windows, Linux, iPhone and Android** or in a browser. Capture notes, create workflows and send tasks to your paired computers and phones. Luma uses your own AI providers. Luma is free. Your provider’s rates and limits still apply.

[Download for desktop](https://github.com/kaikoh95/luma/releases/latest) · [Install on iOS or Android](docs/mobile.md) · [Open the web workspace](https://luma.kaikoh.io/workspace) · [Buy Me a Coffee](https://buymeacoffee.com/kaikoh)

## Start here

Choose a device below or open [Install Luma](https://luma.kaikoh.io/install). Desktop installers are available to download. For a phone, build and sign the app from this repository. You can also [ask an agent to help install on a connected phone](docs/mobile.md#install-with-an-agent).

| Device | Download or source | Install and open |
| --- | --- | --- |
| Apple silicon Mac | [DMG](https://github.com/kaikoh95/luma/releases/latest/download/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/luma/releases/latest/download/Luma-macOS-arm64.zip) | Drag Luma into Applications and open it. |
| Windows x64 | [ZIP](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Windows-x64.zip) | Extract everything. Open `Luma.exe` and choose **Start coordinator**. |
| Linux desktop | [x64](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Linux-x64.tar.gz) · [Arm64](https://github.com/kaikoh95/luma/releases/latest/download/Luma-Linux-arm64.tar.gz) | Extract and run `./Luma.sh` as your regular user. |
| iPhone · iOS 17+ | [iOS project](ios/) | On a Mac, open `ios/Luma.xcodeproj` in Xcode 26.1+. Select your signing team for **Luma** and **LumaQuick**, choose your iPhone and press **Run**. |
| Android 8+ | [Android project](android/) | Open `android/` in Android Studio, select your phone and press **Run**, or [build and install with Gradle](docs/mobile.md#install-a-personal-build). |

**On your phone**, sign in to **Workspace** to use chats, Notes and Remotes. To receive tasks on the phone itself, [pair it with your main computer](docs/mobile.md#connect-and-try-a-task). For browser access alone, open the [web workspace](https://luma.kaikoh.io/workspace) without installing anything.

[Installation guide](docs/install.md) · [AI setup prompt](docs/install.md#ask-an-ai-assistant-for-help) · [Self-hosting prompt](#your-machines-and-your-data)

1. Choose your main computer (the coordinator). Keep it awake and online for remote work and schedules.
2. [Scan for AI tools](docs/install.md#discover-ai-on-this-computer), choose a provider and review permissions.
3. Start a chat. Try *Calculate 18% of 120 and save the result in tip.md.* Check the file in the reply.
4. Choose an online computer or phone under **Machines**. Each machine offers the actions it supports. Open **Settings → Constellation** to check ownership and sharing. For access from the portal, [link your workspace](docs/install.md#encrypted-luma-sync-across-networks).
5. To add your own computer with Luma sync, choose **Add a computer → My computer** in the app or linked owner portal. On the new computer, select **+** beside **Machines**, then **I have a code**. Enter the pairing code or private link. [Windows and direct Wi-Fi setup](docs/install.md#connect-another-device)

**Inviting someone else?** On your main computer, use **Settings → Constellation → People → Add member**. Keep **My computer** codes private. They grant owner access, including shared clipboard history. [Invite a member and manage access](docs/sharing.md#pair-then-grant-access)

## Your workspace

Click the Luma logo to see your Constellation, recent chats and active work. A signed-in coordinator and its linked owner portal share recent conversations, notes and workflows. Continue a chat on either side with its recent context. In either chat view, follow a live task, queue a message, steer the agent or stop it. Manage goals and schedules where you started them.

When you first connect, choose **Sync to my account** to include earlier local work, or **Keep local**. Review the choice later under **Manage Luma sync**. New work syncs automatically while linked. Keep the coordinator online. Pairing another computer does not import its library. Recordings and unsent drafts stay where you made them.

## Talk to Luma

Start a **New chat**. Keep the defaults or choose a machine and open **More actions → Chat settings** to adjust the model, effort and permissions. Attach a text file, draw a diagram or type **@** to reference a note, workflow or machine. Each chat has its own progress and Stop control.

Choose **Call Luma** in a chat or open the mascot on any page and choose **Start voice**. The panel shortcut is **⌘L** in the Mac app and **Alt+Shift+L** in a browser. Try *Make a note about today's launch* or *Ask the studio computer to open Calendar.*

The call stays with its original chat when you navigate. Luma can read a follow-up question aloud and take your answer by voice. For approvals and private steps, the mic pauses while you **Review in chat**. Switching away puts the call on hold. **End call** stops the microphone. Running tasks have separate Stop controls. For supervised app tasks, see [Work on screen](docs/control.md#work-on-screen).

In **Chats**, choose **Archive chat** on a row to move it to **Archived**. You can open it there or choose **Restore chat**. Archiving leaves tasks running, and the banner still shows requests that need your input. Usual history retention applies.

## Use a browser or desktop in chat

Above the message box in the app or portal, choose **Use browsers** or **Use desktops**. Select a machine or reopen the active session. **Back to chat** closes the viewer and leaves the connection open. Choose **Hand to Luma** in an available chat to continue there.

- [Open a public website](docs/agent.md#work-in-a-live-tab) in a temporary tab on an awake computer. Its monitor can be off. Luma prefers the default browser when supported. Use **Remotes → Browsers → New browser** to browse outside chat. Use your personal browser for private steps.
- [Share an unlocked desktop](docs/control.md#work-together-on-screen) with **Connect** or **Request control**. Click, scroll or type, or open **Keyboard** for on-screen keys. [App tasks](docs/control.md#run-an-app-task) can share screenshots with a compatible provider only when you opt in for that task.
- [Follow a phone task](docs/mobile.md#see-a-phone-task-in-chat) by choosing a phone under **Machines**. Screen sharing needs approval on the phone and provides a view-only preview.

## Your machines and your data

- **Direct pairing** works over a trusted network. Leave Luma sync off. No domain or portal account is required.
- **Hosted workspace** uses [Luma’s portal](https://luma.kaikoh.io). New web pairings [require a browser key](docs/portal-accounts.md#require-a-browser-key) by default. Save the encrypted key file. Each new browser needs that file and your sign-in. Existing links keep their settings.
- **Self-hosting** uses your domain, sign-in provider and matching desktop builds. Choose a [Cloudflare Worker](docs/cloud-hosting.md) or a [Mac or Linux host with a tunnel](docs/self-hosting.md). Give your setup agent this prompt.

> Start with `docs/self-hosting.md` in the Luma repo. Confirm my domain, fork and hosting choice. Set up sign-in and the portal, build the desktop apps for my domain, then verify pairing in a second browser. Keep the coordinator private and secrets outside Git.

The portal relays encrypted requests, keeps account and routing records, and sees network addresses, timing and message sizes. The portal’s records alone cannot unlock a protected link or its chats. For standard links, the portal operator can decrypt access details and web chats. Use a portal you trust because it supplies the code your browser runs. [Storage and retention](docs/self-hosting.md#trust-data-and-availability)

Your coordinator stores notes, schedules, requests, receipts and recent web chats. Its administrator can read local data. External AI providers receive the content you send. Machine control across accounts requires the owner’s explicit permission. Keep the local dashboard URL private.

## Workflows

Use **Workflows** to connect people, Luma, machines and phases. Label arrows and choose the provider and model for a step. Run a connected sequence in chat. Human steps pause until you respond. You can also save reusable instructions for a chat or schedule. Draw in chat or type `/diagram` in Notes. The model receives editable text describing the shapes, positions and connections. You can ask it to save a new workflow from a drawing.

Type `@` in a chat, goal, schedule or Notes writing prompt. Choose a reference and tap its **bold label** to review the copy. Use `@note` to search notes or `@machine` to choose where an Agent task runs. [See how references work](docs/agent.md#use-references).

Open **View chat** to follow, steer or stop a goal. Every scheduled run has its own chat and usage receipt.

**Upgrading from before 0.6.37** removes the coordinator owner’s old fixed plans and fixed schedules. Agent schedules, chats and notes remain.

## Clipboard history

Open Luma and choose the clipboard icon beside **Chats** for search, type filters and quick copy. Use **Alt+Shift+V** in the portal or on Windows, or **Option+Shift+V** on Mac. The desktop shortcut works while Luma is running in the background. On phones, use the history button or the same shortcut with a hardware keyboard while Luma is open. Choose **Open full Clipboard** for clipboard settings and the full history view.

On [iPhone and Android](docs/mobile.md#sync-copied-items), open **Clipboard** in the native app and enable shared history. Turn on **Sync copied text** and **Sync copied images and files** independently. After copying in another app, return to Luma to sync the latest readable item. A file picker is available for apps that only copy a link.

New supported desktop pairings enable sync by default. Check **Clipboard → Manage** before copying sensitive material. History defaults to 90 days. An authorized browser can display synced clips and download attachments on demand. Luma never watches the browser clipboard.

## Guides

| Task | Guide |
| --- | --- |
| Set up a computer | [Mac](mac/README.md) · [Windows](windows/README.md) · [Linux](scripts/package-coordinator.md) |
| Set up a phone | [iOS](ios/README.md) · [Android](android/README.md) · [Agent installation prompt](docs/mobile.md#install-with-an-agent) · [Pair your phone](docs/mobile.md#connect-and-try-a-task) |
| Manage access | [Pairing and sharing](docs/sharing.md) · [Screen control](docs/control.md) · [tmux](docs/install.md#attach-to-an-existing-tmux-session) |
| Run tasks | [Agent](docs/agent.md) · [Models](docs/ai.md) · [Schedules](docs/agent.md#schedule-agent-tasks) · [Usage](docs/agent.md#read-the-usage-for-one-run) |
| Capture a meeting | [Notes, recordings and recovery](docs/notes.md) |
| Host or move Luma | [Self-host](docs/self-hosting.md) · [Move the coordinator](docs/move-coordinator.md) · [Move the portal](docs/self-hosting.md#move-hosts) |

## Build and test

Use Node 24 and Chrome or Playwright Chromium. Run the following from the repository root.

```sh
npm ci
npm ci --prefix site --include=dev --ignore-scripts
npm --prefix site run build
npm test
node --test site/*.test.js
npm run test:ui
npm run test:portal
```

[Build a release](scripts/build-release.md) · [Device protocol](docs/protocol.md) · [Verification](docs/verification.md)

## License

[MIT](LICENSE). Bundled dependencies, icons, fonts and runtimes retain their own licenses.
