# Sandboxing review runs that build and run a pull request's code

Research for the review handoff and review bot (spec
[#980](https://github.com/les-cabochons/ajour/issues/980), PR
[#997](https://github.com/les-cabochons/ajour/pull/997), scoped MCP client
[#998](https://github.com/les-cabochons/ajour/issues/998)), 2026-12-01. This is
a recommendation for a future spec, not shipped behavior.

Inspected: Ajour `main` at `b36c70ca`, PR #997's head `c0eb632a`
(`feat/deck-review-handoff`), and `ajour-plugins` `main` at `8d4d3606`
(agent-handoff 0.18.0). External sources were read on 2026-12-01. Their
versions: Claude Code 2.1.334, Codex 0.173.0 (source `258e04a5`), T3 Code
nightly 0.1.14 (source `6fce38c9`), `@anthropic-ai/sandbox-runtime` 0.0.83,
and Microsoft Execution Containers (MXC) 1.1.0. The developer machine runs
Windows 11 Home 25H2, build 26200.10075, with WSL 3.0.5.

## Recommendation

1. **Fail closed first.** A run builds or runs the pull request's code only
   when Ajour knows a sandbox encloses it. Without one, it reads only, and a
   prompt instruction doesn't count as a sandbox. In "reads only", Claude
   Code starts with `--tools Read,Grep,Glob`, as Deck's asks already do. It
   has no Bash, so nothing runs, whatever the pull request's text says. Codex
   starts in its `read-only` sandbox with approval policy `never`. T3 Code,
   OpenCode, Copilot and VS Code read only, or the bot doesn't offer them.
   This needs no new infrastructure, and it ships with #998, which already
   adds the per-run launch arguments.
2. **Then use each tool's own sandbox, through agent-handoff's declared
   commands.** This works where the sandbox is real: Codex on Windows (MXC
   or its elevated mode), macOS and Linux/WSL2, and Claude Code on macOS and
   WSL2. The sandbox settings are literals in the manifest, so Access review
   shows them and asks again. A few settings fix the known holes: deny reads
   of the home folder, allow the worktree and the toolchain, refuse
   unsandboxed retries, keep a strict domain allowlist, refuse to run when
   the sandbox is unavailable, and ignore the repository's own agent
   settings and MCP files.
3. **Revisit an Ajour-owned boundary later.** In that design, the broker
   starts the whole tool inside MXC on Windows, Seatbelt on macOS, or
   bubblewrap on Linux, behind Ajour's own egress proxy. It is worth
   building when Claude Code on Windows matters before Anthropic ships its
   announced MXC support, or when Ajour wants one policy across every tool.
   It is the largest build and needs its own ADR.

A dedicated WSL distribution, or Docker Sandboxes (`sbx`), gives a stronger
wall on Windows Home today. Each costs the user a setup they have to choose:
the tools signed in inside the distribution or VM, and its own toolchains.
Offer one as an opt-in, not as the default.

## What runs today

- **The worktree sits inside Ajour's data folder.** `deck-clones.ts` fetches
  the pull request into the user's chosen clone. It adds a detached worktree
  at `deck-cache/worktrees/<id>` under the local API's data folder, the same
  folder that holds `app-api-vault.json` and the state file. A WSL clone's
  worktree goes under `~/.cache/ajour/deck-worktrees/<id>` inside the
  distribution
  ([architecture, Deck's local clones](https://github.com/les-cabochons/ajour/blob/c0eb632aac5d7ca31e7fab99e4099b75fb7e5f34/docs/agents/architecture.md)).
  The worktree's `.git` is a file that points into the user's clone, and
  hooks and config live in the clone's shared git folder.
- **The prompt invites running code.** `DEFAULT_REVIEW_PROMPT` says: "You may
  build it and run its tests, or a functional test of what it changes; change
  no tracked file and push nothing"
  ([handoff-templates.ts](https://github.com/les-cabochons/ajour/blob/c0eb632aac5d7ca31e7fab99e4099b75fb7e5f34/packages/shared/handoff-templates.ts)).
  Nothing enforces that sentence.
- **agent-handoff starts each tool with the user's own settings and nothing
  stricter**
  ([plugin.json](https://github.com/les-cabochons/ajour-plugins/blob/8d4d3606377f984d9164a31f432fca8312258eed/plugins/agent-handoff/plugin.json)):
  - Claude Code: `claude --bg --name <title> [--model] [--settings <hook template>] --add-dir <folder>`,
    with the prompt on stdin. The user's permission mode applies, whatever
    it is, `bypassPermissions` included.
  - Codex: `codex -C <folder> app-server`, then `thread/start` with only
    `model`. The comment says "with the user's own Codex settings"
    ([codex.ts](https://github.com/les-cabochons/ajour-plugins/blob/8d4d3606377f984d9164a31f432fca8312258eed/plugins/agent-handoff/src/codex.ts)).
    An approval request makes the plugin let go of the thread.
  - T3 Code: `t3 thread start <folder> - --title … [--provider] [--model] --json`.
    The thread runs inside T3's own server, not in a process Ajour starts.
  - OpenCode `run`, Copilot `-C … [--allow-all-tools]` and VS Code `chat`:
    detached, with no sandbox options.
- **The broker runs commands as the user and doesn't sandbox them.**
  `process-spawn` "performs no approval or sandboxing", and ADR 0019's
  consequences already say that a process the user runs can read and decrypt
  `app-api-vault.json` on Windows. The environment is the user's, minus
  `AJOUR_` variables.
- **The only mitigations are on output.** PR #997's guard
  ([deck-review-guard.ts](https://github.com/les-cabochons/ajour/blob/c0eb632aac5d7ca31e7fab99e4099b75fb7e5f34/apps/api/src/deck-review-guard.ts))
  scans what the bot would send for credentials, this computer's secret
  values, random-looking strings and links off the code host. A `deck.guard`
  judge turn follows, failing closed, then the policy and the signature
  (ADR 0026). #998 narrows what the run's MCP client can read from Ajour.
  None of these stops what the author's code does while it runs.

### What the author's code can do today

A `postinstall` script, a test, a build plugin or a `conftest.py`, run by
`npm install`, `pnpm test`, `pytest`, `cargo build` or `dotnet test`, can:

- **Read and decrypt Ajour's vault.** That gives every plugin's credentials:
  code host tokens, Workday, Jira (ADR 0019, consequences).
- **Read the user's MCP client token** from `~/.claude.json` or
  `~/.codex/config.toml`, then call every data tool on `127.0.0.1`. #998
  scopes the run's client, but the user's own client stays on disk.
- **Read the user's own credentials:** `~/.ssh`, `~/.aws`, `~/.npmrc`
  tokens, browser profiles, the tools' sign-ins (`~/.claude`, `~/.codex`),
  and Git Credential Manager through `git credential fill`.
- **Plant code that runs later as the user,** in the clone's `.git/hooks`,
  `.git/config` or other repositories.
- **Send anything anywhere,** with no egress limit.

The guard sees only what the bot writes into the review, and the code never
needs to go through the bot.

## What a sandboxed run must reach, and must not

| Must reach | Notes |
|---|---|
| The worktree, read and write | `deck-cache/worktrees/<id>` only, not the rest of the data folder |
| The clone's git objects, read only | The worktree's `.git` file points there. Read-only is enough for `git log`, `diff` and `status` (`GIT_OPTIONAL_LOCKS=0`). Writes to `hooks`, `config` and `worktrees/<id>` stay closed |
| The toolchain, read only | `node`, `dotnet`, `python`, compilers, and version-manager folders (nvm, Volta, mise, pyenv, rustup) |
| Package caches, read and write | npm, pnpm store, `~/.cargo/registry`, `~/.nuget/packages`, pip. Or a per-run cache, which is slower but leaks nothing between runs |
| The network: package registries and the code host | A domain allowlist behind a proxy, never proxy environment variables alone, which a process can ignore |
| The model provider's API | Only when the tool's whole process sits inside the boundary (option C) |
| Ajour's MCP at `127.0.0.1:<port>` | From the tool's own process. With the tool's own sandbox, the harness makes MCP calls outside the sandbox, so tests can't reach it (see below) |

| Must not reach | Why |
|---|---|
| The rest of Ajour's data folder | The vault, the state file and MCP tokens |
| The home folder by default | SSH keys, cloud credentials, `~/.npmrc` tokens, browser profiles, the tools' sign-ins and the user's MCP token |
| Credential stores | Windows Credential Manager (Git Credential Manager), the macOS keychain, the SSH agent socket |
| Other repositories and folders | Including the user's clone outside its objects |
| Other loopback services | Ajour's `/api` (window token), hooks, dev servers |
| The network beyond the allowlist | Covers non-HTTP traffic too: `ssh`, UDP and QUIC can't go through a proxy |

Private registries need tokens, and every token inside the sandbox can leak
through an allowed host. A gist on `github.com` is enough. A domain allowlist
narrows exfiltration but doesn't close it, so reading secrets is what the
sandbox must stop first.

## The tools' own sandboxes

| | Claude Code | Codex (app-server) | T3 Code | OpenCode | Copilot CLI |
|---|---|---|---|---|---|
| Sandbox on native Windows | **No**: "On native Windows, Claude Code runs commands unsandboxed" | **Yes**: MXC (no admin, build 26100/26200.9278+), elevated (admin setup) or unelevated (weak) | Uses its provider's sandbox | No | Yes on 25H2 + KB5124010, network only for proxy-aware programs |
| macOS / Linux / WSL2 | Seatbelt / bubblewrap / bubblewrap | Seatbelt / bubblewrap + seccomp / bubblewrap | Uses its provider's sandbox | None | Seatbelt / bubblewrap |
| What it encloses | Shell commands and their children only. File tools, hooks and MCP run outside it | Shell commands. MCP runs outside it | — | — | Shell, file search, local MCP |
| Set per run by the launcher | `--settings '<json>'`, above project and user settings, below managed settings | `thread/start.sandbox` or `.permissions`, `turn/start.sandboxPolicy`, `codex app-server -c key=value` | No CLI flag for runtime mode | Config file | `~/.copilot/settings.json` only |
| Domain allowlist | Yes, through its proxy, hostname only | Only with the experimental network proxy and a permission profile. Otherwise network is on or off | — | No | Yes |
| Reads of `~/.ssh` and the like | **Allowed by default**: `denyRead` must be set | **Allowed** in classic workspace-write: deny needs a permission profile (Beta) | — | Allowed | Path rules |
| Can a sandboxed command reach the host's `127.0.0.1`? | Linux/WSL2: no. macOS: only if allowed | macOS/Linux: no. Windows elevated: no, except the proxy. **Windows MXC: yes** | — | Yes | Depends on "local network" |

Sources: [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing),
[settings](https://code.claude.com/docs/en/settings),
[permission modes](https://code.claude.com/docs/en/permission-modes),
[CLI reference](https://code.claude.com/docs/en/cli-reference);
[Codex sandboxing](https://learn.chatgpt.com/docs/sandboxing),
[permissions](https://learn.chatgpt.com/docs/permissions),
[Windows sandbox](https://learn.chatgpt.com/docs/windows/windows-sandbox),
[app-server](https://learn.chatgpt.com/docs/app-server) and the
[codex source](https://github.com/openai/codex/tree/258e04a50ad3a60f37d3c300fc12dc1a87256842/codex-rs);
[T3 Code source](https://github.com/pingdotgg/t3code/tree/6fce38c9423b9cf0c69c70a7def06ba1e747d608);
[OpenCode permissions](https://opencode.ai/docs/permissions/);
[Copilot local sandbox](https://docs.github.com/en/copilot/how-tos/cloud-and-local-sandboxes/configuring-local-sandbox-settings).
(`developers.openai.com/codex` now redirects to `learn.chatgpt.com/docs`.)

### Claude Code

- **The sandbox can be widened, and these settings close it.** After a
  denial, Claude may retry with `dangerouslyDisableSandbox`. In
  `bypassPermissions` mode that retry runs silently, and hosts outside the
  allowlist are allowed silently too.
  - Setting `sandbox.allowUnsandboxedCommands: false` through `--settings`
    makes the sandbox "admin-required" (2.1.285+). The model's retry
    parameter is then ignored, and the repository's own
    `.claude/settings.json` can no longer add `excludedCommands`,
    `allowedDomains` or `allowWrite`. Without it, lists merge across files,
    and the pull request could widen its own sandbox.
  - Add `sandbox.network.strictAllowlist: true` and
    `sandbox.failIfUnavailable: true`. With the second, "the refused command
    doesn't run unsandboxed".
- **Ignore the pull request's own files.** `--setting-sources user` leaves
  out its `.claude/settings*.json`. `--strict-mcp-config --mcp-config <file>`
  leaves out its `.mcp.json`, which #998 needs anyway.
- **The sandbox doesn't cover the Read tool.** "A `denyRead` entry doesn't
  stop the Read tool." The file tools follow permission rules, so a run
  needs `Read(…)` deny rules or
  `permissions.blockReadsOutsideWorkingDirectories` too.
- **Mode for a bot run:** `dontAsk` (prompts are denied) or `-p` in Manual,
  never `bypassPermissions`. Note that `--bg` can't be combined with `-p`.
  `--permission-prompt-tool mcp__ajour__…` could let Ajour's MCP answer
  prompts, so Ajour decides instead of the model.
- **Defaults to override:** the sandbox is off, reads are open, allowed
  domains start empty, and `autoAllowBashIfSandboxed` is off by default
  since 2.1.325.
- **One `--settings` literal holds all of it,** approved in Access review
  like the hook template. Claude Code's whole-process alternative is
  `@anthropic-ai/sandbox-runtime` (`srt`): Apache-2.0, "Beta Research
  Preview", with a Windows backend in **alpha** that needs a one-time
  elevated install and a dedicated `srt-sandbox` user
  ([repo](https://github.com/anthropics/sandbox-runtime/tree/0bbebed0aa9a8e628dc4df8bc30293550a1988eb)).

### Codex

- **Over app-server, the sandbox is a field of the JSON lines.** It is not
  an argv value. `thread/start` takes `sandbox`
  (`read-only | workspace-write | danger-full-access`), `approvalPolicy`,
  `permissions` (a named profile, experimental) and `config` (dotted config
  overrides, the way T3 gives each thread its MCP servers). `turn/start`
  takes `sandboxPolicy`
  (`{type:"workspaceWrite", writableRoots, networkAccess, …}`)
  ([thread.rs, turn.rs](https://github.com/openai/codex/tree/258e04a50ad3a60f37d3c300fc12dc1a87256842/codex-rs/app-server-protocol/src/protocol/v2)).
- **What Ajour can see.** The broker passes session lines without reading
  them, so it can't see what the plugin sent. A manifest literal can carry
  the same settings in argv, which the broker and Access review can check:
  `codex -C <folder> -c sandbox_mode="workspace-write" -c approval_policy="never" app-server`.
- **Under `never`, nothing escalates.** "Under `Never` or `OnRequest`, do not
  retry without sandbox", and the model's escalation is rejected ("you
  cannot ask for escalated permissions if the approval policy is Never").
  MCP calls that need approval are denied too.
- **Classic workspace-write reads the whole disk**
  (`protocol/src/permissions.rs`, `workspace_write_template`). Denying
  `~/.ssh` or Ajour's data folder needs a permission profile, which is Beta.
  Domain allowlists need the experimental `features.network_proxy`.
  Otherwise network is on or off, and off is enough for "run the tests"
  only when dependencies are already installed.
- **Windows has three backends:**
  - **MXC** is recommended. It needs no admin, but needs build
    26100/26200.9278+ and `features.prefer_mxc = true`. "Managed network
    access allows IPv4 and IPv6 loopback clients", so a sandboxed command
    can reach Ajour's loopback ports, and only the tokens guard them.
  - **Elevated** needs a one-time admin setup, then blocks loopback except
    its proxy.
  - **Unelevated** blocks the network only through environment variables.
    It is not a sandbox for this purpose.

### T3 Code

- **The default runtime mode is `full-access`.** Its runtime modes are
  `approval-required`, `auto-accept-edits`, `auto` and `full-access`, and
  `DEFAULT_RUNTIME_MODE = "full-access"`
  ([providerPolicy.ts](https://github.com/pingdotgg/t3code/blob/6fce38c9423b9cf0c69c70a7def06ba1e747d608/packages/contracts/src/providerPolicy.ts)).
  For Codex that means `dangerFullAccess`. For Claude it means
  `bypassPermissions`.
- **Ajour can't choose the mode or the sandbox.** `t3 thread start` has no
  runtime-mode, sandbox or MCP flag. The thread runs in T3's server, so
  Ajour can't wrap it either. Until T3 takes a runtime mode and an MCP
  configuration per thread from its CLI, a T3 Code review can't be proven
  sandboxed. #998 already found the MCP half.

## OS-level options

| Option | Encloses files | Network allowlist | Reaches the host's 127.0.0.1 port | Windows Home | Setup cost |
|---|---|---|---|---|---|
| Windows Sandbox | Yes, a VM with mapped folders only | No, network on or off | Not documented | **No**: "not supported on Windows Home edition" | Feature and reboot. One sandbox at a time, and `wsb exec` returns no output |
| WSL2, a dedicated distribution | Only once `automount` and `interop` are off and the agent user has no root | Hyper-V firewall (admin, IP and port only, every WSL distribution), or bubblewrap inside | NAT: no. Mirrored: yes, every host loopback port, from every distribution | Yes | Admin and reboot once (already done here), plus the tools and toolchains inside |
| MXC ProcessContainer (AppContainer) | Yes: read-write, read-only and denied paths | Yes: per-container WFP allows only a loopback proxy, and the proxy filters domains | Through the proxy, or `hostLoopback` for all ports | Not stated. The build qualifies here | Node SDK `@microsoft/mxc-sdk` (MIT). No admin per launch. Builds 26100/26200.9278+, loopback hosting 9550+ |
| Docker Sandboxes (`sbx`) | Yes, a microVM with the workspace only | Yes, a host proxy, deny by default | `host.docker.internal` plus `sbx policy allow network localhost:<port>` | Needs Windows Hypervisor Platform (on here) | `winget install Docker.sbx`, no admin, a Docker sign-in. Free, including commercial use |
| Docker Desktop / Podman | Bind mounts only | No: needs an `--internal` network and a proxy container | `host.docker.internal` / `host.containers.internal` | Linux containers via WSL2 | Docker Desktop is paid at 250+ staff or $10M+ revenue |
| macOS Seatbelt | Yes, by profile | Forced: outbound only to `localhost:<proxy>` | Yes, per port | — | Built in, but deprecated, and SBPL is undocumented |
| Linux bubblewrap | Yes, by bind mounts | Forced: `--unshare-net` plus a socket bridge to a proxy | Only through the bridge | — | Ubuntu 23.10+ may need an AppArmor `userns` profile |

Sources:
- Windows Sandbox: [overview](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/) and [CLI](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-cli).
- WSL: [config](https://learn.microsoft.com/en-us/windows/wsl/wsl-config), [file systems](https://learn.microsoft.com/en-us/windows/wsl/filesystems), [networking](https://learn.microsoft.com/en-us/windows/wsl/networking), [FAQ](https://learn.microsoft.com/en-us/windows/wsl/faq) and [Git tutorial](https://learn.microsoft.com/en-us/windows/wsl/tutorials/wsl-git).
- Hyper-V firewall: [docs](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/hyper-v-firewall).
- MXC: [announcement](https://blogs.windows.com/windowsdeveloper/2026/10/07/microsoft-execution-containers-policy-driven-containment-for-ai-agents/), [repo](https://github.com/microsoft/mxc) and [ProcessContainer networking](https://github.com/microsoft/mxc/blob/main/docs/backends/process-container/networking.md).
- AppContainer: [implementing an AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer).
- Docker Sandboxes: [overview](https://docs.docker.com/ai/sandboxes/), [security](https://docs.docker.com/ai/sandboxes/security/) and [host services](https://docs.docker.com/ai/sandboxes/workflows/development/).
- Docker Desktop: [license](https://docs.docker.com/subscription/desktop-license/).
- Dev containers: [JSON reference](https://containers.dev/implementors/json_reference/).
- Seatbelt: [Apple forums on SBPL](https://developer.apple.com/forums/thread/661939).
- Linux: [bubblewrap](https://github.com/containers/bubblewrap), [Landlock](https://man7.org/linux/man-pages/man7/landlock.7.html) and [Ubuntu user namespaces](https://ubuntu.com/blog/ubuntu-23-10-restricted-unprivileged-user-namespaces).

### Notes per option

- **WSL2 is not a sandbox by default.**
  - `C:` is mounted at `/mnt/c`, so the home folder and Ajour's data folder
    can be read.
  - Interop runs `.exe` files "as the active Windows user", which includes
    `wsl.exe -d <other> -u root`, a full escape.
  - Microsoft's own WSL Git guide routes Git Credential Manager to Windows
    Credential Manager.
  - A review distribution needs `[automount] enabled=false`,
    `mountFsTab=false`, `[interop] enabled=false`, `appendWindowsPath=false`,
    and an agent user without sudo. Switching interop back on needs root.
  - Every distribution shares one VM and kernel.
  - Whether `interop.enabled=false` also closes the interop socket is
    unverified.
  - In return, Claude Code's and Codex's Linux sandboxes both work inside
    WSL2, and Ajour already runs git there (`WslGit`).
- **MXC is new, and it's the Windows option that fits Ajour's
  architecture.** It went GA on 2026-10-07, with 1.1.0 on 2026-11-15, and
  Codex and Copilot use it. Microsoft says Claude Code "will be releasing
  support".
  - It has a Node SDK.
  - Its recommended network model is "proxy-only egress": the container
    connects only to a loopback proxy the caller runs, and that proxy
    filters domains.
  - DNS-name rules are out of scope at GA.
  - The ACL entries of `ALL_APPLICATION_PACKAGES` grant access on their own,
    so `deniedPaths` must name the data folder explicitly.
  - Windows Home support isn't stated anywhere. It is unverified, though
    AppContainer exists on every edition.
- **Docker Sandboxes (`sbx`) is built for exactly this,** and it is the only
  option with a per-port host-loopback rule. But the tool runs inside
  Docker's VM: it needs signing in there, and agent-handoff's thread
  tracking (`claude agents`, `t3 thread list`) would no longer see it. It is
  a CLI and a third-party account, with no documented API.
- **Never honor the pull request's `devcontainer.json`.** Its
  `initializeCommand` runs "on the host machine", and `mounts`, `runArgs`,
  `privileged`, Features and `${localEnv:…}` are the author's to set.

## How the threat changes per tool

| Tool | Today on Windows | Best it can do on Windows | macOS | What fails closed |
|---|---|---|---|---|
| Claude Code | Runs as the user, in the user's permission mode | No sandbox. Code runs only in a WSL2 distribution, or inside an Ajour-owned boundary | Seatbelt sandbox, with the settings above | `--tools Read,Grep,Glob`: no Bash, so nothing runs |
| Codex | The user's settings. With no Windows backend set up, the source asks for approval or refuses, unverified end to end | MXC or elevated sandbox, `approvalPolicy: never`, reads denied by a profile | Seatbelt | `read-only` and `never` |
| T3 Code | `full-access` by default: Codex `dangerFullAccess`, Claude `bypassPermissions` | Nothing Ajour can set or check | Same | Not offered for code-running reviews |
| OpenCode, VS Code | No sandbox | None | None | Not offered |
| Copilot CLI | Not used for reviews | Its sandbox, set in user settings only | Seatbelt | Not offered |

Two threats stay the same whichever tool runs:

1. **The model is talked into something.** This is the injection the guard,
   the policy and #998 already address. A sandbox adds nothing on the output
   side.
2. **The code acts on its own.** Here only an OS boundary helps. Even
   inside a tool's own sandbox, the harness's file tools, hooks and MCP run
   outside it. The code can't call those itself, but it can leave files in
   the worktree that ask the model to.

**Failing closed has to be something Ajour checks.** A plugin's word, or a
JSON line Ajour doesn't read, isn't enough. Ajour can check one of two
things:

- **(a)** The declared command it starts carries the sandbox literals, and
  the tool's version is one that honors them.
- **(b)** Ajour itself builds the boundary.

Under (a), the manifest names a `review-sandboxed` command per tool. The
broker checks that the plugin asked for that command and nothing looser.
The tool must also report that its sandbox is available. Claude Code's
`failIfUnavailable` refuses each command rather than ending the run, so a
run without a sandbox does no harm, though it may build nothing.

## Options

### A. Reads only unless sandboxed (the floor, for every option)

- **What:** a bot run, and a user-started review unless the user says
  otherwise, uses a read-only command per tool. It runs code only through a
  sandboxed command that Ajour can check (B or C). The Review prompt gains a
  slot that tells the model which one it got. The Review view says which
  one before the start: "Reads only" or "Builds and tests in a sandbox".
- **Pros:** it ships with #998's manifest change, and it holds on every
  platform. Nothing in the pull request can make it run code.
- **Cons:** reviews find less without tests, and on Windows that covers
  every Claude Code run.

### B. The tools' own sandboxes, through agent-handoff (recommended next)

- **What:** declared review commands with fixed sandbox literals:
  - Claude Code: `--settings` with
    `sandbox.enabled`, `failIfUnavailable`, `allowUnsandboxedCommands:false`,
    `network.strictAllowlist` and `allowedDomains`, filesystem
    `denyRead:["~/"]` plus `allowRead` for the worktree, the clone's objects
    and the toolchain, and `Read` deny rules. Also `--setting-sources user`,
    `--strict-mcp-config --mcp-config` and `--permission-mode dontAsk`.
  - Codex: `-c sandbox_mode="workspace-write"`,
    `-c approval_policy="never"`, a permission profile that denies the home
    folder and the data folder, and the network proxy with registries
    allowed, or network off.
- **Pros:**
  - It is small, with no new infrastructure.
  - MCP keeps working, since the harness makes the calls outside the
    sandbox.
  - Sandboxed tests can't reach Ajour's loopback ports, except under
    Codex's MXC backend.
  - Access review shows the literals.
- **Cons:**
  - There is no Claude Code sandbox on native Windows, Ajour's main
    platform.
  - Codex's Windows backends depend on the build (MXC) or on an admin
    setup (elevated), and its deny-read and domain rules are Beta or
    experimental.
  - Each tool's semantics differ, and Ajour's check of "is it on" is
    version-dependent.
  - The data folder's path must reach the settings literal. The broker has
    to fill it like `hook-url`, as a new host-filled argument kind (ADR 0020
    sets the pattern).

### C. An Ajour-owned boundary around the whole tool

- **What:** the broker starts the tool's process inside MXC on Windows,
  Seatbelt on macOS (through `srt` or Ajour's own profile), or bubblewrap on
  Linux. One Ajour policy applies: the worktree read and write, the
  toolchain and the tool's own config read-only, the data folder denied. The
  only egress is to Ajour's loopback proxy, which allows the model API,
  registries and the code host, and forwards to MCP.
- **Pros:** it works the same for every tool started as a process, Claude
  Code on Windows included. It is the only option where Ajour itself knows
  the boundary is up, which fits ADR 0010's and 0019's broker pattern.
- **Cons:**
  - It is the largest build, and it adds a proxy Ajour must own.
  - Toolchains break under AppContainer until the rules are tuned.
  - The tool's own sign-in has to be readable inside, so the tests can read
    it too, unless the tool's sandbox nests inside Ajour's. Nesting is
    unverified on every platform.
  - T3 Code stays out, since its threads run in T3's server.
  - Windows Home support for MXC is unverified.
  - It needs a new ADR.

### D. A Linux box: a dedicated WSL distribution or Docker Sandboxes (opt-in)

- **What:** Ajour provisions an "Ajour review" distribution with
  `wsl --import`, automount and interop off, an unprivileged user, and the
  tools installed and signed in there. Ajour already runs git in a WSL
  clone. Alternatively, `sbx` runs the tool in a microVM.
- **Pros:**
  - It is the strongest wall available on Windows Home.
  - The tools' Linux sandboxes work inside.
  - The tools' sign-ins and the user's Windows secrets are apart.
- **Cons:**
  - The user signs in to each tool inside, and installs toolchains there.
  - Reaching Ajour's MCP needs mirrored networking, which is global and
    exposes every loopback port to every distribution. The alternative is
    NAT with a port bound to the WSL adapter, which needs a firewall rule.
  - agent-handoff would need `wsl.exe` or `sbx` commands, and thread
    tracking would change.
  - macOS needs a different answer anyway.

## Open questions and what wasn't verified

- Whether MXC ProcessContainer runs on Windows 11 **Home**. This machine's
  build qualifies.
- Whether Claude Code's `-p` mode denies a network-allowlist prompt. The
  docs' table covers interactive sessions.
- Whether Codex's `thread/start.config` can define a permission profile or
  only select one, and what an unset-up Windows machine does end to end.
- Which runtime mode a thread started by `t3 thread start` gets: probably
  the project default, `full-access`.
- Whether WSL's `[interop] enabled=false` closes the interop socket, or only
  the binfmt handler.
- Whether `srt` can wrap a whole `claude` or `codex` process, including the
  MCP client through the proxy and a nested bubblewrap.
- How much a build needs the network after installing dependencies. Whether
  "install with the network, then test without it" helps depends on the
  ecosystem, and install scripts already run the author's code.
- #998's token: pass it in a file the sandbox denies reading, never in the
  environment. Sandboxed commands inherit the environment. Codex leaves
  `*TOKEN*` variables out by default, but Claude Code needs
  `sandbox.credentials.envVars` to do the same.
