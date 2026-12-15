# Luma store listing drafts

These US English drafts describe the native clients. They have not been submitted. Both require a reachable computer running the Luma coordinator. The first three screenshots should show how a person chooses a device, reviews an action and moves a file.

## Apple App Store

| Field | Draft |
| --- | --- |
| Name | Luma – Device Companion |
| Subtitle | Share files and run routines |
| Primary category | Productivity |
| Secondary category | Utilities |
| Keywords | clipboard,transfer,copy,paste,notes,photos,timer,reminders,widget,workflow,schedule,links,actions |
| Promotional text | Send a photo to your laptop, pick a device for a timer, or review a routine from your iPhone. Luma needs a running coordinator on a computer you trust. |
| Supported device | iPhone with iOS 17 or later |

### Description

Send a photo from your iPhone to your laptop or ask a paired device to start a timer. Choose where each request goes and check its result in Luma. Supported commands on your own devices can run immediately. You review requests from other accounts.

You’ll need a computer running the Luma coordinator. Keep it awake and connect over private Wi-Fi or Tailscale. Scan your account’s invitation or paste its pairing link. Keep Luma open on your iPhone to receive requests.

Share just what you choose

Turn on clipboard history separately on each device. Share text, a photo or a file up to 32 MiB. Open the history on another device in your account to copy it or save a file. History keeps up to 50 items for up to 24 hours. Luma reads your iPhone clipboard only when you paste.

Use your iPhone

Save a note in Luma, start a countdown, open a link, find a place or add a reminder with your permission. Add the Ask Luma widget to your Home Screen or prepare a draft with Shortcuts. You decide when to send it.

Plan a routine

Combine steps, preview them and set a schedule. Check progress, retry a blocked step or pause future runs. Eligible routines run automatically on your devices while Luma is open. If another device has more room to work, Luma can suggest it. You decide whether to switch.

Choose who can ask

Share selected actions with another account and revoke access later. Sharing a device keeps each account’s clipboard history separate.

The coordinator stores requests, activity and shared items. While Luma is open and connected, it sends CPU and memory readings to the coordinator to help suggest available devices. Pair only with a coordinator you trust.

### App Store Connect notes

Copy the description as plain text, keeping the section headings. The [name and subtitle](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/) each allow 30 characters. The [version fields](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) allow 100 bytes of keywords, 170 promotional characters and a 4,000-character description. Apple omits the update notes field for a first release.

## Google Play

| Field | Draft |
| --- | --- |
| App name | Luma – Device Companion |
| Category | Productivity |
| Short description | Share a clipboard, send files and run approved tasks across paired devices. |
| Supported device | Android phone running Android 8.0 or later |
| Search themes for editors | shared clipboard, file transfer, device actions, scheduled routines, home screen widget |

### Full description

Move a file from your Android phone to your laptop, save a note or send a timer to a paired phone. Pick the destination and see what happened in Luma. Supported commands on your own devices can run immediately. You review requests from other accounts.

Luma needs a computer running the Luma coordinator. Keep it awake and reachable over private Wi-Fi or Tailscale. Open your account’s invitation on this phone or paste its link into Luma. Keep Luma open to receive requests.

Move text and files

Enable shared clipboard history on the devices you choose. Paste text or select a file, image or video up to 32 MiB. Check the item before sharing. On another device in the same account, open the history to copy or save it. History holds up to 50 items for up to 24 hours.

Use Android apps

Share text or a link into Luma to prepare an editable request. Save notes inside Luma, send a timer to a compatible clock app or open a map search. Add the home screen widget to start a request or check incoming actions. Some actions require a compatible app on your phone.

Set up routines

Preview a series of steps, schedule repeat runs and check progress. Pause future runs or retry a blocked step. Eligible routines run automatically on your devices while Luma is open. When a device is busy, Luma may suggest another eligible device. You can keep your original choice, switch or discard the request.

Share access

Choose which actions another account may request on this phone. Review each request from that account and revoke access whenever you want. Each account keeps its own clipboard history.

The coordinator stores requests, activity and shared items. While Luma is open and connected, it sends core count, memory and storage readings to help the coordinator suggest available devices. Pair only with a coordinator you trust.

### Play Console notes

