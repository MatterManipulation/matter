# The conversation and its engine session

A [conversation](../glossary.md#conversation) is everything you and one agent said and did, kept in a folder of its own whichever [engine](../glossary.md#engine) runs it.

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

Matter's agent and each quark's agent have the same files. Every engine shares the [journal](../glossary.md#journal).

## Rules

### Messages and the lane

- **One [lane](../glossary.md#lane).** The engine's events, every message, the session's own steps and the session file's writes wait in it one at a time (`src/agent/engine-session/state.ts`). The journal orders its own writes (`src/agent/engine-session/journal.ts`), and a card's answer writes there directly. Stop, a card's answer and the engine's `open` act outside the lane, so a start that hangs holds no message or Stop.
- **Every message has one way in** (`SessionMessages.arrive`), whoever sent it. During a turn it joins the turn if the engine takes it as a steer. Otherwise it waits `queued` in the journal, through a quit, a crash or a switch of engine, and starts a turn of its own.
- **Every message ends with the time.** Its words, what it carries and its attachments go to the engine as parts, then one line of Matter's, "Matter: 2026-11-24 17:06 EET (Tue)": the clock and time zone of the computer the agent runs on, as the message or steer goes (`content`, `src/agent/turns/steering.ts`; `timeLine`, `src/agent/context-text.ts`). No record holds it, so nothing read from the journal does: the transcript, a copy, a search, a fork, a catch-up. It is never in the instructions, which an engine caches. A command goes without it, since an engine runs one only from its words.
- **A session file is read and written in one turn by whoever changes it** (`changeSession`, `src/home/agent-sessions.ts`): its own engine session, the usage-limit fallback's model, the mode a switch carries, a resting quark agent's choice. None writes over a change it didn't see, so a mode the person just restricted is never written back by one that read the file before.
- **A switch of engine saves the mode with the pick**, so a quit before it applies can't open the next engine freer. It copies the mode again once the session it leaves can change nothing more, before the next reads its file.

### Choices

- **A conversation never connected offers its engine's catalogue** (`offerCatalogue`, `src/agent/engine-session/connection.ts`): the same read Settings and `NewConversation` make, which starts nothing. A pick there is saved and waits for the connection, so the first turn runs on it. A catalogue that can't be read says why in the picker (`optionsProblem`). A choice nobody picked shows the engine's own value (`unpicked`, `src/sdk/agent-choices.ts`), not the catalogue's, which is the last session's.
- **A model change keeps only what the model offers** (`SessionOptions.afterModel`, `src/agent/engine-session/options.ts`). When the person picks another model, each other saved choice the model doesn't offer goes back to its default, on the engine too, and a note in the conversation says so: at once, or as the next turn starts when it was picked during one (`applyPicked`, the one path of both). At a connect, the saved model is applied first, then the rest. A catalogue lists one model's choices, so before an agent exists `NewConversation` takes every other choice back to the engine's own when the model changes (`picked`). A choice the engine stops offering for any other reason still waits at `needsChoice`.

### How freely the agent works

- **The [mode](../glossary.md#mode) is the person's.** A saved mode the engine doesn't offer opens it read-only, held at `needsChoice` with its own modes to pick from. Matter never swaps in another (`src/agent/engine-session/connection.ts`).
- **The person's mode is decided in one place** (`chosenMode`, `src/agent/engine-session/state.ts`): the saved one; with none, a read-only agent's read-only mode, and any other agent's for how the person chose agents work. A session opens in it, a change of access applies it, Matter answers an engine's requests by it (an engine that opens in a wider mode of its own is answered by the person's), the Plan switch turned off returns to it, and it is the most an engine's own report may reach. A read-only agent whose session file is lost stays read-only, and its Plan switch doesn't take it out of plan mode: only Implement does.
- **An engine never moves itself past the person's mode.** One it reports that allows no more, such as its own plan mode, is followed. With no mode of the person's found, only the read-only mode is. One that allows more stops the session at `needsChoice` in the person's mode, the conversation saying why, and never becomes the mode Matter answers by (`SessionOptions.reported`, `allowsNoMore` in `src/agent/engines.ts`). When the session file can't be read, nothing the engine reports is followed: the connection ends as failed and the conversation says why.
- **Claude's "Allow edits for this conversation"**, its one suggested move to `acceptEdits`, is the person choosing Accept edits: Matter records it as their choice for the conversation, as the When it asks chip does, before the engine hears the answer, so the move is followed (the option's `mode`, `SessionAsks.answer`), and only a mode the conversation's own list offers (`SessionOptions.chooseOffered`). A suggested move to any other mode, alone or among rules, offers no remembered option: the card has Allow once and Deny, and the chip is there for the rest (`remembered`, `src/agent/drivers/claude-requests.ts`).
- **A switch of engine never raises access** (`carriedMode`, `src/sdk/agents.ts`). With no matching mode, it waits for the person.

### What Matter answers for the person

- **Matter answers a permission request for the person only as the mode says** (`policy`, `src/agent/engine-session.ts`). Every other request is a card.

The person first chooses how agents work in the welcome (`access` in `agent/settings.json`), then in the message box’s picker. Each engine maps it to a mode of its own (`ENGINES[…].modes`). A mode saved for the session wins over it.

| The session is in | A permission request |
| --- | --- |
| Works on its own (`own`), and that is the person's latest choice | Matter allows it once, unasked, the engine's safety checks included |
| Decides when to ask, or Asks before each change | An approval card, for whatever the engine asks, but a tool of Matter's that only reads runs, and so does one that asks the person itself on Matter's own card on every call that acts (`asksThePerson`: adding or removing a schedule, a secret, removing a quark, adding or removing a marketplace), whose card is then the one the person answers, and a quark's tool marked `asks`, whose own first card offers to turn its allowed action on too when it is off. Matter's quark call is judged as the operation it names. |
| Plan mode on Claude, Codex or OpenCode | An approval card, but a tool of Matter's that only reads runs |
| Read-only, for a quark's read-only agent, or on Pi | Matter's own tools run. Every other request is refused unasked, another server's questions too |
| A side question | Refused unasked, Matter's tools too: it runs read-only, with no endpoint |
| No mode yet | Nothing runs: `needsAccess`, or `needsSignIn` when the engine says it isn't signed in |

A stricter choice waiting for the turn's end already holds: full access counts only while it is both the session's mode and the person's latest choice.

- **A tool of Matter's endpoint that only reads**, as tools/list marks it (`readOnlyHint`: Matter's own so marked, a quark's declared `read: true`), runs unasked in every mode: main lists them when a request asks (`readTools`, `src/quark-host/quark-tools.ts`, from the same list as tools/list), and the tool is matched by the name the engine gives, never guessed from it.
- **Codex asks before each other tool of Matter's endpoint**, by the setting Matter gives its server (`default_tools_approval_mode: "writes"`, `src/agent/drivers/codex.ts`), and its mode says who answers: nobody in Works on its own, its own reviewer in Decides when to ask, the person in Asks before each change, on a card with the tool's title and input that offers Allow once and Deny only, since a rule remembered in Codex would outlast the mode.
- A read-only agent's plan holds while the person's latest choice is it, before the engine has taken it.
- A session file that can't be read as a request comes lends no mode of the person's: the conversation says why, once until the file reads again, and full access allows nothing unasked unless the person's pick of it is waiting to apply. Matter's read-only tools still run, a tool that asks the person still runs outside plan mode, and read-only access still refuses; anything else is a card.

### Questions

- **A question is one shape for every engine that asks one** (`QuestionField`, `src/sdk/agent-questions-schema.ts`). Each driver maps its engine's structured signal to it, and reads none from prose.
- **The person's own words are told by shape:** an answer is the picked value, `{ own }`, or for several `{ picked, own }`.
- **A question's reply is kept in the person's words** (`asked`), written as the reply is handed to the engine's driver. A secret keeps only that it was answered.

## Why it is shaped this way

- **One serial lane.** Cost: what acts at once (Stop, an answer, `open`) guards its own races, such as Stop's `stopCount`. ([decision](../decisions.md#every-change-to-a-conversation-runs-in-one-lane))
- **A session the engine begins of its own is the one Matter keeps, and it hears the instructions again.** Claude's `/clear` starts another session on the same connection, which Claude's init says by naming another `session_id`, a structured signal, never the command's text (`session`, `src/agent/drivers/claude-system.ts`). Matter saves that session to take up again, and forgets what it told the last one, so the next prompt carries the person line and Matter's instructions again (`EngineSession.update`). Codex, OpenCode and Pi reach no command that starts a new session through Matter.
- **A card answers the one request it shows, where an engine's remembered answer would outlast the mode.** On Codex's card for Matter's tools only the options that answer this request are offered: a rule Codex would remember would end its asking while the mode still says it asks, and Matter wouldn't be told (`src/agent/drivers/codex-requests.ts`). OpenCode's own card offers allow once and decline; Claude's adds the rule it suggests remembering, and its move to Accept edits, which Matter records as the person's choice.
- **Full access answers everything, the engine's safety checks included.** Cost: the engine's safety prompts pass unasked. ([decision](../decisions.md#full-access-answers-everything-the-engines-safety-checks-included))
- **A mode the engine reports is checked against the person's.** Refusing every report was turned down: Claude's own plan mode is a narrower one worth following. Cost: an engine moving itself to a mode off Matter's steps, such as Claude's "Accept edits" under "Decides when to ask", stops too. ([decision](../decisions.md#an-engine-never-moves-itself-past-the-persons-mode))
- **Only the person's words are marked as theirs.** Cost: Codex has no such field, so wording is its only signal. ([decision](../decisions.md#only-the-persons-words-are-marked-as-theirs))
- **One question shape, and the reply as a record of its own.** The reply is kept as an approval's `answer` is, so the conversation shows it from what Matter knows. Turned down: reading an engine's result text for the answer. Cost: one more record kind in the journal, which a Matter before it can't read. ([decision](../decisions.md#one-question-shape-for-every-engine))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| The journal can't be written | "The conversation couldn't be saved", with Try again | Holds later writes until Try again, then writes them in order. |
| A line of the journal is damaged, or newer than this Matter | "Part of this conversation couldn't be read, so it's missing here." | Leaves it out, and never rewrites the file. |
| The engine, once open, refuses a mode or a choice | The choice stays selected, with why | Holds new turns at `needsChoice`. |
| The engine doesn't answer a choice in 60 s (`CHOICE_MS`) | The connection fails | Ends the connection. |
| The engine tries its request again, as Claude (`api_retry`), Codex (an `error` it will retry), OpenCode (`session.retry.scheduled`) and Pi (`auto_retry_start`) report | "Can't reach Claude. Trying again…" where nothing answered (no HTTP status: Claude and Codex say so), else "Claude hit a problem. Trying again…", on the turn's live line in place of Thinking | Shows it until the turn's next step or its end (`AgentState.retrying`). Nothing from a timer or from silence. |
| The person hasn't said how agents work | The choice, in the conversation | Holds at `needsAccess`. A choice made while a start asks the engine who is signed in is read again before it holds, so that start connects on it (`SessionConnection.connect`). |
| An attachment can't be read | "Not delivered", with why and Edit | Writes it `rejected`. |
| An engine asks with a form Matter can't draw (a link to open, a hidden field) | Nothing | Declines it whole. |
| The person denies an approval card with words | Every card of that turn still waiting goes, denied with the same words | Each denial is kept with the words; the engine hears them with each, or, one that takes no reason (Codex), once from Matter right after (`SessionAsks.declineTheRest`). An engine that asks one card at a time (Claude) asks the rest of the batch after: the steps the turn had announced and not finished when the person denied are denied with the same words as they ask, and a step announced after is asked as any. A Deny without words denies its own card alone. |
| Codex asks without waiting | The question card alone, which stays past the turn's end and Stop: Codex's own words of the question, and a message of its turn saying no more than it, aren't drawn | The answer, the person's or its starter's, is kept as the question's row and goes to Codex as a message from Matter that draws nothing, into the running turn or as the next (`SessionAsks.questionAsync`). Decline sends nothing: Codex waits for no answer. Reconnecting, a change of engine or folder and quitting take the card, and the question with it; a message answers it. |
| The person declines a question | "Asked: …" over "You declined" | Tells the engine so, in words its model reads (Claude and Codex read only a question's answers, so each answer carries them). OpenCode's form is cancelled with words: cancelled without, as a withdrawn card is, OpenCode 2.2.6 stops the whole turn. |

## Reference

<details>
<summary><b>The lane</b></summary>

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

Stop cancels the turn's cards and marks the turn stopping before it takes the lane, then writes in it. An answer settles its card at once and writes its `answer` record straight through the journal's own order, without the lane. A decline with a note is saved first: if that save fails, the card stays waiting and says so (`ANSWER_NOT_KEPT`). The connection's state shows at once, and its session file is read and written in the lane. What the engine reports while it opens waits for the session (`Link.early`).

</details>

<details>
<summary><b>A message's delivery</b></summary>

A message's `delivery` is one state at a time:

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

Matter never sends `unknown` again by itself. `returning` waits until a message box of the conversation has the words back.

</details>

<details>
<summary><b>The files</b></summary>

| File | Owner |
| --- | --- |
| `transcript.jsonl` | `src/home/transcript.ts` |
| `engine.json` | `src/home/conversation-files.ts` |
| `session.<engine>.json`: origin, choices, mode, `beforePlan`, `seen`, `told`, advertised options | `src/home/agent-sessions.ts` |
| `images/<sha256>.<ext>` | `src/home/tool-images.ts` |
| `agent.json` | `src/home/quark-agents.ts` |
| `helpers/<id>/`: a helper's own conversation's files, and `helper.json`, its row in this one, its words, the access asked for and the copy it works in | `src/home/helpers.ts` |

Matter's agent's folder is `<home>/agent/`. A quark's agent's is `<home>/agent/quarks/<installation>/<key>/`. Side questions live in `<home>/agent/sides/<id>/` until they close. A conversation's [helpers](agent-subagents.md) live in its folder's `helpers/<id>/`, and go with it.

</details>

<details>
<summary><b>The journal</b></summary>

- **A message is written before it is sent.** Streaming text not yet written is shown at once, and its write is asked for 2 s after the first of it (`CHECKPOINT_MS`). That write waits for the lane, and after a failed write for Try again.
- **Opening repairs what a crash left** (`Transcript.open`): a cut line is dropped, a message still `sending` becomes `unknown`, a turn with a `start` and no end becomes `interrupted`, and so does every call still open.
- **It reads in pieces,** past what one string holds. What goes to a window travels whole, so a journal past about 512 MB opens but can't be shown.
- **Writes** go through one semaphore in `src/agent/engine-session/journal.ts`, which keeps unwritten records in a Ref. A failed write pauses later ones until Try again, and `TRANSCRIPT_TRUNCATE_FAILED` means a failed append couldn't be cut back.
- **Records:** each one's type is its schema's (`entrySchema`). A queued message's place is a list of whole numbers (`src/sdk/queue-places.ts`). A turn's record carries the tokens its engine reported. A message typed in another client of the engine's session (Remote Control) is recorded as the person's, with `remote`. A call's record, or its row of its own, keeps the window the call opened (`opened`); a record without one draws no way to a window.
- **Tool record IDs** join the engine's session ID and call ID (`toolEntryId`). An ID that fits the journal's 256-code-point bound stays unchanged; otherwise the session's part becomes its whole SHA-256 digest, 64 hex characters. Pi's session ID stays its file path for resuming.
- **Whole engine session IDs** stay intact in a turn's checkpoint, an MCP App's record and public journal, and the session file's resume and fork origins. Each allows 32,767 code points (`ENGINE_SESSION_ID_LIMIT`), enough for Windows' extended paths of up to 32,767 UTF-16 units. This widens today's formats' bounds without converting any record.

</details>

<details>
<summary><b>The engine session and its connection</b></summary>

`EngineSession` (`src/agent/engine-session.ts`) is the conversation on the chosen engine. It alone starts, resumes or ends that engine's session: resume, else new, saying so. Each start has 60 s (`SETUP_MS`).

- **How it stands** is one value (`ConnectionState`, `state.ts`): at rest and why, opening a numbered start, live with its gate (its saved choices on their way, a fork's summary first, ready, or holding for the person's choice or a failed summary), or closed, which holds no start. What a start reports, its attach and its failure count only while its number is current; a restart or a close interrupts the start under way.
- **The turn's standing is one value** (`Standing`, `src/agent/turns/state.ts`), which only `Turns`' one writer replaces, through small pure functions: no turn, Matter's message on its way, a turn running (at work, or stopping with its timer) with Matter's next on its way behind one the engine began, or a turn whose end is being written; with each steer as one record, Send now and the end a turn already told. The view's `running`, `stopping`, `retrying`, `helperWait` and `sendNow` are read from it, never stored beside it.
- **One end** (`end`, `connection.ts`) for every way out of a live start, its caller naming why: the engine ended, Matter starts it again or it had nothing to do, Matter holds it for the person, or the session closes. Its cards are cancelled, its scope ends, then its turn and its engine's own subagents settle, every time. An engine that ends while its saved choices are applied didn't start, and that start says so. A close waits its turn in the lane, so an engine's events already there are kept, then answers as live to nobody.

- **Its parts are built in one direction,** each from those before it (`src/agent/engine-session/`):

  ```mermaid
  flowchart LR
      state --> records["records and the queue"] --> turns --> asks --> messages --> subagents --> options --> compaction --> connection --> apps
  ```

  What a part calls on one after it goes through one slot, `above`, filled as the connection is built: a message opens the connection and an open connection starts what waits, a turn's end cancels its cards, and a message taken for a turn applies the person's pending choices, which answer through the connection.
- **Its failures are declared** (`SessionError`, `failures.ts`): its own coded classes, its messages', the home's as it reads and writes the conversation, and its driver's. A code the session raises has a class of its own, made by `failure(code, …)`. The conversation around it declares `ConversationError` (`conversation-failures.ts`): those, its own, its owners', its engine's setup's and the home's.
- **Each mode has one owner.** The person's is their session file, read through its one owner (`personsMode`, `state.ts`) as each request is answered. The engine's is its connection's (`Live.mode`), written only once Matter applied one or followed one it reported (`landed`, `options.ts`). Whether a turn is still the conversation's last is the turns' to say (`Turns.lastIs`).

- **Catch-up.** Before its first prompt that isn't a command, a session reads what it hasn't seen (`catch-up.ts`): its messages, labelled by speaker, the person's replies to an agent's questions among theirs, and compact work records for edited files, open or implemented plans, failed tools or turns, and the tail (2,000 characters) of command outputs. Ordinary read/search calls and notes stay out, and so does a message that may not have reached the agent (`unknown`): the person reads it as not sent again, and only their own press sends it. The handoff is capped to the smaller of 64,000 characters (`CATCH_UP_CHARS`, ~16K tokens) and what fits in the target engine's remaining context window after its current usage, incoming prompt, and a reply reserve (`catchUpCharLimit`), given oldest first, after a line saying why they are there and how many earlier ones were left out. It goes framed before the message, with Matter's instructions when they changed (`toldBefore`), so the message reads as any turn's, never as the catch-up's last line. A helper's end, as its starter reads it, says what the person answered on its cards that turn, so a later engine knows the question as answered and by whom.
- **Automatic compaction.** `makeSessionCompaction` (`src/agent/engine-session/compaction.ts`) coordinates manual, idle, and per-engine target compaction using `idleCompaction` and `autoCompactTargets` in `agent-preferences.json`: on Claude, exact prompt-cache TTL (`ephemeral_1h_input_tokens` / `ephemeral_5m_input_tokens`) schedules idle compaction two minutes before expiry on settled threads at or above 200K tokens (waking a rested session when needed, without chime, unread badge, or red failure rows), and per-engine target configures Claude's native `autoCompactWindow` (live via `applyFlagSettings` without restarting); on Codex, Antigravity, OpenCode and Pi, a configured target compacts right after a completed turn crosses it while cache is hot, and returning to an idle ≥200K thread offers **Compact and send** beside **Keep full history** in the composer.
- **Saving the session's ID.** It is the engine's to resume once it is sent a prompt, so its ID is saved then, or with the next prompt when that save fails. A resume refused for a session that read none of the conversation starts anew without a word.
- **The engine's words.** The person reads one line naming the engine (it didn't start, didn't accept a choice, stopped, or the cause it stated). What the engine said goes to `_agent.log`, never the journal: a failure's line there names each of its causes by what is structured, its code or class, the request it was (`RequestFailed`), and an exit code, a signal, a system's error name, a JSON-RPC code or the Claude SDK's own word for it, and never by a cause's words, which can hold what was sent, a credential or a path (`loggedAccount`, `src/agent/engine-failures.ts`).
- **Questions** are the person's, on one card ([below](#questions-an-agent-asks)). Stop and a turn's end cancel that turn's cards, leaving a background subagent's and an MCP App's. The connection's end cancels them all (`cancelAsks`, `asks.ts`). A helper's cards are its own conversation's, shown over its parent's box too (`SessionView.helpers`).

</details>

<details id="questions-an-agent-asks">
<summary><b>Questions an agent asks</b></summary>

```mermaid
sequenceDiagram
    participant E as Engine
    participant D as Its driver
    participant S as Session (asks.ts)
    participant P as The person's card
    E->>D: its own question signal
    D->>S: QuestionRequest: fields, the call that asked when known
    S->>P: the card
    P->>S: an answer or Decline, over trusted IPC
    S->>S: answerSchema checks it against the fields asked
    S->>D: the reply
    S->>S: asked record: what was asked, what they chose or said
    D->>E: the engine's own answer shape
```

| Engine | Its signal | Own words | A decline |
| --- | --- | --- | --- |
| Claude | `AskUserQuestion` | On every question | Each answer says "The person declined to answer." |
| Codex | `requestUserInput` | Where `isOther`, sent as its none-of-the-above and a note | Each answer is that sentence, as a note |
| OpenCode | A form; its metadata marks the `question` tool's and names the call | Where `custom` | Cancelled with words |
| An MCP server | Its elicitation (`questionOf`), which keeps the form's message | None | Declined |
| Antigravity | `elicitation/create`, for a call of its `ask_question` (`formOf`) | Where the question has an `_other` field | Declined: its model reads "User Skipped" |
| Pi | Its extension dialogs, which Matter cancels | | No card |

- An agent's own question has no message: each field carries its header and its question.
- The card checks an answer as the person types (`answerSchema`), and the agent process checks it again before the driver gets it. One that doesn't fit leaves the card waiting.
- The `asked` record holds the form's message when it has one, what each field asked and what the person chose or said (neither, for one they left empty), under the call that asked when the driver named one Matter had reported. A form with no fields that the person sends is answered with no answers.
- Written at the hand-over, the record comes before anything the reply starts. A crash before the hand-over loses it.

</details>

<details>
<summary><b>The person's answers</b></summary>

The person's answer is an `answer` record: the decision's kind, the call it gated when known, a decline's reason, and when its card was shown (`askedAt`; an `asked` record keeps it too), so the turn's worked time leaves the wait out. What Matter answers by itself writes none.

</details>

<details>
<summary><b>Switching engines</b></summary>

`engine-selection.ts` holds the engine choice of Matter's agent and each quark agent. A pick is saved as it is made, its mode carried there, so a quit before it applies starts the conversation on it. It applies between turns. The session left closes for good, and the one picked takes up what it left.

- **`carriedMode`:** none stays none. Read-only, and each way of working, map to the same on the new engine. Any other mode is kept. A saved mode the new engine doesn't offer: [How freely the agent works](#how-freely-the-agent-works).
- **The `switch` record** marks where the new engine took the conversation up: before its first turn or compaction there, when another engine worked in it last.
- **What waits** in the queue goes to the next engine.

</details>

<details>
<summary><b>Options and choices</b></summary>

Choices (model, effort and the like) are saved before use, for Matter's agent and quark agents alike. The session file keeps the last advertised options, so a resting agent offers them without a connection.

What each engine offers is stored in `agent/<engine>/options.json` (`agent/engine-options.ts`, `src/home/engine-options.ts`). An engine with no session yet gets one probe, read-only where it can be, else in its first mode (`options-probe.ts`). A failed probe stays visible, with backoff before an explicit retry.

</details>

<details>
<summary><b>Matter's messages</b></summary>

When an agent's [task](../glossary.md#task) ends, or a quark tells Matter's agent something (`Agents.tell("matter", text)`), the conversation records a `matter` entry, which the engine reads as data. A task's carries its end apart (`task`: the task, the tool, how it ended), which is what the person reads. Main keeps task reports for Matter's agent and quark agents until the conversation has them. A quark's `Agents.tell("matter", text)` goes straight to Matter's conversation and fails at once with `AGENT_NO_ENGINE` when no engine is chosen (keeping nothing for later) or `AGENT_UNAVAILABLE` when Matter's agent isn't there.

</details>

<details>
<summary><b>A call's pictures</b></summary>

The driver reports each picture as its engine hands it over (`ReportedImage`): a picture Claude read, an MCP result's images where the driver reports them (OpenCode's doesn't), Codex's generated images and the ones it viewed. `Turns` keeps a copy in the conversation's folder, `images/<sha256>.<ext>`, before the record naming it is written.

- Only a PNG, JPEG, GIF or WebP by its bytes is kept: 20 MB each (`IMAGE_MAX_BYTES`) and 8 a call (`TOOL_IMAGES_PER_CALL`, `src/sdk/images.ts`). One left out is logged.
- The record keeps `images` (`{ id, type, made? }`), never the bytes. The step draws them from main (`ConversationHost.toolImage`).
- `made`, a picture the engine says the call generated (Codex's `imageGeneration` today), keeps its step out of the turn's fold.

</details>

<details>
<summary><b>Attachments</b></summary>

Files the person drops, pastes or picks (`src/server/attachments.ts`). Quotes, context items and attachments each have room for 50 in a message, a list a person can still read; their byte limits are separate. Main copies each as it is attached, to `<home>/agent/attachments/pending/<id>/<name>` and, once sent, `<id>/<name>`: a folder named from its own ID, never from a path the window sends. A copy that is gone fails the message with `ATTACHMENT_MISSING`. A turn sends each as its path (`attachment-blocks.ts`), an image inline too when the engine takes images and it is at most 5 MB (`INLINE_IMAGE_MAX_BYTES`), and a file that is text with its text when the engine takes files (Antigravity, which asks before it reads a file outside the conversation's folder), up to 64 KB of text a message (`INLINE_TEXT_MAX_BYTES`).

</details>

<details>
<summary><b>Opening a path from a message</b></summary>

The window sends a conversation's address and the path a chip names (`matterAgent.files.open`). Main finds the folder from the address alone (`placesOf`, `src/server/conversation-handlers.ts`): Matter's agent's workshop, a quark agent's own folder for that life, or a side question's record. It never takes a folder the window names, and opens the path only if it resolves inside that folder, links followed (`insideFolder`, `src/server/inside-folder.ts`).

</details>

