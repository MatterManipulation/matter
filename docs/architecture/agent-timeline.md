# How a conversation is drawn

Every conversation in Matter looks and behaves the same, Matter's agent's or a [quark's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent)'s: the messages and the agent's work, the message box, Stop and find. One component draws them all, in Matter's window or a quark's.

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

The [journal](../glossary.md#journal) reaches the page as public records, through main, and the person's acts go back the same way.

## Rules

### Drawing

- **One component draws every conversation:** `ConversationAt` (`src/ui/conversation/AgentConversation.tsx`), which a quark's window draws as `AgentConversation` by its key.
- **A quark's told message starts with its first line.** Extra lines or a line cut by the available width give it a disclosure chevron. It opens the whole text as answer Markdown and folds by the same first line. A fitting one-line message is text.
- **A subagent opens in the same column.** A [helper](agent-subagents.md) has its own conversation; an engine's own subagent reads from the parent's journal. The parent keeps its scroll position and open folds. A side question stays beside the column.
- **It draws from public records only.** `src/agent/public-agent.ts` maps the journal to `AgentEntry` records for Matter's window and quarks alike.
- **A streamed word draws only what changed:** the box, its foot, the earlier answers and what waits over the box stay as they were (`keptWhereEqual`, `src/sdk/agent-journal.ts`, held by `tests/conversation-render-cost.test.tsx`). Of the answer being written, only its last Markdown block is parsed again (`splitBlocks`); a block that is one fenced code block, being written or closed, isn't parsed at all (`codeBlockAlone`), and only its newly finished line is drawn (`CodeLine`), its own colours kept as it closes. A turn's announcement is read as words once, in a render after the one that ends the turn (`MarkdownWords`, `Transcript.tsx`). While the view glides after the end, the rail is read as each batch draws and once the glide comes to rest, by the glide itself (`glided`): its last frames may move the view less than a device pixel and raise no scroll event. It isn't read on each of the glide's frames. Otherwise the rail reads where the turns lie only when it scrolls, other rows or turns are drawn, or the transcript's box changes size (`use-rail.ts`): a streamed word reads nothing (`tests/conversation.test.tsx`).
- **What waits for the person is one panel over the message box,** one request at a time (`PendingPanel`, `RequestCards.tsx`): the oldest of the conversation's approvals, its agent's questions and the requests its calls raised, a subagent's named for the subagent, with "1 of 4" while more wait (`pendingAsks`, `requests.ts`). The next shows once it is answered, after a moment that keeps a press meant for the last from answering it (`useArmed`). The transcript has nothing to press, and the card is the ask: the card the panel really shows (the one picked on Matter's waiting card while it waits, else the oldest; the tree's while a subagent's view is open: `useAskInFrontOf`, read by the transcript as `AskedNow`) is said by no step and no line; another step that waits says "Pending approval" on its own row, and the turn's line says what it waits for, Pending approval or Awaiting input (`personWaitOf`), an engine's own subagent's request too, unless its own card is the one shown (`asked`); while only a helper's card waits, it says Waiting (`LiveWait`). A transcript drawn with no panel shows no card, so its steps say what they wait for.
- **An approval says what, in a person's words, then the exact thing:** "Run a command" over the command, "Read a file" or "Edit 2 files" over the paths, "Read outside" the conversation's folder by name over where, "Use Terminal" over the operation's title (`askedWhat`, `asked-what.ts`). A quark's tool that describes its calls is asked as its quark's own line for the call once it comes ("Move Launch to Done"), with the quark and the tool's title quiet beside it; the line takes the title's place while the approval is open, its buttons where they were ([Saying a call in one line](../quark-contract.md#saying-a-call-in-one-line)). The call's row reads the line while its approval waits, and once the call ran (its own record keeps it from then, `goneAhead`, `engine-session/records.ts`); a call declined or refused before it ran keeps the tool's title. The fold's counted line still counts by the tool's title. A helper's name beside the quark and tool can't push them out: they keep a place of their own, whole. A title over the panel is never cut: in a conversation 520 px wide or less, whose it is goes under it. It reads the request's fields and its step's (a quark call's input, a read's paths), and the engine's sentence only where no field says what the call is. Decline and Allow end its row. Extra choices, including declining with a reason, show as a quiet button when there is one, or under "…" when there are several (`optionRoles`). File targets from diffs, locations and patches are resolved against the conversation’s folder before they are counted; one target list supplies the count and names. An opened helper keeps that folder, including a nested helper. Without a folder, relative and absolute spellings stay distinct. An edit’s target stays on one line, cut at its start, relative to the conversation’s folder (`AgentState.folder`); Details keeps the full path. Structured edits and unified patches use the same coloured diff view (`Diff`, `editPatches`), with patch headers left out and a new file all added. An approval of a quark's tool whose allowed action is off says so, and its Allow turns it on first ([Trust](trust.md)). A command’s full card from the mark uses that same action heading; its box holds the command once, while its compact line still names the command.
- **Allowed is a step like any other.** An approval allowed once leaves nothing under its step, so steps group as they do when nothing asked; a decline leaves "Declined" and its reason, and an allowing from then on says so once, where it was chosen (`answeredWords`).
- **Approvals show in every setting** of how much work shows, and so do failed calls in a turn that stopped (`src/ui/conversation/folding.ts`). A failure a completed turn got past folds with the rest, its line counting it ("· 1 failed attempt"), and opens there; Answers only, which draws no fold line, leaves it out of sight.
- **A subagent's row shows in every setting** of how much work shows, Answers only too, where it was started and out of the fold ([Subagents](agent-subagents.md)).
- **A picture sent with a message opens large over the conversation, on every device alike** (`SentAttachments`, `attachments.tsx`, in `LargeView`): from the address its small one loads from, its computer's path under the page's origin, so nothing asks that computer's desktop. Left and Right, or a sideways swipe, step among the message's pictures while one is fitted; two fingers pinch it larger or smaller about the point between them, and one pans; its close control, Escape and a press outside it close it, and the focus goes back to the picture. Any other file opens in the app for it on the conversation's own computer, in a tab on a phone, and another computer's window says "This is done in Matter on studio.".
- **A call's pictures show under it, unless its quark's tool says they are for the agent** (`picturesFor: "agent"`, read by the tool's served name through `ConversationHost.quarks.tool`, `picturesForAgent`, `tool-steps.ts`): the record still keeps them, and the model got them, but the row draws none. The tools are those of the conversation's computer's quarks (`quarkToolsAtom`, `src/renderer/conversation-host.tsx`): a `matter_quark_call` naming another computer (`on`) is read against them.
- **A turn that stopped keeps the last words it said in view,** when it ended on a step too (`lastSaid`, `folding.ts`).
- **What the person was asked and answered reads in their words,** in place of the call that asked and outside its turn's fold (`asked`, `flow.ts`). A call that failed although they answered stays beside it.
- **The transcript draws nothing under the message box or below it.** Its scroller is masked from just above the dock to its own foot.
- **A hidden conversation keeps following its latest message.** Scroll room is measured only while the pane has a height; hiding its message box is not a card collapsing. Showing it restores the latest message, or the place the person scrolled to themselves (`use-following.ts`).
- **The view Matter places lands on a whole device pixel, and stays where it already is** (`onDevicePixel`, `transcript-geometry.ts`): at a phone's device scale of 3, scroll positions are thirds of a pixel. The room kept under the newest turn has a pixel to spare, and the view goes to the place it keeps, not to the room's end; scrolling into that spare room doesn't release the kept place (`movedOn`). `tests/card-leaves-electron.test.ts` runs at scales 1 and 3.

### The message box

- **One box writes every message, a conversation not started yet's too.** `NewConversation` draws the same `ConversationComposer` and `AgentPicker` before a quark's agent exists, and keeps its draft in the same outbox and window storage, by the quark's key (`DraftPlace`, `draft-place.ts`). Without the quark's `engine`, it follows Matter's own agent's current engine (`ConversationHost.engine`) until the person picks in the box. Its picker binds to the person's pick and reads the engines and their choices from Matter (`ConversationHost.engines`, `engineOptions`), again when an engine's setup changes, so one downloaded meanwhile shows its models (`setupChanges`, `engineSetup`). It draws the host's setup step and button for a missing download or sign-in; only other read failures show an alert. A read that fails keeps the choices this page read last (`engineReads`), the model the box shows among them. A read refused because its computer is away (`COMPUTER_AWAY`) adds nothing to the window's own line, in the box or its picker: it was a read, and nothing was sent. Any other failure says itself, and holds a remembered model's Send though an earlier read is kept. A conversation whose engine downloads asks the host whether it waits on the person (`ConversationHost.engineReadiness`): a download or its unpacking leaves the box open, its own words in it and Send off with why on its tooltip; a sign-in or a choice blocks it with words that name the act. With no agent chosen, its quiet setup step opens this message box's picker and sends nothing until one is chosen.
- **A menu opens toward the side with room, inside its window.** Every menu `usePopoverMenu` opens (the box's picker, choices and usage, and `MenuField`) keeps the side its CSS gives it while it fits, else takes the side with more room. Its height is capped to the room, and it moves sideways to stay inside the window and the screen, clear of the system's bars (`placeMenu` and `screenBounds`, `src/ui/menu-placement.ts`; `data-side` tells the CSS the side). One whose CSS names the least it needs (`--menu-least`: a compact page's agent picker) lies over what opened it where neither side has that, with all the height there is; placed again, what it scrolls stays where it was.
- **What is typed is sent as typed,** from a plain text field.
- **A message Matter surely refused goes straight back into the box,** one sent to a computer the page knew was away (`COMPUTER_AWAY`) among them, ahead of what was typed since, with what it carried, and its reason over the box until the next message goes (`Outbox.refuse`, `outbox.ts`). The draft is its one home, so a restart finds it there. The outbox holds messages still on their way, waiting for an away computer, resending after a drop, or whose outcome is unknown, the last with Send again under the same ID: one that may have reached the agent never goes back into the box, so it can't go twice (`surelyRefused`).
- **A message of unknown outcome stays so.** Send again isn't offered while its computer is away, and a try again refused for sure, away included, says only that this try didn't go: the message stays where it was, unknown, its ID with it, and never goes back into the box to go twice.
- **Stop has nothing more to press.** While a turn is being stopped the conversation reads "Stopping…", and an engine that doesn't answer is started again by the turn itself ([Turns](agent-turns.md)).

### The person's acts

- **The person's acts go over Matter's bridge,** as one act with its conversation's address (`act` on `AgentControlsBridge`, `src/sdk/agent-controls.ts`). Answering a request, changing the [mode](../glossary.md#mode), Implement and Compact are acts.
- **Which installation asks is the window's to say,** a convention and not a boundary: a quark's window runs in Matter's own page ([What is trusted, and by whom](trust.md)).

### Code blocks and side questions

- **Run is offered only while exactly one running quark serves the `Shell` hook** (`shellServing`, `src/sdk/shell-hook.ts`). The window sends the block's code and the conversation's address, and main resolves the folder.
- **Run is on what the conversation's own agent wrote, and on no message.** Its answer, its plan and a subagent's report are drawn inside their conversation (`AnswerOwner`, `host.ts`), whose folder Run acts in.
- **One side question at a time, ended with the window it was asked in.** A new one opens once the one before has, and ends it first; one that opens after its window closed is closed as it arrives. Matter's conversation window keeps each computer's open while another computer's conversation shows (`sideLane`, `kept-per-computer.tsx`).
- **Wrap is each code block's own.** It starts as Settings says, and pressing it changes that block.

## Why it is shaped this way

- **A conversation not started is the same box, not a form of the quark's.** The box, picker and draft take a conversation's inputs as optional instead (Stop, running, the picker's connection). Cost: the pick lasts only while the box is drawn, and `@` and `/` offer nothing before there is a folder and a session. ([decision](../decisions.md#a-conversation-not-started-is-written-in-matters-own-box))
- **Matter offers the whole conversation.** Cost: a quark that wants an unusual layout waits for Matter to open a part. ([decision](../decisions.md#matter-offers-whole-experiences-not-kits-of-parts))
- **Each turn folds under a "Worked for" line of its own.** Each turn is a row of its own, one the agent starts by itself too (a subagent's return, a background task, an answer to a question asked without waiting): two turns never read as one answer. A turn that did work keeps its answer in view under its line; a turn with no steps is its words alone. Cost: a long exchange shows a line per turn that worked. ([decision](../decisions.md#each-turn-folds-under-a-worked-for-line-of-its-own))
- **A question's reply is a row of its own.** Cost: an answered call no longer draws as a step. ([decision](../decisions.md#a-questions-reply-is-a-record-of-its-own))
- **The transcript is masked above the box, not covered.** Cost: the scroller is drawn through a mask. ([decision](../decisions.md#the-transcript-is-masked-above-the-message-box))
- **Run is a hook a quark serves, not a prop a window passes.** Turned down: one quark passing a handler, which leaves Matter's own conversation without Run. Cost: one hook, one request from the window, one host method. ([decision](../decisions.md#run-is-a-hook-a-quark-serves))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| A message doesn't send | Surely refused: back in the box with its reason over it. Dropped in flight: waits as "Waits for \<computer\>" and resends up to twice once it is back. Outcome unknown: it stays in place with Send again | A refused one is in the draft alone; a waiting, resending or unknown-outcome one stays in the outbox (`outbox.ts`) |
| Stop gets no answer within 5 s | "Stopping…", then the turn ended as cancelled | Starts the engine again, keeping the journal and resuming its session when it can |
| Window storage is full, blocked or unreadable | Scroll place, open folds and drafts aren't there after a restart | Keeps them while the window runs |
| The conversation's folder can't be read for `@` | The menu says so (`FOLDER_MISSING`, `FOLDER_UNREADABLE`) | Lists nothing from it |
| An attached file's copy is gone after a restart | The box says which didn't come back | Clears unsent files' copies as it starts |
| Run is refused: no running quark serves `Shell`, several do, or the conversation is gone | The reason beside the block | Sends nothing to a quark |
| The serving quark refuses Run | Its own sentence beside the block, which says whether the code ran | Shows the quark's `ShellRefused` |
| Run fails any other way | "That code couldn't run." beside the block | Logs the raw failure |
| The agent process doesn't take a question's reply | "The answer didn't reach the agent." on the card | Keeps the card for another answer |
| A switch's change is refused (the key's list or Settings) | The switch goes back, its row says why above what the action needs; with its row gone (the list closed, Settings on another page), a toast names the action | Changes nothing; the refusal goes once the action's state moves on (`useAllowedChanges`) |
| An agent's models can't be read again | The list read last, with why and Set up <agent> | Reads again the next time the agent is looked at |

## Reference

<details>
<summary><b>The store and the bridge</b></summary>

The component reads its conversation over one bridge group, `matterAgent.conversation` (`src/contract/channels.ts`): `snapshot` by `ConversationTarget`, `request` by address, `entries` for hydrating trimmed bodies on demand, and `news`, numbered by `ConversationFeed` in the agent process. It keeps them in order with the same `AgentJournalKeeper` as a quark's handle (`conversation-store.ts`). The snapshot is the journal's latest part, computed inside the agent process so window reads don't copy full journals across agent-to-server IPC, and bringing the conversation in one frame of at most about 1 MB before compression (`journalWindow`, `windowOrMissed`, `src/agent/journal-window.ts`): the person's last ten turns within 1 MiB, or the last 1 MiB of one turn longer than that; a record alone over 1 MiB comes whole. Completed tool calls' heavy payloads (`input`, `output`, `diffs`) and long ended-turn thoughts are trimmed to summaries in `snapshot` and `earlier` and hydrated through `entries` when opened or searched; active, failed, card, `think`, and subagent tool calls come whole. With it come, however old, the messages that wait, the calls and subagents at work, an open proposal, the start of a turn at work and the calls its records read under, newest first within the 1 MiB. `earlier` answers the part before. Where a part begins is a place in the journal's order (`makePlaces`, `src/agent/view.ts`), which each change's news gives for its records, never a time: news of a record before what is held is kept in its place if it is of a kind above, and otherwise shows with its part. The page keeps the journal it heard across connections, and while something else is shown, for the twenty-four conversations shown last, until the page closes (`HELD_UNSHOWN`): on a drop's end, or shown again, it names the last news it heard (`HeardTo`: the feed and the number), and is answered by one change with all it missed, the state whole, or nothing at all. It is the latest part again where that feed is another (the agent process there ended), or over 1 MiB changed (`missedSince`). Each feed has its own name, which its news, snapshots and parts carry: a part numbered by another is read again, never joined. A record whose place is past the last one heard moved to the end, so a message that waited and went while the page was away reads where it went. A quark's own journal stays whole. Main sends the agent's state afresh with each batch of words, what the agent asks included, and the journal keeps each part that didn't change; the requests are split by the calls alone.

Before Matter's agent has a conversation, Matter's window draws it stopped, starting or with no engine chosen (`src/renderer/Conversation.tsx`). Settings, the menu and the first open read the engines through `src/renderer/shell/agent.ts`. What the conversation needs of Matter's page it asks through `ConversationHost` (`host.ts`).

</details>

<details>
<summary><b>The message box</b></summary>

The box (`Composer.tsx`) floats as glass over the transcript's foot. The dock sets `--conversation-dock-height` (`use-dock-height.ts`). On a compact page its glass is the title pill's, with no blur of its own (`--compact-glass`). Find and a jump count what it leaves as the view (`inView`). Under a mouse (`pointer: fine`), on a page that isn't compact, it rests 78 px high, one line of words and its controls' row. Elsewhere it rests at two lines. Everywhere the words grow to nine lines, then scroll.

On a compact page a conversation's box rests as one line (`data-rest`, `compact.css`): its words or the draft's first, the agent's icon, which opens the picker, and Send or Stop. A conversation not started keeps its box whole.

| On a compact page | What happens |
| --- | --- |
| It opens | As its words take the focus or the line is touched. Opening a conversation under a finger leaves it at rest; with a mouse the box takes the keys, as anywhere, and is open |
| It closes (`use-resting.ts`) | At Back or Escape, where it is a layer of Escape's one stack under its own menus; at a tap on the transcript, heard as its click, so nothing moves under a press; and as the keyboard is dismissed (the page grows by 100 px or more at one width, under a finger, over a second after it turned: a turn puts the keyboard away too) while no menu of the box is open and no other control of it has the focus |
| Open is kept | As the conversation's state (`AgentConversationView`), never read from the focus: a menu takes the focus, and Android hides its keyboard with the focus kept. Another conversation shown rests; a box in use as the page becomes compact stays open |
| At rest it still shows | The chips, why it takes no words (whole, over up to three lines), the picker's mark for a choice that needs one, a plan's limit reached, the mic while it listens, and what a choice came to. A refused message, a card and what is over the limit stand outside the box, as open |
| It closes over the end | The view stays at the end: the room that keeps the last row in place as a card goes (`hold`, `use-following.ts`) is never left by the box's own closing. Scrolled away, what is read stays |
| A turn runs | Stop stands in Send's place and nothing in the line moves; a draft is sent from the open box. As the turn ends, Send there takes no press for a moment (`useArmed`), so a tap meant to stop never sends the draft |
| A card waits over the open box | Where the conversation is under 400 px high, as with the keyboard up, the box draws tighter and its words take one line, two at most |

The view laid out at another size (a phone turned, a window resized) keeps nothing of where a row was in the old one, and while it follows the end it goes there at once.

The transcript's scroller is masked by that height (`.conversation-transcript`, `src/renderer/styles/conversation.css`). It fades out over the 24 px above the dock and is unseen from the dock's top to its own foot. Its scrollbar's gutter (`--matter-scrollbar`, `tokens.css`) is a second mask layer kept whole, so the thumb reaches the foot. Its end is padded so the last words rest above the fade. The dock's notices and the "Scroll to end" pill are outside the scroller. A transcript with no dock measured has no mask.

Quoted passages, paths, attached files and [gluons](../glossary.md#gluon) are chips in a row above the words, in the order added. The + menu and `@` add them. A quote names the record it came from (`source`), and the sent quote brings that record into view.

Enter sends as Settings → Chat → Send with says (`send` in the view's preferences, `<home>/view-preferences.json`, read through `ConversationHost.send`), from a keyboard. Under a finger (`pointer: coarse`) Return never sends, in the message box, a card's reason or its one field (a requested secret among them), or a question's typed answer: it makes a line where one can be made, the field's `enterkeyhint` says so, and the Send button sends. One rule decides it for every box (`enterSends`, `composing.ts`).

</details>

<details>
<summary><b>The box's menus: <code>/</code>, <code>$</code> and <code>@</code></b></summary>

The word at the caret opens a menu (`composing.ts`), a layer of Escape's one stack: Escape and Back put it away first, and it stays away until the person types on. A box at rest opens none.

| Typed | Lists | Notes |
| --- | --- | --- |
| `/` at the message's start | Matter's own commands (`OwnCommand`, run as picked) and the engine's | |
| `$` | The engine's skills (`Command.skill`) | Claude reads one as a leading `/name`, Codex as `$name` anywhere, which its driver sends with the skill beside the words |
| `@` | The 12 files and folders under the agent's folder that best fit what is typed, found by main each time it changes (`matterAgent.files.find`, `folderMatches` in `src/server/folder-entries.ts`) | With no folder (`NewConversation`) `@` opens no menu. |

How `@` finds them:

- `git ls-files` in a repository; outside one, the folder's own tree without hidden names or links followed.
- Each name is ranked as it is read (`rankPaths`) and only the best are kept: no index, no cache.
- A newer search for the same conversation ends the one before, its Git with it.
- Past 200,000 names or 2 s the menu says "This folder is too large to search through.", with what a walk had found by then and nothing more tried.
- In Matter's own chat, the workshop's `examples` and `node_modules`, which Matter makes there (`WORKSHOP_OWN`), are left out.
- A link inside the folder that points outside it is offered like a file, and the agent can read through it.

</details>

<details>
<summary><b>Drafts, and what is kept</b></summary>

The box's owner keeps the draft (`MessageDraft`, `message-draft.ts`): the words and the chips in their order, so a box drawn again shows them as they were.

- Its words, quotes and paths are kept in the window's storage per conversation for the next start (`kept-drafts.ts`, the latest 100, `DRAFTS_KEPT`). A side question's are not.
- **What acts on the turn shown waits for the read** (`turnRequest`): after its computer comes back the view shown is the one before until the conversation is read over the new connection, and Stop, Send now, Retry and Reconnect are held until then: the turn shown may have ended there, another device's running in its place.
- What is kept is the draft, a message Matter refused included, since it went back into the box, and the outbox's messages the journal doesn't hold yet: one waiting for its computer, one its computer didn't answer (`resending`, going again once it is back), and one of unknown outcome (one on its way as the page closed counts so), each with its exact conversation and computer, under `matter:ui:outbox:v1:` beside the drafts (`kept-outbox.ts`). A side question's never: it ends with its agent.
- **A message typed while its computer is away waits** (`Standing`, `outbox.ts`: *waiting*, never sent; *sending*; *resending*, sent as its computer stopped answering and going again by itself up to twice once it is back; *unknown*, sent with its outcome unknown). Send while away makes it, drawn last after the conversation, not in it: "Waits for studio". It goes by itself, once, under its own ID (`goesByItself`) when its computer is live again, the conversation has been read again over that connection (`useConversation`'s `read`), the page is in front, and no person's message and no turn's end came after the journal's last entry as it was typed (`wentOn`, on the computer's own order, never two clocks; a mark the journal no longer holds means it went on, an empty journal included). It is bound to the life of the conversation it was written in (`Outgoing.owner`, the address its window read): it goes, by itself, by Send or by Send again, only there (`requestAt`), and one whose life is gone (a new conversation, or its quark's agent made again under the key) says "The conversation it was written in is gone, so it wasn't sent." with Edit and Remove, or for one resending "The conversation it was written in is gone. It may have arrived there, so it wasn't sent again." with Remove. Every way a message goes passes one claim (`Outbox.deliver`), which takes it as it stands in the outbox then: of two windows, one sends. One this device couldn't keep (its storage full) says "It isn't kept: it waits only while Matter stays open.", and what was kept before stays as it was; the kept text takes what the box takes. Otherwise it says how long it waited, "Waited 12m 3s. The conversation went on meanwhile, so it wasn't sent.", with Send, Edit (back into the box whole) and Remove. Never on a timer, never from the background. It leaves the outbox when the journal read holds its ID, or once the conversation took it (news of it comes before that answer) and was read over the connection it has now, since one sent again may be in an earlier part than the page holds; the server never takes an ID twice, in every state a message can be in (`same-id.test.ts`). A file attached before the drop is the computer's copy: if that computer's Matter started again meanwhile, the copy is gone, the send is refused for sure, and the words go back into the box with why. A file added while its computer is away is kept on this device in IndexedDB (`staged-attachments.ts`, `matter-staged-attachments`) beside the draft (`kept-drafts.ts`) or waiting outbox entry (`kept-outbox.ts`), showing a dashed **Waiting** chip, within the existing attachment limits (32 MB per file, 64 MB per waiting message, 50 files per message; if this device's storage refuses it, the chip says so and the message's words stay). It survives closing and reopening the page on desktop and in both phone shells (`WKWebsiteDataStore.default()` on iOS and `domStorageEnabled` on `https://matter.localhost` on Android); removing the chip, removing the waiting message, or removing/unpairing the computer deletes the kept bytes. Once the computer is back, staged files still in the draft upload automatically via the existing `attach` route, and a waiting message uploads its staged files via `attach` before sending once under its ID, deleting the kept bytes as each copy is accepted. Removing its computer here, or that computer ending this device's way in, puts its words back into the box's draft, unsent, and says so: Remove's ask first, else a line (`waitingBack`, `waiting-back.ts`). An agent's message to a conversation whose computer is away is still refused (`COMPUTER_AWAY`): nobody is looking to see it wait.
- Its gluons and the names of its files are kept too (`attaching.ts`).
- The window asks main to write that storage to disk (`keepDrafts`, `session.flushStorageData()`) 1 s after the first change since the last write (`KEPT_WITHIN_MS`), since the browser's own write can come minutes later and a crash would lose the newest words. A failed write is let go. The outboxes drawn share that timer, and the last to go flushes it. A page in a browser on another device asks nothing: its browser keeps its own storage.

</details>

<details>
<summary><b>The box's row</b></summary>

One row under the words, which never wraps (`agentBar`, `agent-bar.tsx`; `AgentPicker.tsx`), in this order:

1. **+**: Attach file, Add from a quark, and Schedule… where the conversation has [schedules](agent-schedules.md) (`AddMenu`)
2. The agent's chip: its icon (`AgentIcon`), and the model and effort that run. With nothing chosen and an engine that names no default, the agent's name. Narrow, the effort goes first, then the model.
3. The clock while the conversation has a schedule, and the key while a quark's allowed action is on (seeing Matter's windows starts on, so it alone shows no key)
4. Usage (the context ring opens the usage popover with manual Compact and that engine's per-engine auto-compact target), the mic, and Send (shifting to **Compact and send** beside a quiet **Keep full history** link when returning to an idle ≥200K thread) or Stop

The chip opens the picker: in a rail the star's list, then the agents (+ opens Settings → Agent); an agent pressed there only shows its models, read from Matter as they are now (`ConversationHost.engineOptions`): every picker draws the host's latest read of that agent, by any conversation (`ConversationHost.engineReads`): the list read last at once, a newer answer in its place, and a failed read's reason beside the list while it is the newest thing known, and a first read says "Loading <agent>'s models…" where they will be, and the conversation moves when one is picked (on that model, including the one tagged Default; an agent with no models to list has one row, "Use <agent>"); a search over the shown agent's models (in compact, while the search holds words, Effort and toggle switches such as Fast mode aren't drawn so matching models take the menu's room); the models, and the model's efforts beside them, as narrow as their words, the models taking the rest (`AgentEngineChoice.effort` names that option). A list holds only what can run. Each option says which value the engine runs when the person chose none (`default`, from the engine's own answer, [The engines](agent-engines.md)): with nothing chosen that value is checked, and in either list it is tagged Default. Each model has a star, shown on hover and focus: starred, it joins the star's list with its agent's icon, kept in the preferences of the conversation's computer (`favourites`, `agent-preferences.json`); picking one there on another agent moves the conversation there on that model (`switch-engine` with `model`, saved for that engine's session as a fallback's is). The foot holds Permissions (the welcome's three ways, Plan last with its line, and another mode only while it is the one in use, `publicOptions`), each other option the engine offers and Restart. The foot is the agent the conversation is on: while another is looked at in the rail it is empty, and the picker keeps the height it opened with. Plan is the `plan` act; a permission picked while it plans sets that one. A pick of a model or an effort closes the picker, and stores that value, the engine's own included. Each choice is drawn while it is shut too, so how its change goes stays said on the box's line. A pending choice names its value and when it applies: "GPT-6 from its next turn" or "GPT-6 when the agent starts", the same pattern for the agent, effort and permissions; choices that apply at the same time share one line, which says when once ("GPT-6 · Low when the agent starts"). An agent needing setup has the same pane whether it is the conversation's own or another looked at in the rail: what it needs, then **Set up <agent>**, opening Settings → Agent.

A stop that needs a choice marks the chip and that choice, and says so in the box: "Choose its permissions below" for the mode, "<engine> doesn't offer this choice. Choose another below." for an option. That same unavailable-choice failure is not repeated under the box; other failures still show their own words. A choice made before the first message says nothing of "next time" (`ConversationStarted`). The box asks "Ask for anything", then names each sign it completes there: "@ files" where its conversation has a folder, "$ skills" where its agent has skills, "/ commands" where there are commands (`ownWords`, `Composer.tsx`).

The key opens the allowed actions where it is, as Matter's other menus open (`AllowedKey.tsx`): Matter's own, then each quark's under its icon and name, every row Settings' own (`QuarkActionRows`), no descriptions. A switch acts at once and the list stays open for the next: the arrows move between what can change, Space turns it, Escape gives the key the focus back, a press elsewhere closes it. An action held by a need names it and its Set up; a quark that isn't running can turn actions off, never on; a refused change goes back and says why in its row. Its last row, **Open in Settings**, opens the page, which also lists the apps allowed without asking. The list is Matter's page's (`ConversationHost.allowedActions`), so a quark's window draws the same one.

The row is outside the message's form, so a form in it never sends the message.

</details>

<details>
<summary><b>How a call is named</b></summary>

A call reads by what it does (`stepOf`, `tool-steps.ts`). Whose tool it is comes from the MCP server and tool its engine named (`mcp` on its record), never from its title:

- Codex names them apart.
- Claude Code and OpenCode give one name, which their drivers split as their approvals do, against the session's own servers: `mcp__<server>__<tool>` and `<server>_<tool>`.
- Pi gives only the name, so its call takes Matter's server and tool from Matter's gate as it asks (`pi.ts`). Another server's tool on Pi reads by its name.

| The tool | Its name |
| --- | --- |
| Matter's own | Its title in `src/sdk/matter-names.ts`, which its MCP listing takes too |
| A quark's | Its operation's title and icon, indexed by the exact name Matter serves it under (`ConversationHost.quarks`) |
| Any other MCP tool | As `mcpStepName` names it, which an approval for it takes too |

What moves while a turn works steps on Matter's clock (`ConversationHost.tick`), writing one CSS variable, so nothing draws again.

</details>

<details>
<summary><b>The timeline and how much work shows</b></summary>

**Time worked**

- From the press of Send, the turn's live row is under the message, its agent's sign stepping and one word: "Sending" until the computer holds the message, "Starting" while it is queued to go and until its turn's start is written (the engine began it), and only while nothing but its engine coming up holds the queue (signed out, set-up, a start or a switch that failed, a journal that can't be written: no row, the conversation says it), the turn's line keeping its room unsaid meanwhile; the same row then says the turn works (`turnActivity`, `outbox.ts`). A turn the journal runs before its first entry came is the new one, never an ended turn with its old clock. A message sent while a turn runs starts no row of its own.
- "Working for" sits under a message while its turn runs.
- While a request of the turn waits for the person, the turn's line says "Working" with no time held still, and its live row says Pending approval or Awaiting input, and nothing while its own card is the one over the box; answered, it counts on from the time worked so far. A helper's card shown before the turn began isn't the turn's to wait on. Only an ended turn says "Worked for".
- That time and the fold's "Worked for" are one sum (`workedTime`, `turn-lines.ts`): from the turn's start to its end, less each wait on the person, from when a card was shown (`askedAt`, on the `answer` and `asked` records and on a waiting card) to its answer.
- An answer kept before `askedAt` was written counts as worked time, and a card withdrawn or answered by Matter without asking leaves no wait.

**What folds**

| The turn | What folds and what stays |
| --- | --- |
| A completed turn | A completed turn's steps fold under its own "Worked for", leaving its answer in view: the replies its engine marked final, else every reply after its last step (`answerOf`); what it said before a step folds with the steps. A plan it proposed or a page it showed is an answer too. Each subagent it started stays a row of its own where it started, never in the fold. |
| A stopped or cut-off turn | A stopped or cut-off turn folds too, keeping what it said after its last step or, when it ended on a step, the last it said before one. A stopped one's line says how long it worked; a cut-off one's end is written as Matter starts again, so its line names what it did. |
| A failed turn, or one whose subagent still runs; a turn with no call | A failed turn doesn't fold, nor one whose subagent still runs, and with no call to fold only thinking folds (`foldTurn`, `folding.ts`; `flow.ts`). |
| Nothing run, declined or thought | With nothing run, declined or thought, nothing folds: a call that never ran stays a row of its own, marked as stopped, and the turn's own "Stopped" says it once (`foldTurn`). |
| A long message | Long messages fold. |

- While a turn runs, the work between two things the agent says is one counted line, closed until opened. It counts what completed with the same words as a finished turn (`stepsSummary`, `workGroups`) and names the call running now, or Thinking between calls. Thoughts belong to that run. What the agent says separates runs and stays in view. A step waiting for the person, a failure, a card, an app or picture it made, a page, a plan and each subagent's row stay outside the counted line. Once a turn ended, its line is there only with steps to open: a turn that only answered has none.
- Opening a running line shows every step with its thoughts between them in journal order, the same order when the finished turn opens. Only adjacent thoughts share a quiet **Thinking** row. The latest thought has the working sign while it is the current step.
- A thought is a step's row of its first line, which opens to the whole of it (`Thought`, `AgentFlow.tsx`). Find opens it (`thought:<record>`).
- Each step has one leading icon. A failed or stopped step replaces its kind’s icon with its outcome’s; an answered question keeps the question icon. An opened thought uses the quiet size and ink of step details. A missing title reads from the protocol kind’s words (`agent-tool-kinds.ts`), never its raw kind.
- A step's row that runs long is cut in the middle, before the name of the file it ends with (`Words`, `ToolRows.tsx`).
- A fold's sentence counts only the calls that ran: one cancelled, declined or never started isn't "changed" or "ran", though a decline still shows on the line (`stepsSummary`, `folding.ts`).

How much shows is Settings → Chat → Tool activity (`toolCalls` in `<home>/view-preferences.json`, through `ConversationHost.toolCalls`): Show all, Hide successful, Hide all or Answers only (`TOOL_CALLS`, `src/sdk/agents.ts`). Where the person hasn't chosen, it follows Settings → You: someone who said they don't write code gets Answers only, anyone else Show all, read where it is used (`toolCallsShown`, `src/sdk/preferences.ts`) and never written at the welcome, so a choice in Settings always wins and is kept even when it is Show all.

- Output uses terminal colours. Codex and Pi stream command output live. Claude's comes with the result.
- Paths in an answer open in the default app, from the conversation's folder.
- Turn lines, times and a code block's buttons are in the UI's own font. A time says when, as "12 min ago".
- The agent's prose in a turn is set at 16 px on a 26 px line, a size over its work's rows, so the answer is what the eye lands on; inline code scales with it and headings step up in whole pixels (20, 18, 16). In that prose a code block's lines are 13 px and a table's words 14 px, with the block's header and buttons at their own sizes. Tool rows, held-item cards, plans, thinking, the person's own messages, and code and tables anywhere else keep their sizes (`.conversation-prose`, `AgentFlow.tsx`).
- Once a turn finishes with every step of its checklist done, the done plan's folded line sits with the work above the turn's closing text, 12 px over it, and opens in place; while the turn runs or any step stays open, the plan stays last. One rule says where the plan goes, for the turn's drawing and for Find (`planAt`, `folding.ts`). The turn's parts are one keyed list with the plan's line put among them, so when the turn ends nothing drawn is drawn anew or moved, and words being selected stay selected: only the line goes in (`AgentFlow.tsx`, `AgentOutput.tsx`).

</details>

<details>
<summary><b>A question's card and its reply</b></summary>

A waiting question is one card (`QuestionForm.tsx`): the same over a conversation's message box, in the waiting card, and held when the person had started answering and an agent answered first.

- **The head** is one quiet row: the question's short name (an agent's header, a form field's title) and × to decline. Pressing the head folds the card to that row, the question's first line beside the name, and opens it again.
- **The question** reads at the conversation's own size, under the head; a form's own words lead it. Several questions in one ask stack in the card, each under its own quiet name, with one Send.
- **It is never taller than the conversation's room:** the dock over the box keeps under the conversation's height, and where the card has less room than its questions they scroll between its head (and ×) and its Send, by the wheel and as the keys move. An approval gives way the same, its Details first.
- **Options are rows:** a radio, or a check box where several may be picked, at the start; the name over what it means; the key that picks it (1 to 9) at the end. The picked are at full strength, the rest a step quieter. A single choice of more than six is a menu; a yes or no is two rows, Yes and No, starting at what would be sent.
- **Where the card asks one thing, a single choice it lists with none chosen already, a press answers it** (`sendsOnPress`), or its number does, after a short beat in which it shows picked. Otherwise an option is pressed and Send sends.
- **The keys** work while the focus is in the card and not in a field: a number picks in the question whose rows hold the focus, Up and Down move between rows, and while the keys are on the rows the pointer moves them too, so one row reads as where the person is; Enter presses the row, Escape declines (unless a layer over it, as the waiting card, takes Escape first). A question that arrives while the message box is empty takes the focus to its first row, and the box opening with it leaves it there; one that arrives while the person is writing leaves the focus in the box.
- **The person's own words go in the message box:** while a card that asks one thing that takes them waits and the person's own message is empty, the box says "Or answer in your own words", and what is sent from it answers the question (`AnswerBox`, `answer-box.ts`). Its files, gluons, commands and history stay out of it then. A message the person had begun stays theirs, sent as a message as ever and never as the answer; once it is empty, the box answers. A letter typed while the card has the focus goes to the box. A question that takes no words of the person's own leaves the box as it is. Where one box can't serve (several questions in one card, or a secret, which the box would show) or there is none (the waiting card, a helper's view), each question that takes them has a field of its own in the card.
- Send, and Enter, go once the answer fits its fields and answers at least one of them: an engine may require none of what it asks (OpenCode's questions never are), and a reply that answers nothing is what Decline is for. A form with no fields sends as it stands.
- An option's mock-up that an engine sends (Claude's `preview`) isn't shown: Claude's driver reads only an option's label and description (`questionsOf`, `claude-requests.ts`).
- A card the person didn't pick holds what sends for a moment (`useArmed`), so a press meant for what was there answers nothing.
- While an answer is on its way, the rows hold with their words as readable as at rest, the one pressed marked busy, and Send reads "Sending…" in its full colour.
- A secret text field, and a secret choice's own words, are typed unseen.

Once answered, the row reads "Asked: …" over the reply (`askedLines`, `requests.ts`): "You chose …", "You said: …", "You answered" for a secret, "You gave no answer" for a field left empty, "You accepted" for a form with no fields, or "You declined". An answer from an agent names who answered in Matter's words (`answeredBy`). Find searches it.

</details>

<details>
<summary><b>Code blocks: Wrap and Run</b></summary>

A code block's header is its language and small buttons with faces, each named on hover (`markdown/CodeBlock.tsx`): Copy, and Wrap unless it shows a drawing, as a diagram does, which has Code instead. An answer's Copy and Quote are buttons of the same kind. A finished block of shell commands in what the conversation's own agent wrote also has Run while Matter's page offers it.

```mermaid
flowchart LR
    B["Run on a shell block"] --> H["ConversationHost.runShell"]
    H -->|"matter.runShell: the code, the conversation's address"| M["main"]
    M -->|"resolves the conversation's folder"| Q["QuarkHost.runShell"]
    Q -->|"exactly one running quark serves Shell"| T["its run({ code, folder })"]
    Q -.->|"none, or several"| F["a coded failure, shown in the block"]
```

- **Run.** Matter's page offers `runShell` while exactly one ready quark serves the hook, read from the manifests the page already holds. The request carries the code (at most 32,000 code points) and the conversation's address, and passes the main-frame trust check before it is parsed. Main reads the folder from the address (`registerConversationIpc`, `src/server/conversation-handlers.ts`), as it does for the conversation's files, and a conversation that is gone has none. The host calls the quark as the person.
- **Wrap.** It starts as Settings → Chat → Wrap code says (`wrapCode`, through `ConversationHost.wrapCode`, off by default). A press is kept with the conversation's folds, under the block's record and its place in the record's words (`useWrap`), which stays the same as more words arrive. Words that are no record's keep it only while they are drawn.

</details>

<details>
<summary><b>Find and scroll</b></summary>

⌘F (Ctrl+F elsewhere) goes to one conversation (`find-owner.ts`): the one the key was pressed in or, pressed on the page itself, the one in the window the person is in.

Find searches what was said and done: the messages, the agent's words and thinking, its steps' text, plans, the person's answers and a failure's sentence (`find.ts`), in the order they are drawn. Matter's own status lines (how long a turn worked, a compaction, a fork, a cut-off, a limit, its notes) aren't searched. It draws the current match’s row and opens the folds holding it. Other matches are tinted; the current match is filled in the accent with inverse text and an underline. The parent finds a subagent by what its row says, where it started and where its end was told: its title and its line (what it does; that it waits on the person is its sign's); while a match there is the current one, the row shows its words whole, past where it cuts them. Open the subagent to search its own task, words and work. Find leaves out a request card waiting or a quark card as drawn. A task's card is found by the strings of its data. Typing a query reads nothing again: each record's Markdown is read once and each edit diffed once, for its row and for Find alike (`editPreview`, `diff-lines.ts`).

Opened anew where the person left it (`conversationPlace`), a conversation whose latest part lacks that row reads the part before first, what shows staying until it comes; still without it, or where the live read holds less than what a phone kept, it goes to the latest, and never between. Rows draw as the person reads up, and rows off screen skip layout and paint; one that comes into view as the view glides to the end takes its own size there and the browser keeps what shows in place. The glide takes a move it did not write for layout's where the view's position and the content's height changed by the same amount, to within a pixel, and goes on from there (`follow`, `use-following.ts`): a rule of thumb, since two separate moves can add up the same and layout's can come with another change and not match. Any other move it did not write stops it, and a later change to the content starts it again while the view still follows. Read up to where what is held begins, or with **Show earlier** there, the part before comes (`useEarlierPart`), and what is in view stays where it is, held by its record: a turn the part cut in two is drawn again as one row. Find asks for the parts one after another while it is open ("3 of 8+"), hydrates any trimmed entries in batches as a query runs, a sent quote's source until its part came, and the **Subagents** list's foot, or its one row with none held, for the subagents that ended before, offered only while what isn't held has one. What is kept from before what is held is in the lists alone until its part comes. The rail's marks and ↑ have the messages held. Scroll to end shows while the view is above the end, including after Find moves it. Opening Find in a conversation too short to scroll shows no button. Under a finger, which its fling outlasts, setting the view anywhere fights the scroll: the part is asked for as it is read up to, and drawn once no finger is down and nothing scrolled for 150 ms (`REST`, a timer, as not every phone's browser says `scrollend`); its line keeps its room until then. At the very top, where a pull scrolls nothing, that rest asks for the next.

The rail down the conversation's left side has a tick for each of the person's messages, 8 px apart until the run fills its room, centred down it (`ConversationRail.tsx`, `rail.ts`). The ticks of turns on screen are brighter. Pointing at the run swells the ticks near the pointer and shows the nearest message in a card, with the first lines of its answer under it (`answerWords`, `turn-answer.ts`); a press, or letting go after a drag along it, goes to that message, and the wheel over it scrolls the conversation. The arrows above and below step from the first message on screen, or from the turn being read. The keyboard reaches it at one stop: the arrows, Home and End choose a message and Enter goes there. Under two messages there is none. Where the room left of the words is under 48 px, as at 360 px, it shows only while the pointer or the focus is on it, and is reached through that room alone.

Each conversation's scroll place and open folds are kept in window storage under `matter:ui:place:v1:` (`place.ts`), by the exact life of the conversation. At most 100 conversations (`PLACES_KEPT`) and 500 folds each (`FOLDS_KEPT`), written a quarter second after the first unwritten change (`PLACE_WRITE_MS`) and as the window closes. A side question's lasts while the window runs.

</details>

<details>
<summary><b>Stop</b></summary>

Stop asks the engine to interrupt, and publishes `stopping: true` with the agent's state until the turn ends. [Turns](agent-turns.md#how-it-fails) says what a Stop that gets no answer does.

</details>
