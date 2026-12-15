# Luma LAN API v1

The Mac dashboard creates a one-use QR/paste string, valid for 5 minutes. Example format `luma://pair?url=https%3A%2F%2F192.168.1.10%3A9044&pin=64lowercasehex&code=randomBase64url`. Query values are percent-encoded. Require HTTPS and compare SHA256 of leaf DER with pin before sending or accepting data, including at pair time. Self-signed local cert, no redirects. Use platform-protected storage for bearer credentials. Clear credentials on 401. All clients use JSON. Errors are {"error":"message"}.

* POST /v1/pair public with {"code":"…","name":"Alice’s phone","platform":"ios","capabilities":["note","timer","open_url","maps","clipboard","reminder"]} (platform ios or android). Returns {"token":"…","deviceId":"…"}.
* Other API calls require Authorization: Bearer <token>. GET /v1/state returns {"self":"id","devices":[{"id":"mac","name":"Mac","platform":"macos","online":true,"capabilities":["note",…]}],"jobs":[Job,…]}. Includes recent jobs to/from caller and active jobs, newest first. Poll every ~3s in foreground. Devices are online for ~12s after last poll. Hub id mac.
* POST /v1/ask {"text":"set a 5 minute timer","target":"id"} returns {"reply":"…","job":Job or null}. Target defaults to self if omitted. Each request produces at most one job. An outgoing job for another device must be approved there. All jobs start as pending for the target. Offer to run even self-targeted pending jobs via a local tap.
* POST /v1/jobs/{id}/resolve {"status":"running"} to claim before execution. Only target may claim a pending job. On successful claim response {"job":Job} execute once, then resolve with {"status":"done","result":"…"} or status failed. To reject pending directly use status declined. Sender can cancel pending via status cancelled. All return {"job":Job}. Never auto-execute, never re-run a running job. Surface handoff to another app honestly.
* POST /v1/unpair {} removes caller and returns {"ok":true}.
* Job shape {"id":"…","from":"id","target":"id","text":"original request","action":"timer","value":"300","summary":"Start a 5 minute timer","status":"pending","result":"","createdAt":"2026-12-15T01:34:22.000Z"}. All fields string. Status pending/running/done/failed/declined/cancelled/expired. Treat unknown fields as optional.
* Allowed phone action values (all strings): note (save text locally in Luma), timer (integer seconds, 1–86400), open_url (https only), maps (search text), clipboard (write text), reminder (title without time via native Reminders, optional for Android). Advertise only supported capabilities. Mac also supports launch, volume, window, shortcut, etc. Examples to send: "open Safari", "set volume to 30%", "tile window left", "note buy milk", "open https://example.com", "map Central Park", "copy hello", "remind me to call Sam".

Visual language: Luma, soft ivory backdrop #F8F8F5, near black ink #222523, saturated deep teal #087F73 accent, hairline warm gray separators, restrained rounded cards, clean system typography. Brand motif is a luminous mint/teal glass orb with a soft light glint. Keep mobile workflow elegant and practical.

## Shared clipboard

GET /v1/state includes clipSync boolean and clips (empty until enabled). POST /v1/clipboard with {"enabled":true} or false toggles only the calling device. Once enabled, POST {"text":"…"} to share 1–1800 characters or {"delete":"id"} for global removal. Response {"ok":true}. Clips have id, text, from and createdAt strings, newest first, maximum 50 for 24 hours. Opted-in devices on a single account share its history. Other accounts cannot read, download or delete those clips. Disabling sync hides history from the device and stops new sharing. Remove old entries explicitly. Desktop automatic capture is separately opt-in.

Windows pairs with platform windows and can advertise any of note, clipboard, timer, open_url, maps, window and launch. Windows launch arguments are Notepad, Calculator, Paint, Explorer, Edge and Settings. Window values are left, right, center or maximize.

## Goal lifecycle

POST `/v1/goals` uses the same bearer identity as requests. The caller owns the goal and is the only client identity that can read or edit it. The Mac app and its browser dashboard share an identity. All goal data is stored on the Mac. Unpairing removes a peer’s goals. GET `/v1/state` returns `goals` and `canThink`. On peers this boolean includes the owner's AI setting on the Mac. On Mac the setting is separate in `profile.intelligence`.

```json
{"op":"create","mode":"routine","target":"mac","brief":"Open Calendar\nSet a 5 minute timer"}
```

Use mode `write` for a writing goal. The hub returns `{"goal": …}`. The returned object has an id, owner, mode, brief, target, createdAt, state, steps, and index. The index counts completed steps. Each step has kind, state, title, detail, and optionally a jobId, target, action, value, or text. The last revision's text is in the `revise` step's detail. Mac writing goals also update a local note.

