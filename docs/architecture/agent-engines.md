# Engines and drivers

Choose Claude Code, Codex, OpenCode, Pi, or Antigravity. Matter runs your installed binary (or its vendor installer; Pi gives its command) and signs you in where supported. Each engine has a [driver](../glossary.md#driver) translating its protocol into Matter's events and requests.

```mermaid
flowchart TB
    R["The conversation's session"]
    subgraph D["A driver"]
        C["catalogue, identity"]
        O["open, fork"]
    end
    subgraph S["A driver session, in its scope"]
        V["events, one ordered stream"]
        Q["requests: approve, ask"]
        M["prompt, steer, interrupt"]
    end
    G["The engine's process"]
    R -->|"open"| O
    O -->|"opens"| S
    V -->|"read in order"| R
    Q -->|"DriverHost"| R
    R -->|"calls"| M
    S <-->|"its protocol"| G
```

```mermaid
stateDiagram-v2
    direction LR
    [*] --> NotOnThisComputer
    NotOnThisComputer --> Installing: Install
    Installing --> NotOnThisComputer: Cancel
    Installing --> Failed: it couldn't
    Failed --> Installing: Try again
    Installing --> OnThisComputer: Matter hasn't heard who it runs as
    [*] --> OnThisComputer: the person's own program
    OnThisComputer --> SignedOut: the engine says nobody is signed in
    SignedOut --> Ready: Sign in
    OnThisComputer --> Ready: it names an account, or needs none
```

## Rules

- **One driver contract (`EngineDriver`).** No engine protocol leaks past `src/agent/drivers/engine.ts`. Optional capabilities (`implement`, `stopSubagent`, `stopCommand`, `underCall`, `mcpApps`, `relist`) are typed by presence; every driver implements `generate`, `steer`, `compact`, and `fork` (Antigravity's `fork` refuses).
- **Scoped sessions and tracked processes.** Ending a session's Effect scope withdraws all requests and kills every process group spawned via `EngineLauncher` (which strips `ELECTRON_RUN_AS_NODE`). Install, update, and sign-in run as one mutually exclusive scoped fiber per engine (`admitted`, `engine-command.ts`); only Cancel ends them.
- **One ordered event stream.** Slow readers backpressure the engine (Pi fails past 4,096 waiting records). Engine exit fails the stream with `ENGINE_ENDED`. Drivers forward only renderable requests to `DriverHost` and decline the rest.
- **Person's binary first, verified by version.** Lookup checks login `PATH` (never relative paths or Matter's home), then the installer's default path, verifying version first (`--version`, or ACP `initialize` for `agy` since `agy --version` unpacks). Engines pin `triedWith` (advisory if older) and `oldest` (hard refusal). Keep the advisory separate from failures. Only a compatibility check or an explicit engine refusal warrants a version diagnosis. Raising either requires verifying read-only untrusted-folder isolation (`pnpm probe:untrusted-folder` / [trust](trust.md)).
- **Release checks and installation-aware updates.** Each computer checks installed programs on startup, hourly, and on **Check again** in Updates (2 concurrent, 10 s / 256 KiB cap, stable newer releases only; Homebrew formula/cask, Google's manifest for non-Homebrew Antigravity, npm latest otherwise). Settings → Providers and Updates share offers, progress, and failures: updates re-verify path, version, manager, and offered release before running the vendor updater, writable global npm prefix (pinned to `https://registry.npmjs.org/`), or official Homebrew `brew upgrade` (with `HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1`), serialize `npm` and `brew` per computer in the agent service (other copies stay manual; non-Homebrew Antigravity updates itself), wait until the binary re-verifies at or above the offered release, and refresh identity/options in the background.
- **Claude's SDK downloads on first real use, never shipped.** Installers exclude `@anthropic-ai/claude-agent-sdk` (license boundary). Only an explicit `Use` plus verified `SignedIn` fetches the exact pinned tarball from `registry.npmjs.org` (no redirects, 5 min cap), verifies SHA-512 and unpacked file hashes, imports before atomic rename into `<home>/claude-sdk/<version>/`, and never runs an unpinned copy. Passive listings and restores hold no `Use` and never download.
- **On-demand identity, cached-first options.** Matter never probes every engine at startup. Catalogue reads return cached data immediately and pace background checks (`checkBehind`, 1 min floor to 15 min backoff) without starting user MCP servers (except OpenCode, which cannot suppress them). Signing in reconnects only idle conversations.
- **Structured signals, mode fidelity, relative paths.** Failures and sign-out come from structured fields (except OpenAI's account refusal and `agy`'s tool-regex prose). Mode refusals pass `ApprovalAnswer.unasked`. Claude re-applies an explicit canonical model ID after init and mode changes (Plan can promote Haiku to Sonnet). Step titles relativize paths under the conversation folder.
- **Endpoint health and moving tools.** Tools status comes solely from what the engine reports about its `matter` MCP server. When quarks change, Claude/OpenCode/Pi relist via MCP `tools/list_changed`, Codex resumes its thread in place (`relist`), and Antigravity routes quark calls through `matter_quark_call` (staying under its MCP tool byte budget). Stale-schema calls fail `INVALID_INPUT` carrying current `inputSchema`.

## Connectors and plugins

**Settings → Providers** has a tab for each engine: how it stands, then its connectors (one app, such as Gmail) and plugins (bundles of skills and connectors). These are the engine's own, on its account or this computer, so a change also holds outside Matter.

- **Read when looked at.** A tab reads its engine's lists when it opens, after a change, and once on return from setup; leaving it ends the read, except Codex's directory, which the server finishes. A tab opened again after five minutes checks behind the old rows. Reads run in the engine's catalogue folder and send no prompt, but may start the person's MCP servers.
- **The engine alone says what is connected.** Codex: `app/installed`; its directory (`app/list`, 35 to 50 s) only says what could be added, so the server keeps it in `<home>/cache/codex-directory.json` (0600) for one account and workspace, shows it at once, asks again after 24 hours or on Refresh, and deletes it at another account or a sign-out. Claude: a temporary SDK session, or `claude mcp list --json` before the SDK is here.
- **Accounts connect on the provider's site.** **Connect** opens ChatGPT's or claude.ai's page on the device that asked. Matter never sees a service's sign-in.
- **A write is checked against the engine's list first.** Install, uninstall and switches name an exact plugin and marketplace (`validPluginName`), queue in the order pressed, and refuse if the list changed. Install and Uninstall ask first, naming the computer. Uninstall takes only what the person installed.
- **Antigravity's plugins are listed, never changed.** A plugin's service signs in only in `agy`'s own `/plugin` and `/mcp` panels, and `agy acp` (1.6.1) says nothing about one that isn't signed in: its tools are just absent. The tab opens `agy` in the person's terminal (`openCommand`, through the `Shell` hook) or gives the command to copy.
- **The page gets names, not credentials.** It receives the account's email, names, descriptions, states, public setup links and logos, never a server's configuration, a signed image link or an installed path. Logos load by key, for visible rows only, from the hosts in `src/contract/privacy.ts`.

## The five engines

| Engine | Protocol & read-only | Fork & steer | Key limits & invariants |
| --- | --- | --- | --- |
| **Claude Code** | Downloaded Agent SDK; engine `plan` | Same folder; `steer` (`held`) | Live choices; `strictMcpConfig` on probes (dropped under `managed-mcp.json`); in-place `reconnectMcpServer`; native `implement` & `autoCompactWindow`. |
| **Codex** | `codex app-server` JSON-RPC; engine `plan` | Anywhere; immediate `turn/steer` | Choices apply per prompt; `request_user_input_async` draws a card answered as a silent message; `relist` reloads thread tools; decline notes sent as follow-up message. |
| **OpenCode** | `opencode serve` loopback HTTP (password off env); permission rules | Same folder; `steer` (`held`) | `codemode: false` keeps inner quark calls visible; HTTP 402 → `noCredit`; correlates parts by `(session, message, kind, ordinal)`; no implement cards or side questions. |
| **Pi** | `pi --mode rpc` + private `pi-gate.ts`; Matter read-only | Anywhere; queued `steer` | `--no-approve` blocks project `.pi` extensions; Matter MCP is `deferred` (except `ALWAYS_LOADED_TOOLS`); `x-matter-tool` recovers hashed names; Matter's MCP name is always `matter_app`, since a new one empties the provider's prompt cache, and proves nothing: a tool is Matter's by the random word the gate sends each session (`x-matter-echo`), which the endpoint says back in its instructions; asks on every change. |
| **Antigravity** | `agy acp` JSON-RPC; Matter read-only (`default` + declines) | No fork; prompt `steer` | User's default profile + isolated temp dir; `x-matter-own-tools: 1` (MCP budget); snapshots session SQLite (`antigravity-outcome.ts`) for hidden API/quota errors; quota via `agy usage --json`. |

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Missing binary, failed installer, bad shim, unreadable `PATH` | Holds at `needsSetup` or shows last line (tokens redacted) with **Check again** / **Try again**; never auto-retries. |
| Binary below `oldest` (`agy` < 1.5, `pi` < 1.1, `opencode` < 2.0, Claude `cli_version_too_old`) | Fails `ENGINE_TOO_OLD` with update advice—no timed retry, no Sign in. |
| Signed out | `ENGINE_SIGNED_OUT` marks engine signed out and holds at `needsSignIn`. Claude uses `claude auth status --json` and `gateway_signin_required` only. |
| Pi cannot renew a provider's sign-in | The failed turn names that provider when Pi lists another provider. Only a failure of the sole provider marks Pi signed out. |
| Claude SDK download/verify fails (offline, HTTP/redirect, timeout, hash mismatch, disk full) | Unpacks/keeps nothing, cleans staging dir, names `registry.npmjs.org` with **Try again**. Queued sends don't auto-retry on restart; tampered copies re-download on hash mismatch. |
| Matter's tools stop reaching engine | Watcher retries 3× (`TOOLS_REPAIR`, reconnecting in place on Claude), tells agent once per session, and offers **Reconnect** / **Stop and reconnect**. |
| Antigravity rejects an MCP tool regex (lookahead/behind/backref) | Detects `agy`'s prose refusal (`refusalOf`) and fails turn with `toolsRefused`. |
| Pi tool-name hash collision (prefix + 8-hex hash) | Pi silently keeps only the second tool; undetectable by Matter. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Contract, specs, binary lookup, launcher, commands | `src/agent/drivers/engine.ts`, `src/agent/{engines,engine-program,engine-process,engine-command}.ts` |
| Installers, releases, updates, options probe/cache, standing UI | `src/agent/{installer,engine-managers,engine-releases,engine-update,engine-options,options-probe}.ts`, `src/renderer/engine-standing.ts` |
| Claude SDK pin, download/verify, readiness UI | `src/agent/claude-sdk-fetch.ts`, `src/agent/drivers/claude-sdk.ts`, `src/home/claude-sdk.ts`, `src/renderer/first-use.ts` |
| Connectors and plugins: contract, lists, directory, logos, page | `src/contract/integrations.ts`, `src/agent/drivers/{codex-integrations,codex-plugins,claude,marketplace-plugins,antigravity-integrations,connector-catalog}.ts`, `src/server/{codex-directory,connector-icons}.ts`, `src/renderer/settings/{Integrations.tsx,integration-lists.ts}` |
| Drivers, runtime, tool-health watcher | `src/agent/drivers/{claude,codex,opencode,pi,antigravity}.ts`, `src/agent/engine-runtime.ts`, `src/agent/engine-session/matter-tools.ts` |

See [An agent's tools, skills, cards and MCP Apps](agent-tools.md) for endpoint wiring and quarks' skills.
