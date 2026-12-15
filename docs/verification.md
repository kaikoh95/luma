# Build verification · 15 December 2026

Luma 0.3.2 includes GitHub release links, pairing on private Wi-Fi, usage estimates, deep links, saved destinations and supervised screen control. The public download path needs no VPN. The separate optional private installer and signed-out browser were also tested on a numeric Tailscale address. No public DNS, public certificates, Serve, Funnel or network policy changes were used.

The visible Stop control, screen capture and remote input were tested with simulated screens or isolated fixtures. A physical assisted-control session has not been run. Review [screen permissions and limits](control.md) before use.

The tests used disposable hubs and synthetic devices for pairing and actions. An isolated client also paired on this Mac’s own Tailscale IPv4 address. This verifies the local transport. It leaves a connection from a second physical machine and the household’s access rules untested.

| Surface | Tested here | Further verification |
|---|---|---|
| Hub | 114 Node tests covering account isolation, approvals, browser sessions, one-use links, file handling, revocation, schedules, deadlines, restart, cross-device routines, AI constraints, installer hashes and Mac pairing | Run a multi-device test on real Wi-Fi across sleep and network changes |
| Web | Eight Chrome workflows covered owner and paired browser views, desktop and phone layouts, light and dark appearance, file previews, goals, scheduling, editing, sharing and session revocation. Browser clipboard writes were simulated. WebKit loaded the owner dashboard, native bridges and menu destinations. | Check everyday workflows and accessibility preferences in each browser in use |
| Mac | Apple silicon bundle, ad hoc signature, bundled Node startup, 55 helper checks, global clipboard shortcut registration, real isolated pasteboard image and file restoration, receipt tracking and offscreen WebKit | Confirm notification permission, live shortcuts and window movement on the intended Mac |
| Apple Intelligence | A real local writing goal produced a draft, critique, revision and saved note. The real outline helper suggested volume, app launch and timer steps from a focus brief. A live request opened Reddit in Safari. A weekday request produced a plan for navigation, a ten-minute wait and Calendar. It was left unstarted in a temporary hub. | Quality varies by prompt and available model. Review facts and actions |
| iOS | Swift app, widget and Shortcuts metadata compiled unsigned for both SDKs. Real Swift HTTPS client exercised pairing, actions, consent, clips, retries and both goal paths | The Mac had no installed iOS simulator runtime. Icon catalog compilation, signing, UI, camera, permissions, widget installation and device actions remain unverified |
| Android | Signed development APK, signing verification, native Java transport integration. Android lint found zero errors and flagged the custom certificate trust check. Mismatched pins were rejected | Two headless emulator attempts crashed during boot before installation. Test the UI, launcher widget and intent handlers on Android |
| Windows | Built a self-contained x64 executable. The .NET network client completed real hub tests on macOS for pairing, clipboard, goals, pending actions, rejection and retries | The Windows UI, DPAPI storage and OS actions require verification on Windows |

Client integration suites use deterministic model outputs to make the writing cases repeatable. The real model checks were separate. With the Mac helpers built and Apple Intelligence enabled, run `node tests/model-smoke.js` to check the live writing workflow in isolation. The [walkthrough](Luma-preview.mp4) is a recording of a local two-step routine. The [dashboard screenshot](screens/dashboard.png) uses isolated test devices and example receipts. No paid API or cloud service was provisioned.

## First live device check

1. Download from GitHub Releases and connect a second device to the same private Wi-Fi as the Mac. Verify its build hash. Install and pair that device using a fresh native code. Open Dashboard and confirm it is online.
2. Send a test note in both directions. Decline one request and approve the other. Check that only the approved note appears.
3. On the Mac, preview a note and timer routine. Assign the note to the paired device and keep the timer on the Mac. Leave the receiver closed. Verify the timer starts only after the receiver reopens, approves, and returns a receipt.
4. Opt into clipboard sharing on two test devices. Share harmless text, a picture and a document. Copy them on the receiver and check a file checksum. Delete the originals from shared history and disable sync.
5. Start a writing goal if on-device intelligence is available. Review the output, then accept it. Test any required native permissions with a harmless example.
6. Unpair the device. Check that the previous pairing no longer receives updates.

## Reproduction

Use the commands in the [main guide](../README.md). To check a running private install service on this Mac without making changes, run `node tests/private-install-smoke.js`. To verify packaged downloads, run `cd releases && shasum -a 256 -c SHA256SUMS`. To record the demo with local Chrome and FFmpeg, run `node scripts/demo.js`. The product mark can be redrawn from the project root with `python3 scripts/orb.py` in an environment with NumPy and Pillow.