| Request using `op` and `id` | Starting state | Result |
|---|---|---|
| start | planned | active |
| retry | blocked | active at the failed step |
| cancel | planned, active, blocked, review | cancelled |
| accept | review | complete |
| remove | complete, cancelled | removed |
| retarget, with zero-based index and target | planned Mac routine | updates a compatible destination |
| revise, with brief as feedback | review of a writing goal | starts review and revision again |

Routine creation validates the entire plan before saving. A Mac-originated Mac note or timer may run after plan approval. With explicit user permission, a Mac plan started with `autoRun:true` can also run eligible local actions. The authenticated Mac state lists the eligible actions under `unattended`. Every other action creates a pending target request. The job and its step linkage are persisted together. The next step waits for a successful receipt. Failure, refusal or an unconfirmed result blocks the plan. All steps finishing puts the goal into review. Only the owner can accept it. Remote goals never inherit the local Mac auto-approval path.

POST `/v1/outline` on loopback takes a brief and a target, proposes plain-text commands and returns `commands` and a skipped count. Only validated suggestions pass. It creates no job and grants no permissions. The user can edit the proposed commands before creating a routine.

The Mac can also create a new plan with `op:"fromJob"` and the id of its own completed request. Full round-trip validation of the stored arguments occurs before a plan is saved. A wait step has kind `wait`, a duration in seconds encoded as a string in `value`, and a UTC millisecond timestamp in `until` once started. The hub resumes it after a restart. No OS action or remote approval is required to wait.

Explicit recurring times in chat can produce a planned goal and a timing suggestion. The timing proposal uses the hub’s local zone and includes cadence, optional firstAt and minutes. If needsTime is true the dashboard requests a start time. No schedule is created until the user reviews and submits it. A named-browser command uses action `browse` and a stringified JSON value containing an installed browser and HTTPS URL. The helper rediscovers available apps before launching.

## Storage and operation

A single hub process writes a private JSON file by atomic replacement. Closing a UI has no effect on accepted jobs while the hub stays up. A restart can continue from persisted requests. The worker pauses interrupted text generation for explicit retry. If a request was already claimed, it waits for a receipt and never blindly runs it again. A dropped receipt cannot establish whether an external app finished. A completed step records the action or handoff that was actually observed.


## Accounts and sharing

A hub-managed account has an id, name and role (owner or member). The Mac creates accounts and issues account-specific one-use invitations, one per installation. A successful pair binds that device's own credential to the selected account. Clients never choose their own identity. Old data belongs to the hub owner. Account members see their own devices and any devices explicitly shared with them. Clipboard sync is scoped to the account. Notes and requests on a shared device may of course be visible to people who use that device.

* Tailscale IPv4 addresses in 100.64.0.0/10 (second octet 64–127) are allowed in pairing links along with the existing private addresses. Same certificate pin check. Pairing URI format is unchanged.
* GET /v1/state adds account (an account object), accounts (array of account objects for the household directory), shares (array of {deviceId,accountId,capabilities} for devices belonging to your account). Devices add accountId, accountName and shared (boolean, true if owned by someone else). Visible device capabilities already reflect allowed actions. The Mac may be absent. Choose self as fallback when the selected target is absent. For shared devices show owner name and device name. Every job adds fromAccountName and fromDeviceName strings so the target can see the sender even for one-way shares.
* POST /v1/shares with {deviceId,accountId,capabilities:["timer","note"]} replaces the selected grant. Only the specific device itself can grant access, and the Mac can also manage its own account's devices. Only share supported actions. An empty array revokes the share. Response {ok:true}. A target confirmation is always required. Do not give a member a Mac owner pairing link. Pair into a new account instead.
* POST /v1/accounts on the Mac with {op:"create",name}, {op:"rename",accountId,name}, {op:"remove",accountId}. Member removal disconnects that member's devices. POST /v1/invite accepts an additional accountId. Remote clients do not issue invitations.

## Schedules

GET /v1/state adds schedules (array, scoped to the creating installation). Each schedule is {id, name, goalId, nextAt, lastAt, lastResult, lastGoalId, status, cadence, minutes, timeZone, autoRun}. All strings except integer minutes and boolean autoRun. Timestamps ISO 8601 UTC with milliseconds, empty string if none. status active, paused or finished. cadence once, interval, daily, weekdays or weekly.

