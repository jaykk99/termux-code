# Android device capabilities

Three phone tools: `device` (full Termux:API surface + intent actions),
`phone` (own number, send SMS, email draft), and `phone_control` (see and
tap inside other apps via adb over the phone's own wireless debugging, no
extra app; tree-first: `ui_tree` labels with tap centers, then `tap_text`
by label, `screenshot` only when the tree is thin). This is actual on-phone
execution, not simulated access. Run `/doctor` for setup state (Termux:API
app + package, storage, adb wireless debugging, chromium) with the exact
fix for each missing piece; `/device` lists installed commands without
claiming permissions.

## One-time setup

1. Install compatible **Termux** and **Termux:API** Android apps from the same
   source (for example F-Droid; avoid mixing incompatible signing keys).
2. In the Termux shell, run `pkg update && pkg install termux-api`.
3. In Android Settings, allow Termux:API the permissions you want it to
   exercise. Contacts, SMS, camera, location and notifications have different
   permission/notification-listener requirements. Some Android versions
   restrict these APIs further.
4. For shared files/photos, run `termux-setup-storage` and grant shared-storage
   access if you want it. This does not remove Android app sandboxing.
5. Run `termux-code`, then `/device` for a command availability report.
   You can use direct commands such as `/device battery`, `/device location`,
   `/device torch on`, `/device photo snapshot.jpg`, or `/device open https://example.com`
   even if the model cannot issue a tool call. Approval prompts are not the
   default: auto-approve is the only mode (see below).
   For multi-step workflows, ask the agent to use
   the `device` tool. Horde workers may ignore the text protocol.

## Automatic setup: adb wireless debugging (phone_control)

No root, no computer, no Shizuku and no app download (Android 11+):

1. On Termux startup and in `/doctor`, setup auto-runs: `pkg install -y
   android-tools` gives adb, then it reads the phone's wireless debugging
   port from `adb mdns services` (and the saved link).
2. The one thing Android forces: turn on Developer options > Wireless
   debugging, then give the pairing code when setup asks. One short line,
   then setup carries on automatically.
3. Setup runs `adb pair <ip>:<pairing-port> <code>`, then `adb connect
   <ip>:<connect-port>` to the phone's own port. The link is saved in
   `~/.termux-code/adb-wireless.json`.
4. After a reboot or Wi-Fi change, startup and `/doctor` reconnect by
   themselves from mDNS or the saved link. No pairing is asked again
   unless Android generated a new pairing identity.

All work runs through `adb shell`: `uiautomator dump` and `screencap` read
the screen, `input tap/text/swipe` act, `am start` opens apps, and
`input keyevent` goes back/home. Presence is not health: the transport is
probed with `id` and must answer as shell `uid=2000` before use.
`phone_control` `status` names unauthorized, offline, or multiple devices
from `adb devices`. The old Shizuku/rish transport stays only as an unused
fallback, off by default (`TERMUX_CODE_PHONE_SHIZUKU=1`).

## Exposed actions

| Action | Result |
| --- | --- |
| `status` | Installed commands + setup fix; permissions not claimed |
| `battery`, `camera_info`, `sensor_list`, `sensor_read`, `volume_get`, `audio_info`, `tts_engines`, `infrared_frequencies`, `usb_list`, `saf_dirs`, `job_pending`, `keystore_list`, `mic_info` | Read-only device state |
| `clipboard_read/write`, `contacts`, `contact_search`, `notifications`, `sms_read`, `call_log`, `saf_ls/stat/read` | Auto-approve-only reads (no confirmation prompt; explicit deny rules still stop a tool; max 20 list items) |
| `location`, `wifi_info`, `wifi_scan`, `cellinfo` | Behind location opt-in gate and auto-approve-only mode (no confirmation prompt) |
| `notify`, `notification_remove`, `notification_channel_create/delete`, `toast`, `speak`, `vibrate`, `torch`, `brightness`, `volume_set`, `wifi_enable`, `wallpaper`, `wake_lock/unlock` | Device output/settings |
| `camera_photo`, `mic_record/stop`, `speech_to_text`, `dialog`, `fingerprint`, `storage_get`, `saf_managedir`, `nfc_read/write`, `usb_request` | Owner-present capture/prompts |
| `download`, `media_player`, `media_scan`, `share_text/file`, `open_file`, `job_schedule`, `keystore_generate`, `infrared_transmit`, `call` | System services |
| `open_url` (http/https/tel/sms/mailto/geo/market/navigation), `dial`, `sms_compose`, `email_compose`, `maps_show/navigate`, `open_app`, `set_alarm`, `set_timer`, `calendar_event` | Intent actions; alarm/timer/calendar/open_app use raw `am` (unverified from app UID, reliable via phone_control) |
| phone_control: `status`, `ui_tree`, `tap_text`, `tap_xy`, `swipe`, `type`, `key`, `open_app`, `list_apps`, `current_app`, `wait_for_text`, `screenshot`, `set_alarm`, `set_timer`, `calendar_event`, `dial`, `settings` (allowlisted toggles: dnd_on/off, rotation_lock/unlock, stay_awake_on/off, wifi_on/off) | See/tap other apps, tree-first |

The existing `phone` tool continues to offer SMS sending, telephony number
lookup and opening email drafts (not automatic email account creation).

Approvals: auto-approve is the only mode, so sensitive actions do
**not** prompt. Only an explicit deny rule you set stops a named tool.
Where a payload is shown in narration it is exact: tap/swipe
coordinates, key name and code, dial number, alarm/calendar title and time,
the setting and its consequence (wifi_off kills wireless debugging, so
adb phone_control drops), and for `notify` both button labels and their
shell commands verbatim, since those run on tap, later, outside the session.
Device commands use fixed executable names and argument arrays rather than a generated shell
string. Camera photos must be named with a simple `.jpg` file inside the
current workspace, and existing files are not overwritten.

## What this does NOT grant

- Other apps' private data stays private; shell identity is not root.
- Banking/password FLAG_SECURE screens screenshot black; biometrics and
  the lock screen need the owner. No credential harvesting, no bypassing
  banking/payment protections, no CAPTCHA defeating.
- It does not download or install any extra phone app or silently grant
  permissions; auto-setup installs only Termux packages and asks for the
  Wireless debugging pairing code that Android requires.
- On devices with Android's background restrictions, a command can be present
  but fail or hang; the integration times it out and reports the failure.
- Changing the LLM does not change Android permissions. A model without
  native function calling may have difficulty emitting valid tool calls.

For project and command-line work, the agent also has workspace-scoped file
tools, approved shell commands, browser tooling and the optional ReconAnything
connector. You can ask it to inspect code, change files, run tests and use
the phone APIs as a multi-step task, but actual results depend on the model,
installed apps and permissions.

Automated tests stub the Android APIs. **Real phone setup and hardware
verification must still be done on the user's own Android device.**
