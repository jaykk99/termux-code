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

## Tor setup (Termux)

```
pkg install tor
tor &            (leave it running; SOCKS5 on 127.0.0.1:9050)
/proxy set socks5h://127.0.0.1:9050
/untrackable on
```

`socks5h://` resolves DNS through Tor too, so there is no local DNS
leak. Or supply any proxy you control:
`/proxy set http://user:pass@your-proxy-host:8080`.
`socks5://` (no h) resolves DNS locally outside require/untrackable
mode; in untrackable mode DNS always goes through the proxy.

With no proxy or Tor configured, untrackable mode says plainly at
startup and in status that network identity is NOT hidden yet, and
covered calls stop instead of going direct. It never fakes it.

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