POST /v1/schedules with {"op":"create","name":"Morning","goalId":"…","firstAt":"…","cadence":"daily","minutes":0,"timeZone":"Asia/Singapore","autoRun":false} copies an existing owned goal as a template. Supports planned, review or complete goals. FirstAt is ISO8601 UTC with milliseconds, in future. name required up to 60 chars. For interval require 5–10080 minutes. For daily, weekdays or weekly preserve local wall time in the supplied IANA zone. Mobile/Windows always use autoRun false. Show a preview of the actual steps and ask the user before creating. Writing runs automatically. All device actions from peer schedules require review on the receiving device. Mac hub must be running. Jobs already in progress finish even if paused.
POST /v1/schedules {"op":"pause"|"resume"|"remove"|"run","id":"…"} updates it. Missed runs coalesce into one catch-up. Active and blocked runs must be resolved before rerunning. Returns {"ok":true}. Schedule history appears in Goals. The latest 12 runs remain linked to the schedule. The Mac can post `op:"edit"` with id, name, firstAt, cadence, minutes, timeZone and autoRun. Editing keeps the plan and history. Paused schedules stay paused. Finished schedules need a new start and explicit consent to restore unattended execution.

## File and media clips

Enable the existing per-device clipboard sync first. The same pinned HTTPS and Authorization headers apply to all requests. No base64 inside JSON.
* POST /v1/clips with raw binary body (one file, 1 byte to 32 MiB), Content-Type matching file or application/octet-stream, and X-Luma-Filename header containing percent-encoded UTF-8 basename (encode spaces as %20). Response {ok:true,clip:Clip}.
* GET /v1/clips/{id} returns raw attachment bytes to authorized synced devices of the uploader's account only. Never automatically open downloaded files. Reuse the existing POST /v1/clipboard {delete:id} for global deletion within that account.
* GET /v1/state clips array contains normal clips with kind "text" (older clips may have no kind) or {id,from,createdAt,text,kind,name,mime,size}. kind is "image", "video", "audio" or "file". text equals filename as a fallback. size is an integer byte count. All other fields strings. Safe raster images detected from bytes can be previewed. Bound image decoding. Sanitize filenames for local output. Never accept absolute or parent paths. Apply the same 50 item / 24h history plus 256 MiB total file bytes per account. Only explicit user actions for sharing on mobile.

## Browser profiles and installation

The authenticated administrator on loopback can GET `/v1/browser/status` and POST `/v1/browser/access` with `enabled` plus the exact returned numeric origin for activation. The install link is `http://<verified Tailscale IPv4>:9443/install`. GET `/v1/browser/qr` returns a QR image of that link alone. Closing web access removes the network listener. It does not unpair clients. The listener can resume only on the same verified numeric address. Traffic between nodes uses Tailscale encryption. The browser sees HTTP and some secure-context APIs are unavailable.

A separate server on that address exposes the limited web client, the installer and the four allowlisted packages. GET `/releases/manifest.json` returns the available names, platforms, sizes, relative URLs and SHA-256 hashes. These downloads need no account invitation. The browser client obtains a private invitation through the administrator’s POST `/v1/browser/invite` with `accountId`. The code travels in a fragment, is removed by the client and can be redeemed once within five minutes. A browser cannot redeem a native invite or vice versa.

Browser pairing accepts platform `web` as a sender with no machine action capabilities. Clipboard history is a separate opt-in setting. Profile authentication uses a 30-day HttpOnly SameSite=Strict cookie scoped to /v1/ plus the initiating Tailscale IP. The endpoint checks its expected host and requires matching Origin on writes. Sign-out or unpairing withdraws the session. Browser sessions cannot administer the hub. The owner dashboard remains on loopback with a separate authorization mechanism.

## Installed Mac client

A second Mac uses a native invitation. POST `/v1/linked/pair` is available only on that Mac’s local dashboard and takes link and name. It validates the address and certificate fingerprint, announces capabilities and a bounded installed application catalog, then stores a per-installation credential privately. The linked workspace uses `/v1/linked/` for device operations. The receiver checks the displayed action and exact arguments against the pending job, claims it, revalidates, executes locally and reports its receipt. Changed or mismatched arguments cannot trigger an action. Remote clipboard browsing and transfer belong to the linked account. Background capture on the primary dashboard belongs to the local account.

## Saved destinations, usage and screen sessions

A paired browser sends actions to installed machines. POST `/v1/destinations` saves an action and target for the authenticated sender. An empty target clears it. The server checks the current account, allowed actions, target presence and any pinned destination. A share is required for another account. Screen permission is distinct.

POST `/v1/ask` accepts an optional UUID `chatId`. The server derives the account and sender from authentication. `state.metrics` returns that account’s totals and up to 250 recent sessions. Counts persist on the hub. Model usage is an estimate based on the size of serialized inputs and outputs. Local inference has zero external API cost.

POST `/v1/assist` lets a permitted account ask to control the hub’s main display. Every account starts off. A request lasts one minute. Approval occurs locally and lasts up to five minutes. Agent steps need an additional opt-in and plan review. The sender’s identity and current permission are checked on every operation. The service keeps session data, images and inputs out of persistent action history. Receiving clients do not accept screen commands as scheduled jobs.
