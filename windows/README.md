# Luma for Windows

Open **Luma.exe** on a Windows x64 PC. This is a local unsigned build with a bundled .NET runtime. No separate .NET installation is needed to run it.

## Connect

1. Start the Luma Mac hub. Connect both machines on the same private network or use an existing Tailscale network with access to the hub. For Tailscale, select the Mac’s Tailscale IPv4 address (100.64.0.0 through 100.127.255.255) when creating the invitation.
2. On the Mac choose **Pair device** and select the correct account. Give each person a separate account. Copy their one-use link and transfer it privately to the PC within five minutes. Treat this link as confidential.
3. Enter the PC’s name, paste the link and click **Connect to Mac**. The client checks the hub certificate against the link before transmitting the pairing code. The Windows user account protects the pairing and local notes through [DPAPI](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata).
4. Use the device menu to choose a target. Requests to this PC appear under **Companion**. Review the complete argument and choose **Run on PC** or **Decline**. Closing the app pauses polling and stops local timers. Minimizing keeps it available.

## Optional screen links

Put `Luma.exe` in its permanent folder. From the connection screen or sidebar, open **Settings → Enable links** and confirm. This lets [Windows open links](https://learn.microsoft.com/en-us/previous-versions/windows/internet-explorer/ie-developer/platform-apis/aa767914(v=vs.85)) with this copy of Luma for your Windows account. Links start off. Luma leaves another app’s registration untouched. Choose **Disable links** before moving or removing this executable.

| Link | Destination |
| --- | --- |
| `luma://open/home` | Companion and pending requests |
| `luma://open/goals` | Goals |
| `luma://open/usage` | Usage |
| `luma://open/schedules` | Schedules |
| `luma://open/clipboard` | Clipboard with the current sync preferences |
| `luma://open/notes` | Notes |
| `luma://open/accounts` or `luma://open/devices` | Account & sharing |
| `luma://open/settings` | Screen link settings |
| `luma://open/pair` | Connect to Mac, or Account & sharing if already paired |

Use the exact links above. Luma ignores extra arguments, parameters, fragments and unknown paths. A link opens a screen and never sends a request, approves an action, disconnects a PC or changes a setting. Keep pairing links private and paste them only into **Connect to Mac**. Until connected, links other than Settings leave the pairing screen open.

## Account & sharing

Open **Account & sharing** to check your account, this PC’s name, the network type and the current grants. Use **Share…** next to another account, select the actions that person may request, then choose **Share this PC**. Use **Manage** to replace those permissions or **Revoke** to stop sharing. A permission allows a request only. Each action still needs your approval on the PC.

Shared targets show their account and device names. Choose **Select** on a device shared with you or use the device menu. The info button shows the permitted actions. Incoming requests identify the sender’s account and device, even for one-way sharing. Removing a selected target returns the picker to this PC. The Mac runs the hub and appears as an action target only if your account owns it or has access to it.

The PC’s local notes are visible to anyone using Luma in that Windows profile. Allowing another person to request clipboard writes never grants access to your clipboard history.

## Try it

| Request | Result on this PC |
|---|---|
| Open Notepad | Asks Windows to launch an installed app. Also supports Calculator, Paint, Explorer, Edge and Settings. |
| Tile window left | Moves the top regular window behind Luma. Also supports right, center and maximize. Some windows have size or permission restrictions. |
| Note buy tea | Saves the text in local Luma Notes. |
| Set a 10 minute timer | Rings a local timer while Luma is running. |
| Copy Friday at noon | Replaces the Windows clipboard after review. |
| Open https://example.org | Hands an HTTPS link to the default browser. |
| Map Raffles Place | Sends the place name to Bing Maps in the browser. |

## Usage

Open **Usage** in the sidebar to see this chat, account totals and up to 250 recent sessions. Requests count even when a command needs no AI. Model input and output token counts are estimates. Apple Intelligence runs on the Mac with no API fee. Costs appear in USD.

Switching targets keeps the same chat. Choose **New chat** in Usage to start a fresh count while keeping your draft and activity. Restarting Luma or pairing again also starts a new count. Account totals stay on the hub.

## Goals

Select a device, open **Goals**, then choose **New routine**. Enter up to eight commands, one per line. **Preview plan** saves the proposed steps for inspection. Choose **Start** to request the first action. Each step waits for a receipt before advancing. When this PC is the target, **Requests** opens the pending action in Companion. If a step is blocked, check what happened before retrying. A lost receipt can mean that an action already happened.

**Writing goal** is available when the paired Mac has its on-device model enabled. The Mac drafts, checks and revises the piece. Read the stages, copy the final text with **Copy draft** and choose **Accept** when satisfied. The draft stays with this goal on the hub. Stopping a goal leaves completed actions intact. Removing a goal deletes its saved draft.

## Schedules

Open a goal in preview, ready for review or complete, then choose **Schedule…**. You can also open **Schedules** and choose **New schedule**. Select a template, first run and cadence. Review the displayed steps and destination before confirming. The schedule copies the template.

Choose once, daily, weekdays, weekly or an interval of 5 to 10,080 minutes. The date and time use the displayed time zone. Windows converts the PC’s zone to its IANA identifier, with UTC shown if conversion is unavailable. Choose a time outside duplicated or missing daylight saving hours.

Keep the hub running. Writing starts automatically. Every device action from a Windows schedule still needs approval at the destination. **Run now** creates a separate goal. Open **Last run** for progress and results. Resolve active or blocked runs before starting another. **Pause** and **Remove** affect future runs. Existing runs can continue.

## Clipboard and storage

Clipboard sync starts off. Enable it to share text, images, audio, video or files and review your history. Only opted-in devices in your account can read up to 50 items kept on the Mac for 24 hours. Deleting an entry removes it throughout your account. Disabling sync stops new sharing on this PC and hides existing history.

Choose **From clipboard…** to confirm a copied image, one file from Explorer or a text selection. **Choose file…** lets you pick a single local file directly. The Mac keeps up to 256 MiB per account, with a maximum of 32 MiB per attachment.

- **Preview image** downloads a PNG or JPEG on demand. Use **Copy image** to paste the bitmap into another app. Images are limited to 16 megapixels and 8,192 pixels per side for native decoding.
- **Copy file** puts the file itself on your clipboard. Paste into Explorer to keep it. This also preserves animated images, audio and video in their original formats. The local cache under %LOCALAPPDATA%\Luma\ClipCache is checked on startup and old copies are eligible for cleanup after one day.
- **Save…** writes a new file without opening it or replacing an existing file. Use a local folder. Luma excludes offline files, linked paths and network shares. Deleting an item from shared history leaves previous downloads intact.

**Auto-text** and **Auto-media** each need separate approval for every app session. Auto-media watches for new copied bitmaps and single local photos, audio, video or PDFs copied in File Explorer from common personal folders. Pause it before copying sensitive screenshots or documents. Auto-text watches for newly copied plain text of up to 1,800 UTF-16 units while Luma runs, including while minimized. It skips Windows exclusion markers, selected password manager sources and common private patterns. Filters can miss sensitive data. Turn it off before copying anything private. Received text is written to the PC clipboard only after a local copy action or approval.

Session and note files live under `%LOCALAPPDATA%\Luma`. Disconnecting clears the saved session. Notes remain on the PC. Removing a pairing on the Mac invalidates its session and removes its goals. If you forget the connection while offline, remove the old device on the Mac too.

## Build and test from source

Use the .NET 10 SDK and run `dotnet publish Luma.Windows.csproj -c Release -o build/release` in the Windows source folder. The project targets [self-contained single-file deployment](https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview) for Windows x64. On an Apple Silicon Mac, `./build-mac.sh` can fetch and verify a local SDK, then publish the executable and ZIP under `build/`.

With the repository’s Node dependencies installed, `./build-mac.sh --test` builds and runs the protocol test on an Apple Silicon Mac. With an existing SDK, run `node tests/smoke.mjs` from the Windows source folder on the Mac. The test connects the actual C# network client to an isolated local hub, uses a deterministic writing stub, and supplies a dry-run action callback. It exercises screen link routing, malformed inputs, registration ownership and command quoting, Tailscale invitation boundaries, two accounts, permission changes, account-isolated clipboard history, Unicode attachment names, binary transfer, image size validation, deletion, shared approvals, goals, daylight saving validation, schedule controls and unpairing. It uses loopback for transport and does not require or change a real Tailscale network. The Windows UI and operating-system integrations require a Windows machine for live verification.
