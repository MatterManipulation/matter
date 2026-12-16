# Subagents

Any agent in Matter can start a helper on any [engine](../glossary.md#engine), its own included. Each helper is a full [conversation](../glossary.md#conversation) in the same folder (or a worktree), with its own journal, lane, session, cards, and endpoint token.

```mermaid
flowchart TB
    P["The starter's conversation"]
    M["Matter's endpoint"]
    H["Helpers"]
    C["The helper's conversation"]
    E["The helper's engine"]
    P -->|"matter_subagent_*"| M
    M -->|"the caller's tree's helpers"| H
    H -->|"task, messages, access bound"| C
    C --> E
    E -->|"its own token"| M
    H -->|"row, result, questions"| P
```

## Rules

- **Flat tree, fixed addresses, no depth cap.** Helpers live side by side in `<root>/helpers/<id>/` with `{ kind: "helper", parent, helper }`, where `parent` is always the root conversation (or remote tree). Engine-native subagents stay inside the parent's journal. Outside agents fail `SUBAGENT_NO_CONVERSATION`.
- **One bridge (`Helpers`), tree-scoped visibility.** Any agent in a tree can read or message any helper in it (matched by row name, exact ID winning on collision; unknown/cross-tree fails `SUBAGENT_UNKNOWN`). Only its starter or root agent may stop it (`SUBAGENT_NOT_YOURS`); only its starter waits on it or answers its questions.
- **Access stays within the tree's bound unless overridden by the person.** Helpers inherit a bound capped by their starter's and tree's mode, re-narrowed before every prompt and whenever the tree tightens (`Helpers.narrow`). Approvals obey the narrower bound immediately, and messages wait for a narrower turn. Only the person picking a mode in the helper's composer via trusted IPC (`chosenMode`) can exceed the tree's bound (sub-helpers remain tree-bound).
- **Optional worktree isolation (`isolation: "worktree"`).** The tree's quark plans (`Copies.plan`, [quark contract](../quark-contract.md#copies)) before `helper.json` is written and readies (`Copies.open`) before each dispatch. The quark owns cleanup; Matter never deletes worktrees.
- **Six read-declared tools, and Stop vs Waiting.** `matter_subagent_{start,send,stop,answer,read,wait}` declare read-only so they run unasked; only `matter_subagent_start` is always loaded on Claude and Pi. `matter_subagent_wait` (max 3,600 s) returns immediately when nothing runs or the person steers into the starter's turn. A helper idle while sub-work runs stands Waiting (`SUBAGENT_NOT_WORKING` on Stop). Stopping a starter leaves helpers running; closing the tree closes all.
- **Single-source outcomes, reliable reports, shared cards.** `endingOf` drives both starter report and helper row. Results inline up to 16 KB (longer ones point to `matter_subagent_read`) and deduplicate by delivery ID (`carried` for waits). Starter reports marked `unknown` replay on reconnect; work sent to a helper never auto-resends. Cards float over every view in the tree (starter may answer question cards only); helpers survive reconnects, engine switches, and restarts ([Turns](agent-turns.md)).

## Helpers this computer starts on another

An agent here (X) starts a helper on a paired computer (Y) via `on` and `folder` (`matter_engines` and quark/install/screenshot/appearance/window tools accept `on` too). X calls Y server-to-server over `computers.json` (`POST /computer/tool` and one blocking `POST /computer/helpers` follow per computer, up to 50 s with backoff).

- **Row first, safe retry.** X records the ID in `<home>/agent/helpers-elsewhere.json` and writes the row before calling Y so every follow names the helper from inception. Only a lost start answer retries once under the same ID; arbitrary tool calls never auto-retry.
- **Idempotent sync and resting.** Y returns `standing` and undelivered `told` items; X advances `taken` only after writing to the starter's journal. Once settled with nothing waiting, X drops it from the index (cap 256) so Y closes its tree; a later message re-names it while kept (`SETTLED_KEPT`).
- **Lifecycle and UI.** Tree closure or computer removal stops remote helpers via follow (Matter quit does not). Remote rows show the computer's glyph and open `FarHelperView` directly on Y; remote tasks mirror into local `Tasks`.

## Helpers another computer starts

An agent on a paired computer (X) reaches helpers here (Y) via `/computer/tool` and `/computer/helpers` (`ComputerAgents`, `LinkedTrees`).

- **Strict one-hop boundary.** Every call through `/computer/tool` and every helper in a remote-started tree is refused all cross-computer tools (`COMPUTER_ONE_HOP`, `src/quark-host/one-hop.ts`).
- **Isolated linked trees and monotonic bounds.** Each remote helper owns `<home>/linked/<device>/<tree>/`, isolated from other trees. Bounds carry `(run, at)` so stale follows never widen access. Omission from a fully decoded follow closes the tree (keeping up to 50 closed trees read-only). Unpairing revokes tokens first, cancels tasks/cards, and closes all trees (`404`, `NOT_PAIRED_HEADER`).
- **Remote security gates.** Paired session only, 503 when Remote access is off, 409 on build mismatch (`build` decoded first), bounded payloads/images (`RESULT_TOO_LARGE`). Remote installs confirm locally (`replace`, `upstream`, kept-data adoption refused; folder installs snapshot and reject drift). Remote screenshots obey local `seeWindows` and block if a secret card shows.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Unknown, cross-tree, or shared name | Fails `SUBAGENT_UNKNOWN` (lists names) or `SUBAGENT_NAME_SHARED` (both IDs). |
| Broad access, unauthorized stop, bad worktree | Fails `SUBAGENT_ACCESS_REFUSED`, `SUBAGENT_NOT_YOURS`, or `SUBAGENT_NO_WORKTREE`. |
| Worktree `open` fails, or bound narrows | Refuses that message; next retries or uses narrower bound. |
| Unconfirmed helper work vs starter report | Helper work (`unknown`) fails without resend; starter report (`unknown`) replays on reconnect. |
| Aged-out remote helper, unreachable task >5 min, second hop, card past bound | Fails `SUBAGENT_NOT_KEPT`, `COMPUTER_TASK_UNANSWERED`, `COMPUTER_ONE_HOP`, or `ANSWER_PAST_BOUND`. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Local helpers, outcomes, tools, storage | `src/agent/{helpers,helper-rows,subagents}.ts`, `src/home/helpers.ts`, `src/quark-host/matter-tools/subagents.ts` |
| Cross-computer caller, remote tools, one-hop guard | `src/agent/{helpers-elsewhere,helpers-elsewhere-calls}.ts`, `src/quark-host/matter-tools/there.ts`, `src/quark-host/one-hop.ts`, `src/server/computers.ts` |
| Cross-computer host, linked trees, UI | `src/server/computer-agents.ts`, `src/agent/linked-trees.ts`, `src/contract/computer-agents*.ts`, `src/ui/conversation/{WorkLine,WorkStrip,SubagentView}.tsx` |
