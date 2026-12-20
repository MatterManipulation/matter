---
title: Outside agents
summary: Connect Claude Code, Codex or any MCP client to Matter with one command.
---

An agent you already run gets what Matter's own agent gets: your quarks' tools and skills and Matter's tools, under the same allowed actions ([What agents get](/docs/connect/what-agents-get)). Matter has to be open for it to reach them.

![Claude Code, Codex or any MCP client connects through Matter's endpoint to every quark's tools](figure:agents-connect)

## Add Matter to your agent

Open **Settings → Providers → All agents → Advanced**. Under **Connect another agent**, copy your agent's command and run it in a terminal:

```sh
claude mcp add --scope user matter -- ~/.matter/bin/matter mcp
codex mcp add matter -- ~/.matter/bin/matter mcp
```

It adds Matter for all your projects, as a server named `matter`. The command in Settings names your own Matter's folder (`<home>/bin/matter mcp` on macOS and Linux, or the `cmd /c ...matter.cmd mcp` command Settings copies on Windows). Any other MCP client that can start a local command over standard input and output takes the same command in its configuration. Running `<home>/bin/matter` on its own opens Matter.

The command keeps working after Matter restarts. A [separate Matter](/docs/use/data#a-separate-matter) has its own command in that folder's `bin`.

## How it differs from Matter's agent

| What | Matter's agent | An outside agent |
| --- | --- | --- |
| A tool that takes a while | Is told the result | Checks with `matter_task` |
| A quark's message later, such as when what it watches changes | Receives it | Can't receive it |
| Pages and schedules in its conversation | Yes | No: it has no conversation in Matter |
| [Helpers on any engine](/docs/use/agent#see-a-subagents-work) | On every engine | No |

Every outside agent connects with the same token, `mcp-token` in Matter's folder, which opens only the endpoint on this computer.
