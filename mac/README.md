# Luma for Mac

Luma opens its dashboard as a [regular macOS app](https://developer.apple.com/documentation/appkit/nsapplication/activationpolicy-swift.enum/regular) in the Dock and ⌘ Tab switcher. Click the Dock icon or choose **Show Luma** from the circular menu bar icon to bring back a hidden, closed or minimized window. Reopening Luma reuses the existing window and coordinator. The circular menu bar icon gives quick access to tools and shows the number of requests awaiting approval.

Closing the window keeps your Mac available to paired devices. **Luma → Quit Luma** (⌘ Q) stops the coordinator. Luma keeps its WebKit session separate from your default browser.

## First launch

The setup window matches the height of the main Luma window. Scroll the cards to review all permissions. The tabs and bottom controls stay visible.

Choose **Review permissions** on the home or chat banner, or open **Settings → Mac permissions**. Luma shows missing screen or input access ahead of low storage. Approve only the permissions you need, then choose **Check again**. If macOS asks for a restart, quit and reopen Luma.

| Permission | When to allow it |
|---|---|
| Timer notifications | Get [alerts and sounds](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications) for Mac timers. Active timers can receive alerts if you opt in before they finish. A restored or paired timer cannot trigger the system permission prompt. |
| Accessibility | Arrange windows or send input during approved screen sessions. This gives Luma broad control over other apps. |
| Screen Recording | Share the main display with an approved viewer. Full control is a separate grant for a specific pairing. Use **Stop Sharing** to end a connection. |
| Microphone and Speech Recognition | Use **Call Luma** or **Start voice** to send spoken requests. The Mac may use Apple’s speech service. End the call to stop listening. |

If you previously declined a permission, use **Open Settings…** on its card. Follow any restart instructions from macOS, then choose **Check again**. These grants are independent of device pairing and per-session approvals.

In **AI & devices** or **View**, open **Luma intelligence…** and follow the [AI setup steps](../docs/install.md#discover-ai-on-this-computer). The [setup prompt](../docs/install.md#ask-an-ai-assistant-for-help) also covers existing installations.

Press **⌘R** or choose **View → Reload Luma** to refresh the current page. Running tasks stay on the coordinator. Save unfinished edits and stop a Notes recording before reloading.

Choose **View → Luma intelligence…** to choose the models, or to connect a provider under **Connections**. Luma stores the wrapping key for saved provider credentials in Keychain. See [AI and background chats](../docs/ai.md).

**AI & devices** also opens device pairing and Clipboard History. On macOS 15 and later, connecting over Wi-Fi may cause macOS to request [Local Network access](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy). Review this under **System Settings → Privacy & Security → Local Network**.

**Download** on a file of a chat saves only a text file (`.txt`, `.md`, `.csv` or `.json`) of up to 64 KiB in the Mac app. For any other file, open Luma in a browser.

## Mac menus

| Menu item | In-app shortcut | What opens |
|---|---|---|
| Show Luma | — | Brings the companion forward. Pending requests replace this item with **Review requests**. |
| Show Luma Panel | ⌘ L | Opens or focuses the panel while Luma is active, including in Float. Use **Float** to pin Luma and **Restore** to return to the regular window. Minimizing keeps an ongoing voice call connected. |
| All Chats | ⌘ 1 | Shows all chats, including conversations with work in progress. |
| Clipboard History | ⌥ ⇧ V | Opens clipboard history in the Luma popup. To open it while Luma is hidden, choose it from the circular menu bar icon. |
| Schedules | ⌘ 5 | Opens schedules and their run controls. |
| Record Meeting or Screen… | ⇧ ⌘ R | Choose sources on macOS 15 or later. Files save as you go in Movies → Luma Recordings on this Mac. To create a note, review the transcript and paste it into Notes. |
| Transcribe Recording… | File menu | Opens the audio picker on macOS 26 or later. Review the language and permission before starting. |
| Open web dashboard | File menu | Opens the same Mac hub in your default browser. |

Use ⌘ 1 through ⌘ 8 in sidebar order for Chats, Remotes, Notes, Goals, Schedules, Workflows, Clipboard and Advanced. Remotes opens Desktops and Beams. Open Constellation and History from Settings. Use ⌘ 0 for Usage, ⌘ , for Settings and ⌘ K for a new chat.

Luma’s shortcuts work in its focused window or portal tab. You can click the circular menu bar icon to open its commands while using another app.

## Keep the Mac awake during Agent work

When Agent tasks are running or waiting for approval on this coordinator, the menu bar icon shows their counts. Select the counts to open the dashboard. Luma checks these counts even with its window closed.

**Keep Mac awake during Agent work** is off by default. Turn it on in the **Luma** menu to temporarily prevent idle system sleep while Agent tasks run. This may use more power. Display sleep and screen locking stay unchanged. The option cannot wake a sleeping Mac for a future schedule.

Luma releases its request when the coordinator reports no active work, including when every task is waiting for approval. It also releases on disconnect, stale status, restart, quit or when you turn the option off. Luma remembers your choice and waits for a fresh status after launch.

## Sharing with the monitor off

Your monitor can be switched off if macOS still reports an [active display](https://developer.apple.com/documentation/coregraphics/cgdisplayisactive%28_%3A%29). Some monitors disconnect when powered off. Open **Luma → Mac permissions** to check the desktop and helper.

Open **Advanced → Screen sharing** on this Mac. Display controls are also in **Manage access**. Once an eligible owner device is paired, screen requests are enabled and Luma and its helper have screen and input access, Luma turns on display readiness and automatic virtual display setup. Your manual choices take priority.

- **Luma → Keep Mac awake during screen sharing** is a separate opt-in setting. It pauses idle system sleep during active sharing.
- **Keep display ready for screen sharing** lets a pairing with full control request a sleeping display on an awake, unlocked Mac. It also keeps the display from idling during approved sharing. **The monitor may light up and show your desktop to people nearby.** Requests awaiting your approval cannot wake it.

Both options can use more power. Neither switches on a disconnected monitor or unlocks the Mac. Locking, system sleep, [display sleep](https://developer.apple.com/documentation/coregraphics/cgdisplayisasleep%28_%3A%29) during a session or losing the main display ends sharing. Use **Stop Sharing** to release control and return to your normal power settings.

### Use a Mac without a monitor

With **Virtual display** set to **Auto**, Luma can add a 1280 × 800 display when macOS reports no connected monitor and the Mac is awake, unlocked and idle. A sleeping monitor still counts as connected. On supported Macs, choose **Virtual display** to change this setting or add the display manually. Windows can move. Check **System Settings → Displays** before leaving. Luma shares only the main display.

The display exists while Luma runs. Use the same menu to remove it. This experimental option relies on macOS’s undocumented `CGVirtualDisplay` interface, which may change or be unavailable. It does not grant sharing access, turn off physical screens, prevent a closed lid from putting a laptop to sleep or allow access to a locked Mac.

## Open a screen from a shortcut

Use an **Open URLs** action in Shortcuts with a link such as `luma://open/goals` or `luma://open/clipboard`. The Mac app brings its window forward and waits for the dashboard to load. If several links arrive during startup, the latest valid destination wins.

The supported screen names are `chats`, `browsers`, `workflows`, `advanced`, `home`, `overview`, `pool`, `goals`, `clipboard`, `schedules`, `activity`, `notes`, `usage`, `settings`, `install`, `tailscale`, `pair` and `join`. These links only open screens. The launcher ignores query strings, fragments, pairing invitations and extra path segments by rejecting the entire link. Enter a private invitation inside Luma when pairing.

## Build and open

Use macOS 14 or newer, the Xcode developer tools, and Node.js 26 or newer. For the optional on-device model helper use the macOS 26 SDK. Run these commands from the project root.

```sh
npm ci
./mac/build.sh
open mac/bin/Luma.app
```

The development build uses your current Node executable and the live `hub/` and `web/` directories. Keep the app in `mac/bin`. Quit an existing instance or terminal hub before opening another copy. The dashboard uses loopback port 9043. Pairing and device requests use port 9044 on the selected Wi-Fi or Tailscale interface.

For a movable app on the same architecture, run `./mac/build.sh --bundle`. Set `LUMA_NODE` to select a standalone Node distribution. A build without a signing option is ad hoc and has no Apple notarization. An update can require fresh approval.

## Your data

The Luma folder is `~/Library/Application Support/Luma`. Before you [update to 1.0.0](../docs/install.md#update-to-luma-100), quit Luma and copy that folder, or check that a Time Machine backup has ended. Switch on [backups](../docs/install.md#back-up-luma) under **Storage**. A Developer ID build keeps the key of this data in the Keychain, so it opens on another computer only by a [move](../docs/move-coordinator.md), or by a backup and its recovery key.

## Keep Mac permissions across local builds

For your own Mac, use a valid **Apple Development** certificate from Xcode → Settings → Accounts → Manage Certificates. Keep the signing key in Keychain. From a trusted checkout, choose its full fingerprint from the first command.

```sh
security find-identity -v -p codesigning
./mac/build.sh --bundle --development YOUR_CERTIFICATE_FINGERPRINT
```

Quit Luma, replace `/Applications/Luma.app` with `mac/bin/Luma.app` and open it. Switching from an ad hoc build may require one new approval. For subsequent builds use this command before replacing the app.

```sh
./mac/build.sh --bundle --local-update
```

This reuses the installed certificate and checks that macOS recognizes both versions of Luma and its helpers as the same code. If it fails, keep the installed app. Avoid alternating local builds and downloaded releases. macOS can still request access again.

Without an Apple account, run `./mac/build.sh --bundle --self-signed` each time. It signs with a certificate that this Mac makes once and keeps in `~/.luma/signing`, so macOS keeps the permissions. It has no Apple notarization.

For public downloads, see [signing a release](../scripts/build-release.md). Never distribute a personal development build. [How Apple identifies updates](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements).

## Share clipboard items

Open **Clipboard History → Manage** to turn on sync for the Mac. Choose automatic capture separately for text and for images and files. File capture uploads the whole file. Keep it off for sensitive documents. The desktop app must be running for automatic capture. **Add files** opens a file picker and **Paste file** imports up to ten items from Finder or a picture. Saving an attachment uses the native save dialog. For an image, choose **Copy image** to paste its pixels or **Copy as file** to paste the original into Finder. To find a clip, search and use the arrow keys and Return. See [clipboard limits and settings](../README.md#clipboard-history).

### Copies from an iPhone or another Mac

[Universal Clipboard](https://support.apple.com/en-us/102430) can place a new item on this Mac’s clipboard. Luma checks new changes twice per second while capture is active. If the system announces a remote copy before its data appears, Luma briefly retries the same change. Starting the app or enabling capture leaves earlier copies alone.

Text and image capture use their respective switches. A remote file path cannot tell Luma to open a file on your Mac. Use **Add files** to share a local file. Luma skips marked private items, known password managers and restored media. Filters can miss private material.

## What happens when you approve

| Request | Mac behavior |
|---|---|
| Open Calendar | Opens an app discovered in the local macOS application catalog. |
| Set volume to 35% | Changes the default device’s output level. Hardware-only controls may refuse the request. |
| Tile window left | Adjusts the top visible regular app window behind Luma. Supports left, right, center and maximize. In a browser, the browser itself may be the target. |
| Open https://example.org | Hands an HTTPS URL to macOS. |
| Open Safari and go to example.org | Sends the HTTPS link to a named, installed browser. |
| Map Tiong Bahru | Opens a search in Apple Maps. |
| Copy train at six | Replaces the general clipboard with the supplied text. |
| Run shortcut Morning | Runs an existing Apple Shortcut named Morning. Review the Shortcut’s steps before approving. |
| Set a 20 minute timer | The dashboard starts a hub timer. Allow notifications for native delivery when the window is closed. |

Window controls require permission in **System Settings → Privacy & Security → Accessibility** for Luma or the responsible terminal app. If a rebuilt app loses permission, review its entry in Settings. Full-screen windows and some apps’ minimum sizes limit positioning. The window action checks the resulting frame and reports adjustments.

Apple Shortcuts may request additional permissions. A Shortcut still waiting after 30 seconds is reported as timed out. Check its state before retrying. Luma discards Shortcut output. See Apple’s [Shortcuts command-line guide](https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac). Timers use [local notifications](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app). Delivery depends on system notification preferences and Focus settings.

## tmux in Advanced

In the Mac app’s local coordinator dashboard, choose **Advanced** and select this Mac to see its tmux sessions. Use tmux 3.4 or later on the default server under the same macOS user as Luma. **Attach** shows the active pane inside Luma. Local attachment requires no screen sharing or permission to automate Terminal. Choose **Detach** before sharing your screen.

To allow ongoing owner access on a linked Mac, open **Constellation → People → Linked account · tmux access**. No screen is shared. For temporary access during a screen session, **Allow tmux attachment** lets the Constellation owner see and type in an existing session, even when the pane is off screen. A linked owner web workspace with **Full control** can receive this access without another prompt on the Mac coordinator. **Stop Sharing** disconnects the remote client. See [terminal controls and limits](../docs/install.md#attach-to-an-existing-tmux-session).

## Screen sharing

While connected, click **Stop Sharing** beside the red stop icon in the Mac menu bar to end sharing immediately. The same command is in Luma’s menu. If the menu bar hides or runs out of space for the button, Luma ends the connection. Keep the menu bar visible and leave room for the button before reconnecting.

On the Mac you want to control, open **Luma → Mac permissions…** and check the installed helper as well as the app. **Allow full control…** requires local macOS confirmation for an existing owner pairing. This lets that computer or every signed-in browser on that linked workspace start future sessions without another prompt on the Mac. On a linked Mac, selecting the coordinator covers its signed-in owner workspace too. During a request, **Connect and remember…** lets you confirm the current pairing for this and future connections. Select **Also allow Luma to run reviewed steps and app tasks** if you want Luma to work on screen. Choose **Require approval** to restore individual prompts, or **Turn off** to disable requests. Members and guests never inherit this setting. A new pairing has it only as [full control from the code or the Mac password](../docs/control.md#full-control-without-going-to-the-mac) says.

For one-time sharing, allow the account to request screen access and review each request on this Mac. Check the person and device before approving. Close private windows and notifications first. The viewer sees the whole main display and can click, scroll or type. Stay nearby and use **Stop Sharing** in the menu bar to end the session. An approved session continues until either side stops, loses contact or loses access. Stop before entering sensitive information.

Screen Recording and Accessibility permissions are required. The Mac sends scaled JPEG previews up to 1,280 pixels on the longest edge and 396,000 bytes per image. If the desktop cannot provide a suitable frame, sharing stops. The viewer needs a fresh preview before sending input.

When reviewed steps are enabled, a request such as **Click “Compose”** highlights a unique visible button for review. Luma checks the foreground app, window, focus and button again before pressing it through Accessibility. If the button has changed or is covered, review the screen again.

For one-time sharing, **Allow app tasks** applies to the current session. It lets the selected Agent model choose ordinary controls in one foreground app window without another approval for every press. The provider receives the goal, app name, filtered control labels, roles, checked states and recent steps. This can include an external provider. The owner can also opt in to sending the shared display to a supported provider for that task. Screenshots may include other apps, visible field values and notifications.

For example, ask to switch to a week view. Luma can consider up to 40 uniquely named visible buttons, tabs, checkboxes and radio buttons at once. Browser content, security dialogs, terminals, Luma itself and windows with secure controls are excluded. Some apps expose too little accessibility information or have overly complex windows. If Luma pauses, take over and return to the same window before resuming. Check the outcome on the screen.

## Verify

```sh
./mac/build.sh
./mac/test.sh --desktop
./mac/test.sh
./mac/test.sh --hub
./mac/test.sh --web
```

`--desktop` checks app metadata, duplicate-launch selection, display recovery, simulated permissions, timer delivery and the app signature. It uses an offline WebKit page to check startup, reload, menu navigation and the permission guide bridge without launching Luma. The full suite also checks argument validation, installed apps and browsers, display geometry and image and file capture on a uniquely named test pasteboard. The optional integration suites need port 9043 free. They launch a disposable hub, use a fresh data directory and decline a proposed action. The WebKit suite also loads the dashboard offscreen. No tests approve device actions, change macOS permissions, pair phones or register global shortcuts.

For a one-off validation, run `printf '%s' '{"action":"window","value":"left"}' | mac/bin/luma-action --check`. The helper takes one JSON object on stdin and returns an object with `ok` and `result`. Running it without `--check` executes the action immediately. The dashboard handles user approval before invoking the helper.
