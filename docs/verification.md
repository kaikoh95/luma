# Verify Luma

[Build and test](../README.md#build-and-test) · [First device](#first-live-device-check) · [Release checks](../scripts/build-release.md)

## Remote controls in chat

- In both workspaces, try **Use browsers** and **Use desktops** at phone and desktop widths. Reopen each viewer after **Back to chat**. Check that the draft, scroll position and session survive. Start from a completed chat and verify **Hand to Luma** adds one task there. Compare with starting from **Remotes**.
- On a test desktop, check click, tap, wheel, vertical swipe, physical typing and **Keyboard**. Verify Tab and Escape stay local on a physical keyboard. Hide the viewer during delayed input, reopen it promptly and check that stale commands never replay. A review needs a fresh frame.
- Use a test screen without private content. Check that **Share desktop screenshots** starts off for each task and appears only for supported connections. Verify **Screenshots on**, takeover, resuming, task completion and provider changes. Check that images never enter chat history. Confirm phone previews stay view-only.

## Phone pairing, clipboard, and previews

- [Pair each phone](mobile.md). Check that history and automatic capture start off. Try text only, files only and both together. Copy one new item, return to Luma and check the recipient in desktop, portal and phone views. Verify image and document bytes on both direct and encrypted connections.
- Test denied paste access, an unreadable item and the system file picker. Cancel a partial upload, disable sync, then unpair during another transfer. Verify no partial file appears. Check the quota, same-account visibility and a second account with no access.
- Enable task previews for an owner phone. Check the originating chat during a supported task. Request a screen share, decline once, then accept a new request. Check scope, next turn, page changes, Stop, phone lock, connection loss and unpairing. Verify that no preview enters a receipt, a saved chat or a model request.
- Open fixed workspace links on both platforms and recheck native links. Test invalid paths and logged-out navigation.

## First live device check

1. [Install](install.md) and pair two test computers. Use non-sensitive test data.
2. Send a note to the second computer. Check the receipt and the saved note.
3. Start a goal. Open its chat and verify the result and usage.
4. Test clipboard sync with text, an image and a document. Check each file on the receiving computer.
5. Check that an unrelated account cannot control the device. Unpair it and confirm updates stop.

## Demo

The [walkthrough](Luma-preview.mp4) shows a local two-step routine. The [dashboard screenshot](screens/dashboard.png) uses isolated test devices and example receipts.

## Reproduction

Use the commands in the [main guide](../README.md). The [baseline of today's Luma](../tests/baseline/README.md) says how its figures were taken and how to take them again. To check a running private install service on this Mac without making changes, run `node tests/private-install-smoke.js`. To verify packaged downloads, run `cd releases && shasum -a 256 -c SHA256SUMS`. To record the demo with local Chrome and FFmpeg, run `node scripts/demo.js`. The product mark can be redrawn from the project root with `python3 scripts/orb.py` in an environment with NumPy and Pillow.
