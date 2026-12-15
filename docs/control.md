# Control a paired machine

The hub Mac keeps Luma accounts, pairing records and permissions. Joining a Tailscale network grants no Luma account. The [public release](install.md) provides the packages without requiring network access to the Mac. The owner creates a separate one-use invitation for each app or browser profile.

## Choose who can do what

| Permission | Starts as | How to change it |
| --- | --- | --- |
| Request an action on a machine you own | Supported actions available to your account | Pair or unpair the sender. The destination reviews incoming requests. |
| Request an action on someone else’s machine | Off | The owner shares the machine and selects actions for the recipient account. Remove a check or revoke access to withdraw permission. |
| See and control the hub screen | Off for every account, including the owner | On the hub, open **Accounts**, find the requesting account, select **This Mac · Screen control** and choose **Allow requests**. Each session needs separate approval. |
| Agent input on a shared screen | Off for every session | The person at the Mac checks **Also allow reviewed agent steps** when approving. |
| Share clipboard history | Off on each installation | Opt in on each device on the same Luma account. Sharing an action with another account does not share your clipboard history. |

Granting screen control gives someone much broader access than allowing a specific app action. Close private windows before sharing. Do not enter passwords or codes during a session. Turning off screen control prevents future requests from that account and ends its active session. Revoke regular action permissions separately.

## Target a specific destination

Choose an installed device next to the composer, or say “On Studio Mac, open Safari” using a unique paired name. Only installed devices can receive actions. A linked browser is a sender. It can still use clipboard history.

To always send a particular kind of request to one machine, open **Accounts → Saved destinations** on the hub or **Settings → Saved destinations** in the connected browser or linked Mac. Choose the action and destination. For example, route notes to one machine and timers to another. A rule belongs to the sending client. The local Mac dashboard and native hub use the same sender. Each browser profile has its own rules.

If a pinned machine is offline, unpaired or no longer allowed, the request stops. Choose another machine or remove the rule. Naming a conflicting destination also stops the request. Existing reviewed plans and schedules keep their original targets and can be blocked by a new rule. Saving a destination cancels conflicting pending requests. The hub checks permissions again before execution.

## Work together on screen

1. On a paired browser or another Mac’s **Linked workspace**, click the monitor next to the message field or send **Control my Mac**. The request expires after one minute.
2. At the hub, open the native Luma window, choose **Review**, confirm the requesting account and device, and select **Share for 5 minutes**. macOS controls Screen Recording and Accessibility access. If macOS blocks the helper, review the permissions yourself in Privacy & Security. Leave them off if you do not want to share.
3. Use the preview to click, scroll, send a named key or type a short line. **Expand** gives the screen more room. The preview updates about once a second. It covers the main display only.
4. If the owner allowed agent steps, try `Agent: scroll down then press tab` in the same conversation. Luma shows the plan before sending input. Review each step against the preview and choose **Run on Mac** or **Discard**. The planner can use local Apple Intelligence for phrasing when available. It has no visual understanding of the screen. It never receives screenshots. Agent plans support up to six scroll, key or text operations. Pointing is manual.
5. Choose **Stop** at either end or **Stop Sharing** on the Mac. The hub also ends sharing on revocation, expiry, lost contact or an adapter error. Starting another session requires fresh consent.

Only a hub Mac can share its main display in this build. A browser on another device or a linked Mac can control it. Windows, iOS and Android receive their supported app actions and have no live screen-sharing host. Full-screen video, audio, multi-display control and unattended desktop automation are outside this build.

## Chat metrics

Use **Usage** for lifetime totals since tracking began and up to 250 recent sessions on your Luma account. The Mac and web app also show a meter beneath the chat. On Android open **••• → Usage**. On iPhone look on Home. On Windows use the sidebar.

A local command may have no model call. Token counts estimate the UTF-8 size of serialized model requests and responses divided by four. They do not include hidden model instructions or schema overhead. Luma currently runs the model on the Mac, so the per-call API charge is US$0.00. This excludes hardware and electricity. Session records contain identifiers and counters. Chat titles in the dashboard come from local history. Conversation metrics cover runtime use of Luma only.

## Links that open a screen

| Destination | Example |
| --- | --- |
| Goals, schedules, activity, clipboard or usage | `/goals`, `/schedules`, `/activity`, `/clipboard`, `/usage` |
| Local owner screens | `/accounts`, `/notes`, `/settings`, `/pair`, `/join`, `/setup`, `/setup/tailscale` |
| Second Mac workspace | `/linked/goals`, `/linked/usage` |
| Platform downloads | `/install/macos`, `/install/windows`, `/install/android`, `/install/ios` |
| Expanded setup | `/install/ios/tailscale` or `/install/tailscale` |
| Installed app | `luma://open/home`, `luma://open/goals`, `luma://open/schedules`, `luma://open/clipboard`, `luma://open/usage`, `luma://open/pair` |

Keep the original hub address when sharing a browser path. Browser history, reload and sign-in preserve the requested screen. Windows users opt in under **Settings → Enable links**. App routes are navigation only. Never put a private invitation in a navigation link.

## If you want a domain later

The current listener accepts its verified numeric Tailscale address and checks the browser origin. The browser session is bound to the account, browser profile and originating Tailscale IP. A new hostname would require explicit host and origin support, plus a new browser invitation. Do not forward the local administrator dashboard.

The simplest private design keeps downloads and control on Tailscale. People allowed to reach TCP 9443 can get packages before signing in. A friendly internal name could come from [MagicDNS](https://tailscale.com/docs/features/magicdns) with an explicit allowed hostname. Tailscale’s [publicly trusted HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) record device names in certificate transparency logs. The current installer uses no public DNS records, no certificate issuance and no [Funnel](https://tailscale.com/docs/features/tailscale-funnel).
