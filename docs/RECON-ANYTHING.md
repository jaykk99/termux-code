# ReconAnything ↔ termux-code

The Termux agent now has a **native `recon_anything` tool**, backed by the existing
[`jaykk99/recon-anything`](https://github.com/jaykk99/recon-anything)
API. No MCP SDK, new API key provider, or custom Python wrapper is required by
termux-code. It works from the CLI's regular model tool loop (including when
the model itself runs through the hosted gateway; the scanner requests are
still made **on the phone**).

ReconAnything is code, not a service you have to host: `/recon start` fetches
[`jaykk99/recon-anything`](https://github.com/jaykk99/recon-anything) from GitHub
when it is missing, runs the checkout's own setup script, and launches its API on
`http://127.0.0.1:8000`. **No backend URL is needed for that same-device setup**;
the loopback default is already configured for you. A URL is only for pointing
the agent at a scanner that runs somewhere else.

The bridge selects ReconAnything for prompts about authorized hacking,
pentesting, OSINT, vulnerability scans, or bug-bounty reconnaissance.
It can check health, discover plugins, submit passive scans, poll progress,
list recent runs and retrieve/filter findings. It does not claim a scan has
succeeded until the backend returns a real result.

## Start ReconAnything — it starts itself

There is no setup command. Ask for the security work and the agent brings the
scanner up on its own:

```text
pentest my staging site
scan example.com for misconfigurations, I own it
```

When a request is security work and the scanner is not answering, the agent
starts the local instance before it writes its answer — no URL, no `/recon
start`, no hosted deployment:

1. if no checkout exists, it clones `https://github.com/jaykk99/recon-anything`
   (shallow, fixed upstream, never a repository named in chat) into
   `~/recon-anything`;
2. if the checkout is present but incomplete, it runs its own
   `bash local-run/termux-setup.sh` (setup can take several minutes on the first
   security request; output goes to `~/.termux-code/recon-setup.log`);
3. it launches the API detached on `http://127.0.0.1:8000` with
   `RECON_BIND_HOST=127.0.0.1`, saves the PID under `~/.termux-code/`, waits for
   `/api/health`, then re-runs the health check the reply is based on.

The start is adaptive, not unconditional: only a security request triggers it,
nothing runs for ordinary coding, one attempt runs at a time, and a failure is
remembered for ten minutes so a session without a network does not re-clone on
every turn. `/recon start` still exists as a manual retry, and it does the same
work — it just is not required.

If the CLI was previously pointed at a hosted or LAN scanner, the adaptive
start switches it to the local instance and saves that, because the scanner runs
from its GitHub code on this device. `TERMUX_CODE_RECON_INSTALL=0` disables the
clone and setup step for people who manage the checkout themselves.

After the one-time setup, run `termux-code` normally in your Termux terminal.
It also starts an existing same-phone installation on interactive boot (or
reuses the running service) and reports startup status. Boot never clones or
installs anything: it only launches a completed checkout. Your current project
directory stays unchanged. `/recon` checks health. Set
`TERMUX_CODE_RECON_AUTOSTART=0` before launching if you want to skip automatic
startup. One-shot commands do not launch services.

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
`list_scans`. A scan needs explicit target ownership/authorization:
the model must call the tool with `authorized=true`, not assume permission.
Passive scanning is the default. To permit active scans, the person at the
Termux terminal must additionally type `/recon active on` for the current
session (it resets to off on restart). The tool also asks for scan approval
using the existing local approval callback.

Use `/recon off` to disable the connection, `/recon on` to re-enable,
and `/recon active off` to turn active scanning off without restarting.

## Troubleshooting

- `/recon` reports unavailable: run `/recon start`. It fetches the scanner from GitHub, sets it up on this device and starts it on port 8000, with no URL configured. Inspect `~/.termux-code/recon-setup.log` and `~/.termux-code/recon-anything.log` if it still fails. If your scanner is running on another machine, set that machine's URL instead.
- HTTP 401: set the current access code with `/recon code ...`. If the backend
  uses a GitHub-cookie-only sign-in mode instead of the local access-code gate,
  use its local deployment or another supported authentication configuration.
- The model answers without a scan: ask it to use the `recon_anything` tool
  and check `/recon`. A text-only model may still fail to issue tool calls.
- The first Termux scanner installation is not guaranteed to work on every
  Android model: dependency builds, optional detection plugins and background
  battery restrictions may differ.

Automated tests use a stub backend. They check request/response contracts,
authorization, scan-mode gating and findings parsing, **not** a live scan on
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
