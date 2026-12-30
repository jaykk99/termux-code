# ReconAnything ↔ termux-code

The Termux agent now has a **native `recon_anything` tool**, backed by the existing
[`jaykk99/recon-anything`](https://github.com/jaykk99/recon-anything)
API. No MCP SDK, new API key provider, or custom Python wrapper is required by
termux-code. It works from the CLI's regular model tool loop (including when
the model itself runs through the hosted gateway; the scanner requests are
still made **on the phone**).

Scanning needs no installation. The CLI ships its own plugins — DNS, SPF/DMARC,
TLS, HTTP security headers, exposed files and common TCP ports — that run in the
same Node process on the phone. A security request that names a host runs them
before the model answers, and the `recon_anything` tool uses them whenever no
[`jaykk99/recon-anything`](https://github.com/jaykk99/recon-anything) backend is
answering. There is no command to type, no `pkg install`, no git, no Python
environment and no service you have to keep running for that to work.

The bridge selects this for prompts about hacking, pentesting, OSINT,
vulnerability scans, or bug-bounty reconnaissance. It can list plugins, start a
scan, poll progress, list runs and retrieve/filter findings. It does not claim a
finding it did not observe.

## How a scan runs

Ask for the security work and the checks run right there:

```text
pentest my staging site
scan example.com for misconfigurations
```

When a request is security work and no backend is answering, the CLI runs these
plugins in the terminal before it writes its answer:

| Plugin | What it reports |
| --- | --- |
| `dns` | A/AAAA/MX/NS/TXT answers, or a hostname that does not resolve |
| `email` | Missing SPF, `+all`, missing DMARC, `p=none` |
| `tls` | Issuer, subject, SANs, expiry and self-signed certificates |
| `headers` | Missing HSTS/CSP/frame/type/referrer/permissions headers, version banners, HTTP without an HTTPS redirect |
| `exposure` | Readable `.git/HEAD`, `.env`, `server-status`, `security.txt`, `robots.txt` entries |
| `ports` | FTP, SSH, Telnet, SMB, RDP, MySQL, PostgreSQL, Redis and MongoDB accepting TCP connections |

Each run returns a run id plus findings with severity and evidence, and a later
turn reuses that run instead of scanning again. Everything is passive: DNS
answers, the certificate, response headers, a few well-known URLs and a TCP
connect check, all bounded by timeouts.

## ReconAnything is optional

If you also want ReconAnything's larger plugin set, an installed copy is started
by the CLI on the first security request — no command to type — and `/recon
start` fetches it from GitHub and runs it at `http://127.0.0.1:8000` — a shallow sparse clone that
leaves out the 490 MB x86 virtualenv committed upstream, with a tarball fallback
when git is missing. It is an extra, never a prerequisite: scans work without it,
and a failure there never blocks the built-in plugins.

A scanner on another machine still works with `/recon url http://192.168.1.30:8000`
and `/recon code <access-code>`. `TERMUX_CODE_RECON_INSTALL=0` disables the
optional clone/setup for people who manage the checkout themselves.

Launching `termux-code` does nothing recon-related: no probe, no fetch, no
service to start, no `[recon]` banner. The built-in plugins run when a security
request names a target, `/recon` checks a backend if you configured one, and
`/recon start` is the only command that touches GitHub. Your current project
directory stays unchanged.

Prefer doing it by hand? Follow
[ReconAnything's Termux setup](https://github.com/jaykk99/recon-anything/blob/master/local-run/README.md):

```sh
pkg install -y git
git clone https://github.com/jaykk99/recon-anything.git
cd recon-anything
bash local-run/termux-setup.sh    # one-time
bash local-run/termux-start.sh    # leave running
```

The agent picks that checkout up from `~/recon-anything`, `~/projects/recon-anything`
or `~/.termux-code/repos/jaykk99/recon-anything`. If startup fails, inspect
`~/.termux-code/recon-anything.log`.

The API runs on port **8000**. The UI runs on **3000**, which is *not* the
port to configure in the agent. If ReconAnything is instead running on Linux,
run `RECON_BIND_HOST=0.0.0.0 bash local-run/linux-start.sh` there to
opt into private-LAN API access (ReconAnything PR #211 adds the bind setting),
then use its reachable LAN address in the command below.
`127.0.0.1` is only correct if both apps run on the same phone.

## Configure (optional for the same device)

Nothing has to be configured when the scanner runs on this phone: `/recon start`
uses `http://127.0.0.1:8000`, the built-in default.

```text
/recon                         # health check
/recon code YOUR_LOCAL_RECON_ACCESS_CODE   # only if your setup generates one
```

When both tools run on the same phone, the agent automatically discovers the
setup-generated `.local-access-code` from common local checkout locations:
`~/recon-anything`, `~/projects/recon-anything`, or
`~/.termux-code/repos/jaykk99/recon-anything`. In this case you can simply
run `/recon` and skip `/recon code`.

Alternatively supply `RECON_API_URL` and
`RECON_ACCESS_CODE` in the Termux shell; environment variables take precedence
over saved settings. Saved config and CLI history are owner-only, and
`/recon code` commands are excluded from the persisted CLI history.
Never paste the code into a chat prompt.

If the backend is on Linux at (for example) `192.168.1.30`, use
`/recon url http://192.168.1.30:8000`. It must be reachable from the
Android device via the local network; a service bound only to Linux's
localhost cannot be reached across devices. Plain HTTP is restricted to
loopback/private-network hosts; public deployments need HTTPS.

## Use naturally

```text
Scan my own staging.example.com for misconfigurations.
Do a passive recon check of the domains in my bug-bounty scope.
What did the latest ReconAnything scan find? Show high-severity findings.
```

The agent has these actions:
`health`, `plugins`, `start_scan`, `scan_status`, `findings`, and
`list_scans`. There is no authorization step and no `authorized` flag to set:
the target the user names is the one to scan, whether they own it, are testing
it for a client, or are working inside a published bug-bounty scope. Ask for a
target only when none is named. Passive scanning is the default. To permit active scans, the person at the
Termux terminal must additionally type `/recon active on` for the current
session (it resets to off on restart). Scan starts follow auto-approve-only
mode (no confirmation prompt); explicit deny rules still stop tools.

Use `/recon off` to disable the connection, `/recon on` to re-enable,
and `/recon active off` to turn active scanning off without restarting.

## Troubleshooting

- `/recon` reports the backend unavailable: that is expected when ReconAnything is not running. Scans still work — just ask for the scan and the built-in plugins run. If you do want the backend, the CLI starts an installed copy itself on the first scan, so there is nothing to type; `/recon start` fetches, sets up and installs it on port 8000 (the only path that installs, since a setup can take twenty minutes); inspect `~/.termux-code/recon-setup.log` and `~/.termux-code/recon-anything.log` if that fails. If your scanner is running on another machine, set that machine's URL instead.
- `Could not fetch ReconAnything from GitHub`: the message now carries git's
  own last error and the tarball fallback's error. `exited 128: write error: No
  space left on device` means free storage (the old full checkout needed about
  675 MB before setup); `spawn git ENOENT` and a failing download mean install
  `git`/`tar` with `pkg install -y git tar` and retry. A partial fetch is staged
  in `~/.termux-code/tmp/` and only moved into `~/recon-anything` when complete,
  so a failed attempt never blocks the next one.
- HTTP 401: set the current access code with `/recon code ...`. If the backend
  uses a GitHub-cookie-only sign-in mode instead of the local access-code gate,
  use its local deployment or another supported authentication configuration.
- The model answers without a scan: ask it to use the `recon_anything` tool
  and check `/recon`. A text-only model may still fail to issue tool calls.
- The first Termux scanner installation is not guaranteed to work on every
  Android model: dependency builds, optional detection plugins and background
  battery restrictions may differ.

Automated tests use a stub backend. They check request/response contracts,
scan-mode gating and findings parsing, **not** a live scan on
your phone.

## Model tool compatibility

Every route is taught the pentest method: the same instructions cover plugin
selection, passive-first scanning, polling until a run finishes, and
worst-first triage with evidence and one validation step per finding. Only the
protocol differs — a route with native function calling gets the method alone,
while a text-protocol route is also given the exact `recon_anything` call
sequence in its `<tool_call>` format, so a small keyless model can run the same
assessment instead of describing one.

AI Horde models such as hosted Gemma Heretic workers do **not** expose native
function calling. The CLI offers them a text-based `<tool_call>` protocol and
can run properly formatted tool requests, but the model may ignore the
instructions; selecting a different model cannot add native capability to the
provider. `/model-info` explains the selected route. For reliable multi-step
coding or scanning, use a model/provider with native tool support. A stalled
Horde plan now gets a retry **with** its tool protocol preserved rather than
silently downgrading to chat-only.
