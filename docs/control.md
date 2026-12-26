# Control a paired machine

[Permissions](#choose-who-can-do-what) · [Screen control](#work-together-on-screen) · [tmux](#share-a-tmux-session) · [App tasks](#run-an-app-task)

The coordinator keeps Luma accounts, pairing records and permissions. Joining a Tailscale network grants no Luma account. The [public release](install.md) provides the packages without requiring network access to the coordinator. The owner creates a separate one-use invitation for each app or browser profile.

## Choose who can do what

| Permission | Starts as | How to change it |
| --- | --- | --- |
| Request an action on a machine you own | Supported actions available to your account | Pair only trusted senders. Supported requests can run immediately. Unpair to withdraw this access. |
| Request an action on someone else’s machine | Off | The owner ticks the machines a person may use. The receiver reviews each request. Untick the machine or switch **Access** off to withdraw it. |
| Request a screen | On for your own pairings, off for everyone else | Under **Constellation → People**, open the person, tick the machine and switch **Screen and terminal** on. Somebody at the computer still presses **Allow**. |
| Agent input on a shared screen | On for your own pairings, off for everyone else | For another account, choose **Also allow reviewed agent steps** for one plan at a time. **Allow app tasks** also allows the selected model to activate ordinary controls in a single supported window. |
| Remote tmux attachment | On for your own pairings, off for everyone else | For an approval on the host, select **Allow tmux attachment**. Mac and Linux desktops only. |
| Share clipboard history | On for new supported desktop pairings, off on phones | [Choose text and file sync separately on phones](mobile.md#sync-copied-items). Check capture switches on each device. The portal reads clips from enabled devices on the same account. The default retention is 90 days. |

Granting screen control gives someone much broader access than allowing a specific app action. Close private windows before sharing. Do not enter passwords or codes during a session. Turning off screen control prevents future requests from that account and ends its active session. Revoke regular action permissions separately.

### Keeping a screen connected

Choose **Back to chat** to close the viewer. Switching pages in Luma or waiting for a reply keeps an approved desktop connected. For a fresh view, open **More** by the message box and choose **Desktop**, or open **Desktops**. Use **Stop** to disconnect. If the host locks, the session ends. [Unlock a Mac from the viewer](#unlock-a-locked-mac), or unlock another computer where it stands and choose **Reconnect** for a new request. Closing or hiding the workspace, losing connectivity or revoking access can end the session.

## When an action runs

A paired app or browser can send a direct command to a machine on the same Luma account. If the request matches a supported action, the coordinator can perform it immediately or issue a one-minute authorization to the receiving app. For example, `Open Terminal` can launch the installed Mac app. It supplies no commands or arguments. Local coordinator dashboard requests targeting that coordinator still require approval.

An explicit clipboard write or supported reminder can run as a direct request. Routines containing either action need step-by-step approval. Every Apple Shortcut requires separate review. For eligible routines, check the steps, targets and **Run these steps without asking again** setting in the portal before starting or scheduling. Changing a schedule affects future runs.

When you name no machine and have no saved destination for an action, and the machine that would run it is near its reserve, Luma asks once in the chat which machine to use. Answer there.

If an automatic authorization expires or the coordinator restarts with an unclaimed request, the receiver can review it manually. A failure or lost receipt can leave the result uncertain. Check the machine before retrying.

## Target a specific destination

**Machines** includes paired computers and phones. Choose a machine next to the message box, or say “On Studio Mac, open Safari” using a unique paired name. Each machine advertises its own actions. A [phone screen](mobile.md#see-a-phone-task-in-chat) provides a view-only preview. A linked browser can send requests and use clipboard history.

To always send a particular kind of request to one machine, open **Constellation → Saved destinations** on the hub or **Settings → Saved destinations** in a direct browser or linked Mac. In the portal use **Settings → Chat settings → Action destinations**. Choose the action and destination. For example, route notes to one machine and timers to another. A rule belongs to the sending client. The local dashboard and native coordinator share one sender. Direct browser profiles have independent rules. Browsers signed in to the same linked Constellation share that link’s rules.

If a pinned machine is offline, unpaired or no longer allowed, the request stops, and in a chat Luma names the saved machine. Choose another machine or remove the rule. Naming a conflicting destination also stops the request. Existing reviewed plans and schedules keep their original targets and can be blocked by a new rule. Saving a destination cancels conflicting pending requests. The hub checks permissions again before execution.

## Work together on screen

1. On the receiving desktop, use its local Luma dashboard to enable requests in **Constellation → People**. For a linked host, pair that dashboard to the main computer first. Its screen is available only to the same paired account. A native task receiver by itself does not start a screen host. A coordinator can also accept requests from a different account if explicitly granted. Pair only with a trusted coordinator. It relays your screen and input.
2. In the app or portal, choose **Desktop** under **More** in a chat or open **Desktops**. Find the computer and choose **Connect** if it already trusts your pairing, or **Request control** to ask for access. A coordinator can request a linked desktop, a paired workspace can request its coordinator, and a linked peer can request another eligible desktop. The request expires after one minute.
3. If prompted, review the requester on the sharing computer. Choose **Share screen** or **Share once** for one session. On Mac, use **Review screen request** to bring Luma forward. Mac approval requires the Luma app and macOS Screen Recording and Accessibility permissions. Windows uses a supported foreground window. On [compatible Linux desktops](linux-screen.md) confirm the display and input in the Wayland portal. Leave the host dashboard running.
4. Click or tap the screen to focus it. Type, press Enter, Backspace or the arrow keys, and scroll with the wheel or a vertical swipe. While the picture has the keyboard, shown by a frame, every key your browser lets through goes to the computer, also Tab, Esc and combinations with Cmd, Ctrl, Option and Shift; **Ctrl+Option+Esc** leaves the picture. Open **Keyboard** for on-screen keys. macOS takes no input from another computer on its own password and Touch ID windows: type there at the Mac. A hidden tab keeps the share for 10 minutes without the picture, and a share that was lost to silence or sleep connects again by itself. A locked Mac does not. **Type** sends a short line. A stale frame blocks input until the screen refreshes.
5. With reviewed steps enabled, type `Agent: scroll down then press tab` in any chat while you view the screen. Check the plan before sending input. Each plan lasts up to 30 seconds and can include up to six scroll, key or text steps. The selected model may receive the instruction to interpret. Screenshots stay out of its prompt.
6. Choose **Stop** at either end or **Stop Sharing** on Mac. An active session has no fixed time limit. Revocation, loss of contact or an uncertain input delivery ends it. Check the result before retrying. To stop receiving requests use **Turn off** on the host, even when offline.

From the computer you want to share, **Advanced → Screen sharing → Share this screen** can display a QR code. Scan it on the viewing device and sign in to your paired workspace. The link opens **Desktops**. Choose **Connect** or **Request control** to start sharing.

On the Mac you want to control, open **Luma → Mac permissions…** and check the installed helper as well as the app. macOS asks for Screen Recording and Accessibility once. Then use **Connect** from your paired workspace.

**Every pairing of your own account has full control from the moment it is paired**: screen, input, unlocking, terminals and Luma's own work on the screen for your tasks, until you stop it or unpair it. A computer that you pair with this Mac by one code in your own account has the same: it can then see and use this Mac. A code made while another device drives the screen, or a code for someone else, gives none of that. A link made before 1.0.4 shows **Turn on again** under **Mac permissions** once; until then **Linked requests** ask each time, as before. What the other computer says about itself turns nothing on, and a stop also ends its terminals. See [full control](#full-control-without-going-to-the-mac). The Mac displays **Stop Sharing** while connected. Members, guests, other accounts and connected programs keep every approval.

### The viewer

The picture takes the page. With one display, **⋯ → Show one window…** lists the Mac's open windows; with more, **Displays** lists the displays and the windows. A chosen window comes to the front, the picture is cut to it and follows it, and **Whole screen** or closing the window shows the whole screen again. Only your own browser sees that list. The small bar over it goes after 2.5 seconds without the mouse and comes back at the top edge, on Tab and on a problem. **Full view** fills the display. **⋯** holds **Actual size**, **Keyboard**, **Lock Mac** and, where the browser can hold the mouse, **Mouse**: the mouse moves the pointer on the picture, its buttons and wheel go to the Mac, and Esc leaves. On your own browser, **Copy** and **Paste** move text between the two clipboards, and ⌘C, ⌘X and ⌘V do the same. It moves only on your press or key, is kept nowhere and stands in no log; what a password app marks as secret is never copied. A lost share comes back by itself: after 1, 2, 4 and then every 8 seconds, for two minutes, while the page is visible, and never after **Stop**.

With a mouse, the Mac's pointer follows it and a held button drags as you move. On a phone the picture is a trackpad: slide to move the pointer, tap to click, two taps to double-click, tap with two fingers to right-click, two fingers to scroll, and hold and slide, or tap and then hold and slide, to drag. **⋯ → Tap where you touch** changes to: tap to click, hold to right-click, hold and move to drag. Either way, pinch to zoom up to six times. Any device with a touch screen offers both. A drag happens as you make it, and the Mac lets the button go by itself if it hears nothing for a second and a half, or four seconds through the relay. Through the relay, moves are sent less often the more was sent in the last minute. While the Mac asks for a password or a yes, typing, keys and paste from your own browser reach it as your clicks do; nobody else's input does. The same holds for a password field. It may not react, and then answer it at the Mac. **Keyboard** opens the phone's own, with Esc, Tab, Control, Option, Command and the arrows above it.

### The live picture

Between a Mac and your own browser on a link with its own key, the screen arrives as live video over a direct WebRTC line: H.264 from the Mac, up to 1920 pixels on the long side and 15 pictures a second, sent only when something changes. Your clicks and keys take the same line. The offer and the certificate fingerprint travel inside the pairing's end-to-end encryption, and Stop, Stop Sharing, unpairing and a locked screen close the line. One address server, `stun.cloudflare.com`, sees the two internet addresses and nothing else. There is no relay server: where no direct line opens, or it falls silent, the still pictures carry on. A Mac of your own behind the main one streams to your browser the same way; its offer passes the main computer over their sealed link. The choice of a display or window, **Copy** and **Paste** are for the main Mac alone. A standard link, another account and the app keep the still pictures.

### Full control without going to the Mac

There is nothing to set up, grant or confirm for your own pairings, old or new. macOS still asks once for Screen Recording and Accessibility, and a locked Mac still wants its password.

**Whoever uses a signed-in, paired browser of yours controls the unlocked Mac**: its files, mail, terminals and chats. No press on the Mac stands in the way.

To stop one, open the **⋯** menu of the computer on **Desktops** and choose **Stop control**, or choose **Stop control** under **Luma → Mac permissions…** on the Mac. A stop ends its session and its terminals at once, reaches everything that pairing paired, and stays after restarts and updates. A code that a stopped pairing makes gives a stopped one. **Turn on again** on the Mac, or **Turn on control** in the stopped browser with the Mac's password, gives it back. Another device cannot. Unpair to remove all access. A stop or an unpairing reaches only what was paired from version 1.0.3 on.

No code of your own account is made or used while somebody else is watching the Mac's screen. A program on this Mac that can use Luma's dashboard can pair a browser. A browser link counts as yours only when its workspace was verified as yours. On a standard link, who runs the portal can read the access details.

A refusal that the stored data shows stays: a grant made in 1.0.2 and then taken back, or your own screen access turned off.

### Unlock a locked Mac

In the viewer of a browser with full control, a locked Mac shows a password field in place of the picture. Luma types the password on the lock screen and connects. It checks before every character that you are still the user on the screen and that it is still locked. Only a browser can do this, not another computer. Where the keyboard layout has no key for a character of the password, or only a dead key, Luma types nothing and says so. Three wrong tries of one device in 10 minutes, or six in all, make it wait, and so do six starts of one device. Restarting Luma does not clear the wrong tries.

This needs the Mac awake, you logged in there and Accessibility allowed. It cannot work after a restart before the first login, for another user or for a Mac that sleeps.

The password is sealed in the browser for a key that the Mac makes for that one try. The coordinator, its records and the relay carry only the sealed text. **The limit:** the portal serves the page's code. Someone who controls the portal could change that code and read what you type. On a [standard link](portal-accounts.md) they could also swap the keys. A browser-key link stops the swap, not changed page code.

### With a monitor off

An awake machine can run tasks without a screen. For a website, Luma can [read a public page](agent.md#read-a-public-page). To share the actual desktop, keep the machine awake, its desktop unlocked and its display available to the OS.

- **Mac** — Set up [display readiness or a virtual display](../mac/README.md#sharing-with-the-monitor-off) on the Mac before leaving. A trusted connection may light the physical monitor if you opt in. A software monitor is useful when disconnecting a physical one. Check the main display before sharing.
- **Windows** — When approving, you can keep the PC and display awake until sharing ends. Keep the selected window visible.
- **Linux** — Keep the chosen Wayland display active. Luma respects the system’s idle and lock settings.

When a display stops responding, restore the desktop locally, then choose **Request control** again. The viewer can [unlock a Mac](#unlock-a-locked-mac), not a Windows PC or a Linux desktop. Turning off sharing ends access.

### Share a tmux session

To allow access without sharing a screen, select **Constellation → People → Linked account · tmux access → Allow tmux access** on the paired Mac or Linux desktop. This grants the Constellation owner access from the coordinator and its signed-in workspace. They can create and end sessions, read panes and type commands as your user. Turn it off here to disconnect Luma. This grant starts off and is specific to one pairing.

For temporary access, an approved owner screen session on a linked Mac or Linux desktop lets the owner check session names. **Allow tmux attachment** also lets that person use **Advanced → Attach** to view and type in an existing session, including panes outside the shared display. Input can run commands as the desktop user. Avoid secrets.

Agent screen actions are blocked while attached. **Detach** disconnects Luma’s terminal client and leaves screen sharing active. **Stop sharing** ends both. See [terminal controls and access](install.md#attach-to-an-existing-tmux-session).

### Work on screen

With the Mac app active, press **⌘L** to open the Luma panel. Choose **Float** to keep the panel in view. Select **Work on screen · This Mac**, dictate or type a task, then press **Enter** or choose **Review task**. If access is missing, choose **Mac permissions** to check it. Confirm on the Mac and bring the intended window forward during the countdown. Use the native controls to pause or stop.

In the portal or on another desktop, connect to an authorized shared screen with app tasks enabled. Select the Luma mascot and choose **Work on screen**, or [start from Desktops](#run-an-app-task). Check the destination and instruction before pressing **Start task**. Stop sharing before entering private details.

The agent receives the task, app name and ordinary control labels from one foreground window. It can operate supported controls. Handle typing, sign-in, purchases and irreversible actions yourself. The task pauses or stops if the window can no longer be verified.

### Run an app task

Connect as the owner with Agent enabled on the coordinator. Your own pairings have app tasks already. For an approval on the Mac, choose **Allow app tasks**. Bring the app to the front and choose **Hand to Luma**. Try “Switch to week view” in an app with a labeled Week tab.

Luma Intelligence sends your instruction, app name and filtered control labels, roles and selected states to the coordinator’s selected provider. Labels can contain private information. Luma rechecks the foreground window and exact control before pressing an ordinary labeled button. It does not type or click arbitrary coordinates for the model. A different window, uncertain step, repeated action or changed provider can pause or stop the task.

**Screenshot sharing is off for each new task.** When available, **Share desktop screenshots** lets Luma Intelligence send the entire shared display to the named provider at each step, even after you return to chat. Hide sensitive windows and notifications first. The provider connection and model must both accept images. A local model, signed-in CLI or API connection can support different features.

Before choosing **Start task**, check the save option. Opening **Desktop** from an available chat selects that chat by default. Starting from **Desktops** lets you opt into a new chat. **Open chat** shows the saved task, app name, progress and result when available. Screen images and keystrokes stay out of the transcript.

During a visual task, **Screenshots on** above the message box reopens the viewer. **Take over** pauses the task and stops new screenshots going to the provider. Finish the step yourself, then choose **Resume with screenshots** or **Hand back to Luma** in the same window. **End task** stops the task and leaves the desktop connected. Check the result before continuing.

The host and viewer must remain present. The host must approve any other session separately.

### Click a named button

On your Mac, enter `Click “Next”` in Luma to open **Work on screen** with the command filled in. Choose **Review task** and follow the foreground app prompt. Luma looks for one matching ordinary button. If it cannot identify the button, it stops.

In a chat on the coordinator Mac, Luma can also ask to press a button in an app. Check the app and the button on the card before you choose **Approve**. The app has to be in front, and if Luma cannot find that one button it waits instead of pressing.

While viewing an approved shared Mac with agent steps enabled, type `Click “Compose”` or `Click the Compose button` in chat. Luma keeps these screen commands out of chat history. Check the application, the marked position on the main display and any message or recipient. Choose **Run on Mac** once if you intend the action. A completed press confirms input only. Verify the result on screen before continuing.

Luma checks the foreground Mac app with macOS Accessibility. The button title goes directly to the Mac without a model call. The preview marker shows the proposed location. At confirmation the Mac looks up the button again and checks the display, app, window, focus and button identity before pressing it. Switching chats, sending another input, discarding a plan or stopping a session clears the review. Stop a session before changing machines.

Use standard native app windows. Luma declines named presses when the button is ambiguous, obscured or disabled, the app contains web content or secure fields in that window, or the window is a dialog or too complex to verify. Never use remote control for passwords, authentication or permission prompts. If you lose the connection after pressing a button, check the result before retrying.

Use the signed-in workspace in mobile browsers. This version supports one assisted session per coordinator. The viewer has no system audio and, without a direct line, shows still pictures. You can select a trusted Mac pairing for repeat access. Changing the shared display requires a new connection.

## Chat metrics

Choose the **Usage** button (it has no number key) for lifetime totals since tracking began and the recent sessions on your Luma account. Expand the activity in a chat for details about a single run.

Messages in Chat and Agent use the selected model. Luma uses reported provider counts where available and estimates other calls from serialized input and output sizes. Estimates can omit hidden instructions and schema overhead. Apple Intelligence and local Ollama run on the coordinator with no per-call API charge. Configure rates to estimate external fees. Unknown prices are flagged. Hardware, electricity and hosting costs are excluded. See [AI and background chats](ai.md). Session records contain identifiers and counters. Chat titles in the dashboard come from local history. Conversation metrics cover runtime use of Luma only.

## Links that open a screen

| Destination | Example |
| --- | --- |
| Goals, schedules, activity, clipboard or usage | `/goals`, `/schedules`, `/activity`, `/clipboard`, `/usage` |
| Local owner screens | `/workflows`, `/accounts`, `/notes`, `/settings`, `/pair`, `/join`, `/setup`, `/setup/tailscale` |
| Workspace account | App `/account` or `luma://open/account` · Portal `/workspace/account` |
| Desktops | App `/remotes/desktops` · Portal `/workspace/remotes/desktops` |
| Second Mac workspace | `/linked/goals`, `/linked/usage` |
| Install Luma | App `/setup` or `luma://open/install` · Portal `/workspace/install` · Public `/install` |
| Platform downloads | `/install/macos`, `/install/windows`, `/install/linux-x64`, `/install/linux-arm64` |
| Phone setup and AI prompts | `/install/ios`, `/install/android` |
| Expanded setup | `/install/macos/tailscale` or `/install/tailscale` |
| Web portal | `/workspace/notes`, `/workspace/workflows`, `/workspace/advanced`, `/workspace/clipboard` |
| Installed app | `luma://open/advanced`, `luma://open/workflows`, `luma://open/home`, `luma://open/goals`, `luma://open/schedules`, `luma://open/clipboard`, `luma://open/usage`, `luma://open/pair` |

For example, open `luma://open/advanced` on a Mac with Luma installed. It opens Advanced with the app’s current account. It carries no terminal, pairing or chat data. Opening a link never attaches to a terminal. In a browser use `/workspace/advanced` on your portal. Existing links such as `/workspace#advanced` still work. Linux and mobile browsers can use the workspace directly.

Keep the original hub address when sharing a browser path. Browser history, reload and sign-in preserve the requested screen. Windows users opt in under **Settings → Enable links**. App routes are navigation only. Never put a private invitation in a navigation link.

## Direct browser access over Tailscale

The private browser listener accepts its verified numeric Tailscale address and checks the browser origin. The browser session is bound to the account, browser profile and originating Tailscale IP. A new hostname would require explicit host and origin support, plus a new browser invitation. Do not forward the local administrator dashboard.

The simplest private design keeps downloads and control on Tailscale. People allowed to reach TCP 9443 can get packages before signing in. A friendly internal name could come from [MagicDNS](https://tailscale.com/docs/features/magicdns) with an explicit allowed hostname. Tailscale’s [publicly trusted HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) record device names in certificate transparency logs. The current installer uses no public DNS records, no certificate issuance and no [Funnel](https://tailscale.com/docs/features/tailscale-funnel).

## Beam and Luma's browser are gone

Luma no longer drives a browser. A workflow with such a step does not start and names the step. Recordings from Beam stay, and can be read under **Workflows**. If you installed the Beam extension, remove it on your browser's `chrome://extensions` page.
