# Luma for Mac

The menu bar app starts the local hub and displays your dashboard in an app-specific WebKit session. The circular menu bar icon shows the number of requests awaiting approval. Closing the window keeps your Mac available for paired devices. Quitting Luma shuts down the hub.

## First launch

Luma offers a skippable permission guide. **Mac permissions…** in the menu bar reopens it. Request Accessibility for window positioning and approved remote input. Request Screen Recording for supervised display sharing. Both grants are optional. Pairing and permission to start an individual session are separate decisions.

Choose **Settings → AI provider** on the coordinator to use a local model, connect a provider or set an Ollama address. Luma stores the wrapping key for saved provider credentials in Keychain. See [AI and background chats](../docs/ai.md).

## Menu bar shortcuts

| Menu item | Shortcut | What opens |
|---|---|---|
| Show Luma | ⌥ Space | Shows or hides the companion. Choose **Review requests** when the menu shows pending approvals. |
| Clipboard History | ⌥ ⇧ V | Opens the clipboard view, including when the window is hidden. Opening it leaves your sharing and capture settings unchanged. |
| Quick actions | ⌘ / while Luma is active | Opens the searchable action picker. |
| Schedules | Menu only | Opens schedules and their run controls. |
| Open web dashboard | Menu only | Opens the same Mac hub in your default browser. |

Luma registers the two global shortcuts independently. If another app already owns a shortcut, its menu item remains available without the shortcut hint.

## Open a screen from a shortcut

Use an **Open URLs** action in Shortcuts with a link such as `luma://open/goals` or `luma://open/clipboard`. The Mac app brings its window forward and waits for the dashboard to load. If several links arrive during startup, the latest valid destination wins.

The supported screen names are `home`, `goals`, `clipboard`, `schedules`, `activity`, `notes`, `accounts`, `usage`, `settings`, `install`, `tailscale`, `pair` and `join`. These links only open screens. The launcher ignores query strings, fragments, pairing invitations and extra path segments by rejecting the entire link. Enter a private invitation inside Luma when pairing.

## Build and open

Use macOS 14 or newer, the Xcode developer tools, and Node.js 22.18 or newer. For the optional on-device model helper use the macOS 26 SDK. Run these commands from the project root.

```sh
npm ci
./mac/build.sh
open mac/bin/Luma.app
```

The development build uses your current Node executable and the live `hub/` and `web/` directories. Keep the app in `mac/bin`. Quit an existing instance or terminal hub before opening another copy. The dashboard uses loopback port 9043. Pairing and device requests use port 9044 on the selected Wi-Fi or Tailscale interface.

For a movable app on the same architecture, run `./mac/build.sh --bundle`. The script packages the dashboard, hub, production packages, native helpers and a standalone Node runtime from PATH. Set LUMA_NODE to choose the path of a specific standalone build. Use a standalone Node distribution without non-system dynamic library dependencies for portability. This local build is ad hoc signed and has no Apple notarization. A new build replaces the previous output in `mac/bin`.

## Share clipboard items

Open **Clipboard History → Manage** to turn on sync for the Mac. Choose automatic capture separately for text and for images and files. File capture uploads the whole file. Keep it off for sensitive documents. The menu bar app must be running for automatic capture. **Add files** opens a file picker and **Paste file** imports up to ten items from Finder or a picture. Saving an attachment uses the native save dialog. For an image, choose **Copy image** to paste its pixels or **Copy as file** to paste the original into Finder. To find a clip, search and use the arrow keys and Return. See [clipboard limits and settings](../README.md#clipboard-history).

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

## Verify

```sh
./mac/build.sh
./mac/test.sh
./mac/test.sh --hub
./mac/test.sh --web
```

The first test suite checks argument validation, discovered apps and browsers, display geometry, URL handling and the app signature. It also checks native image and file capture and restoration on a uniquely named test pasteboard. A synthetic offline WebKit page checks startup, reload and menu navigation without registering a URL handler. The optional integration suites need port 9043 free. They launch a disposable hub, use a fresh data directory and decline a proposed action. The WebKit suite also loads the dashboard offscreen. No tests approve device actions, change macOS permissions, pair phones or register global shortcuts.

For a one-off validation, run `printf '%s' '{"action":"window","value":"left"}' | mac/bin/luma-action --check`. The helper takes one JSON object on stdin and returns an object with `ok` and `result`. Running it without `--check` executes the action immediately. The dashboard handles user approval before invoking the helper.
