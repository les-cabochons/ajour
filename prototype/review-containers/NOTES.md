# Prototype: review containers, with the agent on the host

Throwaway. Answers the open points in
[`docs/research/review-run-sandbox.md`](https://github.com/les-cabochons/ajour/blob/research/review-run-sandbox/docs/research/review-run-sandbox.md)
for the opt-in container route that Alex settled on 2026-12-03:

- The agent stays on the host. It's the user's own tool, and they'd use it anyway.
- Only the pull request's code goes in the container.
- The agent runs it through two MCP tools, `run` and `write_file`.

Run on 2026-12-04 on Windows 11 Home 25H2 (build 26200), WSL kernel
6.18.58.1, Claude Code 2.1.336 and Codex 0.173.0.

## Files

- `setup-distro.ps1` imports Ajour's own WSL distribution: Alpine 3.22.8
  minirootfs, rootless Podman, and the locks. To remove it:
  `wsl --unregister ajour-review-proto`.
- `proxy/` holds the egress proxy image (tinyproxy) and its allowlist.
- `base/Containerfile` is the review base image: Debian slim, git, curl,
  ICU and mise. It has no toolchains.
- `review-mcp.mjs` is the MCP server with `run` and `write_file`. It runs
  them through `wsl.exe --exec podman exec`. It has no dependencies.
- `mcp-config.json` is the Claude Code MCP config used in the runs. Its
  paths are local to the prototype machine.

## Results

| # | Check | Result |
|---|---|---|
| 1 | A locked distribution on Windows Home | **Works.** It needs no Podman install and no Podman machine. Windows drives aren't mounted, Windows programs can't run, and there's no sudo. Rootless Podman runs on cgroup v2 with crun and netavark. The first `podman run` takes 1.2 s |
| 2 | The network wall | **Holds.** Allowlisted hosts are reachable only through the proxy. Other hosts get a refused CONNECT. Without the proxy there's no route, no outside DNS, no gateway and no Windows host. Capabilities are empty and NoNewPrivs is 1 |
| 3 | Reaching Ajour's MCP from the container | **No longer needed.** The agent is on the host and Ajour drives the container with `podman exec`, so the container never calls the host |
| 4 | Claude Code on the host | **Works.** It ran with `--tools Read,Grep,Glob`, the sandbox MCP, `--strict-mcp-config` and `--permission-mode dontAsk`. Tests ran in the container, and it had no host shell. Read and Glob outside the working folder are denied by the harness, which closes the read-a-secret, `write_file`, github.com path. Took 21 s, 4 turns, $0.04 on Sonnet |
| 5 | Codex on the host | **Works with four settings.** Without them it fails (see below). With them, the tests pass in the container and it has no host shell or host file read. Took 27 s |
| 6 | Toolchains through mise, behind the proxy | **Node, Python and .NET all work.** .NET needs `libicu` in the image and `dot.net` on the allowlist |
| 7 | Real test suites | **All pass.** chalk (npm): 59 passed, with xo, c8 and tsc. itsdangerous (pytest): 297 passed. An xunit project: passed |
| 8 | A database service | **Works.** `postgres:16-alpine` starts on the internal network in ~5 s with a password made for the review. The review container queries it, and Postgres can't reach the outside |

### Timings

| Step | Time |
|---|---|
| Copy the code in (`git archive` into `podman exec tar`) | 0.4 s |
| Node 22 | 4.7 s |
| `npm install` (chalk) | 20 s |
| `npm test` | 15 s |
| Python 3.13 | 2.7 s |
| venv, install and pytest | 9 s |
| .NET 9 SDK | 21 s |
| `dotnet new` and `dotnet test` | 11 s |

### Sizes

| Part | Unpacked | Download |
|---|---|---|
| WSL distribution with Podman | ~100 MB | ~39 MB |
| Proxy image | 9 MB | ~4 MB |
| Base image, slim (git, curl, ICU, mise) | 416 MB | ~135 MB |
| Base image with `build-essential` | 621 MB | — |
| Postgres 16 Alpine, when a review asks for it | 297 MB | — |

The first download for the container option is about **180 MB**,
higher than the research's 80–140 MB estimate. The mise binary alone is
193 MB unpacked, so swapping it for a lighter installer is the biggest
saving.

## What the prototype found that the design must carry

- **Always use `wsl.exe --exec`.** Without it, the distribution's shell
  re-splits the arguments and their quoting is lost. The `write_file`
  path argument arrived empty.
- **PowerShell pipes text with CRLF line ends.** Provisioning scripts must
  travel base64-encoded, or heredoc terminators break.
- **Codex needs all four of these:**
  - `--ignore-user-config`. Without it, the user's own MCP servers load.
    Here, with its shell off, Codex reached for a computer-use server
    (`cua_repl`) and tried to open PowerShell and Notepad on the desktop.
    Only Codex's own product policy stopped it.
  - `-c features.shell_tool=false -c features.unified_exec=false`. Its
    `read-only` sandbox still runs host commands, and still reads the
    whole disk: it read the canary file.
  - `-c mcp_servers.<name>.default_tools_approval_mode="approve"`. With
    approval policy `never`, MCP calls are otherwise refused.
  - `-c features.view_image=false -c web_search="disabled"`.
- **Claude Code's limits depend on dontAsk.** Reads outside the working
  folder are denied because dontAsk turns every permission prompt into a
  denial. A user allow rule in their own settings could widen that, so a
  production launch should pin the settings sources and add explicit
  deny rules.
- **Allowlist additions:** `dot.net` and the .NET download hosts.
  `ocsp.digicert.com` was refused during NuGet restore, and the tests
  passed anyway.
- **Podman version:** Alpine 3.22 ships Podman 5.6.2. CVE-2026-57231 is
  fixed from 6.0, and Alpine edge has 6.2.1, so production must take
  Podman from edge or a later stable release.
- **Shared mounts:** `mount --make-rshared /` as a `[boot]` command clears
  Podman's warning that `/` isn't a shared mount.

## Still open

- **Codex's code mode.** It still has `functions.exec`, which runs
  JavaScript in `codex-code-mode-host.exe` and calls nested tools. It
  needs a check that it can't reach the host filesystem, or a feature
  flag that turns it off.
- **T3 Code.** Ajour can't enforce anything there: `t3 thread start` has no
  per-thread mode flag.
- **WSL isn't fully isolated.** All WSL distributions share one VM and
  kernel, and `/mnt/wsl` is shared between them. A container escape
  would need a kernel or user-namespace bug, and would land in a
  distribution with no sudo and no Windows drives.
- **Not tried:** macOS (Apple's `container`), Linux (native rootless
  Podman), migrations from a real repository (the base then the pull
  request), and caching toolchains and dependencies between reviews.
