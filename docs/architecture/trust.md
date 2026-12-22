# What is trusted, and by whom

Before a [quark](../glossary.md#quark) or an agent acts as you, Matter checks that you allowed it. Questions they raise are answered only in Matter's trusted page: a quark's backend and an agent can ask, never answer or turn on an [allowed action](../glossary.md#allowed-action).

```mermaid
flowchart TB
    person["You"]
    subgraph trusted["Trusted"]
        page["Matter's page"]
        code["A quark's window code"]
        main["Matter (main)"]
    end
    quark["A quark's process"]
    agent["An agent, at the endpoint"]
    frames["Web pages, agents' pages, MCP Apps"]
    person -->|"answers, allows, types secrets"| page
    page -->|"its connection, by a one-use ticket"| main
    quark -->|"may ask"| main
    agent -->|"may ask"| main
    frames -.-|"sandboxed"| page
    code -.-|"runs inside"| page
```

A quark's window code runs inside Matter's page, so installed quarks are trusted code: a quark UI could invoke page bridge calls (`matter.confirmations.resolve`, `matter.setPermission`, `matterAgent.act`), though main still refuses to enable any action whose quark isn't running, doesn't declare it, or hasn't finished setup. Protection comes from pre-build install review (Git installs show source, version, and permissions; folders ask when replacing another source or reusing kept data) and server-enforced action checks.

## Rules

- **Only a trusted person connection answers requests or mutates permissions.** `ConfirmationAnswers`, permission toggles, [mode](../glossary.md#mode) changes, and page-table routes (`matter.folders.list`, `matter.matterLog.read`, `matter.files.receive`) are accepted only from Matter's window (admitted on `127.0.0.1` via a single-use ticket issued to Electron's main frame once per load) or a paired device's session. The desk connection may only send desk events (`NOT_ALLOWED` on page routes); quarks' processes and the [endpoint](../glossary.md#endpoint) hold only the asking `Confirmations` port.
- **Main owns identity and target binding.** Quark identity comes from its process channel `{ id, installation, revision }`; agent identity from its endpoint token/session. Confirmations, installs (`InstallTarget`), removals, secret requests, and undecided-action cards bind the exact target shown and refuse if target, quark, agent, or mode changed before the answer (`QUARK_CHANGED`, `AGENT_CHANGED`).
- **Desktop actions and update verification stay local.** Paired devices are refused desktop-acting routes (`ON_THE_COMPUTER`: native choosers, local file open/show, web surfaces, roster management, local update apply). Only the shell's loader holds release keys and verifies `latest.json` (`update.verify`); remote restart (`POST /computer/update`) accepts only `{ from, to }` and restarts strictly into a locally downloaded, loader-verified release. A paired device's page may ask that restart on its own socket (`matter.updates.restart`), which takes only the version shown and never installs.
- **Server-owned permissions and confirm-then-act.** Allowed actions start off (except "Let agents see Matter's windows" and "Change Matter's look") and are stored per installation (`true`, `false`, or undecided). Every call checks its action—and every outer call's action—at start, before asking, and again at yes (`PERMISSION_OFF`). Direct agent calls hitting an undecided action raise Matter's own card (masking `writeOnly` fields, without calling quark describers) before any quark code runs; `false`, background work, nested calls, and unreadable permission files fail `PERMISSION_OFF` immediately. Person confirmations are modal (`Cancel` default); agent requests stay nonmodal.
- **Explicit pairing and knock confirmation.** Only the person pairs a device: via a 5-minute single-use in-memory link (`https://<tailnet>:7345/pair#<token>`) from Settings, an interactive terminal (`pairAtTerminal`), or `matter_remote_access_pair` (shown only in Matter's window; link/token never reach agents or logs), or via a knock from an untagged same-user Tailscale peer (rate-limited 1/min on non-yes). Every pairing requires an explicit yes matching a 4-digit code (any local process, including another account or sandbox, can write Serve's `X-Forwarded-For` and raise a knock card with any name/code, so matching the code on both screens is the gate); agents cannot answer cards, and while any pairing sheet shows on Matter's window, window-capture tools fail `PAIRING_LINK_SHOWN`. Bidirectional "Allow access" passes a scoped single-use link server-to-server (`POST /computer/add-back`) over the existing paired session.
- **Tailscale-only peer boundary and paired sessions.** Paired devices authenticate via a 32-byte token (SHA-256 stored in `devices.json`, 0600) in an `HttpOnly; Secure; SameSite=Strict` cookie (`__Host-matter-<port>`) bound to the paired origin and expiring after 400 unused days; paired computers buy 1-minute single-use socket tickets (`POST /computer/ticket`) and may unpair themselves (`POST /computer/unpair`). Every outbound peer request (`asked`, `src/contract/forwarded.ts`) restricts hosts to loopback or Tailscale (`hostStanding`, `ownLookup`, no env proxy) and refuses Tailscale Funnel (`TAILSCALE_FUNNEL_ON`). Turning Remote access off closes all device sockets (code 1000, keeping pairings) and answers 503; unpairing closes sockets (`UNPAIRED_CLOSE`), revokes helper tokens, cancels tasks/cards, and answers 404 (`NOT_PAIRED_HEADER`).
- **Paired computer agent boundary (2 routes, one hop).** Another computer's agents reach this computer only via `POST /computer/tool` (fixed allowlist `COMPUTER_TOOLS`: engines, quark tools, own tasks, helpers) and `POST /computer/helpers`. They cannot answer approvals, confirmations, or forms—only questions from their own helpers—and cannot hop to a third computer (`COMPUTER_ONE_HOP`).
- **Paired computer skills sync routes (computers only, bounded, regular files only).** `POST /computer/sync/skills/manifest` and `GET`/`POST /computer/sync/skills/item` accept only a paired computer's session (`device.computer`, refusing phones 403), bound wire and decompressed payload sizes (2 MiB manifest, 12 MiB wire / ~10.25 MiB uncompressed skill), validate portable relative paths and SHA-256 before writing, refuse links, and write only inside `~/.agents/skills` and its sibling staging folder `~/.agents/.matter-skills-sync`.
- **Loopback proxy limits.** `GET /computer/loopback?port=N` (paired computers only, ≤64 connections/device) dials `127.0.0.1`/`::1` by IP only and blocks Matter's own ports (`OwnPorts`: door, endpoint, sign-in callback, view/forward listeners, OpenCode server). Quark-offered forwards (`Loopback.offer`) are scoped to the quark's run and bind `127.0.0.1` without Matter credentials, so the target service must authenticate connections itself. Remote `localhost` views run in isolated in-memory sessions (`loopback:<id>`) behind an authenticated per-start proxy with no cookies, popups, or downloads.
- **Page, frame, and storage isolation.** CSP permits only hashed startup scripts; `app://` and listener routes enforce unforgeable origin or in-memory `StartSecret`. Non-PDF disk files, attachments, and MCP App documents run in opaque `sandbox` origins (`nosniff`, `Cache-Control: no-store` to paired devices). `<webview>` attaches only for agent-shown pages and quark web surfaces; app subframes are allowlisted by declared origins (`will-frame-navigate`). Remote peer assets proxy under `/computers/<id>/...` (`GET`/`HEAD` only) with rewritten page origins.
- **Untrusted folders (`access: "read"`).** A quark agent opened with `access: "read"` starts without folder engine config (hooks, MCP servers, plugins, extensions) across mode changes, forks, helpers, and side questions, and starts no helpers on another computer: Claude (`settingSources: ["user"]`), Codex (untrusted project layers for folder and ancestors), OpenCode (`OPENCODE_CONFIG_PROJECT_DISABLE=1`), Pi (`--session-dir`, `--no-approve`), and Antigravity refused (`READ_ONLY_FOLDER_UNSUPPORTED`). Version control (`.git/config`, `.hg/hgrc`) is the one exception, so quarks only use `access: "read"` in repositories whose metadata they own.
- **Secrets and accepted boundaries.** Secrets (`secrets/<installation>/`), `mcp-token`, `devices.json`, and `computers.json` are plain 0600 files in the 0700 home—anything running as the person (including an agent with shell access) can read or write them (a device written into `devices.json` answers as the person after the next start), and pairing A→B puts them in one trust group. Agent [modes](../glossary.md#mode) are workflow guards, not OS sandboxes. Preinstalled `matter` quarks cannot be removed or replaced externally (`QUARK_COMES_WITH_MATTER`).

## What leaves this computer

Matter has no account and no analytics. `MATTER_OUTBOUND_HOSTS` and `PRIVACY_CONNECTIONS` (`src/contract/privacy.ts`) back **Settings → About** and are audited against literal `https://` URLs in `src/` by `tests/about-privacy-hosts.test.ts` (static literal scan, not a runtime proxy):

- **`mattermanipulation.com`**: hourly update checks/downloads, signed official marketplace catalog, and pinned official quark archives (no account, cookie, or installation ID).
- **Agent release checks (`registry.npmjs.org`, `formulae.brew.sh`, `antigravity-cli-auto-updater-974169037036.us-central1.run.app`)**: startup, hourly, and on-demand release lookups for installed agent programs (no sign-in, installation ID, or installed version sent; non-Homebrew Antigravity checks name OS and CPU architecture). Updaters run under the person's own account only on press.
- **`claude.ai`, `chatgpt.com`, `opencode.ai`, `antigravity.google`**: on-demand engine installers when the person presses **Install** (each vendor installer then fetches from its own servers).
- **`registry.npmjs.org`**: on-demand download of the pinned Claude Agent SDK on first Claude use (plus npm during quark installs/builds per each quark's lockfile and registry).
- **`huggingface.co`**: on-demand download of the local speech model when the person presses **Download** for dictation (transcription runs locally).
- **Settings → Providers**: Claude's public connector directory (`claude.com`) and logos of the rows in view (`chatgpt.com`, `files.openai.com`, `assets.claude.com`, `www.gstatic.com`), with no cookies or redirects. The engine itself may start its MCP servers and contact its services and marketplaces.
- **Other person-driven traffic**: background Git update checks for installed Git quarks (using local Git credentials), agents contacting their own AI providers directly, web surfaces / embedded MCP apps / web images in answers, and Tailscale peer traffic with no Matter relay. When skills sharing is on, regular files and scripts from `~/.agents/skills/<name>` (and removal records) travel directly between paired computers over Tailscale Serve with no relay. Electron's spellchecker is disabled across all sessions.

## How it fails

| What goes wrong | What the person or caller sees | What Matter does |
| --- | --- | --- |
| Undecided action hit by direct agent call | Matter's card ("Turn on and do this" / "Keep off") | Runs no quark code beforehand; `false`, non-direct calls, or unreadable permissions fail `PERMISSION_OFF`. |
| Quark, agent, mode, or switch changes while waiting | Card closes or yes refused | Writes and runs nothing (`QUARK_CHANGED`, `AGENT_CHANGED`, `PERMISSION_CHANGED`, `PERMISSION_ASKED`). |
| Pairing link invalid, expired, refused, or timed out | App reports link refused | Saves nothing; link stays spent (`PAIRING_LINK_REFUSED`). |
| Window capture while pairing sheet is open | Refused until sheet closes | Fails `PAIRING_LINK_SHOWN`; active recordings abort and delete. |
| Tailscale missing, signed out, HTTPS off, Serve taken/unreadable, or Funnel on | Step guidance or failure with command; switch disabled | Refuses pairing and knocks (`TAILSCALE_MISSING`, `TAILSCALE_TAKEN`, `TAILSCALE_FUNNEL_ON`, `TAILSCALE_REFUSED`). |
| Unpair fails to save `devices.json` | Notice (`UNPAIR_UNSAVED`) | Drops device in memory until restart; disk record remains. |
| `access: "read"` agent on Antigravity | Fails asking to pick another engine | Refuses session start (`READ_ONLY_FOLDER_UNSUPPORTED`). |
| Secret unreadable or legacy-encrypted | `SECRET_STORE_FAILED` | Leaves file untouched until overwritten; never logs bytes. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Main-frame trust, tickets, dispatch, start secret | `src/shell/trust.ts`, `matter-window.ts`, `src/server/window-door.ts`, `src/door/ticket.ts`, `socket.ts`, `dispatch.ts`, `start-secret.ts` |
| Permissions, confirmations, secrets, installs | `src/quark-host/router.ts`, `permission-card.ts`, `shown-input.ts`, `src/server/confirmations.ts`, `confirmation-answers.ts`, `allowed-actions.ts`, `src/home/permissions.ts`, `secrets.ts`, `registry.ts` |
| Pairing, Tailscale Serve/Funnel, devices, computers | `src/door/devices.ts`, `session.ts`, `pair-page.ts`, `tailnet.ts`, `device-tickets.ts`, `src/server/computers.ts`, `devices-handlers.ts`, `terminal-links.ts`, `served-routes.ts` |
| Own-network, remote agents, remote updates, loopback | `src/contract/own-network.ts`, `forwarded.ts`, `computer-agents.ts`, `src/server/computer-agents.ts`, `remote-update.ts`, `src/door/loopback.ts`, `src/server/loopback-proxy.ts`, `loopback-ports.ts`, `src/shell/loopback-views.ts` |
| Paired computer skills sync | `src/contract/synced-items.ts`, `skills-sync.ts`, `src/home/skills-sync.ts`, `src/server/skills-sync.ts`, `skills-sync-files.ts`, `served-routes.ts` |
| CSP, app origins, webview/frame guards, privacy hosts | `src/contract/page-files.ts`, `src/shell/app-scheme.ts`, `src/contract/app-frames.ts`, `src/server/mcp-apps.ts`, `src/contract/privacy.ts`, `tests/about-privacy-hosts.test.ts` |
