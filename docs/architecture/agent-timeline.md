# How a conversation is drawn

Every conversation in Matter looks and behaves the same—whether it belongs to Matter's agent or a [quark's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent)—covering messages, tool work, pending asks, the message box, Stop, and Find. One component draws them all, in Matter's window or a quark's.

```mermaid
flowchart TB
    subgraph AP["The agent process"]
        J["The journal"]
        P["AgentEntry records"]
    end
    M["Matter (main)"]
    subgraph PG["Matter's page"]
        S["A conversation's store"]
        C["ConversationAt"]
    end
    J --> P
    P -->|"numbered news"| M
    M -->|"the bridge"| S
    S --> C
    C -->|"the person's acts"| M
```

The [journal](../glossary.md#journal) reaches the page as public `AgentEntry` records through main, and the person's acts travel back over the same bridge.

## Rules

- **One component, public records only.** `ConversationAt` (`src/ui/conversation/AgentConversation.tsx`) renders every conversation from public `AgentEntry` records (`src/agent/public-agent.ts`). Unstarted conversations (`NewConversation`) reuse the same composer, picker, draft store, and outbox.
- **Windowed journal sync and cheap streaming.** Snapshots are windowed in the agent process (~1 MiB / last 10 turns) so full transcripts never cross IPC: heavy completed tool payloads and ended-turn thoughts are trimmed and hydrated on demand (`entries`), while active, waiting, failed, card, `think`, and subagent records arrive whole (`src/agent/journal-window.ts`). The page retains up to 24 unshown conversations (`HELD_UNSHOWN`) and catches up by feed sequence (`HeardTo`), reloading the latest window if the feed restarted or >1 MiB changed. Streaming preserves unchanged record identity (`keptWhereEqual`) and re-parses only the trailing Markdown block (`tests/conversation-render-cost.test.tsx`).
- **One pending-request panel over the composer.** Approvals, agent questions, and call confirmations funnel into one `PendingPanel` (oldest first, briefly disarmed between cards so stray taps never answer the next ask). The transcript carries no interactive answer buttons; approvals show structured action headings and diffs (or a quark's `describeCall` line once running; see [Saying a call in one line](../quark-contract.md#saying-a-call-in-one-line)). Tools marked `picturesFor: "agent"` hide returned images from the UI while keeping them for the model.
- **Per-turn folding and worked time.** Completed and stopped turns fold under their own worked-time summary (excluding wait-on-person intervals), leaving the final answer, subagent rows, approvals, answered questions, and stopped-turn failures visible (`folding.ts`). Tool visibility (`toolCalls`) defaults from Settings → You unless explicitly set.
- **Idempotent sends, drafts, and offline outbox.** Every user message carries an ID accepted at most once (`ConversationFeed.keep`). Surely refused sends return straight to the draft with their reason; messages sent while away or dropped in flight stay in the persisted outbox (`waiting` / `resending` / `unknown`, with offline attachments staged in IndexedDB up to 32 MB/file, 64 MB/message). Waiting messages auto-send once on reconnect only when visible, re-read on the new connection, and the journal hasn't moved on; unknown-outcome messages never auto-return to the draft so they cannot double-send. Turn-mutating acts (Stop, Try again, Reconnect) wait until the conversation is re-read after reconnect.
- **Trusted-page acts and scoped `Run`.** User acts (`AgentControlsBridge.act`) route through Matter's bridge addressed to `{ computer, conversation }`; installation attribution is UI convention, not a boundary, since quark windows share Matter's page ([What is trusted](trust.md)). Code-block `Run` appears only on agent-written shell blocks when exactly one running quark serves the `Shell` hook; main resolves the folder from the conversation's address.

```mermaid
flowchart LR
    B["Run on a shell block"] --> H["ConversationHost.runShell"]
    H -->|"matter.runShell: the code, the conversation's address"| M["main"]
    M -->|"resolves the conversation's folder"| Q["QuarkHost.runShell"]
    Q -->|"exactly one running quark serves Shell"| T["its run({ code, folder })"]
    Q -.->|"none, or several"| F["a coded failure, shown in the block"]
```

- **Subagents, side questions, Find, and scroll.** [Helpers](agent-subagents.md) and native subagents open in-column while keeping parent scroll and folds; at most one side question runs per window (kept per computer in Matter's conversation) and closes with it. Find searches cached parsed records, pulls earlier parts and hydrates trimmed entries incrementally, and opens matching folds (`find.ts`). Scroll/fold state persists per conversation life (`matter:ui:place:v1:`), and hidden conversations retain follow-tail state (`use-following.ts`). Jumping far back or reopening at an old place paints the first slice at once, keeps the latest rows drawn, and fills the gap in slices between frames while deferring rail re-reads until the fill finishes (`use-visible-rows.ts`, `use-rail.ts`). The glide to the end carries on over a move it didn't write only when the view and the content's height changed by the same amount: a rule of thumb, since two separate moves can add up the same and layout's own can fail to match (`follow`, `use-following.ts`).

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Send fails or drops in flight | Refused: back in draft. Dropped: "Waits for \<computer\>" (auto-resends ≤2×). Unknown: stays with Send again | Never returns unknown-outcome messages to the draft; server deduplicates by ID (`outbox.ts`). |
| Stop gets no answer in 5 s | "Stopping…", then cancelled | Restarts engine keeping journal and resuming when possible ([Turns](agent-turns.md)). |
| Storage full or unreadable | Scroll, folds, drafts lost on restart | Keeps state in memory; warns when waiting messages aren't persisted. |
| `@` folder missing, unreadable, or >200k entries / 2 s | Reason in `@` menu | Aborts scan and shows nothing (or partial hits before cap). |
| Attachment copy lost across restart | Box names missing files | Clears unsent server-side copies at startup. |
| `Run` refused or failed | Reason beside code block | Refuses cleanly when 0 or >1 `Shell` quarks run; logs unexpected errors. |
| Question reply or model reload fails | Error on card / previous model list with setup link | Keeps card open; retries model read on next view. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Timeline UI, folding, worked time | `src/ui/conversation/AgentConversation.tsx`, `Transcript.tsx`, `folding.ts`, `flow.ts`, `turn-lines.ts`, `tool-steps.ts` |
| Store, windowed snapshots, public entries | `src/ui/conversation/conversation-store.ts`, `src/agent/public-agent.ts`, `src/agent/journal-window.ts`, `src/sdk/agent-journal.ts` |
| Composer, drafts, outbox, staged files, menus | `src/ui/conversation/Composer.tsx`, `outbox.ts`, `kept-drafts.ts`, `kept-outbox.ts`, `staged-attachments.ts`, `composing.ts`, `src/server/folder-entries.ts` |
| Pending approvals, questions, lost answers | `src/ui/conversation/RequestCards.tsx`, `QuestionForm.tsx`, `asked-what.ts`, `requests.ts`, `lost-answers.ts` |
| Find, scroll persistence, `Shell` hook | `src/ui/conversation/find.ts`, `place.ts`, `use-following.ts`, `src/sdk/shell-hook.ts`, `src/server/conversation-handlers.ts` |
