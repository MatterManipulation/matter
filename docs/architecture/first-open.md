# The first open

Matter’s first open shows the particle intro, then one card for the agent, then the workspace. An engine already on the computer is pressed for the person, with how it works, so one press of Next goes on; otherwise choosing one runs its own installer, which goes on in Matter's conversation. Once connected, the agent greets them, by name if they gave Matter one, and says what they can do here: three [quarks](../glossary.md#quark) for their work where Settings → You says what it is, and otherwise that they can ask for any quark. What the person tells Matter about themselves, and the look, live in Settings → You and Settings → Appearance; nothing in the first open asks for them.

```mermaid
stateDiagram-v2
    [*] --> intro: no onboarding.json
    intro --> agent
    agent --> done
    note right of done: Matter's agent is asked to greet
    done --> [*]
```

Only an empty home or a home in today's format reaches these cards. A home from another version is refused before the first open ([The home](home.md)).

Next and Later both go on to the next step. Each step is saved as it ends, so quitting resumes on the card the person was on.

## Rules

- **The first open has the screen to itself.** Windows, pending requests, install and update notices, notifications and toasts wait until it ends, and so do the mark's menu, the search box, the shortcuts and the tray, since what they open would show to no one. Hiding them leaves them pending (`workspaceShows`, `src/renderer/onboarding/use-first-open.ts`).
- **The order is one pure rule** (`stepAfter`, `src/renderer/onboarding/first-open.ts`). Later skips only the step it is on. The agent comes right after the intro, and the workspace after it.
- **`onboarding.json` has one owner**, `src/home/onboarding.ts`.
- **Pressed is not chosen.** With no engine chosen, the agent card presses the first [engine](../glossary.md#engine) on this computer in Matter's order (`ENGINE_CHOICES`) and "Decides when to ask" (`PROPOSED_ACCESS`, `src/agent/engines.ts`), and shows the ways of working once an engine is pressed or chosen. When it asks is the card's own until a send keeps it: a press on a way changes it and sends nothing. Before Next the card asks the agent to `open` and nothing else, and reads no engine's choices. Later keeps nothing.
- **The proposal is one rule.** The proposed engine and way stand only while the person has pressed nothing of them, no answer of this card took one, and the view says none is chosen or saved; once pressed or taken, that is the card's for the rest of the run, whatever a lagging view names. The proposal is drawn pressed as a press is, so Next never keeps what the person couldn't see selected: on a replay where nothing was ever saved (Later at the first open), Next keeps the proposal shown, as on a first open (decided).
- **Nothing untouched is sent, on a first open or a replay.** Next and a press on an engine send how it works only where the person pressed a way on this card, or where none is saved (the proposal); they send an engine only where the person pressed one, or where none is chosen (the proposal). On a replay, Next with nothing touched sends nothing and goes on; Later never sends. Whether a way is saved and an engine chosen, what is on the computer, and what to draw come from the view, the one place that says them; nothing else the card does is decided by it.
- **One send at a time, decided by answers.** A press on an engine and Next are each the card's one send: the way, then the engine, each waited for. What the card holds as taken is only what those answers said, so a press on an engine the view names, or one whose pick failed, sends it again. While a send is on its way, every control in the card's choices (the engines, the ways, Change, a setup step such as Sign in) and Later can't be pressed, from the press itself, Next shows it works, and the card says "Choosing Claude…". Next goes on only on `applied`. On `queued` the card stays with that engine pressed, whatever the view names, saying it takes over after the running turn, and the next Next goes on; on `superseded` it stays, saying a later choice replaced it, and shows the engine that won; refused, it is as it was, the engine pressed still pressed, with why above its actions. An engine not on the computer starts installing once a send chose it, by either path.
- **A send that takes long** (`CHOICE_SLOW_MS`, 8 s) says so, and Later can be pressed: the person goes on, and the send goes on unanswered on the card, which its answer moves no more.
- **An agent that never answers** leaves the card waiting with its words: Later goes on after `CHOICE_SLOW_MS`, and quitting Matter and opening it again brings the card back with what was saved.
- **Next needs an engine, not its install.** Another engine is one press away, and choosing one that isn't on the computer runs its install once it is chosen, which Cancel ends. Until Matter's conversation is read on the engine chosen, it says it is starting that engine rather than offering the engines again.
- **The actions stay in reach.** In a window too short for the card, its choices scroll between its title and its actions (`.onboarding-choices`), so Later and Next stay in sight at Matter's smallest window, 980×680 (`tests/agent-card-fit-electron.test.ts`).
- **The cards say which engines are here.** "On this computer" under each one whose program Matter found, "On the computer" in a page on another device, and "Needs sign-in" where Matter found it signed out (`EngineCards.tsx`). Nothing starts a sign-in from the card by itself.
- **A pick stays in view.** The agent card folds to the engine picked: one line with its icon, its name, where it stands ("Ready", "On this computer") and Change at the end, a step that needs the person under it, then when it asks. Progress, Ready and a failure replace the same status line, with controls at its end, so the card holds its height. A failure to reach the installer names the vendor host and asks the person to check their connection.
- **The focus goes where Enter does the right thing.** With a proposal, on Next, so Enter goes on and Tab reaches the choices. Once an engine is chosen, on when it asks, pressed (`focusChoice`, `src/renderer/onboarding/focus-choice.ts`); after Change, on the engines. With nothing proposed or chosen, on the card's title, which wears no ring, so Tab enters the engines.
- **A name, and nothing else, is asked about the person.** The animated intro asks what to call them (`ASK`, `src/renderer/onboarding/intro/timeline.ts`); where it can't play, its still card asks nothing. About you and the look are Settings pages only. Where Settings → You doesn't say what the person does, the agent's greeting asks nothing about them (`firstOpenGreeting`, `src/sdk/first-open-greeting.ts`).
- **Matter's agent is asked to greet once** (`greetingDue`), and only into a [conversation](../glossary.md#conversation) the person hasn't written to. `greeted` records it.
- **Waiting isn't asking.** While the agent installs, nothing is asked of the person: the message box keeps its own words and takes theirs, and Send says why it is off. Only a step they must take (install, sign in, choose) blocks the box, in the warning colour, with words that name it (`readinessOf`, `src/renderer/engine-standing.ts`, through `ConversationHost.engineReadiness`).
- **From the name to Next in about four seconds.** Once the person gives their name, it stays as they wrote it and the question goes back to dust, which gathers into "Matter is yours to shape" under it; without one, the word goes to dust too and gathers into "Matter", then "Yours to shape" under it (`endFor`, `BEATS`, `src/renderer/onboarding/intro/timeline.ts`). Then Next shows. The galaxy in the title bar, hidden while the name is asked, fades in at rest as they give it. The dust is the name screen's own: every particle, as bright and moving as it was. A screen reader hears the end's two lines, "Alex. Matter is yours to shape." or "Matter. Yours to shape." (`spokenAt`).
- **The mark is met before the word.** A GPU makes what it draws with (program, kind of target and blending) the first time it draws that way, and on a Mac with cold caches that stalled frames by a tenth of a second or more. So before its word shows, in the dark, the intro has the page multiply the sky by its blank canvas for two frames, as a light theme's card does, and composite the mark beside it, which holds a frame drawn clear (`onboarding.css`). Grains, bloom down/up and the final composite first draw with the word.
- **From the name on, every frame.** The particles draw at no more than 60 a second only while the intro waits for the person's name (`IntroDirector.waiting`); from the name through the end and the cards they keep the display's rate, as the cards' own motion does.

## Why it is shaped this way

- **The person lands in a working workspace.** The first open asks their name, gets a working agent in one press where one is on the computer, and ends with the agent saying what they can do and building a quark once they ask. Who they are and the look wait in Settings, unasked. Cost: the agent offers quarks for their work only where they told Settings → You what it is, and the greeting needs a connected agent, and waits for one ([decision](../decisions.md#the-first-open-ends-on-a-quark-of-the-persons-own)).
- **Particles, not a story in text.** A subatomic opening was too abstract. The intro is one toy: a fixed number of particles that make every word and answer the pointer. Cost: it plays only with WebGL2 and motion allowed, and a still card says the same elsewhere ([decision](../decisions.md#the-intro-is-particles-not-a-story-in-text)).
- **No story between the name and the agent.** The dive into a particle and a star's life to a galaxy held the person about fifty seconds before their agent. Cost: the particles no longer show what Matter is made of ([decision](../decisions.md#the-intro-goes-from-the-name-straight-to-the-word)).
- **The greeting follows first open.** Once the cards end and the agent is ready, it gets one greeting turn. A failed greeting is spent: its instructions never accompany the person's first message.

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| No WebGL2, or reduced motion | A still card in place of the intro | Goes on as before. |
| The GPU takes the intro's context away (a sleep, a GPU restart or reset) | The first open's dark ground, its words and cards where they were; then the particles again, where the intro had got to | Builds its drawing again when the context comes back (`IntroDirector.attach`); a second without it, it goes on as where there is no WebGL2. |
| The engine needs them (sign-in, a choice of how to sign in, a failed install, a model no longer offered) | Matter's conversation, where its first words will show, with the step to take | Blocks the message box with words that name it (`readinessOf`). |
| A choice the card sent isn't taken | The card as it was, saying why above its actions | Sends nothing after it; Next tries again. |
| The greeting's turn fails (an engine that couldn't run) | The failure line in Matter's conversation | Records `greeted` all the same: the greeting stays spent, and the person's next message works once the engine does. |
| The first open ends while the agent still installs | Where its first words will show: its icon, "Installing OpenCode with its own installer · <its last line>" and Cancel at the line's end. The message box takes their words; Send is off and says why | Keeps what they typed until the agent is ready to take it. |
| The install fails | The vendor host if unreachable, otherwise its last line, in the danger colour with **Try again** at the line's end; the box names the act ("Install OpenCode again to start") | Runs it again at a press. |
| Pi isn't on the computer | "Pi isn't on this computer", Pi's command to run in a terminal, and **Check again** | Looks again at a press. |
| They skip the agent card | Matter's window, whose conversation asks for an agent and says what one is for | Greets them once one is ready. |

## Reference

<details>
<summary><b>The cards</b></summary>

| Step | What shows |
| --- | --- |
| `intro` | The intro (`src/renderer/onboarding/intro/`): it simulates and lights particles in WebGL2 from its director's timeline, and releases its GPU context when done. Elsewhere its still card: "Matter", "Yours to shape" and Next (`IntroStill`, `canPlayIntro`). |
| `agent` | One sentence on what an agent is for, which Matter's window says too while none is chosen (`AGENT_LINE`, `src/renderer/EngineCards.tsx`), then Matter's five engines ([Engines and drivers](agent-engines.md)), the first on this computer pressed, and under them when it asks (`AccessPicker`, later the message box’s picker), "Decides when to ask" pressed. Next sends `choose` and `set-access` for what is pressed and not yet chosen, which the agent process saves. |
| `done` | The card's particles go home into the galaxy where it rests in the title row, each gone as it reaches it, all within about a second and a half; the intro ends on an empty frame (`leave`, `gone`). Matter's window opens meanwhile, and Matter's greeting shows its work there, not the empty conversation's mark. |

**Replay** (Settings → Appearance → Welcome) replays it; the greeting stays given (`greeted`), as the agent writes it only once into a conversation. It puts the windows away as it starts and gives them back as it ends, Settings in front, where a first open ends in the conversation (`broughtBack`).

</details>

<details>
<summary><b>Measuring it</b></summary>

To compare the first open with and without what is drawn early, a debugger sets `window.matterFirstOpenTrial` before the page's own scripts run (`Page.addScriptToEvaluateOnNewDocument`), to an object with any of these `false` (`firstOpenTrial`, `src/renderer/onboarding/first-open-trial.ts`). Nothing in Matter sets it.

| Key | What `false` leaves out |
| --- | --- |
| `page` | The page multiplying the sky by the blank canvas, and compositing the mark, before the word |
| `everyFrame` | Drawing every frame from the name on: the end and the cards draw at 60 a second again |

</details>

<details>
<summary><b>What the agent card asks the agent</b></summary>

| When | Request | What the agent process does |
| --- | --- | --- |
| The card shows | `open` | Opens Matter's conversation if an engine is chosen: it connects if how it works is chosen, and otherwise asks the engine's driver who is signed in and waits |
| A press on another engine, or Next where the engine pressed isn't the one chosen, after `set-access` when that is sent | `choose` | Looks for that engine's program again (`ensureEngine`, rebuilt only if it changed), saves the choice and opens a conversation on it, as `open` does, then answers |
| A press on one that isn't on the computer, or on Install | `install` | Runs its installer, then reads its choices once it is installed |
| A press on another engine, or Next, where the way pressed isn't the one saved | `set-access` | Saves it, and connects Matter's conversation and quarks' agents that wait for it |
| Sign in | `sign-in` | Runs the engine's sign-in; once someone signs in, reads its choices again and connects again |
| Check again, where its program wasn't found | `look-again` | Looks for its program again; found, asks who is signed in and reads its choices again |
| Check again, where reading its choices failed | `discover-options` | Asks who is signed in and reads the engine's choices again |

The card reads no engine's choices of its own (`engine-options`). Apart from these, the agent process reads the choices of each engine on the computer as it starts, and a connection reads its engine's own.

</details>

<details>
<summary><b>The greeting</b></summary>

Once the first open is done and the agent is ready, if the greeting has not been tried, the window asks the agent process to `greet` (`greetingDue`). The agent process writes Matter's message asking the agent to greet the person and say what they can do (`firstOpenGreeting`, `src/sdk/first-open-greeting.ts`), with who the person is, only into a conversation the person hasn't written to. The window records `greeted` before asking, including a refused attempt. The person sees only the answer.

| State | What goes to the engine |
| --- | --- |
| Not greeted | One greeting turn after first open, when ready. |
| Greeting running | No second greeting. The person's message waits for a separate turn. |
| Greeted | Only the person's message. |
| Greeting failed | Only the person's message, in a fresh engine session. The failed greeting is excluded from catch-up. |
| Person wrote first | Only the person's message. No greeting now or later. |

The message asks for the hello before any tool, with one line on what a quark is. Then:

| What Settings → You says | What the agent offers |
| --- | --- |
| What they do | Three quarks for it, as choices. After a pick it builds the one it described. |
| Nothing of what they do | One line: they can ask for a quark in their own words, or for help with anything in Matter. It asks nothing about them. |

Only Matter's line about the person counts: nothing the agent can see in their own engine's settings, rules, files or accounts, so no name they never gave Matter and nothing looked up. Once it builds a quark, it opens its window and ends with what to try in it first.

</details>

<details>
<summary><b>Windows from the galaxy</b></summary>

A window an agent opens pours out of the galaxy, and one an agent closes pours back in (`Pour.tsx`). The person's own windows just appear and go.

</details>

<details>
<summary><b>onboarding.json</b></summary>

| File | Owner | Who reads it | When it can't be read |
| --- | --- | --- | --- |
| `<home>/onboarding.json` | `src/home/onboarding.ts` | Main at start, the window synchronously | its owner logs why and starts as a first open, from the start (`FIRST_OPEN`), keeping the file as it is until the first open's next step is saved over it (`Onboarding`, `src/home/onboarding.ts`) |

It holds `step` and `greeted`, which means the greeting was tried or skipped after the person wrote first. A missing file is a first open from the start (`FIRST_OPEN`). `matter-quark home` makes homes whose first open is over (`ONBOARDED`).

</details>

<details>
<summary><b>Matter's preferences: two records</b></summary>

The preferences are two records, each with its own file, save and Restore defaults (`viewPreferences` and `agentPreferences` on the bridge):

| Record | File | What it holds | Who reads it |
| --- | --- | --- | --- |
| The view's | `<home>/view-preferences.json` | How finished turns and requests are told (`notify`, Settings' Notifications and Sound switches; with notifications on, another conversation's finish shows a card while Matter is in front), the time format, when Enter sends, how much of agents' work conversations show, whether code wraps, rebound shortcuts | The page, as the device's: every conversation it draws, whatever computer it is on. Main reads `notify` and `timeFormat` for what it tells the person. |
| The computer's | `<home>/agent-preferences.json` | Whether cut-off work carries on (`resume`), the model that takes over at a usage limit (`fallback`), quick answers, the picker's stars (`favourites`), each engine's last model (`agentChoices`) | The agent process, as it needs them (`src/agent/agent-service.ts`, `quark-sessions.ts`); the page, for a conversation's picker and Settings → Providers, from that computer's connection. |

Both are owned by `src/home/preferences.ts`, their values in `src/sdk/preferences.ts`. When one can't be read, Settings shows its rows unreadable, and main refuses to save over it (`PREFERENCES_UNREADABLE`); the other reads and saves as before. Matter acts on that half's defaults: for the computer's, cut-off work doesn't carry on and no model takes over at a limit. Restore defaults removes the file. An older Matter's one `preferences.json` is left where it is and never read: both halves start from their defaults once.

The optional `agentChoices` preference holds each engine's last model and effort picked in any conversation. A model change clears the old effort. New conversations use it before a quark's initial choices, then the engine's defaults when no choice exists. A remembered choice no longer offered holds Send for another pick; a failed catalogue read holds it too.

Settings writes them sparse, only what differs from `DEFAULT_PREFERENCES`, so a missing key is its default, and a default changed later reaches everyone who never chose. Every clock time Matter shows is written by `clockText` (`src/sdk/clock.ts`) in the chosen format: the conversation's parts read it from `ConversationHost.timeFormat`, main from the file.

</details>

<details>
<summary><b>Settings' rows</b></summary>

[The page’s state](shell.md) owns Settings’ pages, catalog, controls and search. [The home](home.md) owns preference persistence.

</details>

<details>
<summary><b>About you: person.json</b></summary>

| File | Owner | Who reads it | When it can't be read |
| --- | --- | --- | --- |
| `<home>/person.json` | `src/home/person.ts` | Main at start, saving the window's changes over `IPC`, and passing it to the agent process | Main logs it and reads it as nothing said yet |

It holds what the person said in Settings → You, or the name the intro asked: a name, what they do, whether they write code, each absent until said.

Every session the agent process runs, Matter's agent's and quarks' agents', hears one line about the person (`personLine`, `src/sdk/person.ts`) with its instructions, before the next prompt that isn't a command and again when it changes. Outside agents get the same line after Matter's instructions on the [endpoint](endpoint.md). Matter's own agents don't get it there, since Codex repeats an endpoint's instructions with every tool it finds.

</details>
