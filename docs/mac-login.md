# Open Luma at Mac login

Turn on **Open Luma at login** on the Mac’s page under **Machines**, or in **Luma → Mac permissions…**. Luma then opens in the menu bar, without a window, when you log in to macOS. You still log in to the Mac yourself. **Quit Luma** keeps it closed until the next login. The switch does not reopen Luma after a crash. It is there for Luma installed in an Applications folder. If macOS is blocking it, press the switch on that Mac and allow Luma in **System Settings → General → Login Items & Extensions**. The switch then turns on by itself.

## The Terminal helper, for recovery

Choose the helper in place of the switch if Luma should also come back after a crash. With it installed, the switch gives way to it.

The optional login helper starts **/Applications/Luma.app** when you sign in to your macOS desktop, including the first sign-in after a restart. The Mac must be awake with your user session running. FileVault unlock and macOS login still happen normally. Once you are logged in, a browser with full control can [unlock a locked Mac](control.md#unlock-a-locked-mac). Nothing in Luma can log in after a restart.

Use the bundled app on macOS 14 or later. Launch it once yourself and resolve any macOS security prompts before enabling the helper. Installation needs the Swift compiler from Xcode or its Command Line Tools. Run the commands from the repository as your normal user, without `sudo`.

```sh
./scripts/luma-login-macos.sh enable
./scripts/luma-login-macos.sh status
```

Wait a few seconds for the first health check. If Luma is already open, the helper watches that instance. The helper checks the installed app’s identifier and signature before installation. Turn the switch off before you enable the helper, and avoid adding Luma to **System Settings → General → Login Items & Extensions** as well.

## Update or move Luma

Run `./scripts/luma-login-macos.sh pause` before you [update Luma](install.md#update-to-luma-100) or [move it](move-coordinator.md). After an update, run `enable` from the new source.

An update that you start with [Update in Machines](install.md#update-luma-on-a-mac) needs no pause. The login helper is outside the app and stays. The screen and unlock helper is inside it and comes along.

## Everyday controls

Use `./scripts/luma-login-macos.sh` with one of these commands.

| Command | Effect |
| --- | --- |
| `enable` | Build or update the helper, enable it for this user, then start or adopt Luma. |
| `status` | Show whether the helper is loaded and its last observed state. |
| `pause` | Stop monitoring and suspend automatic launch across logins. A running Luma stays open. |
| `resume` | Re-enable the installed helper and start or adopt Luma now. |
| `disable` | Unload and remove the helper and its login configuration. Leave Luma and its data in place. |
| `test` | Compile in a temporary directory and exercise the policy, exit tracking, socket ownership and health parser with synthetic fixtures. No LaunchAgent is loaded. |

Closing the window leaves Luma running in the menu bar. Choose **Quit Luma** or press **⌘Q** to keep it closed for the rest of this login. Opening the app manually resumes monitoring. **Force Quit** produces an abnormal exit and may trigger recovery. To work on Luma without recovery, pause the helper first.

## What recovery checks

- The helper checks the app’s bundle identity, executable path, process owner and start time. It reads exit status from macOS. An abnormal exit triggers a retry with increasing delays up to five minutes. If the system withholds exit status, the helper conservatively treats a disappearance as a normal quit.
- The helper checks the local hub about every ten seconds. It sends an unauthenticated health request only after confirming that the installed app’s own bundled Node child is listening on `127.0.0.1:9043`. It checks for an HTTP 200 response, a valid Luma instance identifier and a positive health result. It never opens a browser or reads dashboard tokens.
- Three consecutive failed checks, including a missing hub on a free port, trigger a graceful app restart. If the app stays unresponsive after a grace period, the helper can force it to quit. It may also stop a lingering orphaned hub after confirming the previously observed process, parent change and socket. Interrupted work may already have run. Check **History** before resending a request.
- If another or unverifiable process owns the port, or multiple app copies appear, the helper waits. Close the conflicting service yourself after identifying it. For **Launch failed**, try opening the installed app manually. For **Installed but inactive**, check macOS background-item settings and use `resume`.

## Scope

The per-user LaunchAgent is `~/Library/LaunchAgents/local.luma.mac.login.plist`. Its compiled helper, status and current-login quit marker live under `~/Library/Application Support/LumaLogin`. The helper leaves Luma’s profile, paired devices, privacy permissions, the separate LumaPortal service and its tunnel alone. It checks hub availability only. It cannot establish whether a particular paired device, internet connection or external provider is working.
