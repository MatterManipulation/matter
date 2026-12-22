# An agent's tools, skills, cards and MCP Apps

Every session wires Matter's [endpoint](../glossary.md#endpoint), instructions, and quarks' skills into the engine. Quark [cards](../glossary.md#card) render natively in Matter's page using the quark's UI; third-party MCP Apps run in sandboxed frames.

```mermaid
flowchart TB
    S["A session starts"]
    E["Matter's endpoint and token"]
    I["Matter's instructions"]
    K["Quarks' skills"]
    S --> E
    S --> I
    S --> K
```

```mermaid
sequenceDiagram
    participant E as The engine
    participant M as Matter (main)
    participant Q as The quark's process
    participant D as The driver
    participant P as Matter's page
    E->>M: calls the quark's tool
    M->>Q: Invoke
    Q-->>M: its structured result
    M-->>E: the answer
    M->>D: what the call shows, under its own ID
    E->>D: reports the call
    D->>P: the card, on the call's record
    Note over P: drawn with the quark's own UI
```

```mermaid
flowchart TB
    subgraph PG["Matter's page"]
        F["The app's frame"]
    end
    M["Matter (main)"]
    A["The agent process"]
    E["The conversation's engine"]
    S["The app's own server"]
    M -->|"its document"| F
    F -->|"calls, by token"| M
    M --> A
    A -->|"same engine and session"| E
    E --> S
```

## Rules

- **Endpoint tokens never touch a command line.** Main passes tokens in start/open messages; drivers deliver them via environment or thread config. [The endpoint](endpoint.md) owns tool dispatch; engines relist moving quark tools per [Engines and drivers](agent-engines.md#rules).
- **Instructions and verified quarks' skills load per session.** New sessions receive instructions at connect; resumed sessions only when changed (`told`). Non-side-question sessions receive enabled, verified quarks' skills from main (agent process never reads the registry): Claude via local plugins, Codex via `skills/extraRoots/set`, OpenCode via `OPENCODE_CONFIG_CONTENT` (braces escaped against `{env:…}`), Pi via `--skill`, and Antigravity as temp copies in `additionalDirectories` (since `agy` may write into given folders and ignores symlinks/manifests).
- **The person's own skills reach every engine.** Skills live in `~/.agents/skills/<name>/SKILL.md`, which Codex, OpenCode, Pi and Antigravity read directly. Before each Claude session starts, Matter links each skill folder from `~/.agents/skills` into Claude's skills folder (`$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills`, creating it if missing) with symlinks on macOS/Linux and directory junctions on Windows, removes dead same-named links pointing into `~/.agents/skills`, and leaves existing folders, aliases and links to elsewhere untouched.
- **Quark cards arrive out-of-band and draw natively.** Main tags `CallShows` (card, [gluons](../glossary.md#gluon), opened window) with the active turn (`UnderCall`). Claude and Codex join by call ID (`UnderCallJoin`, bounded buffers); OpenCode and Pi lack call IDs, so Matter draws a standalone `card:<id>` row. Cards render via `ViewSlot` from structured data, never display strings, and open windows only on user click.
- **MCP Apps are bound and sandboxed (Claude and Codex only).** Matter's own server never gets a frame. Apps bind to exact `{ engine, session, serverIdentity }` (digest of config, dir, and endpoint—never env/headers) and fail coded if any changes. Frames use `sandbox="allow-scripts"` served at `app://mcp-apps/<token>` with CSP from declared `connectDomains`/`frameDomains` (`mayLoad` guards nested frames), capped at 4 MB/doc, 32 MB total, 640 px height.
- **App calls obey the conversation's [mode](../glossary.md#mode) and re-check the catalogue.** Non-read-only app calls route through the engine session under its mode (refused in Plan; unasked in Works on its own or per-server Always allow in `<home>/app-servers.json`). One waiting card per server (`APP_ASKING`; frame close withdraws with `APP_CLOSED`). Drivers authorize against a fresh tool list and re-verify the tool and read-only flag after approval (`AppCatalogue.authorize`).

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Engine, session, or server identity changed | Refuses document open or tool call with a coded error. |
| App server still starting | Waits up to 30 s (`untilStarted`), then fails coded. |
| 32 MB document cap reached | Evicts already-loaded documents if possible; else refuses with **Try again**. |
| Quark updated/removed mid-session | `matter_skill` reads live; OpenCode watches skill folders; other engines reload on next session. |
| User's `OPENCODE_CONFIG_CONTENT` isn't plain JSON | Left untouched; OpenCode falls back to `matter_skill`. |
| Linking `~/.agents/skills` for Claude fails | Logged as a warning to `_agent.log`; the session still starts. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Instructions, skills, cards, call join | `src/sdk/{matter-instructions,cards}.ts`, `src/quark-host/{quark-tools,cards}.ts`, `src/agent/drivers/{under-call-join,opencode-server,antigravity-skills,claude-skills}.ts` |
| MCP Apps hosting, CSP guard, authorization | `src/server/mcp-apps.ts`, `src/contract/app-frames.ts`, `src/agent/engine-session/apps.ts`, `src/agent/drivers/mcp-apps.ts`, `src/home/app-servers.ts` |
| Native card slot and app frame UI | `src/renderer/{ViewSlot,McpAppFrame}.tsx`, `src/renderer/mcp-app-host.ts` |
