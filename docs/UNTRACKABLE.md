# Untrackable mode

Nothing identifying leaves the phone directly. Providers and sites see
only the proxy/Tor exit IP and a generic random device identity that is
fresh each session and steady within it. The phone never shows up as
running Termux, and its real IP never comes back to it.

```
/untrackable on        fail-closed proxy/Tor routing + random device identity
/untrackable off
/untrackable status    route, identity, honest limits, Tor setup
```

Also: `--untrackable`, config `"untrackable": true`, or
`TERMUX_CODE_UNTRACKABLE=1`.

## Tor setup (Termux): same session, no separate terminal

```
pkg install tor   (once)
/untrackable on
```

That is all. termux-code starts Tor itself as a child of the same
session, on a free loopback SOCKS port with a private temp data
directory, narrates bootstrap, and routes through it fail-closed
the whole time: a covered call during bootstrap stops instead of
going direct. If Tor dies mid-session it is narrated, calls stop
fail-closed, and Tor respawns once on the same port. `/untrackable
off` and session exit stop the Tor termux-code started. A Tor that
was already running is reused and never stopped by termux-code.
Untrackable persisted on auto-starts Tor at startup the same way,
before any covered call.

`socks5h` resolves DNS through Tor too, so there is no local DNS
leak. Or supply any proxy you control; a user-supplied proxy always
wins and Tor is not started:
`/proxy set http://user:pass@your-proxy-host:8080`.
`socks5://` (no h) resolves DNS locally outside require/untrackable
mode; in untrackable mode DNS always goes through the proxy.

If the `tor` binary is missing, one plain line names the install
command and covered calls stay stopped. It never fakes it.

## ReconAnything in the same session

Same rule: when a recon call needs the full backend, termux-code
installs it from git if needed and starts it as a child of this
session, waits for health, and stops it on exit. No separate
terminal, no detached orphan. A backend already running is reused
and never stopped by termux-code. The local forward proxy is a
session child the same way. `/untrackable status` and `/doctor`
show all three in one block.

In untrackable mode, scans on the local backend refuse plainly:
its plugins resolve DNS and open sockets directly, and proxy env
only covers httpx-style traffic, so routing them through Tor
cannot be claimed honestly. Built-in plugins refuse for the same
reason. Loopback health/plugin listing still works, and a remote
ReconAnything backend reached through the proxy can scan, because
that traffic originates on the remote server.

## What it does

- Every covered route (model calls, catalogue, research search/fetch,
  MCP http, recon http, update check) goes through the configured
  proxy/Tor fail-closed. No direct fallback, ever, while it is on.
  `NO_PROXY` is ignored for public hosts; loopback stays direct.
- Shell subprocesses (bash, run_tests, background jobs) get proxy env
  vars plus a loopback `NO_PROXY` exemption, so curl/git route
  through it too. A binary can still ignore env.
- Outbound headers present one random generic device (user-agent,
  matching client hints, accept-language), generated per session.
  Client-Agent is generic, cookies and Referer are dropped, and
  forwarding headers (X-Forwarded-For and kin) never leave.
  The identity is never re-rolled mid-session to evade a block,
  quota or cap; a blocked route fails/walks providers as usual.
- App-injected prompt identifiers are scrubbed: absolute home and
  workspace paths, hostname, username, Termux/Android identity lines.
  What you type yourself is left alone.
- Built-in recon plugins refuse to run in this mode: they resolve
  DNS and connect from the device, so the target would see the real
  source IP. The text-reader fallback is also off (a third party
  would see the full URL). The update check is off.
- Always on, even with untrackable off: identifying headers are
  genericized, Referer/forwarding headers dropped, tracking query
  params stripped. There is no telemetry in this codebase.

## Honest limits

- Prompt text still reaches the model provider through the tunnel.
  That is how the models work. What never leaves directly is your
  IP, device and identity.
- Your proxy or Tor exit node sees the destination; a plain
  `http://` target is readable on the way.
- Your ISP/network still sees that you connect to a proxy or Tor,
  just not what is inside.
- Shell commands get proxy env vars, but a binary can ignore env
  and connect direct. Other apps are not covered; that needs a VPN.
- GitHub sign-in, API keys and gateway tokens identify you to those
  services if you use them.

No proxy lists, no free-proxy scraping, no IP/session rotation to
dodge caps or quotas. One user-supplied route, held steady.