Use the search themes to guide natural wording in the description. Keep them out of the public copy as a list. The [Google Play listing guidance](https://support.google.com/googleplay/android-developer/answer/13393723?hl=en) allows 30 characters for the title, 80 for the short description and 4,000 for the full description. Select only relevant tags available in Play Console.

## Screenshot and artwork checklist

Capture these six scenes separately in the release candidate on each platform. Use fictional accounts and synthetic content. Suggested captions can guide composition or appear as short, localized headings.

| Done | Suggested caption | What to capture |
| --- | --- | --- |
| ☐ | Pick the right device | Home with the device picker open, “Studio laptop” selected and a draft asking to save a packing list. |
| ☐ | Review before it runs | An incoming timer request from “Mira” with duration, sender and both approval choices visible. |
| ☐ | Take your files with you | Opted-in clipboard history showing a sample itinerary PDF, a landscape image and a text clip. |
| ☐ | Plan one step at a time | A two-step routine in Goals with a note and a five-minute timer. Keep the review control visible. |
| ☐ | Make it a weekday habit | A weekday schedule with its next run and pause control. Show the selected destination and run details. |
| ☐ | Choose what to share | Account sharing with a single permission enabled and the remaining actions off. |

- [ ] Use [Apple’s screenshot sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/). Capture six 1320 × 2868 portrait PNGs for the 6.9-inch iPhone set. Check the selected device families against the final build.
- [ ] For Play, capture six 1080 × 1920 portrait RGB PNGs. Prepare a separate 1024 × 500 opaque feature graphic showing a file moving between devices. Keep essential content centered. Follow [Play preview asset guidance](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en).
- [ ] Inspect each capture at thumbnail and full size. Remove notifications, real names, identifying filenames, private addresses, invitation links, QR codes, account details and embedded location metadata. Keep real UI controls legible. Replace any desktop or browser stand-ins with native captures.
- [ ] Check the [iPhone icon assets](../ios/Luma/Assets.xcassets/AppIcon.appiconset/) at 1024 × 1024 in light and dark appearances. Both use opaque RGB. Verify [Apple’s icon configuration](https://developer.apple.com/documentation/xcode/configuring-your-app-icon) in an archive.
- [ ] Use the [512 × 512 Play icon](../android/store/Luma.png) for the listing. Check the separate [adaptive launcher layers](../android/res/mipmap-anydpi/launcher.xml) under circular, rounded-square and themed masks following [Android’s icon guidance](https://developer.android.com/develop/ui/compose/system/icon_design_adaptive).

## Localization and search

Start with US English to match the current interface and command examples. For a second locale, prioritize requests from actual users and the availability of native-language review. Translate the interface, permission prompts, widget labels, errors and setup help together. Verify commands against the planner before publishing localized examples. Keep supported command languages explicit.

Have a native speaker identify how people describe copying between devices, moving photos and scheduling routines. Use those terms in the local title, first paragraph and Apple keyword field. Check byte and character limits again. Capture localized screens with matching time, date and line wrapping. After launch, test one change at a time, such as leading with the clipboard screenshot instead of the device picker. Compare store-page conversion and pairing feedback for the same locale.

## Before submission

- [ ] Verify name availability, rights to artwork, category, age ratings, current SDK requirements and release signing. Supply a working support URL, support email, publisher details and a public privacy policy. The current debug APK and unsigned iOS source archive are development deliverables.
- [ ] Provide repeatable access for reviewers. A one-use private invitation expires. Build an isolated, fully functional review environment or demo path with sample accounts and no access to real machines. Give exact working steps privately in the review fields. Check [Apple’s review guidelines](https://developer.apple.com/app-store/review/guidelines/) and [Google’s reviewer access rules](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en).
- [ ] Trace what leaves the phone, who can access it and what expires or survives unpairing. Cover requests, shared content, drafts, identifiers, diagnostics, resource readings and any optional AI processing. Verify account deletion and data removal flows. Complete [Apple App Privacy](https://developer.apple.com/app-store/app-privacy-details/) and [Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) for the actual distribution and hosting model.
- [ ] Review optional AI writing and chat before distribution. The store copy avoids promising AI on every setup. If generative features ship on Play, implement and test restricted-content protections and in-app reporting to developers as described in [Google’s AI policy](https://support.google.com/googleplay/android-developer/answer/13985936?hl=en). Verify the actual build even if AI is absent from marketing copy.
