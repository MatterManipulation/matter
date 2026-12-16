# The conversation and its engine session

A [conversation](../glossary.md#conversation) keeps everything you and one agent said and did in one folder, whichever [engine](../glossary.md#engine) runs it. Matter's agent and every quark's agent share this layout and [journal](../glossary.md#journal).

```mermaid
flowchart TB
    A["home/agent/, Matter's agent"]
    Q["home/agent/quarks/…/key/, a quark's"]
    F["A conversation's folder"]
    T["transcript.jsonl, the journal"]
    E["engine.json, its engine now"]
    S["a session file per engine"]
    I["images/, calls' pictures"]
    D["agent.json, a quark agent's descriptor"]
    A --> F
    Q --> F
    Q --> D
    F --> T
    F --> E
    F --> S
    F --> I
```

```mermaid
flowchart LR
    V["The engine's events"] --> L
    M["Messages, from anyone"] --> L
    P["What Stop writes"] --> L
    L["The conversation's lane"] --> O
    A["A card's answer"] --> O
    O["The journal's own order"] --> J[("The journal")]
    L --> S["The session file"]
```

```mermaid
stateDiagram-v2
    [*] --> queued: no turn can take it
    [*] --> sending: steered into the turn
    [*] --> accepted: typed in another client
    queued --> sending: its own turn starts
    sending --> accepted: the engine took it
    sending --> unknown: the engine ended first
    sending --> rejected: it never reached a turn
    sending --> queued: the engine didn't take it
    accepted --> queued: Send now raced the stop
    unknown --> queued: Send now raced the stop
    queued --> returning: Stop, the person's
    sending --> returning: Stop, the person's
    sending --> dropped: Stop, another sender's
    returning --> dropped: a box took it back
```

## Rules

- **One serial [lane](../glossary.md#lane), plus immediate escapes.** Engine events, messages, session steps, and session-file updates serialize in one lane. Stop, card answers, and `open` bypass it so a hanging start never blocks Stop or cards; card answers write directly via the journal serializer. `EngineSession` wires one way: `state → records → turns → asks → messages → subagents → options → compaction → connection → apps`.
- **One ingress, durable queue, live timestamp.** All senders enter via `SessionMessages.arrive`; mid-turn messages steer if accepted, else wait `queued` across quits, crashes, and switches. Non-command prompts append a local timestamp (`Matter: YYYY-MM-DD HH:MM TZ`) at dispatch only—never stored in the journal or cached instructions.
- **Atomic session files and safe switches.** `changeSession` serializes read-modify-writes to `session.<engine>.json` so background writers never clobber a stricter mode. Switches save `carriedMode` (never raising access) immediately, copy it again when the old session ends, and write a `switch` record before the new engine's first turn.
- **The [mode](../glossary.md#mode) is strictly the person's.** `chosenMode` is the sole authority. Unsupported saved modes open read-only at `needsChoice`. Narrower engine-reported modes (e.g., Plan) are followed; broader ones halt at `needsChoice`. Claude's "Allow edits for this conversation" persists `acceptEdits` before answering.
- **Choices, catch-up, and compaction.** Model changes reset options the new model lacks. Before a new engine's first non-command prompt, catch-up sends unseen messages, question replies, and compact work summaries (never `unknown`) oldest-first, capped at 64,000 chars and remaining context. Engine resets (Claude `/clear` changing `session_id`) save the new ID and resend instructions. `compaction.ts` runs manual, target (`autoCompactWindow` live on Claude; post-turn elsewhere), and Claude cache-TTL idle compaction (2 min before expiry at ≥200K tokens).
- **Structured questions and bounded media/paths.** Drivers map structured signals to `QuestionField` (never prose), mark custom answers `{ own }`, validate replies (`answerSchema`), and record `asked` (redacting secrets) before answering. Tool images save to `images/<sha256>.<ext>` (≤20 MB, ≤8/call); attachments copy to ID-keyed folders (≤50/message; ≤5 MB image; ≤64 KB text for Antigravity). Path opens resolve strictly inside main's folder (`insideFolder`).

### What Matter answers for the person

Matter auto-answers permission requests only per `policy` (`src/agent/engine-session.ts`); all else becomes a card.

| Session mode | Permission request |
| --- | --- |
| Works on its own (`own`), and latest choice | Allowed once unasked (safety checks included) |
| Decides when to ask / Asks before each change | Approval card, except Matter read-only tools and tools with Matter's card (`asksThePerson` / quark `asks`) |
| Plan (Claude, Codex, OpenCode) | Approval card, except Matter read-only tools |
| Read-only (quark read-only, or Pi) | Matter's tools run; all else refused unasked |
| Side question | All refused unasked (no endpoint) |
| No mode yet | Blocked (`needsAccess` or `needsSignIn`) |

Stricter pending choices apply immediately: full access holds only when both live and latest. `readOnlyHint` tools run unasked (outside side questions), matched by exact name. Codex uses `default_tools_approval_mode: "writes"` with Allow once / Deny only so overrides cannot outlast Matter's mode. An unreadable session file fails closed (no unasked full access unless pending; read-only refusals and Matter read-only tools hold).

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Journal write fails | Pauses writes until **Try again** (`TRANSCRIPT_TRUNCATE_FAILED` if rollback failed). |
| Damaged/newer journal line, or crash | Skips unreadable lines without rewriting; `Transcript.open` repairs cut lines (`sending` → `unknown`, open turns/calls → `interrupted`). |
| Choice refused or 60 s timeout (`CHOICE_MS`) | Holds at `needsChoice`, or drops connection. |
| Structured retry event | Shows "Trying again…" (`AgentState.retrying`) until next step or end. |
| Approval denied with words | Cascades denial and reason to remaining waiting cards in the turn (and announced batch steps on Claude). |
| Codex `request_user_input_async` | Card persists past turn/Stop, answered as silent message; dropped on reconnect/switch/quit. |
| Question declined | Sends explicit decline text so engines don't stall or abort (OpenCode 2.2.6 aborts on blank cancel). |
| Missing attachment / unsupported form | Marks `rejected` (`ATTACHMENT_MISSING`), or declines form whole. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Session, lane, journal, options, asks, compaction | `src/agent/engine-session.ts`, `src/agent/engine-session/{state,journal,messages,options,asks,compaction,connection}.ts` |
| Files, transcript, sessions, images, attachments | `src/home/{transcript,conversation-files,agent-sessions,tool-images}.ts`, `src/server/attachments.ts` |
| Catch-up, questions, engine switch, path jail | `src/agent/catch-up.ts`, `src/sdk/agent-questions-schema.ts`, `src/agent/engine-selection.ts`, `src/server/inside-folder.ts` |
