# How Matter works

Matter is a desktop app that runs [quarks](glossary.md#quark): small apps a person asks an agent to build, or installs. A quark owns its data, its windows, its settings and the tools agents use on it. Matter owns everything around them: installing, running and stopping them, drawing them as one app, what agents may do, and what only the person may answer.

```mermaid
flowchart TB
    you["You"]
    page["Matter's page:<br/>its shell and every quark's windows"]
    main["Matter (main)"]
    quarks["Quarks' backends, a process each"]
    agents["Agents, through one endpoint"]
    home["The home, on disk"]
    you --> page
    page <--> main
    main <--> quarks
    main <--> agents
    main --> home
```

Everything goes through the middle. A quark never talks to another quark, to its own window or to an agent except through Matter, which checks each call on the way.

## Where things live

Code is the reference. See [Matter's words](glossary.md) for terminology and the [quark contract](quark-contract.md) for the exact rules a quark is built to.

| Area | Path | What it owns |
| --- | --- | --- |
| Shell | [`src/shell/`](../src/shell/) | Electron main process, native windows, webview isolation, trust tickets, loader boot |
| Renderer & UI | [`src/renderer/`](../src/renderer/), [`src/ui/`](../src/ui/) | Matter's page, tiled window layout, conversations, shared `@matter/ui` primitives |
| Server | [`src/server/`](../src/server/) | Main server process, lifecycle, skills sync, remote computer agent routes |
| Quark host | [`src/quark-host/`](../src/quark-host/) | Quark processes, slots, call router, permissions gate, live state, gluons, `/mcp` endpoint |
| Agents | [`src/agent/`](../src/agent/) | Engine drivers (Claude, Codex, OpenCode, Pi, Antigravity), sessions, turns, subagents, schedules |
| Remote door | [`src/door/`](../src/door/) | Pairing, Tailscale Serve access, remote sessions, loopback forwarding |
| Home & state | [`src/home/`](../src/home/), [`src/state/`](../src/state/) | On-disk home layout, atomic writes, secrets, processes tracking |
| Installer & updates | [`src/installer/`](../src/installer/), [`src/updates/`](../src/updates/) | Quark installs, marketplaces, kit builds, Matter self-updates |
| SDK & testing | [`src/sdk/`](../src/sdk/), [`src/testing/`](../src/testing/), [`src/contract/`](../src/contract/) | `@matter/sdk`, `@matter/testing`, wire contracts, manifests |
| Dictation & themes | [`src/dictation/`](../src/dictation/), [`src/themes/`](../src/themes/) | Voice dictation engine, theme definitions |
