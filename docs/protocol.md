# Luma device API v1

[Native apps](#operations-of-the-native-apps) · [Pairing](#direct-client-connections) · [Access](#authorization-and-claims) · [Agent](#agent-tasks) · [Clipboard](#shared-clipboard) · [Portal](#encrypted-web-workspace) · [tmux](#tmux-inventory-and-human-input)

## Operations of the native apps

The iPhone, Android and Windows apps, a linked computer's window and a directly paired browser speak these operations. They run on the same engine as the dashboard.

| Operation | Direct HTTPS | Through the portal |
| --- | --- | --- |
| State, including usage in `metrics` | `GET /v1/state` | `state` |
| Send a message | `POST /v1/ask` | `ask` |
| Follow and control a turn | `POST /v1/sessions` | `sessions` |
| Goals and schedules | `POST /v1/goals`, `/v1/schedules` | `goals`, `schedules` |
| Clipboard | `POST /v1/clipboard` | `clipboard`, `clips` |
| Jobs | `POST /v1/jobs/{id}/resolve` | `resolve`, `approve` |

A linked computer uses the same operations under `/v1/linked/`. None of these clients uses the dashboard's `/v1/engine` door, which answers 403 `not_owner` to a paired device. The portal's own pages use the `engine` operation, for the owner and for members.

A request with a valid device token for an operation that does not exist gets HTTP 409 with code `update_needed` and the text `Update Luma on that computer`. It never gets 401, 403 or 404 for that, because a client may drop its pairing at those. 401 means that the token is not valid. State sent to a paired client carries `v1:true`. A linked computer that reads a state without it shows `Update Luma on your main computer`, keeps its link and its data, and sends no write.

## Phone capabilities

Pairing and subsequent phone reports include the supported action list. An owner phone may report `mobileAI: {apple:true}` on iOS or `mobileAI: {gemini:true}` on Android. A positive result and the `ask_ai` capability must both be present for the matching platform. A negative report withdraws model availability. Cross-account grants exclude this capability. Check online state before dispatch.

The phone returns its answer as text. A supported action suggested by that model is a separate request that requires review. Keep a selected phone model bound to its device. If it disappears, ask the user to pick another provider. See [mobile setup](mobile.md) for per-platform actions.

## Live owner requests

A turn that waits for you carries `session.agent.handoff` with `id` and `kind`, which is `approval` or `question`, in state, list and watch results. Send `{op:"status",chatId,turnId}` to the sessions endpoint to get the `message` of that exact turn. Render it as text.

Send `{op:"respond",chatId,turnId,handoffId,decision}` with `answer` and a plain-text `answer` field for a question, or `approve` for an approval. Use `decline` to refuse. Never retry a response automatically. Read the final turn for the outcome. A paired device can answer only a turn that it asked for itself. Other cards are answered on the computer: these requests, and `takeover`, get 409.

Use `{op:"pause"}` or `{op:"stop"}` with the exact `chatId` and `turnId`. `session.agent.canPause` says when a turn can pause.

## Direct client connections

The coordinator dashboard creates a one-use QR/paste string, valid for 5 minutes. Example format `luma://pair?url=https%3A%2F%2F192.168.1.10%3A9044&pin=64lowercasehex&code=randomBase64url`. Query values are percent-encoded. Require HTTPS and compare SHA256 of leaf DER with pin before sending or accepting data, including at pair time. Self-signed local cert, no redirects. Use platform-protected storage for bearer credentials. Clear credentials on 401. All clients use JSON. Errors are {"error":"message"}.

* POST /v1/pair with {"code":"…","name":"Office PC","platform":"windows","capabilities":["note","timer","open_url","maps","clipboard"]}. Native platforms are `macos`, `windows` and `linux`. Returns {"token":"…","deviceId":"…"}.
* Other direct native API calls require the `Authorization: Bearer <token>` header. GET /v1/state returns {"self":"id","devices":[{"id":"mac","name":"Mac","platform":"macos","online":true,"capabilities":["note",…]}],"jobs":[Job,…]}. Includes recent jobs to/from caller and active jobs, newest first. Poll every ~3s in foreground. Devices are online for ~12s after last poll. The coordinator keeps the ID `mac` across platforms. Use its `platform` and `capabilities` fields to identify available actions.
* POST /v1/ask {"chatId":"uuid","turnId":"uuid","text":"set a 5 minute timer","target":"id"} returns {"reply":"…","job":null,"session":…} for a finished turn and {"session":…,"background":true} for one that goes on. `chatId` is required. Target defaults to self if omitted.
* POST /v1/jobs/{id}/resolve {"status":"running"} to claim before execution. Only target may claim a pending job. On successful claim response {"job":Job} execute once, then resolve with {"status":"done","result":"…"} or status failed. To reject pending directly use status declined. Sender can cancel pending via status cancelled. All return {"job":Job}. Follow the authorization rules below and never replay an already claimed job. Surface handoff to another app honestly.
* POST /v1/unpair {} removes caller and returns {"ok":true}.
* Job shape {"id":"…","from":"id","target":"id","text":"original request","action":"timer","value":"300","summary":"Start a 5 minute timer","status":"pending","result":"","createdAt":"2026-12-15T01:34:22.000Z"}. These example fields are strings. Status pending/running/done/failed/declined/cancelled/expired. Treat unknown fields as optional.
* Advertise only supported actions. Arguments use strings. For example, a timer takes seconds and a note takes text. The receiving device checks each request against its capabilities.

## Authorization and claims

The coordinator derives the sender and account from the authenticated device. A supported, matched, direct request on the same account may run immediately. In regular chat, a local dashboard’s direct requests on its own coordinator still require approval. Interactive Agent turns may also run validated app launches, timers, volume changes and window controls on eligible owner machines. Shared actions require a grant and individual review. Apple Shortcuts always require review. Screen control has a separate session protocol.

A newly authorized remote job carries `accountRun:true`, `fromAccountId` and a one-minute `approvedUntil` deadline in Unix milliseconds. Only the coordinator issues these fields. A receiving client checks the following before automatic execution.

1. Verify that the job is pending, targets this device and matches the authenticated account. Check the receiving device’s allowed actions and the sender’s account when the sender is listed. A browser sender may be absent from the device list.
2. Require a fresh, bounded deadline and validate the action and exact arguments against the local implementation. The coordinator’s `state.unattended` lists eligible routine actions. Explicit single commands can also request supported clipboard writes and reminders.
3. Record the attempt before claiming. Recheck the returned job ID, sender, account, target, authorization, status, deadline, action and value against the preview. Only execute an unchanged claim in `running` state. Send a single honest receipt and leave uncertain actions for inspection.

A device action in a turn follows the sender's saved destination. A turn that would use another machine is refused with the saved machine's name. Without a saved destination or a machine chosen in the request, a machine near its reserve is refused once, naming it and one with room, so that the person answers in the chat.

A restart clears pending automatic approvals. An expired approval leaves the job available for manual review. A pending request expires after 24 hours. A running job without a receipt fails after five minutes. Never infer completion from a lost response.

## Agent tasks

A desktop hosting owner goals polls over its existing authenticated pairing. Each delivery has a unique ID and is sent once. The host resolves provider settings locally. It returns a text receipt and usage counters. Disconnecting or losing the lease stops the outstanding run. Work already performed can persist.

See the [Agent guide](agent.md) for setup and examples. The coordinator authenticates every call. `state.agent` is sent to the coordinator's own screen and the owner's signed-in browser, and is null for other clients. Treat a null object or `enabled:false` as unavailable. It contains `canConfigure`, `canSchedule`, `visualWorkflows`, `enabled`, `startInAgent`, `runRevision` and, when a provider is chosen, its `name` and `external`. Show the provider and external-processing notice before sending.

### MCP servers

The pages set these up under **Luma intelligence → MCP servers**, through the engine door (`/v1/engine` on the coordinator, the `engine` operation in the portal). `providers.list` names each server by `id` and `name`, never its address. A member gets only the name, model and readiness of providers on ticked machines and can choose one for their own chats.

| Entry | Input and behavior |
| --- | --- |
| `providers.connector.add` | `name`, `endpoint` and `consent:true`. Up to six servers. In the app on the coordinator only. |
| `providers.connector.tools` | `id`. Lists the server's eligible tools, each with `allowed`. |
| `providers.connector.allow` | `id` and `tools`, the whole choice for that server. App or portal. |
| `providers.connector.remove` | `id`. Revokes that server's tools. In the app on the coordinator only. |

Local MCP uses Streamable HTTP POST with JSON-RPC 2.0 and JSON or SSE responses. Endpoints require HTTP on `127.0.0.1`, `localhost` or `[::1]`, port 1024–65535, without credentials, queries, fragments or redirects. Luma negotiates a supported version and lists up to 24 eligible tools across up to four pages per server. Each tool must declare `readOnlyHint:true`, omit a destructive hint or set it false, and use an object schema with at most 12 flat string, number, integer or boolean fields. Treat the server as trusted code. Luma checks argument types, required fields, enums and string lengths before calling. It lists tools again at invocation and checks a fingerprint covering the registration, endpoint, tool name, description, annotations and input schema. A changed tool requires new approval. Luma caps responses at 256 KiB and tool text at 4,500 characters.

### Submit and recover a turn

Send free text to `/v1/ask`. Use fresh UUIDs for a new chat and turn, and add `background:true` to get an answer at once. The encrypted sync operation is `ask`. A turn can add `attachments` with `luma:true`. Send the `runRevision` from `state.agent` as `agentRevision`: a change in who would read the request is then refused with 409. A chat with a running turn refuses a second one. To replace it, send `steer:true` with `previousTurnId` and a fresh `turnId`.

```json
{
  "chatId": "75d157ec-7cdf-44c1-ada1-07990019deec",
  "turnId": "b86f1ac7-4b42-4842-8aa0-615fe8664efd",
  "target": "mac",
  "background": true,
  "text": "Set a 5 minute timer"
}
```

Use `state.chatSessions` for progress and POST `/v1/sessions` with `op:"status"`, `chatId` and `turnId` for a specific turn. A session includes `agent.provider` (display name, when known), `agent.rounds`, `agent.stepCount`, `agent.steps` and `agent.serial`. Steps contain `title`, `detail`, `state` (`running`, `done` or `failed`) and an optional `target`. Request the exact status before displaying an older turn.

For a turn advertising `agent.live`, a client can send `{"op":"watch","chatId":"…","turnId":"…","after":0}` to the same sessions endpoint. Start at zero and use the returned `cursor` on the next read. A response includes the authorized session summary, up to 32 progress events, the cursor and `ended`. A current read waits up to nine seconds. Progress events hold labels of the coordinator and never the answer. Discard packets for the wrong conversation, turn or account. Use the status request for the authoritative final reply.

The owner dashboard can POST an empty JSON object to `/v1/jobs/{id}/approve` for a different machine when the original outgoing request has `canReview`. The portal uses its encrypted approve operation. Neither accepts replacement arguments. A successful handoff still needs a receipt.

A retry must keep the sender, `chatId`, `turnId` and text. The same turn ID with other text returns 409.

### Read a chat file

The pages read a file of a chat through the `chats.artefact` entry of the engine door, for the owner only, and offer **Download** and, for text, **Copy**. The Mac app saves a chat file only as text of up to 64 KiB and points to a browser for the rest. The phone and Windows operations do not read chat files.

A paired owner phone can advertise `phoneScreen:true`. A native task panel uses the `sessions` operation with `phoneFrame` and its claimed job ID. A separate `requestPhoneScreen` in the originating chat creates an expiring request. Only the target phone can send `phoneScreen` frames with that request ID and a fixed app or screen scope. Either side can stop. Only the originating viewer can read `phonePreview` for that job and turn. Frames stay in memory and expire after 12 seconds without a new frame.

## Shared clipboard

Direct GET `/v1/state` includes `clipSync`, `clipRetentionDays`, `clipRevision` and `clips`. Synced devices see up to 50 clips per page, newest first, with `id`, `text`, `from` and `createdAt` strings. When `clipCursor` is present, POST `/v1/clipboard` with `{"before":"<clipCursor>"}` for the next page. Restart at the first page on a revision change or HTTP 409. Each account has its own history, even when devices are shared.

* POST `/v1/clipboard` with `{"enabled":true}` or `{"enabled":false}` to change sync on the calling device. Turning it off hides history there and stops new sharing. Already shared copies remain until deletion or expiry. New direct desktop pairings enable sync by default unless explicitly declined. Supported Mac and Windows clients can capture future copies, including copies delivered to the active clipboard by OS sync. Respect local exclusions and skip pre-existing clipboard contents. Browsers never monitor the clipboard.
* With sync enabled, send `{"text":"…"}` to share 1–1800 characters or `{"delete":"id"}` to delete an item across the account. Settings, share and delete requests return `{"ok":true}`.
* Installed desktops can set account-wide `retentionDays` to 7, 30, 90 (default) or 0 (no age limit). Confirm before shortening retention because older clips expire immediately. Only the coordinator’s own settings request can include `auto` and `autoMedia` for local capture.

Windows pairs with platform windows and can advertise any of note, clipboard, timer, open_url, maps, window and launch. Windows launch arguments are Notepad, Calculator, Paint, Explorer, Edge and Settings. Window values are left, right, center or maximize.

## Goal lifecycle

POST `/v1/goals` uses the same bearer identity as requests. The coordinator's own screens and the owner's signed-in browser make goals and schedules in their pages, so `create` and `fromJob` answer 409 to them. `createAgent` answers 409 `update_needed`. The caller owns the goal and is the only client identity that can read or edit it. The local app and coordinator dashboard share an identity. The coordinator stores goal data. Unpairing removes a peer’s goals. GET `/v1/state` returns `goals` and `canThink`. On peers this boolean includes the owner’s AI setting. The dashboard also checks `profile.intelligence`.

```json
{"op":"create","mode":"routine","target":"mac","brief":"Open Calendar\nSet a 5 minute timer"}
```

Use mode `write` for a writing goal. The hub returns `{"goal": …}`. The returned object has an id, owner, mode, brief, target, createdAt, state, steps, and index. The index counts completed steps. Each step has kind, state, title, detail, and optionally a jobId, target, action, value, or text. The last revision's text is in the `revise` step's detail. Writing goals created locally on the coordinator also update a Luma note.

| Request using `op` and `id` | Starting state | Result |
|---|---|---|
| start | planned | active |
| retry | blocked | active at the failed step |
| cancel | planned, active, blocked, review | cancelled |
| accept | review | complete |
| remove | complete, cancelled | removed |
| retarget, with zero-based index and target | planned routine owned by the caller | updates a compatible destination |
| revise, with brief as feedback | review of a writing goal | starts review and revision again |

Routine creation validates every step before saving. The creator can retarget compatible action steps before starting. For `op:"start"`, omitting `autoRun` enables automatic execution for an eligible routine. An explicit `false` preserves review. A request for `true` requires every action to match its typed command, belong to `state.unattended` and target a capable machine on the same account. Wait steps are allowed. Clients can check `state.canAutoRun` before showing this option.

The coordinator persists the job and step linkage together and waits for a receipt before the next step. A failure, refusal or unconfirmed result blocks the plan. A finished goal enters review. Only its creator can accept it.

POST `/v1/outline` on loopback takes a brief and a target, proposes plain-text commands and returns `commands` and a skipped count. Only validated suggestions pass. It creates no job and grants no permissions. The user can edit the proposed commands before creating a routine.

A sender can also create a new plan with `op:"fromJob"` and the id of its own completed request. Full round-trip validation of the stored arguments occurs before a plan is saved. A wait step has kind `wait`, a duration in seconds encoded as a string in `value`, and a UTC millisecond timestamp in `until` once started. The hub resumes it after a restart. No OS action or remote approval is required to wait.

A named-browser command uses action `browse` and a stringified JSON value containing an installed browser and HTTPS URL. The helper rediscovers available apps before launching.

## Storage and operation

A single hub process writes a private JSON file by atomic replacement. Closing a UI has no effect on accepted jobs while the hub stays up. A restart can continue from persisted requests. The worker pauses interrupted text generation for explicit retry. If a request was already claimed, it waits for a receipt and never blindly runs it again. A dropped receipt cannot establish whether an external app finished. A completed step records the action or handoff that was actually observed.


## Accounts and sharing

A hub-managed account has an id, name and role (owner or member). The coordinator creates accounts and issues account-specific one-use invitations, one per installation. A successful pair binds that device's own credential to the selected account. Clients never choose their own identity. Old data belongs to the hub owner. Account members see their own devices and any devices explicitly shared with them. Clipboard sync is scoped to the account. Notes and requests on a shared device may of course be visible to people who use that device.

* Tailscale IPv4 addresses in 100.64.0.0/10 (second octet 64–127) are allowed in pairing links along with the existing private addresses. Same certificate pin check. Pairing URI format is unchanged.
* GET /v1/state adds account (an account object), accounts (array of account objects for the household directory), shares (array of {deviceId,accountId,capabilities} for devices belonging to your account). Devices add accountId, accountName and shared (boolean, true if owned by someone else). Visible device capabilities already reflect allowed actions. The Mac may be absent. Choose self as fallback when the selected target is absent. For shared devices show owner name and device name. Every job adds fromAccountName and fromDeviceName strings so the target can see the sender even for one-way shares.
* POST /v1/shares with {deviceId,accountId,capabilities:["timer","note"]} replaces the selected grant. A device can grant access to itself. The coordinator can also manage its own account’s devices. Only share supported actions. An empty array revokes the share. Response {ok:true}. Cross-account requests always require approval on the target. Create a separate account for each member.
* People are invited by email. POST /v1/people on the local coordinator, or the encrypted `people` operation from the owner portal, takes `{op:"invite",email,machines:[deviceId],level:"off"|"view"|"edit",screen}` and answers `{id,sent:true}` or `{id,sent:false,link,reason}` with reason `off`, `soon`, `day`, `busy` or `failed`. `resend` takes `id` and answers the same. `access` takes `id` and any of `on`, `machines`, `level` and `screen`. `remove` takes `id` and also cancels an invitation. Both answer `{ok:true}`. Members, connected programs and agents cannot call them.
* For the owner, state() accounts carry `email`, `access: {on, level}` and, while invited, `invited: {expires}`; `linked` says whether a member has a browser linked, and a member from before invitations has no `access`. A member’s own `account` carries `access: {level}` and `owner`, the owner’s name. A member is not shown people who have not joined. A member whose access is off gets 403 with `code: "access_off"`. An invitation opened from another address gets 403 with `code: "wrong_account"` and stays valid.
* The engine door takes an optional `of: "owner"` from a member. With level view it reads the owner’s notes, workflows, goals and schedules. With edit it also changes them. Every other entry is refused.
* POST /v1/accounts on the local coordinator with {op:"create",name}, {op:"rename",accountId,name}, {op:"remove",accountId}. Member removal disconnects that member's devices. POST /v1/invite accepts an additional accountId. Remote clients do not issue invitations.

## Schedules

GET /v1/state adds schedules (array, scoped to the creating installation). Each schedule is {id, name, goalId, nextAt, lastAt, lastResult, lastGoalId, status, cadence, minutes, timeZone, autoRun}. All strings except integer minutes and boolean autoRun. Timestamps ISO 8601 UTC with milliseconds, empty string if none. status active, paused or finished. cadence once, interval, daily, weekdays or weekly.

The schedule status describes its cadence. For current work, look for an active or blocked goal with a matching `scheduleId`, falling back to `lastGoalId` if there is none. A previously reviewed draft may be active again. An entry in `history` has a goal `id`, an actual start `at` and a `result`. Newly started runs add either `manual: true` or `scheduledAt`. An optional `skippedAt` records the first missed due time in the latest batch skipped because this run was still active or blocked.

POST /v1/schedules with {"op":"create","name":"Morning","goalId":"…","firstAt":"…","cadence":"daily","minutes":0,"timeZone":"Asia/Singapore","autoRun":false} copies an existing owned goal as a template. Supports planned, review or complete goals. FirstAt is ISO8601 UTC with milliseconds, in future. name required up to 60 chars. For interval require 5–10080 minutes. For daily, weekdays or weekly preserve local wall time in the supplied IANA zone. Show a preview and ask the user before creating. Writing runs automatically. For routines the same eligibility rules apply as for starting a goal. Mobile and Windows clients omit `autoRun` when creating a schedule. Keep the coordinator running. Jobs already in progress finish even if paused.
POST /v1/schedules {"op":"pause"|"resume"|"remove"|"run","id":"…"} updates it. Missed runs coalesce into one catch-up. Active and blocked runs must be resolved before rerunning. Returns {"ok":true}. Schedule history appears in Goals. The latest 12 runs remain linked to the schedule. The creating installation can post `op:"edit"` with id, name, firstAt, cadence, minutes, timeZone and autoRun. Editing keeps the plan and history. Paused schedules stay paused. A finished schedule needs a new future start. Omitting `autoRun` on edit preserves the existing choice.

## File and media clips

Enable clipboard sync on the device first. Direct native transfers use pinned HTTPS, the usual Authorization header and raw binary bodies. Each account can store up to 256 MiB of attachments across all history pages and retention periods.
* POST /v1/clips with raw binary body (one file, 1 byte to 32 MiB), Content-Type matching file or application/octet-stream, and X-Luma-Filename header containing percent-encoded UTF-8 basename (encode spaces as %20). Response {ok:true,clip:Clip}.
* GET /v1/clips/{id} returns raw attachment bytes to authorized synced devices of the uploader's account only. Never automatically open downloaded files. Reuse the existing POST /v1/clipboard {delete:id} for global deletion within that account.
* GET /v1/state clips array contains normal clips with kind "text" (older clips may have no kind) or {id,from,createdAt,text,kind,name,mime,size}. kind is "image", "video", "audio" or "file". text equals filename as a fallback. size is an integer byte count. All other fields strings. Safe raster images detected from bytes can be previewed. Bound image decoding. Sanitize filenames for local output. Never accept absolute or parent paths. Only explicit user actions for sharing on mobile.

## Encrypted web workspace

Workspace clients may compare the `v` query on the loaded module with `X-Luma-Revision` on a verified session GET. Each is a 16-character lowercase hexadecimal digest prefix of public assets. Ignore absent, malformed or out-of-order values. A mismatch offers a fresh tab at `/workspace`. Never copy unsent messages, pairing parameters or account credentials into that URL.

The [portal account](portal-accounts.md) links one verified identity to a browser pairing. Encrypted tasks relay requests to the coordinator. The ordinary browser sync state omits clips and includes the most recent 18 jobs plus active requests. The coordinator applies account, capability and approval checks to each operation.

* The encrypted `clips` operation is read-only for linked portal browsers. With `op:"list"`, it returns `enabled` and up to 50 clips from installed devices in the same account that currently have sync enabled. Pass the returned `clipCursor` as `before` to load older clips. With `op:"read"`, supply the attachment `id` and byte `offset`. The coordinator rechecks access and returns up to 384 KiB of base64url-encoded binary per chunk. Verify the assembled file’s SHA-256 against `fingerprint` before preview or download.
* Linked desktop clients with `clipSyncV1:true` can send `op:"set"` with `enabled` or `retentionDays`. Once synced, they can also list and read clips, share text with `op:"share"` and `text`, and delete a clip with `op:"delete"` and `id`. Desktop attachment uploads require a direct connection.
* Native iOS and Android pairings use the encrypted `clipboard` operation. When `clipSyncV1` is present, send exactly one of `enabled`, `text` or `delete`. An enabled phone’s state contains the latest 50 visible clips, limited to 128 KiB of metadata and text. Automatic capture preferences stay on the phone.
* With `clipFilesV1`, send `op:"begin"` with a filename in `name`, `mime` and byte `size`. Use the returned `id` for sequential `op:"write"` requests with the expected byte `offset` and up to 384 KiB of unpadded base64url-encoded `bytes`. Only writes use the native `clipFile` relay envelope. The final reply includes the saved clip. Check its SHA-256. Use `op:"cancel"` with the upload ID to discard a partial file. Incomplete transfers expire after two minutes without progress. For `op:"read"`, use the published clip ID and offset. Verify the complete file before use.
* The `organizer` operation selects the notebook from the authenticated pairing. Members use their own notebook. The owner’s notebook is reached through `of: "owner"` on the engine door. Timers and the host’s writing provider remain owner-only. Use `list` for pages of ten notes and timers, or `create`, `edit` and `remove` for a specific `kind` of `notes` or `timers`. Edits and removals require the current `id` and `version`. A stale version returns 409. Restarting a timer gives it a new ID.
* The web-only `catalog` request returns application names and browser names for an online machine on the requesting account that allows those actions. A grant to a different account excludes the catalog. Web `approve` requires the original sender, a pending job ID with an empty body, an online eligible destination in the same account and the current routing rule. It dispatches the saved action once. It cannot change parameters, approve a Shortcut or start a screen session.
* The browser can request screen assistance on eligible Macs with separate local consent.

### Efficient refresh and recovery

Linked web clients opt into incremental `state` responses with `snapshotV1: {}`. Save the returned tags in memory with their exact sections and send those tags back on the next request. The coordinator builds the authorized view for each request. An unchanged, tagged section may be omitted from the response. Only `jobs`, `goals`, `schedules`, `workflows`, `chatSessions`, `metrics` and, with `linkedWorkV1`, `linkedWork` qualify. The browser uses the base captured by that request and rejects an unknown reference, account or pairing. Clear the base on access loss. A full snapshot is the default.

A client that supports streaming decompression can also send `gzipV1: true`. The coordinator can compress a large changed snapshot before encryption. After authenticating the envelope, decode `gzipV1` as base64url, gunzip it to exactly `size` bytes and parse the UTF-8 JSON. Reject invalid sizes and output exceeding 24 MiB. The relay still enforces its encrypted response size limit. Very large or poorly compressible histories may require a direct connection.

For encrypted browser history, `transcript` can send the current `revision` and the lowercase hex SHA-256 `baseHash` of the encoded ciphertext. The portal checks the grant first. When both values match, it returns the revision, hash and `unchanged: true`. A conditional `saveTranscript` supplies that base plus the new encrypted box. On a 409, reload the transcript and merge by stable IDs before retrying.

Status requests can finish while a model is working. After losing a chat acknowledgement, look up the same `chatId` and `turnId` before retrying. Never assign a new turn ID to a retry. A turn ID that was cleared or forgotten is refused with 409 for good.

## Pairing by a code

One side shows a 24-character code, the other takes it. PIN, secret and verifier are HMACs of the code under `luma.pair.v1:`; the challenge is the SHA-256 of the verifier. The portal ops are `offerPair`, `lookPair`, `takePair`, `waitPair` and `cancelPair`, for a signed-in browser or a registered computer. A refusal of these ops is HTTP 409 with a `code`: `other_browser`, `update_needed`, `no_account` or `no_proof`. `createJoin` and `joinMac` let one computer make an invitation that only the computer with its key can redeem, between two Macs. `near` reports that a device is open and returns the devices of the same account that are not paired; the portal holds it in memory for 150 seconds.

A paired browser drives its Mac's codes with the encrypted `devicePairing` operation: `show`, `type`, `stop`, and `unpair` for the device its own code just paired. The dashboard on the same computer uses POST `/v1/pairing` with `show`, `type`, `confirm`, `status`, `cancel` and `notNow`.

## Browser profiles and installation

The authenticated administrator on loopback can GET `/v1/browser/status` and POST `/v1/browser/access` with `enabled` plus the exact returned numeric origin for activation. The install link is `http://<verified Tailscale IPv4>:9443/install`. GET `/v1/browser/qr` returns a QR image of that link alone. Closing web access removes the network listener. It does not unpair clients. The listener can resume only on the same verified numeric address. Traffic between nodes uses Tailscale encryption. The browser sees HTTP and some secure-context APIs are unavailable.

A separate server on that address exposes the limited web client, the installer and two private ZIP packages for macOS and Windows. Linux downloads use public GitHub releases. GET `/releases/manifest.json` returns the available private package names, platforms, sizes, relative URLs and SHA-256 hashes. These downloads need no account invitation. The browser client obtains a private invitation through the administrator’s POST `/v1/browser/invite` with `accountId`. The code travels in a fragment, is removed by the client and can be redeemed once within five minutes. A browser cannot redeem a native invite or vice versa.

Browser pairing accepts platform `web` as a sender with no machine action capabilities. Clipboard history is a separate opt-in setting. Profile authentication uses a 30-day HttpOnly SameSite=Strict cookie scoped to /v1/ plus the initiating Tailscale IP. The endpoint checks its expected host and requires matching Origin on writes. Sign-out or unpairing withdraws the session. Browser sessions cannot administer the hub. The owner dashboard remains on loopback with a separate authorization mechanism.

## Installed Mac client

A second Mac uses a native invitation. POST `/v1/linked/pair` is available only on that Mac’s local dashboard and takes link and name. It validates the address and certificate fingerprint, announces capabilities and a bounded installed application catalog, then stores a per-installation credential privately. The linked workspace uses `/v1/linked/` for device operations. The receiver checks the displayed action and exact arguments against the pending job, claims it, revalidates, executes locally and reports its receipt. Changed or mismatched arguments cannot trigger an action. Remote clipboard browsing and transfer belong to the linked account. Background capture on the primary dashboard belongs to the local account.

## Saved destinations, usage and screen sessions

A paired browser sends actions to installed machines. POST `/v1/destinations` saves an action and target for the authenticated sender. An empty target clears it. The server checks the current account, allowed actions, target presence and any pinned destination. A share is required for another account. Screen permission is distinct.

POST `/v1/ask` accepts an optional UUID `chatId`. The server derives the account and sender from authentication. `state.metrics` returns that account’s totals and up to 250 recent sessions. Counts persist on the hub. Reported provider token counts take precedence when available. External calls without a price are counted in `unpriced`. The numeric `cost` is the known USD subtotal. `reportedCosts` counts provider price reports and `reportedUSD` is the portion of that subtotal they supplied. A missing field means unknown. For the latest retained turn use `session.usage` for Chat or `session.agent.usage` for Agent. Neither should be added to the conversation total. Refreshing a stopped turn may return updated counters as outstanding requests finish. Other counts are estimates based on serialized input and output sizes. Local inference has zero external API cost.

`metrics.actors` groups all-time usage by Luma, machine agents, delegated tasks, other AI work and earlier usage. Each session’s optional `work` array groups recent calls by role, task type, destination, AI host, provider and settings. The server resolves `target` and `host` to machine names visible to the caller. `parentChatId` is available only to the original sender. A delegated session counts separately from its parent. These breakdowns are already included in account totals.

Paired agents report cumulative counters on progress updates and completion. The coordinator records each positive change once per task. A missing report cannot establish zero usage.

Clients with `state.chatSessions` can submit a UUID `chatId`, unique UUID `turnId`, `background:true`, message `text` and a machine `target` to `/v1/ask`. Short requests return their result and session immediately. A background acknowledgment contains the session. Match by sender, chat and turn. Reuse the exact ID to recover a retained turn, never to submit another instruction.

POST `/v1/sessions` with `op:"status"`, `chatId` and `turnId` for a summary and any result. The states are running, waiting, complete, stopped and failed. Use `op:"stop"` with both IDs to abort generation and withdraw queued work. To replace current instructions send a new ask with `steer:true`, `previousTurnId` and a fresh `turnId`. Stale updates are rejected. An action already running may still complete. Use `op:"forget"` with a chat ID to drop inactive conversation memory. The sync operations are `ask` and `sessions`. Relay encryption and existing pairing checks apply.

The coordinator and its single linked owner workspace can work on each other's turns. Send `linked:true` with `status`, `stop` or `respond` and the exact `chatId` and `turnId`. A linked status returns `linkedControl:true`. To steer, send an ask on the same `chatId` with `steer:true`, the exact `previousTurnId` and a fresh `turnId`. The new turn belongs to the requester. `state.linkedWork` lists the other side's work.

POST `/v1/intelligence` on the coordinator dashboard accepts `op:"list"` to query locally installed Ollama models. With `op:"set"`, supply `model` and `enabled`. An empty model clears the selection. Apple Intelligence is optional on supported Macs and requires an explicit selection. All clients can check `state.intelligence`. For other providers, the local settings API also accepts `op:"describe"` and `op:"remove"`. Pass `provider` as openai, anthropic, gemini, xai or ollama-custom, with an API key and an endpoint only for custom Ollama. Saving a remote model requires `consent:true`. Optional rates are USD per million tokens for input, output, cached and cacheWrite. See [the model guide](ai.md) for connection rules. These operations are unavailable to paired clients, including browsers.

When polling `frame`, the viewer may echo the random `frameTag` of the last displayed frame on this session. An unchanged reply includes `unchanged:true` with the matching tag and no image. Drop the tag when the image or session is lost. Treat a mismatch as stale and request a new frame. This optimization does not authorize a request or eliminate local capture.

POST `/v1/assist` lets a permitted account ask to control the hub’s main display. Every account starts off. A request lasts one minute. Approval occurs locally. Active sharing continues while the host and viewer stay connected and authorized. An unanswered host heartbeat ends sharing after nine seconds, a missing viewer after fifteen. An authorized viewer on another workspace page can issue a scoped `heartbeat` without receiving an image. Returning to the viewer requires a fresh frame for input. Agent steps need an additional opt-in and plan review. The sender’s identity and current permission are checked on every operation. The service keeps session data, images and inputs out of persistent action history. Receiving clients do not accept screen commands as scheduled jobs. A named button review includes a normalized preview marker. The signature that binds a button to its window stays on the coordinator. The requester must use the original plan, session and chat within 30 seconds. Discarding a review invalidates that specific plan.

For an approved desktop app task, `session.vision:true` advertises a provider connection that accepts images. Display `visionName` when offering screenshot sharing. Only send `vision:true` on `goal` after an explicit choice for that task. A running visual task can send the entire shared screen with each decision, including when the viewer is closed. `takeover` pauses those requests. Indicate screenshot sharing before `resumeGoal`. The coordinator still validates the foreground window and control before pressing a button. Manual handoffs, named button commands and phone previews do not accept this option.

## tmux inventory and human input

In owner chats, the model can request counts from the selected Mac or Linux desktop or create one empty session with an optional name. Luma checks the sender and destination grants before acting. Neither operation accepts terminal input. **Advanced** in the local dashboard uses POST `/v1/inventory`. The linked owner portal uses the encrypted `inventory` operation. Supply `target` and `countOnly:false` for totals and up to 48 verified names. Use `countOnly:true` for totals alone. A linked desktop requires either a direct terminal grant or `sessionId` for an active approved screen session with that sender.

On supported hosts, an eligible list entry includes a short-lived opaque `ref`. The local owner uses POST `/v1/terminal` outside screen sharing. The linked owner portal uses `workspaceTerminal` with a per-view `client` UUID. Paired desktops with explicit **Linked account · tmux access** advertise `terminalDirect`. They use the authenticated outbound connection without screen capture. Create and end sessions through POST `/v1/session-manage` or `workspaceTerminal` with `op:sessionManage`. Send `action:create` with an optional `name` or `action:kill` with a current `ref`.

Viewers using temporary screen grants need an active screen session with `terminalV1` and `terminalInline` enabled. They use `/v1/assist` or the portal’s encrypted `assist` operation and include that session’s `id`. Each operation requires `target` and `ref`.

- `terminalAttach` joins one existing session. `terminalDetach` disconnects only Luma’s client.
- `terminalFrame` returns the active pane’s plain text and cursor, capped at 512 columns, 256 rows and 12 KiB of JSON. A clipped view sets `clipped:true`.
- `terminalInput` requires `input` with the displayed `pane` and either a supported `key` or a printable `text` fragment up to 512 UTF-8 bytes. Adjacent characters can share a packet. Enter, Return and other named keys are sent separately. The relay and client validate the same key set, including navigation, F1–F12, Backtab, Control and Meta combinations. A pane change or synchronized input blocks typing. Never replay uncertain input. Refresh the view first.

These controls are for a human viewer. They are unavailable to Agent and scheduled tasks. See [access and interaction](install.md#attach-to-an-existing-tmux-session).
