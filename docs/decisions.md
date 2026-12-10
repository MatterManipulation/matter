# Design decisions

The design rules that shaped Matter, each with its reason and what it rules out. Work not yet built is in [What is not done](not-done.md).

[Live state and windows](#live-state-and-windows) · [Trust and the person](#trust-and-the-person) · [Agents and engines](#agents-and-engines) · [Quarks and their processes](#quarks-and-their-processes) · [The SDK](#the-sdk) · [Home, updates and the kit](#home-updates-and-the-kit)

## Live state and windows

### Matter's own conversation opens on the computer you are at

Opening Matter's conversation with no computer named (`SHOWN_NOW`, `matterOpensOn`, `src/renderer/matter-conversation.ts`) opens on the page's own computer (`held.here`) while the conversation window isn't open, and keeps the computer it already shows while it is open (in front or behind). Closing the conversation and opening it again returns to the page's own computer. On a page with no computer of its own (a phone), it leaves the window in front out and keeps the computer chosen or pinned, else the first. The conversation's title menu switches to any computer at any time, and callers that name a computer (`{ computer }`) keep it. Settings keeps its own rule (`openSettingsAtom`).

**Why:** opening Matter's conversation should default to the computer you are at while still letting you speak with Matter on any computer; opening it over another computer's quark window would land on that other computer unexpectedly.

**Turned down:** `matterOpensOn` taking the computer of the quark window in front, and carrying a closed conversation's last chosen computer across close on a desktop. → [The page's state](architecture/shell.md)

### A phone draws the background of a computer it reaches, and its first copied look takes it

A page with no computer of its own offers every connected computer's backgrounds, each once, and draws the chosen one with the first copy that can: the connected computers' in the page's order, then a computer's gone away whose code is loaded. A copy of the same source takes over without repainting. The first copy of a look takes the background with it; a look kept already stays as it is. Until a computer that has it connects, the stage is plain and nothing is said; it isn't available once every computer is connected and none has it, or every copy there failed. A compact page's covered stage doesn't step.

**Why:** a background is a quark's code, and the phone already loads its computers' quarks, so a phone can have one.

**Turned down:** the code kept on the phone for a start with every computer away. **Cost:** that start is plain until one connects. → [The page's state](architecture/shell.md)

### A quark's window names its computer, and nothing in its title changes it

A quark's window's title has no computers' menu; it keeps the computer's name as plain words, or as its icon in a phone's head where the words don't fit. A window's computer follows what the person opens. A quark's own lists and New show every computer; the palette's Quarks list every connected computer's copy, at any version; a window or a row of a computer the person isn't at names it, and one at theirs where several have the quark; among tabs its icon outlasts the words; and the line that says a quark is another version there has Open. Settings keeps its menu, and so does Matter's conversation.

**Why:** a computer switcher in the title row makes the person choose a computer before the thing; in one mixed list they choose the thing directly.

**Turned down:** a computers' menu in a quark's window's title, which shows another computer's quark in the same window at its first view; a window whose computer went away is closed, and the palette opens the other copy. **Cost:** a quark that lists only its own computer's things is reached elsewhere by Search, in a window beside the first, and its tile opens one computer's copy. → [The shell](architecture/shell.md)

### Each turn folds under a Worked for line of its own

Each of an agent's turns is a row of its own, one it starts by itself too: a subagent's return, a background task, an answer to a question asked without waiting. A turn that did work folds under its own "Worked for" line and keeps its answer in view; a turn with no steps is its words alone. This is T3 Code's way.

**Why:** two turns must never read as one answer. Folded together, a subagent's return runs the agent's next answer on from the one before with nothing between.

**Turned down:** an exchange folding as one block that keeps its last and longest words. **Cost:** a long exchange shows a "Worked for" line for each turn that worked. → [How a conversation is drawn](architecture/agent-timeline.md)

### What the person was in the middle of on a computer is the conversation window's

Matter's conversation window keeps, per computer, the side question open beside its conversation and what the person typed into its waiting questions (`KeptPerComputer`, `src/ui/conversation/kept-per-computer.tsx`), above the pane keyed by the computer; each ends as the window closes or once its computer is removed, and a question's draft once the person's answer is taken.

**Why:** the keyed pane draws nothing of one computer's conversation over another's, but its unmount at a switch would close the side question and drop a half-typed answer.

**Turned down:** both held by the pane. **Cost:** the draft of a question that leaves without the person's answer stays until the window closes. → [The page's state](architecture/shell.md)

### `on` is a computer's installation of the quark for the page's life, and a lasting call is its

`on` names a computer's installation of the quark (`onOf`, `quark-peers.ts`), the same whatever its runs do; `<On>` resolves it to the run there is now, draws Matter's line in its place while there is none, and draws its children anew for a new run; `useComputer()` gives it. A run's number counts on from each start of the host's time, so no page meets one twice. A lasting call is bound to that `on` (`lasting.ts`): one function per page, `on` and method, sent to the run there is now through the page's `QuarkRuns` (`quark-runs.ts`, in `@matter/ui/host`), waiting while there is none and sent once, answering `outcome` `answered`, `notRun` or `unknown`, read from marks Matter sets where it raises a failure (`mayHaveRun`, `notNow`), never from codes. A computer's quark is gone only on its absence for sure: its list read without it, or the computer no longer held.

**Why:** authors need "this computer's quark, for the page's life". Without it, Projects' notice keyed by a per-run `on` never cleared, Devices and Code read every computer only to learn their own key, Draw made a store ID in a file; a kept `on` took the window down once its computer slept; and a save that waited went only at a sign from a mounted editor, with Matter's five codes sorted by hand.

**Turned down:** `on` minted per port, and a lasting call bound to its run's port; a key beside `on` (two names for one thing); an opaque run ID on the wire in place of the number; the port holding unsent calls, or a kit queue (what waits, merges and is safe twice stay the quark's). → [The quark contract](quark-contract.md)

### Matter's phone app keeps the last of the conversations it drew, for seven days

The phone app keeps the newest part of each conversation it drew live (200 entries or 256 KiB, eight per computer, 8 MiB in all) in the web view's database for seven days, checked as it opens; a conversation shows it read-only until its first live read, keyed by the same life, and a window whose computer hasn't answered draws it under where that computer stands.

**Why:** keeping recent conversations on the phone lets it open immediately offline, as T3 Code's phone app keeps threads on the device, with the trade-off that an unlocked lost phone still shows them until they expire. Only the age reaches a phone that never connects again.

**Turned down:** a phone whose windows show only where their computer stands until it answers. **Cost:** what was said stays on the phone, readable by its holder and any quark's code there, until that computer is removed or refuses it, Clear, or seven days; a quark's own view waits for its computer. → [The shell](architecture/shell.md)

### `OnEach` draws a list read everywhere, one block per computer, beside `On`

`OnEach` (`@matter/sdk/window`) draws `useEverywhere`'s answer one block per computer keyed by its `on`, each under `On`; wherever a computer other than the window's own is listed (a sole one while the window's own is away), each under its computer's name in one look (`.matter-computer-name`, inset by the quark's `--matter-computer-inset`), the window's own alone with nothing added, by `own` and never by the count, which names nothing under a window whose head names the away computer; a reading or failed computer says so under its name.

**Why:** quarks that each write it (Projects, PDF and Draw) repeat the same faults: a block remounted as a second computer came or went, a reading computer showed nothing, and three looks of the name.

**Turned down:** each quark's own list; `@matter/ui` beside `RunOn`, whose `On` would set the page's copy of a context each quark's bundle makes for itself, so the hooks inside would read the window's computer (`tests/held-built.test.tsx`). → [The quark contract](quark-contract.md)

### A computer on the page is one record, said one way

What the page holds of a computer is one record by its ID (`recordsAtom`: its roster entry, `factsAtom`'s facts, its connection), and one presentation of it (`present`) gives its standing, words, line, act and Try now to every place; why a try failed reads by one table (`standingOfFailure`), and the connections are held in the roster's order, kept where they are joined. Something that doesn't answer as Matter is not reachable, tried again in seconds.

**Why:** separate maps and folds disagree (Try now beside "Updating…" at home and not in the row, another computer at the address read "Not reachable" by an agent), and a reconnect moved a computer to the end of the order a tile and an agent's open take (modelled on T3 Code's `presentConnectionState`).

**Turned down:** several maps and folds of a computer's standing, and a standing of its own for what "doesn't answer as Matter does". → [The shell](architecture/shell.md)

### What opens from another computer's thing opens on that computer

Matter's two acts, opening its conversation and opening Settings, take where to open as a required part of what they are asked (`OpensOn`, `shell/settings.ts`): the computer of the thing the caller holds, or `SHOWN_NOW`, named, for a caller that holds none; one asked on a computer that is away opens there and says where it stands. For Matter's conversation, `SHOWN_NOW` opens as [Matter's own conversation opens on the computer you are at](#matters-own-conversation-opens-on-the-computer-you-are-at) says: on the page's own computer while closed, keeping the shown computer while open, and leaving the window in front out.

**Why:** a caller with a quark, a failure, a schedule or a request in hand can't forget its computer, and nothing falls back to this one: the window is just a view and every action is sent to the computer that owns it, as in T3 Code.

**Turned down:** an optional computer that falls to the window in front, so a schedule's row, search's Settings for a stopped quark and an agent's pairing ask open on whichever computer's window is in front; and "this is done in Matter on `<computer>`." for another computer's quark settings and its conversation's links to Settings. → [The shell](architecture/shell.md)

### The page names its floor, Chrome 118 and Safari 17.4, and says below it what to update

The page runs at Chrome 118 and Safari 17.4 and up (`FLOOR`, `floor.ts`), where `@scope` arrived, which every quark's stylesheet is wrapped in; it gives `URL.canParse` (Chrome 120) where it is missing, exactly per the standard (`standard-gaps.ts`), and nothing else; below the floor its first chunk draws one screen naming what to update and the version found, and a browser it doesn't name is checked for what the page needs instead.

**Why:** on a phone with Android System WebView 111 every quark drew with no styles (its `@scope` dropped), and nothing named the version or what to update. The floor keeps `@scope` intact instead of unwrapping quarks' styles.

**Turned down:** a lower floor with quarks' styles unwrapped; a general polyfill bundle, which hides what the page calls. → [The page's state](architecture/shell.md#the-web-views-the-page-runs-in)

### A window that fails while drawing is closed, never kept failing

Each window draws inside its own boundary, which says "Notes stopped working" there with Close; a window that failed while drawing twice in a row starts closed and the page says so once (`window-failures.ts`).

**Why:** a crashing window (Settings, say) is kept with the windows, so Reload, a warm reopen and a cold start would all land on it again until the app's data was cleared.

**Turned down:** one boundary for the page, whose Reload draws the same failure again. **Cost:** a key of the page's storage per failing window, cleared once it draws. → [The page's state](architecture/shell.md#how-it-fails)

### A computer away is asked again within seconds while the page is in front

An unreachable computer's backoff has a short cap of its own while the page is in front (`UNREACHABLE_RETRY_CAP_MS`); another build keeps the minute (`COMPUTER_RETRY_CAP_MS`).

**Why:** a phone returning from background could wait over 40 s after its computer answered; one page in front asking a few times a minute, one ticket and one socket at a time, stays within the upstream-load rule.

**Turned down:** one cap of a minute for every kind of away. → [The page's state](architecture/shell.md#computers-the-page-reaches)

### Each mode keeps the theme last chosen in it

The look keeps the theme of the mode it left (`otherTheme`), and choosing that mode again takes it, on a desktop and a phone alike; else the mode's first theme.

**Why:** switching Light then Dark should return to the dark theme the person chose before, not fall back to the mode's first (Tokyo Night).

**Turned down:** each mode's first theme on every switch. → [The page's state](architecture/shell.md#rules)

### `useEverywhere` says which entry is the window's own

Each entry carries `own`, true for the window's own computer's, by the window's owner; none is while the owner's run has no entry (lost, not bound, away). `testPeers` in `@matter/testing` draws a window across computers in a quark's test. A card or a gluon is held, never the window that holds it: Matter's slot says so through what the page and every quark's bundle share (`@matter/ui/host`), its own computer as its owner (`heldPeers`, by the rule a window's parts act on their desktop by, `onTheComputer`), no place (`PlacesContext`, shared) and a route that says only whose window it is; `useHere` answers false where nothing says.

**Why:** Code's current row, its anchor, shortcuts and the page's Delete name a thing of the window's computer; the first entry is that computer's only while its run is reached, so position would be identity inferred, wrong exactly then.

**Turned down:** the first entry as the window's own; a helper beside `own` to find it; `useOpen` in a gluon through its own `open` (a gluon keeps its prop); the slot's boundary in the quark's own bundle, which the host can't reach (its `@matter/sdk/window` is the quark's). **Cost:** one field in the kit's declarations. → [The quark contract](quark-contract.md)

### A quark's window reads every computer at its source through their own runs, and `<On>` scopes every hook

`useEverywhere(ref)` answers each connected computer's run of the quark at the window's source, read through that run's own port and registry, each with its `on`; `<On on>` draws its children on that computer, so every hook of the kit and the conversation's parts work there; while a view reads everywhere, each other run holds a pane and, while the window shows, a lease.

**Why:** a list holds every computer's things and each acts where it lives, with no global ID and no call that can forget its computer: the window is a view and every action runs on the machine that owns it, as in T3 Code.

**Turned down:** an `{ on }` argument, which a wrapper drops in silence; a computer inside a quark's records; a merge across versions. **Cost:** the other computers' pollers run while a reading view shows. → [The page's state](architecture/shell.md)

### `useNavigate()` and `useOpen()` are the one way to navigate and open

Two hooks of the kit read the `On` around them; the guide and the contract teach them alone.

**Why:** a prop is made once in the window's scope and can't read a nested scope, so a row under `On` would open on the window's computer with nothing to say so.

**Turned down:** the `navigate` and `open` props as what new code is shown; a function child of `On`; a third argument. **Cost:** a function passed down from above an `On` acts on the window's computer: said where `On` is taught. → [The quark contract](quark-contract.md)

### Matter's own chooser answers a quark's folder and file asks wherever the person is

Where the person isn't at a quark's computer, `client.pickDirectory` and `pickFile` draw Matter's sheet of that computer's folders, answered one folder per ask by its server (`matter.folders.list`, the person's own connections only); `pathOf` answers null there; a desktop-only act's refusal is `ON_THE_COMPUTER`, coded at the client's edge.

**Why:** choosing a folder or a file works from any device, and a device's path never reaches another computer's shell.

**Turned down:** refusing every chooser act done on another computer (`CHOOSER_UNAVAILABLE`); a general remote file browser. **Cost:** a paired device and a quark's window can list a folder's names on any connected computer, said in [trust](architecture/trust.md). → [The quark contract](quark-contract.md)

### A window that changes computer at the same source keeps the code it draws with

A quark window one of whose views reads everywhere, shown on another computer whose installation is of the same source (`sameSource`, a quark Matter comes with included while both copies are its current package), keeps drawing with the copy of the code it has, in one shape whichever computer it is on, bound to the other computer's run, client and scope; `SidebarLayout` draws its main area and end panel anew for the other installation and keeps its sidebar. The code isn't kept across an update or a rebuild in place, which draws the new code, nor in a window that reads nowhere else, which draws afresh.

**Why:** a merged list's row opens on its own computer in place, so the list beside it must not start over.

**Turned down:** each computer's own copy of the code drawing its window, which remounts all of it; a frame above the places, a kit addition Code's shape would need to keep its sidebar across a change of view too. **Cost:** what a place keeps above its layout's main area, and the sidebar's own state, cross to the other computer as they are. → [The page's state](architecture/shell.md)

### A message typed while its computer is away waits, and goes once

Send while a conversation's computer is away makes a waiting message, kept on the device with the drafts, drawn after the conversation; it goes by itself under its own ID once its computer is back, the conversation read again, the page in front and nothing came after it, else it waits with Send, Edit and Remove. One standing per message (waiting, sending, unknown); an unknown one stays unknown whatever a later try says. A message is bound to the life of the conversation it was written in and goes nowhere else; every send passes one claim, so two windows send once. It leans on the server's one-message-per-ID rule, which holds in every state. Removing the computer or being unpaired puts the words back into the box and says so. As in T3 Code (`thread-outbox-model.ts`), the message is whole and its ID fixed as it is queued, waiting until connected and read.

**Why:** once paired, sending should work smoothly even across a brief disconnect; a held Send leaves typed words sitting in the box until the person comes back to press Send again.

**Turned down:** holding Send disabled in a conversation's box while disconnected; sending whatever came meanwhile; a retry timer; an agent's message waiting. **Cost:** a waiting message's file is the computer's copy, gone if its Matter starts again. → [The conversation](architecture/agent-timeline.md)

### A computer says its system in its first frame, and its row says it in a word

`matter.computer`, every connection's first frame, says the computer's `platform` beside its ID and name, which no record keeps; a connected computer's row reads "Connected · Linux", this computer's "This computer · Linux"; any other state keeps its sentence; the host is on the name's tooltip.

**Why:** T3 Code's row names its route and machine in its subtitle (`SavedEnvironmentRows.tsx`).

**Turned down:** "Connected" alone; an icon by system (a word says it), a route list, a retry count. **Cost:** the system is known only once a computer has connected this run. → [The page's state](architecture/shell.md)

### A window stays while its computer is away, and the frame draws from what was kept

A connection that goes away stays in the page, `away`, on its bridges, retired at once: what was under way fails as of unknown outcome, anything asked after as surely not sent (`COMPUTER_AWAY`), and what it last said stays, heard over the bridges, so its windows stay mounted under one line after two seconds. What is typed stays, and Send makes [a message that waits](#a-message-typed-while-its-computer-is-away-waits-and-goes-once). On return a run's port takes the new bridge and each watch binds again from its first frame. The device keeps of each other computer's quarks only what the frame draws (installation, revision, icon address, the manifest's ID, title, window and views), strictly decoded and bounded, a type nothing loads from, and the frame draws from it before any socket. Acts are gated where they are (the box, a card's handler, Try again); a message of unknown outcome stays unknown. Work counts only from a computer that answers; a computer that revokes this device isn't away and leaves nothing; Matter's conversation keeps its computer.

**Why:** a window unmounted when its computer drops takes a half-typed answer and the view's own state with it, and the app would open on an empty frame; keeping the view mounted preserves state across reconnects.

**Turned down:** dropping the connection with its socket, a cover over every window of a computer away, disposing the port on return, a flag per quark view that may show stale, a second list of computers away. **Cost:** a quark's own controls stay pressable and fail; a view's state lives through a drop only while the run is the same. → [The page's state](architecture/shell.md)

### A code block still being written is drawn without parsing it

An answer's last block, while it is one fenced code block, being written or closed, is read as the one `code` node remark-parse would make of it, without parsing (`codeBlockAlone`, `remarkCodeBlockAlone`, `markdown/blocks.ts`); each of its coloured lines is drawn on its own and kept as the block grows (`CodeLine`, `CodeBlock.tsx`, after T3 Code's `HighlightedCodeLines`).

**Why:** on a real phone, a streamed answer's frames reached 84 ms at the 99th percentile when a growing code block was parsed and drawn whole with every batch of words.

**Turned down:** parsing the growing block again with each batch; colouring a block only once it ends, or showing words in larger steps, which change what the person sees. → [The timeline](architecture/agent-timeline.md)

### What a phone does that a computer's window doesn't is the device's: its network, a touch, a share sheet

`Device` always has `network` (a computer's window always online), `haptic` (none there) and `sharing` (`sheet` or `none`); the shared parts touch and share only through `handOf` (`touch.ts`), under a finger, at most once a tenth of a second, never as an answer streams; offline, one line stands for every computer, and the network's return tries them all at once.

**Why:** keeping the phone app responsive across network changes, touch input and sharing requires device-level signals that only the phone shells have; without them each computer says "isn't reachable" while the phone has no network, and waits out its backoff after Wi-Fi returns.

**Turned down:** a touch as an answer streams, as T3 Code ticks, until the phone is measured. → [The page's state](architecture/shell.md)

### An answer lost on the way is kept above the cards, and a card keeps to its computer

An answer whose computer stopped answering as it went is kept by computer and request in one store above the waiting card and the conversation's panel (`sendAnswer`), which say it until the person answers again; each card is drawn in its own computer's scope; the card in front keeps to its computer while another's ask arrives, and equal times across computers order by computer.

**Why:** a card that goes with its connection takes the only record of the send, so on return the request reads as never answered, and a card from one computer could turn on another computer's allowed action.

**Turned down:** the card's own state for a failed send, the frame's scope for every card, oldest-first across computers; sending again by itself once the computer is back, which could answer twice. **Cost:** a request answered there meanwhile is never drawn again, so its record waits among the 64 kept. → [The page's state](architecture/shell.md)

### Matter's own is every computer's: cards, notices, its conversation and search, each bound to its computer

What waits, notices, install lines, the mark's status and list, and search merge every connection's, each item carrying its computer, named while there are several and answered or opened there; what the page keeps for a conversation is keyed by its computer, and Matter's conversation window shows one computer's, chosen in its head.

**Why:** with several computers, a reply typed for one computer must not show in another computer's conversation, and a card's answer must go to the computer that asked, not the workspace's.

**Turned down:** a single key for Matter's own conversation, this computer's cards and notices alone, refusing the hand-off from another computer; a "Run on" control of its own, since the window head's computer choice is it. → [The page's state](architecture/shell.md)

### A phone's page is its device and the computers it reaches, and starts with no socket of its own

In a phone app's web view the page builds its device from the app's bridge in one place (`phoneDevice`) and draws at once; each computer joins through the same `reach` a computer's window uses, by a ticket the app buys. What a phone has instead is a kind of the device's type: its roster adds through the app's pairing screen (`Roster`, `pairing`), and a bridge's failure, a code alone, is worded by the page (`phoneFailure`).

**Why:** the phone page is a view over the computers it reaches, with every action sent to the owning machine, and a phone never sends a first frame for the page to wait for.

**Turned down:** a page that starts only on a computer's door, a roster with an optional add, a phone flag. → [The page's state](architecture/shell.md)

### A phone keeps its look with the theme's palette, and copies its first computer's once

A phone keeps its look and the view's preferences in the page's storage behind the shapes a home gives (`DeviceLook`, `palette`); the chosen theme is kept with its palette, Matter's own come with the page, a connected computer offers its quarks', and at its first connection the phone copies that computer's look once, never over one kept. The copy takes the background too ([a phone draws the background of a computer it reaches](#a-phone-draws-the-background-of-a-computer-it-reaches-and-its-first-copied-look-takes-it)).

**Why:** an ID can't paint with its computer away, and the first open after pairing is the person's Matter.

**Turned down:** a look only a computer's home keeps; keeping the look in step between devices. **Cost:** a quark's theme chosen on the phone is a copy; a change of it on its computer reaches the phone only when chosen again. → [The page's state](architecture/shell.md)

### Settings takes a computer; the device's pages are the device's

Appearance, Chat, General's view and the Computers roster are drawn from the device; every other page is one computer's, through its connection: the one chosen (at its top, or the connected window in front as it opens), kept while that computer is away, whose pages then say so; another only when none was chosen or it left the roster. Its pages are made anew for each computer, so a sheet, a form or a write never goes to another.

**Why:** a phone has no computer of its own, and a desktop reaching several must show more than its own.

**Turned down:** Settings drawn for the app's own computer only; falling back to another computer under pages already drawn, which sends a sheet's save or a reset to the wrong one; one Settings per computer. → [The page's state](architecture/shell.md)

### Home is the root, and Back asks Escape's one stack

In compact, Matter's menu is home: who works and waits, who is away, a row per open window, the quarks; it shows by itself only when nothing is open. The system's Back (`window.matterBack`) asks Escape's one stack to dismiss its top (`dismissTop`: closed, held or none), else takes the drawn front window's own Back, else shows its list where that covers the page (from a thread Back returns to the list, and Back from the list goes home), else goes home; home is the stack's root, and Back at home lets the app leave whatever is open (`back`).

**Why:** a phone needs one place every path ends at, as T3 Code's list of threads is, and a way out of the app from there; the stack already knows what is on top, its drawers, Find and sheets among it, and a sheet at work that must stay.

**Turned down:** a tab strip as the way between windows in compact; a Back that leaves the app from any window; a synthetic Escape pressed at the window (it skips drawers and Find, can reach a quark's own keys and opens home over a busy sheet); a bottom tab bar. **Cost:** a sheet that can't be dismissed holds Escape too, rather than letting it pass to what lies beneath. → [The page's state](architecture/shell.md)

### A read its push carries is kept current by the connection, whoever listens

A read in `IPC` may name the push beside it that carries its whole value (`heard`); the socket client keeps that read current from the connection's first frame on, and a bridge's read is read anew each time.

**Why:** another computer's facts are first read when a window of it opens, perhaps an hour after its first frame; a stale read can make a save from there write old stars back over newer ones.

**Turned down:** reads taken once as the bridge is built; each atom subscribing at the start. → [Processes](architecture/processes.md)

### What only the device has is the device's; "here" is one flag on one connection

The page's `deviceAtom` holds the device (`Device`: its window state, platform, served addresses, app window or not, the look, the view's preferences, opening a link, writing its storage, the roster of computers) and never a computer; every computer's fact, request and Settings value is an atom by that computer's ID, read of its connection; whether a part may act on its computer's desktop is asked of the connection it is drawn for. With no `here` the frame draws at once.

**Why:** Matter's page runs in a phone app with no computer of its own, where a missing bridge must not read as "this is the computer's own window".

**Turned down:** bridges of the own computer as the page's default, the page's global reads of `window.matter` past its start, borrowing one computer as the phone's "here". → [The page's state](architecture/shell.md)

### The room decides compact and the pointer decides the touch rules

Where two panes don't fit across, or the page is under 600 px high under a finger, the page is compact: one window edge to edge, its head the 48 px title row with More, the mark's menu filling the page (`isCompact`, `window-layout.ts`, the one owner). A coarse pointer, apart from that, gives 40 px targets and 16 px fields, and no hover shows what hover would.

**Why:** a phone's browser paired with one computer and the app get the same frame, and a narrow desktop window with a mouse gets compact without the touch rules; a phone on its side stays one window, as T3 Code's phone layout does below 600 high. At a phone's width, tiled layouts with every window as a tab in one margined pane under two rows of chrome don't fit.

**Turned down:** deciding by "is this the app", a separate phone build or stylesheet bundle. **Cost:** a desktop window under 600 px high keeps its tiles. → [The page's state](architecture/shell.md)

### Another computer's window is that computer's: its connection reaches it, and the conversation's host carries it

Matter's window keeps a connection to each computer added here, buying a ticket for each connect and replacing a lost socket the way a phone's page comes back; another computer's window, its conversation, cards and gluons draw in that computer's scope, and the conversation host carries that computer's agents (`ConversationHost.connection`), which every store and act takes from the host it is drawn under. A request lost with its socket says the computer didn't answer and is never sent again.

**Why:** in one Matter over several computers, the host carries each window's connection explicitly rather than routing `window.matterAgent` by inferring the computer from an ID.

**Turned down:** one `window.matterAgent` for every store, a registry per computer, a resend of a lost request, a frame per computer. **Cost:** a conversation drawn with no host reaches no computer. → [The page's state](architecture/shell.md)

### The page files quarks under their installation and holds one connection per computer

A connection is the page's link to one computer (its `{ id, name }`, two bridges, the path its package files load from); each computer's quarks arrive through it stamped with that computer, and the page keys every runtime, loader, client and log by installation; a window keeps its computer beside its place. `Connections.here` is the one place that says the page has a computer of its own.

**Why:** in one Matter over several computers, two computers with Code are two separate quark installations, and a window shows one computer's.

**Turned down:** keying by quark ID and one pair of bridges for everything; a computer inside the quark's `WindowLocation` (the view would see it); a registry per computer. **Cost:** a window of a computer not connected waits in its place rather than closing. → [The page's state](architecture/shell.md)

### A reload is the resync

A page with no preload that lost its socket asks for its own document until it answers, then loads again while it shows: a new connection and a new snapshot, with nothing replayed or resubscribed (`src/renderer/come-back.ts`).

**Why:** the snapshot already holds what a page draws first, so a fresh load is exact where a replay would need a cursor and resubscribing for every owner.

**Cost:** each return to a page whose socket a phone ended is a whole load, and what was mid-way on screen goes. → [Lifecycle](architecture/lifecycle.md)

### What the page loads is validated, kept and compressed

The page's own files and packages' files are answered by `keptFile` (`src/contract/served-file.ts`, through `keptAnswer` in `kept-file.ts`): a weak tag from size and modified time, read through the handle that reads the bytes (`index.html`'s from its bytes and its policy), answers 304; a package's file at a URL that names its revision is `immutable`; text is compressed with brotli at 4 or gzip at 6 as the request offers, as T3 Code's `apps/server/src/http.ts` does through Effect's compression.

**Why:** a phone on the person's network reloads the page from 304s and gets its scripts compressed, while the window, whose scheme keeps nothing and decodes nothing, gets plain bytes.

**Turned down:** every file sent whole and plain on every load. **Cost:** compressing on each first load, and no compressed copy is kept. → [Resource lifecycle](architecture/lifecycle.md#a-request-from-the-window)

### The shell serves the page's own files and forwards the rest with the start-up secret

The shell's `app://` handler (`src/shell/app-scheme.ts`) reads the page's own files from `dist/renderer` itself, under the page's policy, as T3 Code's released shell does, and forwards anything else (a package's file, an attachment's copy, a disk file, an app's document) to the server's routes on the door's listener, with Node's own client, carrying the start-up secret (`StartSecret`, `src/door/start-secret.ts`): 32 random bytes made at start, held in memory as a value that prints `<redacted>`. The listener answers the shell's routes only to that secret.

**Why:** the shell answers `app://` holding none of the server's code, the hundreds of requests of a load stay off the socket, and launching the server process only has to hand the secret over at launch.

**Turned down:** the scheme calling `servedRoutes` in-process. **Cost:** a forwarded request is one loopback round trip, and when the server can't be reached it gets a plain 502 while the page itself still loads. → [Trust](architecture/trust.md)

### Web surfaces and agents' pages sit behind one port of data, and their owner says when they end

The server reaches the shell's web surfaces and agents' pages only by `WebDesk` (`src/shell/web-desk.ts`), each call's input a schema and each answer data or a coded failure, and hears back only data (`WebDeskSaid`): a run's event by the ID the server minted for the run, a push for Matter's window by its path. A run's surfaces close when the server says the run is gone, a shown page when it says the connection that showed it is gone; what Electron asks in its own turn the shell answers from what it holds.

**Why:** web surfaces and agents' pages stay in the shell whole, so what crosses has to be what a socket carries, and what they show lives as long as its owner, never as long as the link to the shell.

**Turned down:** `WebPages.open(identity, heard)` in the run's scope, `Pages.show` in the asking `Connection`'s, and the shell pushing through `Connections` and reading `Home`. **Cost:** a run's ID kept by the shell until it is told the run is gone. → [Web surfaces](architecture/web-surfaces.md)

### Matter's window reaches the door on a socket only a one-use ticket opens

Main listens on 127.0.0.1 and upgrades the door's socket only for the ticket it holds for the window: one slot, a new ask replaces the last, and the upgrade that redeems it spends it; anything else gets nothing. The preload asks once over the one IPC left (`matter:ticket`), without waiting for the answer (`invoke`); main answers only Matter's own page in the main frame (`trustedSender`) and issues asks one at a time in the order they came; the preload hands the page the answer as one promise, which the page awaits before it opens the socket. The ticket rides the socket's URL, as T3 Code's does (`EnvironmentAuth.ts`).

**Why:** the window talks to Matter as any client does, and the ticket is the proof, so no `Origin` or `Host` check is needed; one promise, not a function, means nothing in the page can get a second. Asked rather than answered in the same turn so a shell that reaches the server over a socket can ask the server for it; in order, so an older document's late issue never replaces a newer one's ticket.

**Turned down:** the window's request, read and push channels over Electron IPC, with a sender check per channel. **Cost:** no clock, so a ticket asked and never used stays valid until the next ask; it opens one connection, Matter's window's.

### A connection's first frame is its snapshot

The server's first frame to a connection, and only that once, is the table's shape and the value of each of its reads, read after the connection is live and written before anything pushed meanwhile; the window's state, the device's own, comes with the ticket. The page's first chunk opens the socket itself, imports what reads frames, and only then builds `window.matter`; another build is refused by a close code (`BUILD_CLOSE`) it turns into words.

**Why:** the page can't import `channels.ts`, and its first chunk holds no package (`tests/renderer-start-bundle.test.ts`), so the build check can't be a frame; a read is its value as of the snapshot.

**Turned down:** the preload's synchronous reads, its shape read and a start-up request. **Cost:** a page of another build learns why only after its socket opens, by a code its first chunk reads.

### Matter started well once its window's connection was sent its snapshot

`loader.started` and `updates.startedWell` run when the window's first connection has been sent its snapshot, not when its HTML loads (`src/shell/matter-window.ts`).

**Why:** a page can load and never connect, and the loader would keep that version on every installed Matter.

**Turned down:** marking it after `loadURL`. **Cost:** a page that connects and then fails to draw still counts as started well.

### Matter saves each setting record whole

The last saved record wins, even when two pages changed different fields in it at the same time. → [Live state](architecture/live-state.md#matters-own-settings)

### What the page loads is one handler with no Electron, told its origin and asked who may load first

`servedRoutes` (`src/server/served-routes.ts`) answers every load of Matter's page as a `Request → Response` on Node, reading files as streams; it is told the origin a request came to and given one function that says who may load, asked before any route. Package URLs are relative to the page (`/quarks/…`), and the page's policy is written per serve from the origins it is served with.

**Why:** Matter as a server serves the same page to the app and to a browser; one handler keeps one set of answers, and a check before routing leaves no route reachable by guessing a path.

**Turned down:** a handler on Electron's `net.fetch`, initiator checks spread over its routes and its document handler, `app://matter` written into package URLs, and the policy fixed in `index.html`. **Cost:** Matter picks a file's type by its name (Effect's `Mime`) where Chromium did. → [Trust](architecture/trust.md)

### The top row of windows' headers is the title row, the mark at its start

In the tiled arrangements and for a window alone or in Focus, windows run to the stage's margin at the top and their headers along the top are the title row: a Mac's lights, then the mark and what stands beside it at its start, the system's buttons at its end, each header kept clear of both ends by one rule from the boxes. An empty part of a header there moves and zooms Matter's window. The mark sits after the lights, 48 to 90 wide by Settings' size; on the stage of the first open it keeps its place and size. Floating keeps the row clear.

**Why:** using the top strip reclaims vertical space, and placing the mark after the window controls with nothing in the middle follows T3 Code's cleaner title bar.

**Turned down:** a 40 px row of its own above every window, the mark in its middle at Settings' size. **Cost:** the mark is half the width it had in a row of its own; an empty part of a top-row header doesn't move its window among the panes. → [The page's state](architecture/shell.md)

### The mark's menu closes on an empty screen, and controls name themselves

Entering an empty screen opens the mark's menu once. The mark, Escape and a click beside it close it; the mark or the command key twice opens it again. Controls on the mark, the menu's foot row and windows use `@matter/ui`'s `Tooltip` for their names and keys.

**Why:** a menu pinned open on the empty screen can't be closed even by clicking the galaxy, and controls read more clearly with a plain label beside each control.

**Turned down:** a menu pinned open, and tips beside the galaxy with their saved record. → [The shell](architecture/shell.md)

### Startup modules are preloaded from the build graph

The built page preloads the bootstrap, its immediate application entry and their static imports, from bundler metadata and the import map's URLs. Later imports stay lazy, and execution waits for the IPC check.

**Why:** their fetch and compilation start together; a maintained list would drift when shared modules change.

**Turned down:** discovery import by import. → [Processes and the page](architecture/processes.md#the-page-and-main)

### The empty screen is the menu, shown open

With no window up, the galaxy's menu shows open (the person's quarks as tiles and "Ask Matter"), the same component; a window puts it away, and the person closes it as [the mark's menu on an empty screen](#the-marks-menu-closes-on-an-empty-screen-and-controls-name-themselves) says.

**Why:** an empty sky asks a newcomer to know that the galaxy opens a menu; the menu is what the empty screen is for.

**Turned down:** an empty sky, with the tip "Tap ⌘ twice, or click the galaxy" until the menu had been opened. **Cost:** the tip that taught how to open the menu has no moment; the menu's names are given the first time it shows. → [The shell](architecture/shell.md)

### Matter's page's parts are an entry of their own, which the kit's version doesn't follow

`@matter/ui` is what a quark's window draws with; `@matter/ui/host` (`src/ui/host.tsx`) is Matter's page's own parts beside it, its contexts, conversation store and drafts. Both names load the one bundle (`vendorName`, `src/sdk/react-modules.ts`); only the first is versioned. A window reads what it needed of the page through `useSidebar` and `useAgentConversation`.

**Why:** about thirty of the entry's exports were the page's, quarks built on them, and each change to Matter's page moved the kit, with notes telling a quark how to patch a port or frame it built by hand.

**Turned down:** one entry for two audiences; a second bundle for the host, which would split the one copy whose contexts both must share. **Cost:** a quark's test that gives a view Matter's contexts imports an unversioned entry. → [npm packages and bundling](quark-contract.md#npm-packages-and-bundling)

### A sidebar says its pick to its drawer

A pick in a sidebar's navigation is what the sidebar says it is: its handler calls `useSidebar().picked()` (`src/ui/sidebar.tsx`), and a drawer lying over the page is put away; `useSidebar()` also says whether each side is put away.

**Why:** a drawer that reads the page for a link, an option or a button that became `aria-current` needs a rule that is hard to settle and a paragraph of the contract to state, laid on every quark's markup; said by the pick's own handler, as T3 Code closes its drawer, it is one call.

**Turned down:** inferring a pick from the navigation's markup. **Cost:** a sidebar that never says it picked stays open on a narrow window. → [SidebarLayout](quark-contract.md#sidebarlayout)

### In a narrow window the end panel is a drawer, and the main area shows first

Where the main area and the end panel can't both have their least, the end panel is a drawer that starts shut, as the sidebar is in a narrow window: its title-row button opens it over the main area and puts it away, Escape and a click beside it put it away, and the person's choice is neither read nor written there. No quark changes anything.

**Why:** in a narrow window (Code beside Matter's window, 590 px wide) an end panel open over the main area hides the whole conversation, the chat a press away. One at a time is right, and the main area shows first because it is what a window is for.

**Turned down:** the end panel lying open over the main area in a window too narrow for both. → [The quark contract](quark-contract.md)

### A view may have one window

A view marked `oneWindow: true` takes every open of it into the window that shows it, at whatever params, and opens one only when none does: one branch in the rule that decides an open (`planOpen`, `src/renderer/window-requests.ts`), with no new state.

**Why:** an open means "the window already at that place, or a new one", and a terminal at other params is another place, so every terminal an agent opened and every Run on a code block would come as another Terminal window.

**Turned down:** reusing the quark's last window for every open, which would move a window the person keeps at another view. **Cost:** a person who wants two terminals side by side opens the second themselves. → [Views and routes](quark-contract.md#views-and-routes)

### No column of a sidebar layout is drawn too narrow to read

`SidebarLayout` draws its main area at least 360 px wide and an end panel at least 320, its sidebar at least 140. Where the three can't fit, the sidebar goes behind its toggle and opens over the content; where the main area and the panel can't, the panel lies over the main area, one at a time. No quark changes anything.

**Why:** Code beside Matter's window, 590 px wide, drew a 209 px sidebar, a 240 px conversation and a 139 px Changes panel, where a diff line wrapped every one or two characters: the minimums were the least that fit, not the least that reads.

**Turned down:** a 240 px main area and a 140 px end panel, with the sidebar going behind its toggle only below 380 px. **Cost:** Settings, Terminal and every layout without an end panel put the sidebar away below 500 px, where it could stay beside 240 px of content down to 380; an end panel can't be dragged narrower than 320. → [The quark contract](quark-contract.md)

### A window's port ends a subscription at once, and a reader that comes back asks anew

The port sends a subscription's end at main as its last reader leaves, without waiting for main's answer to its watch; a reader that comes back after that asks for it anew (`src/renderer/window-port.ts`).

**Why:** the order such a wait would guard already holds: main runs each message in its IPC callback's own turn and registers a watch's name as it takes it, the quark's process takes an end before what it ends, and the lane in `follows.ts` takes any order (`tests/host-slice.test.ts` holds it on a real host and process). Each patch for what the wait caused (a re-read sent before the end, then adoption, then a broken frame) added another state.

**Turned down:** a port keeping five states of where main stood with a subscription, and adoption of one still being asked for. **Cost:** a reader that returns between the registry letting go and main's answer opens the work anew instead of keeping it; the registry's idle already keeps one that leaves and comes back at once. → [Live state](architecture/live-state.md#a-state-with-an-input)

### Each run's port has one atom registry

A quark's windows draw under the atom registry of their run's port (`registryOf`, `src/sdk/window/atoms.ts`), made with the port and gone with it: the windows of one run share their values, and a new run or a Reload, each a new port, starts every value from nothing. Matter's own page keeps one registry of its own (`ShellAtoms`).

**Why:** each registry is seeded with its port's binding, so one registry for the page could bind one quark at a time; and a value read from a run that ended, or a binding that was lost, would show in the run after as current.

**Turned down:** one atom registry per page. **Cost:** an atom a quark's windows read is read again from nothing after each restart or Reload, as its state is. → [Live state](architecture/live-state.md)

### Every call from Matter's page names the run its caller saw

A card's tool call is for the run that drew the card, a quark's command for the run the page shows, and a palette entry for the run that published its index; main refuses each once the quark has started again ("<Title> has started again since."), and a card is drawn again by each new run. The page has one way in, and it names a run.

**Why:** the run after never showed that card or that entry, as with windows: a card kept in a conversation across a restart would otherwise reach whatever runs now.

**Turned down:** a run-less entry kept for cards and the palette. **Cost:** a card's action that crosses a restart fails where it would have landed, and the person presses it again on the card the new run drew. → [Calls](architecture/calls.md)

### A mini player is a placement, the one small window above the others

`mini` is a placement every layout takes: one window, out of the layout, floating above all others in the area's corner, which a view asks for with `open(view, params, { mini: true })` and leaves with `close()` or any other placement.

**Why:** pages already move between places without reloading, so a small window is all a mini player needs; a placement needs no manifest field, build step or check, and agents' `matter_window_open` takes it as it is.

**Turned down:** a size a view declares, which would touch the manifest, its build and its checks. **Cost:** one more field in the stored window area, optional. → [The endpoint](architecture/endpoint.md)

### A page's recording lives inside its page, and the page says so

`Web.record` records a page in a scope inside its guest's, bounded at 60 s and 50 MB, its file removed unless its quark took it with `stop`; Matter draws "Recording" on the page itself while it runs.

**Why:** a page's own pixels, captured by a hidden window that may capture nothing else, need no picker or screen permission; the badge is Matter's, so a quark can't record unseen.

**Cost:** a recording holds its bytes in memory until it ends. → [Web surfaces](architecture/web-surfaces.md)

### A quark process's web pages live in its scope

A quark's process opens its web surfaces in its own scope (`WebPages.open(identity, heard)`); a surface is a scope inside it, its guest and DevTools session one inside that, and their events reach the process through `heard` in the turn they happen.

**Why:** if main releases a process's pages by identity when told to, and routes each event back by identity, a release can be forgotten; a scope can't be forgotten, and an event after it reaches nobody.

**Turned down:** a web surfaces class with maps of pages, an explicit `release` and `stop`, and a `setTimeout` per page request. → [Web surfaces](architecture/web-surfaces.md)

### A place owns its web page, and a window its dialogs

The slot showing a web page owns the page's frame with `aria-owns`, and a window's glass owns the layer over its pages. An agent's read of a window follows what an element owns.

**Why:** Matter draws a page, and a window's dialogs, outside the element they belong to. Without it a screen reader and an agent's read find a dialog in no window and a page in none.

**Turned down:** a read of the window's outer element for its dialogs, which misses what a place draws over its page. **Cost:** a quark must not set `aria-owns` on a surface. → [Web surfaces](architecture/web-surfaces.md)

### A panel lying over a web page cuts the page

A `SidebarLayout` panel lying over the main area cuts that area with a `clip-path` and makes it inert. Matter cuts a web page as its place's ancestors cut their content, and puts it out of reach while its place is.

**Why:** a page is drawn above its window's glass, so a drawer in the glass would be under the page, and a press beside the drawer would reach the site instead of putting the drawer away.

**Turned down:** the panel drawn in the window's layer over its pages, which mounts its content again each time the window narrows. **Cost:** only an `inset()` cuts a page, square at its corners. → [Web surfaces](architecture/web-surfaces.md)

### A window request that can't be answered fails coded

A request of Matter's page fails `MATTER_WINDOW_GONE`, `MATTER_WINDOW_NOT_OPEN` or `MATTER_WINDOW_UNREADABLE`, and its 10 s bound runs on Matter's clock.

**Why:** as plain errors, an agent reads them as Matter failing rather than as a window it can ask again. → [The endpoint](architecture/endpoint.md)

### A window's call and watch name the run they are for

A window's port sends its quark's run with each call and watch, main refuses one for a run the quark has left, and a port that is gone sends nothing and ends its calls.

**Why:** a window learns of a restart after main does, so a call sent meanwhile, or a late one from a view that left, would reach the run after.

**Turned down:** calls that carry only the quark's ID, and a check in the window alone. **Cost:** a call that crosses a restart fails where it would have landed. → [Calls](architecture/calls.md)

### A waiting view holds nothing, and the port says when to read again

`useLive` waits on the port's `changed()`, which resolves at a state's first value, its loss, or when one is let go; the pane redraws at the same signal.

**Why:** a hook that listens to its state while it waits leaves the state followed until its value comes when the view closes first, and gives the wait a lifetime of its own to get wrong.

**Turned down:** a promise and a registry subscription per waiting atom. **Cost:** one more member on `QuarkWindowPort`, which a hand-made port in a test must add. → [Live state](architecture/live-state.md)

### A run's port owns each watch and its value

The port in Matter's page keeps one watch per state member, and its value, while a pane of that run is mounted or anything listens; the SDK's atoms are views of it.

**Why:** a waiting component holds nothing, so a watch its readers owned would end mid-wait and the retry open it again: a window that never draws.

**Turned down:** holding the value with timers, and keeping atoms alive in the SDK, which Matter's page can't end. **Cost:** a state read once stays followed until the quark's last pane closes. → [Live state](architecture/live-state.md)

### A save is a function its caller runs

Each save, and Start again, is made once for the page as a function that returns an Effect (`request`, `src/renderer/shell/main.ts`), and the handler that asked runs it (`useRequest`, `settled`).

**Why:** a run then belongs to the call and to no component. It reaches main after its window has closed, and each caller reads its own outcome. No mount holds a save, so none can end one.

**Turned down:** `Atom.fn` function atoms, whose runs live while a component mounts them, share one result between callers, and stop writing at the next call. **Cost:** a slider's wait isn't interrupted by a newer step. It ends and saves nothing, by its turn among the looks asked for. → [The page's state](architecture/shell.md)

### A bug in one fact leaves the page drawn, and one that ends a stream shows Reload

A fact's read that breaks for a reason main didn't give reads as refused, as "Matter couldn't do that", until main next pushes the fact. A stream that fails is kept as one value, which the page's root throws to a boundary: "Matter's window stopped working", with Reload.

**Why:** otherwise one fact's bug unmounts the whole page with nothing to press. And a failure thrown where a stream is read never reaches a part already on screen, which keeps its last value with nothing said.

**Turned down:** throwing the failure from the fact's atom. **Cost:** a channel past its bound (1,024 unread changes) asks the person to reload, where reading that channel again would do. → [The page's state](architecture/shell.md)

### A page no place shows rests, and a place can keep one drawn out of sight

A web page no place draws sits off screen, where Chromium draws none of it. `<WebSurface outOfSight>` keeps one drawn where it is, fully transparent and taking no input.

**Why:** measured: off screen a page drew 0 frames in half a second and its picture timed out; in view at opacity 0 it drew 30 and could be pictured. A tab an agent works in needs the second, a background tab the first.

**Turned down:** keeping every unshown page drawing, and hidden slots that take pages from visible places. **Cost:** one more prop; an out-of-sight page draws at full cost. → [Web surfaces](architecture/web-surfaces.md)

### Tab reaches a web page through its slot

The slot showing a page is its stop in Tab's order and passes the focus on. Tab past either end of the page lands on an edge beside the guest, which hands it to the control beside the slot.

**Why:** the guest sits outside every window in the document, so its own place in Tab's order is wrong.

**Turned down:** replaying the Tab key into the page, which types into a focused editor. **Cost:** Tab lands in the page where its focus last was, or on the page as a whole. → [Web surfaces](architecture/web-surfaces.md)

### Matter's shortcuts work inside a web page, except Find

Main takes Matter's own shortcuts that work while typing from the keys pressed in a page, after its quark's own. Find stays the page's.

**Why:** main hears a guest's keys before the page does, and nothing else in Matter hears them. A page is never a conversation, so Matter's Find would take the key and do nothing.

**Turned down:** Matter's shortcuts doing nothing while a page has the focus. **Cost:** while Search Matter is bound to it, a site's own Cmd/Ctrl+K doesn't open there. → [Web surfaces](architecture/web-surfaces.md)

### A window's dialogs stay inside the window's element

The layer over a window's web pages, for its dialogs and resize handles, is a second box of the window's own element.

**Why:** Escape, the focus trap, focus given back and the shortcut rule find a dialog's window by looking up from it. As a sibling of the window, each needs a second lookup by ID.

**Turned down:** a sibling layer found by its window's ID. **Cost:** the element has no box of its own, and a window's motion animates two boxes. → [Web surfaces](architecture/web-surfaces.md)

### A page stacks just above its own window

Windows stack in bands of three: the glass, its web pages, then the layer for its dialogs and resize handles.

**Why:** a window in front covers a page behind it by stacking alone, shadow and glass included, and no window's move re-cuts another's page.

**Turned down:** one layer above every window, cut around the windows in front. **Cost:** what a window draws beside its page is under it, so it is drawn as the surface's children. → [Web surfaces](architecture/web-surfaces.md)

### A pane draws one boundary and redraws at a first value

Matter draws one waiting boundary around a quark's view, and the pane redraws at each state's first value; a window or settings page says "Starting <quark>…" after half a second. The wait line is the boundary's own timer, so anything a view waits on (an author's `lazy` or `use`) reads "Starting <quark>…" after half a second. A card, a gluon and the Controller never show a wait, because a waiting line there would sit inside a message or a row.

**Why:** React holds a waiting view's own retry back for 300 ms after its fallback drew, never an update of the component that draws the boundary, and it skips a boundary further in.

**Turned down:** an empty fallback and the retry alone, which leaves a window empty for a third of a second on about one open in four, and a wait line driven by the port's state. **Cost:** every pane of a quark redraws its boundary at each first value, and a part a view wraps in its own `<Suspense>` still waits React's 300 ms. → [Live state](architecture/live-state.md)

### A window's request is answered by its handler's exit

Each table request's sender and arguments are checked before its handler runs. A request whose checks pass gets its answer from the exit of its handler's Effect. A declared failure is coded data, a defect is "Matter couldn't do that" with its cause logged, and work that was only interrupted is `ABORTED`.

**Why:** a declared `MatterFailure` is mapped straight from the error channel and a defect is unexpected, so a bug is never shown as a failure a person can act on.

**Turned down:** a runner that wraps each promise handler, and a `catch` that tells a coded error from a bug at run time. → [Resource lifecycle](architecture/lifecycle.md)

### A state is any JSON value, and one with nothing inside is replaced whole

A state member may be a number, a string, a boolean or null as well as an object or array. The delta engine tracks a value that has an inside; any other is set whole and crosses as one replacement. `change` exists only for a state with an object or array in it.

**Why:** a count, or a selection that may be null, is a natural state. The engine keys its drafts by object, so a run that drafted one died on it while the build accepted it.

**Turned down:** casting every root to an object, and refusing such states in the build, which makes every count a one-field object. **Cost:** changing a state that is null is a bug the handler meets as it runs. → [Live state](architecture/live-state.md)

### A value a state's schema refuses is the quark's bug

Every write to a state, in memory or in a file, and its first value, is checked by its schema before it is saved or shown; a refusal dies. `STATE_WRITE_FAILED` means only that the file couldn't be written, and `State.stored` declares it for the first save.

**Why:** unchecked, a memory state publishes values its schema refuses, and a stored one reports them as a failed save. The types already hold the shape, so only a check can refuse, and that is the handler's mistake.

**Turned down:** unchecked memory writes, and one code for two causes. **Cost:** a handler validates a person's input in its method's `input`, never by letting the state refuse it. → [Live state](architecture/live-state.md)

### The transcript is masked above the message box

The conversation fades out above the box and draws nothing under or below it, by a mask on its scroller.

**Why:** unmasked, its words show through the box's glass, under the placeholder, and again below the box. A mask paints nothing over the window, so the glass holds in every theme and over any backdrop.

**Turned down:** the transcript scrolling under the box, an opaque box, and a block of the window's colour. **Cost:** the scroller is drawn through a mask. → [How a conversation is drawn](architecture/agent-timeline.md)

### The page holds each fact main pushes in one atom

A fact main holds and pushes is one Effect atom on the page, heard over one scoped stream and read where it is drawn. A fact a push carries whole takes main's answer or the first push, whichever comes first; a channel of changes takes the answer, then every change since the page listened.

**Why:** a hook per reader means a subscription and a copy each, and copies drift: the overlay for a quark starting again was applied in four places. A stream's scope ends its subscription, where a flag beside a state had to.

**Turned down:** a hook per reader with a store of its own. **Cost:** a reader must know which atom holds its fact, and a change channel past its bound fails as a bug. → [The page's state](architecture/shell.md)

### Work that lasts while a window reads it is a state member with an input, and Matter owns its life

A service member may be `{ input, state, errors }`; its handler answers `{ state, work }`, and Matter runs it from the first window that reads that input to the last one leaving, on the `Watch` the window's port already opens; the window reads it with `useRead`.

**Why:** three quarks each needed it and worked around its absence. A recipe of start and stop methods with a fiber map had four lifetime defects, and no answer for a window that died, which only main knows.

**Turned down:** that recipe revised, a long-poll per quark, a call held open (it ends at the hour), and streams of items or bytes (they need acknowledgement, for one quark). **Cost:** about 250 lines in Matter, one more kind of member, and its work runs from the first reader of an input until shortly after the last has gone; a view that leaves and comes back at once keeps it (the registry is the one count of its readers). → [Live state](architecture/live-state.md)

### A web page lives as long as its handle, and moves between places without reloading

One `<webview>` per page that never moves in the page, stacked directly above its own window, with its placement and focus owned by Matter's host; places say only where it shows. A page nobody shows keeps running until its quark sleeps it, goes back to the earlier place when the showing one closes, and leaves "Shown in Code" with Show here behind; Mod+K and Mod+, are Matter's inside a page and Mod+F the page's own; a page an agent works in out of the person's sight is `<WebSurface handle outOfSight>`; the mini player is a small Matter window.

**Why:** Electron ends a guest whose element leaves the document, so a moved element reloads its page. Clipping a page around the windows in front kept breaking. One owner of placement and focus replaces a settle counter and several listeners. "Unseen" already names notifications the person hasn't seen.

**Turned down:** one surface drawing a page while the others wait their turn. **Cost:** a page in a scrolling conversation may trail by a frame. → [Web surfaces](architecture/web-surfaces.md)

### Find searches what a message's full text draws

Find in a conversation searches the text as drawn in full; a folded note's one-line preview is a summary, and Find skips it (`FindBar.tsx`).

**Why:** the case is rare and nothing is lost, since opening the note finds it; matching the Markdown renderer's preview is machinery for an edge.

**Turned down:** searching the preview as drawn. → [How a conversation is drawn](architecture/agent-timeline.md)

### A sidebar that lies over its page is a drawer

Where an open sidebar covers its page, a pick it says it made, Escape or a click beside it closes it, built once in `SidebarLayout` (`src/ui/sidebar.tsx`) for every sidebar.

**Why:** every app does this, and otherwise the person hunts for the toggle.

**Turned down:** a sidebar that stays open over the page after a pick. → [The first open](architecture/first-open.md)

### The search box lists a running quark's commands whatever is in front

A running quark's open and run commands are in the search box whatever window is in front; their keys fire only while its window is in front, and a window's own commands stay with that window (`use-shortcuts.tsx`).

**Why:** with every window closed, "New terminal" would be gone from the search box, where a quark's actions had always been. Two quarks may bind the same keys.

**Turned down:** listing a quark's commands only while its window is in front. → [The search box](architecture/palette.md)

### A request from the page fails only with main's refusal

A request the page makes through `asked` (its saves, Start again) is an Effect whose failure is main's refusal, in main's words. Any other failure is a bug: the person reads "Matter couldn't do that" where they asked, and the page's log has the cause. A caller that waits runs the request itself, for its own outcome.

**Why:** a caught error of any kind would read as a failed save with whatever text it carried, and two saves under way could share one result, so the first heard the second's refusal.

**Turned down:** promises with `.catch` at each caller. → [The page's state](architecture/shell.md)

### A push for one quark draws that quark's parts

An entry main pushes again unchanged stays the same object, each quark's runtime and client are read by its ID, and a window's frame is one memoized component given values and one set of actions that never change.

**Why:** main pushes every quark whenever one changes; without this the page drew 180 components for another quark's change (every window's frame, the conversation, the other quark's view), and with it 96, none of those.

**Turned down:** closures made anew on every render and a client per quark rebuilt on every push. **Cost:** one comparison of each entry per push, and Settings draws its page body, which lists every quark. → [The page's state](architecture/shell.md)

### A notice that only reports sits beside the mark

An install that only reports progress is one line in the title row beside the mark, opening to its card on a click or the focus. A notice that waits for the person (a failed install, an update, a quark's notification, a finished turn) stays a card under the mark.

**Why:** a card hangs over whatever window is there for as long as an install runs, such as the chat's Find field. The title row is the one place no window occupies.

**Turned down:** one card for both. **Cost:** at 360 px the line shrinks to its dot and a clipped word, the rest on hover. → [The endpoint](architecture/endpoint.md)

### Keys taken from a command are said on its row

A shortcut that takes another command's keys warns on the row that lost them, naming what the keys run now, with Undo for the change just made. The row that won says nothing.

**Why:** the same neutral line on both rows let Find stop answering Ctrl+F with no word of warning. Which command runs is one rule ("the one you set last"), and the words come from it.

**Turned down:** "Also … This one runs." on both rows. **Cost:** a conflict from an earlier visit has no Undo, only Reset. → [The first open](architecture/first-open.md)

### The search box finds a run of letters or first letters

A word typed matches a name where it is a run of the name's letters, case and accents aside, or the first letters of its words in order. Words the row doesn't show match only as a run from a word's start, never by first letters, and rank under every name. The search box doesn't search help or descriptions.

**Why:** letters picked from across a text match noise: "term" found Time format and "Matter" found Galaxy size, and the row couldn't show why.

**Turned down:** a subsequence matcher. **Cost:** a typo finds nothing, nor do letters picked from across a name (a run inside a word still does: "ings" finds Settings), and the search box doesn't find a setting by a word of its help ("shows through" for Glass) or a quark by its description. → [The search box](architecture/palette.md)

### A sidebar yields to its content in a narrow window

`SidebarLayout` starts its sidebar put away where the window can't hold it beside its content at the content's least width ([no column too narrow to read](#no-column-of-a-sidebar-layout-is-drawn-too-narrow-to-read)), and opens it over the content as a drawer. The person's own choice of open or collapsed is neither read nor written there, and comes back as the window widens.

**Why:** at 360 px Terminal kept a 220 px sidebar and left 115 px of terminal. The narrow state is derived from the measured width, so nothing stored can disagree with it.

**Turned down:** an open sidebar lying over the content until the person puts it away, which writes their choice. **Cost:** the frame's panel gains two optional members a quark's own test frame may leave out. → [The quark contract](quark-contract.md)

### A window reads only its own quark

A quark's window calls and reads only its own quark's methods; what it needs from another quark, its backend offers as a method.

**Why:** quarks reach each other from their backends (`AGENTS.md`), the build already refuses a contract in a window (`WINDOW_IMPORTS_CONTRACT`), and no window used one.

**Turned down:** a free-form `useRead(read, deps)` and contracts in windows. **Cost:** one backend method per such read. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### A window's hooks wait for state and draw calls in place

`useLive` suspends until its state's first value; `useCall` gives the component `busy` and `problem` to draw, and `useRead` reads `idle`, `loading`, `ready` or `failed` with its `problem`, the `last` value and `again()`; `run` never rejects and resolves `{ ok: true, value }`, `{ ok: false, problem }`, or `{ ok: false }` with no problem when a run was already going or the component left. A second press while a call runs is dropped.

**Why:** state always exists, so a reader can wait for it, while a method can fail. A suspending read would blank the component at every keystroke, and a thrown failure replaces the whole window. A quark with a stream of calls queues them itself.

**Turned down:** a suspending `useRead`, and a `run` whose truthiness means success. **Cost:** `if (await run())` is always true. → [Live state](architecture/live-state.md)

### Calls ride Effect RPC, live changes ride events

Request and response between main and a quark's process, the quark's requests to main included, is Effect RPC over the child's channel; live frames and the heartbeat are plain events that nothing acknowledges.

**Why:** RPC brings tested correlation and defect isolation. Envelopes of Matter's own were estimated, from one CPU profile, to save about 5 µs a call and 2–3 ms a start: not worth days of work.

**Turned down:** a frame count with its acknowledgement, where a reader confirms what it took (the limit is stated instead), and envelopes of Matter's own. **Cost:** RPC's client and server add 80 KB to a quark process's bundle, measured at +4.4 ms and +3.3 MiB a start, or +2.7 ms and +0.6 MiB with the compile cache (plain Node 24, the least of 15 fresh processes, on a loaded machine); RPC stays swappable while only `channel.ts` imports it. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A lost watch loses the binding of its quark's own UI

A frame out of order, or one that can't be decoded, ends its watch and the one binding the quark's own UI (its windows, its own settings pages and its cards) shares to its run; they offer Reload, which binds again from the values as they are then. The settings rows Matter draws for a quark use a port of their own, where a failure marks only the affected field.

**Why:** coarse and predictable: one rule for every way a watch can go wrong, and nothing is patched over a gap.

**Cost:** one bad frame binds all of that quark's own UI again; re-opening one lost watch on its own is not built. → [Live state](architecture/live-state.md)

### A watch belongs to its window's port while a pane of its quark is open

The port keeps each watch, and its value, from a state's first read until the last pane of that quark's run closes, and the window names the watch, holding the name before it asks. `useLive` waits for its value; the SDK's atoms are views of what the port holds.

**Why:** a watch that lives only while a React reader holds it dies while a component waits for its first value, since such a component holds nothing; bridging that took a held value and a one-second timer and still raced under load. With the window naming the watch, no frame can arrive before the port knows its name.

**Turned down:** main naming each watch, and a held first value with its sweep; a declared initial value, which every view would draw wrong for a moment; keeping atoms alive in the SDK, which is bundled into each quark where Matter's page can't end them. **Cost:** a state read once stays watched while any pane of that quark is open; a Controller is a pane mounted for the whole run, so for a quark that has one that is until the run ends. → [Live state](architecture/live-state.md)

### Live state crosses as what changed

A change to a quark's state travels as its operations, numbered frames after one whole value, through Matter's delta engine (`src/state/delta/`).

**Why:** one field of a 10,000-item list crosses as about 150 bytes, where the whole value was 1.09 MB per watcher per write.

**Turned down:** a whole-value replace compared and sent at each hop. **Cost:** frames must arrive in order ([a lost watch](#a-lost-watch-loses-the-binding-of-its-quarks-own-ui)). → [Live state](architecture/live-state.md)

### Main is a thin host for web surfaces, and every browser policy is the quark's

Main holds the web contents, their sessions and the ceiling of schemes, sandboxing and DevTools domains; consent, grants, drivers, outlines and download placement are the quark's.

**Why:** a change belongs in Matter only when it needs the host (the host test, `.agents/skills/matter-build/SKILL.md`).

**Turned down:** browser policy in Matter. **Cost:** each browser quark writes its own. → [Web surfaces](architecture/web-surfaces.md)

### A quark's window shares Matter's page

Quark windows run in the same document as Matter's shell and its waiting card.

**Why:** an installed quark is trusted code, and no check inside one page can tell Matter's card from a quark's code.

**Cost:** a quark's window code can answer any waiting card or change any allowed action; closing that means drawing quark windows apart from Matter's page. → [What is trusted, and by whom](architecture/trust.md)

### Every request between window and main is one table entry

Each request is an entry of `IPC` (`src/contract/channels.ts`) with its arguments' schema, answered through `answers()` or `reads()`; the bridge and preload follow from it.

**Why:** the trust check and parsing run once, before any handler, for every request.

**Turned down:** each request written in four places. → [What is trusted, and by whom](architecture/trust.md)

### A web page is a guest Matter holds apart

A quark shows a website only in a `<webview>` main admits and owns, with its own session, permissions and downloads.

**Why:** in a quark's frame a page could close Matter or start downloads on its window. A `<webview>` reaches nothing of the host and draws under Matter's menus and cards.

**Turned down:** web pages in frames, and a `WebContentsView`, which draws above all of Matter's page. → [Web surfaces](architecture/web-surfaces.md)

### A window runs what the web runs, with scripts only from its package

A window may use WebAssembly, workers, fetches to `https:` and local servers; scripts come only from Matter's files and the quark's package, with workers from those or `blob:`, and media and fonts from Matter, the disk or `data:` (media `blob:` too).

**Why:** quarks need the web platform, but the page draws what agents write, so nothing it loads may run as script.

**Turned down:** a page policy that refuses most of the web. → [What is trusted, and by whom](architecture/trust.md)

## Trust and the person

### An agent changes the look at once, with Undo, under a switch that starts on

`matter_appearance` changes the background, theme, mode and glass to what Settings → Appearance offers on that computer, with no card, and every page that paints that computer's look shows "Look changed" with Undo, which saves the look from before that change. "Change Matter's look", in Settings → Allowed actions, starts on, as "Let agents see Matter's windows" does, and `permissions.json` names it only while it is off.

**Why:** people ask an agent for a background or theme and want to see it on; a look is put back in one press and reaches nothing outside the computer, so a card before each change would only slow the asking.

**Turned down:** a card for each change; a font, shape, density or zoom change, which no one asked agents for; a key written while it is on, which a Matter that falls back to an older release would refuse the file over. **Cost:** an agent can change the look until the person turns the switch off, and a look changed while no window shows has no Undo. → [Matter's endpoint](architecture/endpoint.md)

### Matter's own card turns an undecided action on, before the quark's handler sees the call

An agent's direct call (Matter's, a quark's, an outside agent's, a paired computer's) of a tool whose allowed action the person hasn't decided meets the host's card before any of the quark's code runs for it, its describer included: `Turn on "<action>" for <Quark>?`, the call in one line (the tool's title and its input as Matter renders it, each value named by its own key and never by a title the quark's schema gives it, which could pass for another field, a value named `path` first and whole in a line of its own, its values under Details, closed, secrets masked behind references and in every branch of a union), every tool the switch covers by the installed manifest, and two answers, **Turn on and do this** (for a tool that asks itself, **Turn on**) and **Keep off**, said to be remembered beside them; who asks is said once, and not in the asking conversation. The yes writes `true` and runs that exact call, bound to the quark's `{ id, installation, revision }`, the tool, a frozen copy of the input and the asking agent's life and engine mode; Keep off writes `false`, which no card asks for again; both are written only while the switch is still undecided, in Settings' save lane. A card closed unanswered, its turn stopped, its outside session closed, or its switch changed in Settings writes nothing and runs nothing. One card at a time asks for an action of an installation. No quark's code runs while its action is off; background work, calls made within others, windows' calls, actions setup holds, an unreadable file and `false` keep `PERMISSION_OFF`. It is the one way a card turns an action on: an engine's approval doesn't offer **Turn on and allow**.

**Why:** one card a stranger can read, which says what stays on, and a quark author can rely on no handler running while its action is off.

**Turned down:** an asking tool's own card turning its action on, and an engine's approval offering to turn an action on. **Cost:** an engine that asks before Matter's tools shows its approval and then Matter's card, two presses where one would do. → [What is trusted](architecture/trust.md)

### An agent opened with access "read" starts without its folder's own setup, by each engine's own way, or not at all

An agent a quark opens with `access: "read"`, whatever its mode later, and its forks, helpers and side questions, start their engine without the configuration the folder and its parents supply (hooks, MCP servers, plugins, extensions, commands, settings that name a program), by the engine's own supported switch: Claude's `settingSources`, Codex's untrusted decision for the folder and every folder above it, OpenCode's `OPENCODE_CONFIG_PROJECT_DISABLE` (2.0.0 and later), Pi's `--no-approve` with a session folder of Matter's own. On an engine without one (Antigravity) no session starts in the folder (`READ_ONLY_FOLDER_UNSUPPORTED`). The key is the agent's recorded `access`, carried to the driver's start as `SessionStart.untrustedFolder`. It covers the engine's configuration at the start alone: what the agent runs with its tools is its mode's, and the folder's version control, which the engines run and which reads the repository's own configuration, is the quark's to keep its own, as Code's clones are.

**Why:** Code writes a pull request's review guide with such an agent inside its checkout, and every engine loads that checkout's own configuration whatever the mode: a branch nobody reviewed would run its hooks and MCP servers as the person, outside every approval.

**Turned down:** every session loading its folder's configuration; a copy of the folder, or its files renamed or stripped, which keeps up with no engine's list of what it loads; a key on the folder rather than the access. → [What is trusted](architecture/trust.md)

### Connections speaks one computer's point of view, in product words

Controls on Settings → Connections are named as shipped products name theirs: Remote access (its line "Use Matter on this computer from your phone or another computer."), Connect and Disconnect as a card's button, Revoke access and Allow access in its "…" menu, and a phone's Remove. With Settings at another computer, the page is that computer's alone: its Remote access and its Devices, every device let in there, computers among them, each with Remove but the computer the page is on; no Computers. A phone keeps its own roster there.

**Why:** vague labels built on "it", "here" and "this" leave unclear what computers are and what each switch does, and a page at another computer that lists its own host as another computer labels the viewing computer "This computer".

**Turned down:** labels such as Open Matter from your devices, Open it from here, Let it open this computer and Revoke, and another computer's page listing this one's computers. → [Shell](architecture/shell.md)

### Settings has one Connections page, a card per computer, and a computer's device says its ID

Settings → Connections is one page: this computer (its name, its system, its Remote access), one card per computer whether it was added here, let in here, or both, and one row per phone with its Remove. A card holds both directions: opening that computer from here (Connect and Disconnect, or Add a computer's sheet for one only let in) and letting it open this computer (Revoke access, an unpairing after its ask, or Allow access, a pairing link for one not let in). Remove ends both. Another computer's Matter says its ID in the pair post (`computer`) and on each ticket (`matter-computer`), and its device keeps the first one said (`computer` in `devices.json`).

**Why:** one page organised by thing is clearer than two organised by direction. The ID is self-said, like the name: it joins a computer's rows and decides nothing about who is let in, which stays the session's token.

**Turned down:** two pages, Computers and Remote access; Try now, Turn on and Turn off as a row's buttons (the reach retries by itself); a phone's Rename; Unpair all; the word "device" meaning a phone. → [Shell](architecture/shell.md), [Trust](architecture/trust.md)

### A pairing link pairs only in Matter's apps, and a browser that opens it reads where to open it

Matter is reached only from Matter: its phone app, or Matter on another computer. `GET /pair` answers one line of plain text saying to open the link in Matter's app, with no script and nothing that pairs (`pairLinkOpened`, `src/door/pair-page.ts`); `HEAD /pair` answers its 200, which the phone apps ask before they post; `POST /pair` pairs. An unpaired request for any other address gets the empty 404 with `NOT_PAIRED_HEADER`, a browser's page too.

**Why:** opening Matter in a plain web browser is not offered; only Matter's own apps connect. The phone apps and another computer's Matter post the link themselves and never load the page.

**Turned down:** a pair page in the browser, with its script, its words, its policy and its Pair button, and a page that says a browser isn't paired. → [Trust](architecture/trust.md)

### Only a computer's own word says it no longer lets this one in

Matter's 404 to a device it doesn't hold as paired carries `NOT_PAIRED_HEADER`; another computer reads "unpaired" only from it, or from the door's unpaired close, which only an unpairing sends (a quit closes as quitting). A 404 without it is not reachable, tried again.

**Why:** a 404 at the address can come from what stands in front of a Matter that is quitting or starting, not from that Matter; read as unpaired, a clean quit of the other computer would leave this one saying "no longer lets this computer in", its windows emptied and never tried again, while it is still paired.

**Turned down:** any 404 at the other computer's address read as unpaired; telling a gateway's 404 by its body or headers, which are Tailscale's to change. → [The shell](architecture/shell.md)

### A pairing sheet is guarded by the computer whose window shows it, and an agent's is its issuer's

Every pairing sheet a page draws, whichever computer's link it holds, is drawn only once the page's own computer has its key (`matter.devices.sheet`), held until the sheet has left the page; `Devices.linkShown` is the one answer the window tools read. An agent's asked link is kept by the computer that made it (`askedLinkAtom(computer)`), drawn, closed and ended there only.

**Why:** a link made on another computer and drawn here would be guarded only by its maker, whose tools can't see this window, and an agent's sheet would draw under whichever computer Settings was at, its Done ending nothing of the issuer's.

**Turned down:** guarding Add a computer's sheet alone, and one unscoped asked link; the maker's server guarding windows it can't capture. → [Trust](architecture/trust.md)

### A computer can be off here without being removed

A computer's record in `computers.json` may say `off` (none means on); while it is, nothing asks it, not its reach, which side is older, its update or an agent's read, and it stays paired. Home has no line for it.

**Why:** T3 Code switches a machine off without unlinking it (`SavedEnvironmentRows.tsx`).

**Turned down:** a switch at the row's end; an agent tool to turn one on or off (T3 Code's tools have none); off on a phone's roster, which its app keeps. → [The page's state](architecture/shell.md)

### Two Matters connect on the same release, said before the socket

`GET /computer` adds `version`, `release` and `platform`, read tolerantly for good (a field unknown is ignored; one missing is a Matter from before it was said, older than any that says one); a ticket is refused between two releases that differ (`COMPUTER_OUTDATED`), and the door's build check decides where a development run is one of them; the row and the windows' away line say which side is older in one sentence, a version only where it is the point (this one's is in Settings → General).

**Why:** a build hash only says "different": it can't say which side to update, and it leaves `@matter/ui` and the packages quarks share out; T3 Code reads `serverVersion` before its socket and says "Update T3 Code on {host}" or "Update your app" (`packages/client-runtime/src/connection/compatibility.ts`).

**Turned down:** the build alone deciding between releases; `__MATTER_RUNTIME__` as a second field, since one field orders and decides. → [Matter's updates](architecture/updates.md)

### Another computer on an older release is updated with one press its own check takes

Its row's Update posts the two releases it read to `POST /computer/update`, after asking with the agents working there; that computer checks for the release itself and restarts only while it runs `from` and only into exactly `to` once its own check has it ready and its manifest reads this home's format, else answers why with what its Settings shows; the row says Updating… for at most five minutes, then Updated or Still on its release; what a press can't do is said in the row with no button; `matter_computer_update` is the same press at the person's card, refusing on drift. A Matter started from a terminal reads "Update Matter on <name> at that computer".

**Why:** after a release every other computer would read "Needs an update" with nothing to press; T3 Code updates another machine from its row (`apps/web/src/components/ServerUpdateAction.tsx`), carrying the target version and checking the outcome after it reconnects.

**Turned down:** a headless loader, carrying a release between computers, "Update all", and download progress on the row, which would need a watch of that computer. **Cost:** a restart for each other computer after each release. → [Matter's updates](architecture/updates.md)

### A device keeps its last address, and a link still good can be ended

A device's record keeps an optional `from`, the last address Tailscale Serve's `X-Forwarded-For` gave, shown after its time; the person's link is one fact every connection reads by the server's clock and any ends, shown where the list begins with End it while no sheet of that page shows it (`linkLeft`, `onLink`, `endLink`); `matter_remote_access` lists the devices by name and day.

**Why:** as T3 Code's client list places and revokes clients, and lists links not yet used so they can be revoked.

**Turned down:** Done ending the link, since adding a computer copies the link here and pastes it there; a device's Tailscale name, which would need `tailscale status` read for its peers; a name typed as the link is made. **Cost:** a write when a device's address changes. → [Trust](architecture/trust.md)

### Matter's agent can ask the person to add a computer, and gets only its name

`matter_computer_add` shows Settings' own Add a computer in Matter's window for an ask with an ID, saying an agent asked; the person pastes the other computer's link and compares the code there, and the tool answers once what became of the sheet shown for that ask: the computer's name, or why none, in a fixed sentence with no name or host. While the sheet shows, Matter's windows reach no agent, by the pairing link's own rule. No card comes before the sheet: the other computer's card is the gate. A sheet holding the person's own link stays theirs; a call cancelled retires its ask. The shape is T3 Code's `t3_environment_link` (`apps/server/src/peer/PeerLinkRequests.ts`): the agent asks, the person pairs, and the code never enters the agent's context.

**Why:** agents and people do the same things; adding a computer with no tool at all breaks parity.

**Turned down:** a link, an address or a host as input; a card before the sheet. **Cost:** an agent can open the sheet over the page. → [Matter's tools](architecture/endpoint.md)

### Matter's agent reads the computers this one reaches, renames this one, and removes one at the person's yes

`matter_computers` lists this computer's name and each computer added here with its host and where it stands now, each asked who it is once, all at once, under the ticket's own ten seconds, in Settings' words (`standingLine`, `src/contract/computers.ts`); `matter_computer_rename` renames this one as Rename does, with no card; `matter_computer_remove` asks first with the page's own words and removes only the ID its card named.

**Why:** `matter_remote_access` says only what reaches this one, so it can't answer which computers this Matter reaches; agents and people do the same things, and only approvals are the person's.

**Turned down:** a tool that takes a pairing link, a secret of five minutes that never passes through an agent; a cache or push of where each computer stands. **Cost:** each read asks every computer added. → [Matter's tools](architecture/endpoint.md)

### A computer is an ID and a name kept in its home

`computer.json` keeps a random ID, made once, and a name; every connection's first frame says it (`matter.computer`), and nothing reads a computer's identity from its address.

**Why:** one Matter over several computers stamps and checks every computer by identity, because an address is a route that can change.

**Cost:** a file that can't be read makes a new identity, and the computers that added this one refuse it until it is added again. → [What is trusted](architecture/trust.md)

### Another computer's Matter is a paired device of it, and buys its socket tickets

Adding a computer posts its pairing link, named "Matter on <this computer>", and keeps that device's token in `computers.json`; this computer asks there with that cookie and origin, as a browser does, through one route of its own there, `POST /computer/ticket`, a one-use ticket per device good for a minute, and `GET /computer`, who answers, checked before each ticket. What the page loads of it is asked through this computer's server under `/computers/<id>/`.

**Why:** no second pairing flow, and the other computer's `pairedBy` unchanged; a page at `app://matter` can send no other computer's cookie, so the ticket is the one way in, as T3 Code's bearer clients buy theirs (`docs/internals/environment-auth.md`, at `c7157d37`).

**Turned down:** a bearer token or a second kind of client on the other computer, T3 Code's five-minute signed ticket. **Cost:** the session is a key one computer holds for another, in a file an agent here can read. → [What is trusted](architecture/trust.md)

### Matter's agent can ask the person to pair a device, and gets only its name

`matter_remote_access_pair` shows the person, in Matter's window, a sheet with a link the server made for that window, with the code alone and nothing to copy; the link ends with its sheet, and the tool answers once what became of it, the device's name after the person's yes on its card or why none, never anything of the link. No card comes before the sheet: the device's own card is the gate. The shape is T3 Code's `LinkRequestCard.tsx`: the agent asks, the person makes the link, and the code lives only in that dialog.

**Why:** agents can help set up device pairing, as in T3 Code, without ever receiving the pairing link themselves.

**Turned down:** a card before the sheet, a sheet on a paired device's page, a tool that unpairs devices. **Cost:** an agent can make a sheet appear and replace a link the person was showing. → [Trust](architecture/trust.md)

### Matter owns its forward: on as it starts, off as it quits

Remote access's switch is the person's choice, kept in `door.json` (`forward`); while it is on, Matter turns Serve's forward on to this start's door once the door listens and Tailscale is ready, in the background, and off as it quits in order, within a second, before its listener closes (`Devices.forward`). A refusal at start shows as a turn's (`refused`).

**Why:** a forward left pointing at a port Matter no longer holds hands a device's cookie to whatever listens there, and a port that moved would read as off. T3 Code keeps the choice in its settings, turns Serve on at start and removes its route at an orderly end (`apps/server/src/server.ts`).

**Turned down:** a forward only the switch's turn changes, which outlives Matter; T3 Code's check of who holds the root first. **Cost:** a crash leaves the forward until the next start; a start or quit runs Tailscale once, and a start again on a pace while Tailscale isn't ready. → [Trust](architecture/trust.md)

### A paired device keeps the day it was last used, and ends 400 days unused

`devices.json` keeps, per device, the day a page of it was first let in on the last day one was, written at most once a day in the file's lane (`used`, `Devices.opened`); one unused for 400 days from then, or from its pairing, is refused and unpaired (`DEVICE_UNUSED_MS`). Its row reads "Last used 3 days ago" or "Paired 3 days ago, never used since" (`deviceLine`).

**Why:** without expiry or last-used tracking, a device stays valid forever on the server and a lost device looks identical to one used daily. T3 Code keeps a session's last connection and an expiry (`SessionStore.ts`).

**Turned down:** a device ended only by Unpair or the browser forgetting its cookie; 30 days, as T3 Code's. **Cost:** one write per device per day it is used. → [Trust](architecture/trust.md)

### A device gets in only at the person's yes, on a card that names it

A device that opens a pairing link spends it and waits: it shows a code of four digits it made and posts it, and whoever asked for the link answers, Matter's own card "Pair this device?" with the device's name and code for a page's link, or the terminal that made it (`Approves`, `Devices.link`; `pairingCard`, `src/server/devices-handlers.ts`; `pairAtTerminal`). Yes saves it; Refuse, two minutes, or the device giving up save nothing and leave the link spent.

**Why:** on a shared Tailscale network, whoever opens a link first would get in with nothing on the computer asking or showing who. Matching T3 Code's host approval with a code shown on both screens (`PairingGrantStore.ts`, `ConnectDeviceApprovalCoordinator.tsx`) keeps pairing safe for non-technical users.

**Turned down:** the first to open a link getting in, a code the person types, a device key. **Cost:** a pairing needs the person at the computer (or a paired device) within two minutes. → [Trust](architecture/trust.md)

### Matter's agent sets Remote access up, and turns Serve at the person's yes

While a step is left or after a refusal, Remote access in Settings offers the step's page and "Ask Matter to set it up", a draft in Matter's conversation; `matter_remote_access` reads what the page reads with what acts next, and `matter_remote_access_set` turns Serve's forward only at the person's yes on Matter's card, asked each time. Each step's words for the page and the agent have one owner (`src/contract/devices-reach.ts`); the tools run nothing but the read and the turn; a step's commands that need the person's password or sign-in are the person's to run, and the agent gives no sign-in link and asks for no password.

**Why:** people should get clear guidance for setting up Tailscale, with the option to let the agent handle the steps it can so the person only does what requires them, such as signing in.

**Turned down:** Matter running a step's command, installing Tailscale or answering its sign-in. **Cost:** an agent can ask to turn the forward, and a yes on a paired device's card to stop cuts that device off. → [Trust](architecture/trust.md)

### Remote access turns Tailscale Serve on at the person's switch

Remote access is a switch that runs `tailscale serve --bg --https=<address> http://127.0.0.1:<door>` to turn on and `tailscale serve --https=<address> --set-path=/ off` to turn off, once each, bounded at ten seconds, as T3 Code does (`serveArgs`, `src/door/tailnet.ts`; `Devices.serve`); the page then shows what Tailscale says, never what it hoped, and only a refusal shows the command to run in a terminal. The switch is the person's (`matter.devices.serve`), and a device's page shows the row with no switch, since turning it off there would cut that device off.

**Why:** as in T3 Code's Settings → Sharing & access, a person who isn't a developer shouldn't need a terminal.

**Turned down:** the command shown to copy whenever Serve doesn't forward to Matter; T3 Code's dialogs before a turn, its port of the person's choosing, its probe of the address, Tailscale Services. **Cost:** Matter changes the person's Serve set-up for its own port's root. → [Trust](architecture/trust.md)

### Remote access shows what Tailscale says, and a link outlives its sheet

As Settings opens on Remote access, and each time its window comes back to the front, the server reads `tailscale status --json` and `tailscale serve status --json` and the page shows the step Tailscale needs, or the address (`Devices.reach`; `servesMatter`, `src/door/tailnet.ts`); a terminal's start prints the same line. A link works until it is used, replaced or five minutes old: closing its sheet, leaving its page or its connection's end only stop it being shown, which is what refuses agents Matter's windows (`linkShown`, `hideLink`).

**Why:** a link voided by its sheet hands the person a dead link after "Copy link, then Done", and the address and what to do next must be on the page, not in a line gone at the next start.

**Turned down:** a link voided by its sheet; failures shown only as red text after a press. **Cost:** two short runs of Tailscale each time the page opens or comes back to the front. → [Trust](architecture/trust.md)

### The door keeps its port in the home, and a terminal's link reaches only a terminal

`door.json` keeps the door's port, the system's pick at the home's first start, and every start listens on it; one another program holds is replaced by a new pick, kept, said in the log and by Tailscale Serve's command for that run. The address's port, which Serve's `--https=` and every link name, Matter never changes (`listenKept`, `src/home/door-ports.ts`). A server started from a terminal prints a link, and a new one at each Enter, only while its stdin and stdout are both a terminal (`pairAtTerminal`, `src/server/terminal-links.ts`).

**Why:** Serve's command names Matter's port once, a paired device is let in only from the origin it paired at, and a terminal start has no window to pair from; a link in a log would pair whoever reads it.

**Turned down:** a new port at every start, which breaks Serve's set-up at the next; a port the person chooses. **Cost:** an unreadable `door.json` means pairing every device anew. → [Processes](architecture/processes.md)

### A paired device's session is one cookie from one origin

Every request at the listener is decided first: the shell's (the start-up secret), a pairing post, or a paired device's, whose `__Host-matter-<port>` cookie (`HttpOnly; Secure; SameSite=Strict`; the port of Matter's address, so two Matters at one name keep a cookie each) holds its token and whose `Origin` is the origin it paired at, or with none the request came to that origin's host and `Sec-Fetch-Site` is `same-origin` or `none`; anything else gets an empty 404. The device posts the link's token itself, and a paired page's socket opens by the same cookie, with no ticket; unpairing closes it with `UNPAIRED_CLOSE`, and 60 s of silence after its page said it shows ends it (`src/door/session.ts`, `pair-page.ts`).

**Why:** T3 Code's browser session, made stricter: Strict where it is Lax, Secure always, and a request with no `Origin` must say where it came from, so a page elsewhere that embeds Matter's address gets nothing; the cookie on the upgrade is the check a ticket's fetch would run, without a store of tickets that would lock two tabs out of each other.

**Turned down:** a ticket for paired pages, a cookie dropped to `Lax` or without `Secure` over plain HTTP, and redeeming by GET, which a link preview spends. **Cost:** cookies ignore ports, so another program on the same name receives the cookie (the origin rule keeps its pages out), and a phone that slept a minute while showing Matter loads it again as it wakes. → [Trust](architecture/trust.md)

### One origin by path, documents kept apart by their sandbox

The listener serves one origin: the page, its files, quarks' packages and attachments at the root, files from the disk under `/files/`, app documents under `/mcp-apps/`, for a paired browser and for the shell's forward alike (`listenedRoutes`, `src/server/served-routes.ts`). Disk documents keep their `sandbox` policy, app documents gain `sandbox allow-scripts`, and attachments' copies `sandbox` with `nosniff`; the desk guards only the window's app frames.

**Why:** one origin is one Tailscale Serve line and one origin rule, and a sandboxed document runs as an opaque origin wherever it opens, a tab of its own included, so its requests carry no Strict cookie and it runs nothing as Matter's.

**Turned down:** a path prefix of the listener's own, a host name per origin, and unguessable or signed file addresses. **Cost:** a document's sandbox is what stands between it and Matter's session in a browser, so a route that serves one must say its policy. → [Trust](architecture/trust.md)

### Only Matter's window asks what acts on the desktop

The door refuses every connection but Matter's window each entry marked `desktop`, before its arguments are read, with one failure, `ON_THE_COMPUTER` ("This is done in Matter on the computer."); `matterAgent.attach`, which takes a file's bytes alone, is the server's. In a page with no preload the entries marked `device` act in that page and never reach the server, and each control for a `desktop` one says it is done on the computer in its place.

**Why:** a paired device is the person, but a chooser, a file opened in its app or a web page drawn in the window would happen on the computer's screen, in front of nobody.

**Cost:** a phone can't open a file in an app or see a web surface; it says so. → [Processes](architecture/processes.md)

### A device is paired by a one-use link and is the person until unpaired

One owner (`Devices`, `src/door/devices.ts`) keeps the devices in `devices.json` (an ID, the browser's name, when, the origin, the SHA-256 of a random 32-byte token) and one link in memory: `https://<tailnet name>:<port>/pair#<token>`, a new one voiding the last, good once, for five minutes by the `Clock`. A device is let in only once saved, and out the moment it is unpaired, before the file is written; only the person's connections make a link (`matter.devices.link`).

**Why:** a paired device acts as the person and does everything Matter's window does, so there is nothing to scope or count, and storing only the token's hash on disk lets nobody in who reads the file.

**Turned down:** signed tokens, a key and a database of sessions, a cap on wrong tries, and a link an endpoint tool could make. **Cost:** anything running as the person can write a device into `devices.json`, which takes effect at the next start and shows as a row they didn't pair. → [Trust](architecture/trust.md)

### Secrets are files only the person's account can read

A secret (a quark's) is its own bytes in a file of mode 0600 in a 0700 directory of the home, written whole and renamed in, as T3 Code's `ServerSecretStore` keeps its own; nothing encrypts it. A value an earlier Matter sealed isn't converted: a quark's reads `SECRET_STORE_FAILED` until it is set again.

**Why:** matching T3 Code: Matter's server started from a terminal has no app and no password store to take a key from, and one way on every machine, the app's too, needs no key, no keyring check and no failure for a store that is missing, locked or denied.

**Turned down:** one key sealed by `safeStorage` in the home, and each value encrypted by `safeStorage`. **Cost:** anything that runs as the person, any agent among them, can read every secret, as it can `<home>/mcp-token`; a secret kept the old way is set again once. → [Trust](architecture/trust.md)

### A port of a quark's server on another computer is carried to a plain port here

A quark's window reaches its own backend's server on another of the person's computers at a port of 127.0.0.1 here, which Matter's server holds for that computer and port while the window shows it, each connection one carrier of the same route, which carries for a quark's window only a port that quark's run offers (`Loopback.offer`).

**Why:** a quark window on one computer may need a plain loopback address to reach a quark server on another computer (for example, drawing a mobile device screen plugged into another machine); the views' proxy is for a page that keeps its own.

**Turned down:** a card saying the screen shows on that computer, T3's proxy at the door behind a ticket (narrower, one offered port, and it serves phones; 12 to 14 hours and a lasting credential in the page), and the views' proxy for Matter's own page (it would break its own loopback). **Cost:** the listener asks for no credential, so the server behind it must; a phone keeps the card. → [Trust](architecture/trust.md), [Web surfaces](architecture/web-surfaces.md)

### Another computer's `localhost` shows here, carried through the door, by a proxy only Matter's view can use

A paired device may open connections to its computer's own loopback ports through the door (`GET /computer/loopback`, a WebSocket that carries one TCP connection's bytes), refused for every port Matter's own listeners hold there. Where the person sits, a `LoopbackView` draws the page in a session of that computer's own, whose proxy is an HTTP listener on 127.0.0.1 in the server that takes only Matter's credential, made at each start and held in memory by the server and the shell; ordinary requests are forwarded over a carrier each, a `CONNECT` (WebSockets, `https:`) is one.

**Why:** a dev server's page an agent opens on another computer should show on the computer where the person sits, carried through a guarded loopback tunnel as T3 Code does. Testing in Chromium verified the credential reaches only main and the listener on Linux.

**Turned down:** a card saying the page shows on that computer, T3's unauthenticated SOCKS listener (Chromium can't authenticate to SOCKS, so on macOS and Windows any other account could reach that computer's loopback), a route that serves the page at the door's own origin (its scripts would run as Matter there), and streaming the other computer's tab. **Cost:** the listener reads HTTP (Chromium sends plain `http:` to a proxy as whole requests), a page a computer's agent drives there and the person's view here are two documents, and a phone keeps the card. → [Trust](architecture/trust.md), [Web surfaces](architecture/web-surfaces.md)

### A limit names what it protects

A limit stays only where it protects the person, a security boundary or an upstream, and its comment names which. A message has room for 50 quotes, 50 context items and 50 attachments, each a list a person can still read; byte caps stay separate. A quark holds 32 PTYs, protecting memory at about 50 MB per helper besides its program. Tool listings have a round 27 KiB ceiling, instructions 600 B and the guide index 1,700 B; the first renderer chunk has a 1 MB ceiling against stray large imports.

**Why:** the person decides what their work needs. A limit with no named protection adds a refusal without a reason; a ceiling a few bytes above a measurement only makes routine edits raise it.

### Only the person opens a page's inspector

`Web.devTools` opens Electron's detached inspector only for a call the person made in the quark's window, as the host stamped who is behind it; closing takes any call and any revision, and each open or close moves the page's revision on.

**Why:** an inspector reads and runs anything in the page, so no agent may open one; a revision that moves stops a command an agent prepared before the person took the page.

**Turned down:** a debugging port, which anything on the machine could reach. → [Web surfaces](architecture/web-surfaces.md)

### Asking the person and answering for them are two services

`Confirmations` asks; `ConfirmationAnswers`, over the same cards, answers, and only main's IPC layer requires it.

**Why:** with one queue, whoever held it could both ask and answer; with two services, a host or endpoint layer that names the answering service doesn't type-check, and the import alone shows it.

**Turned down:** one queue that both asks and answers. **Cost:** one more tag. → [What is trusted, and by whom](architecture/trust.md)

### Run is on the agent's own words, never on a message

A shell block has Run only in what its conversation's own agent wrote (its answer, its plan, a subagent's report); a block in a message, the person's, a quark's or another agent's, never does.

**Why:** Run acts in the folder of the conversation the words belong to, and a message's words come from someone else: a quark or another agent could otherwise put a button that runs commands in front of the person.

**Cost:** a command the person pasted into their own message is copied, not run. → [How a conversation is drawn](architecture/agent-timeline.md)

### An allowed action follows its call into other quarks

A call's record keeps one check for the chain, its own allowed action and that of every call it was made within, run before the card and at the yes; the outermost refusal wins.

**Why:** otherwise turning off quark A's action while B's card waits still lets B act at the yes, and A's call can report success.

**Turned down:** each call checking only its own action. → [What is trusted, and by whom](architecture/trust.md)

### A search-box entry names a declared target, never code

An entry's target is a place, a method or a tool with validated input. A pick of a method or a tool runs through the dispatch every call takes, with its allowed action; a pick of a place opens it.

**Why:** actions run through the existing permission-checked dispatch, never code or callbacks from the window.

**Turned down:** callbacks the window runs. **Cost:** an entry can do only what its quark's views, methods or tools do. → [The search box](architecture/palette.md)

### The speech model downloads only when the person agrees

The first hold asks before the 486 MB download.

**Why:** a 486 MB model should download only after the person asks for dictation on the first hold.

**Turned down:** downloading unasked. **Cost:** the first hold doesn't dictate. → [Dictation](architecture/dictation.md)

### An MCP App's calls follow the conversation's mode

Another server's app asks on the approval card as the agent's own calls do: a tool its server doesn't mark read-only is asked about, runs unasked when the conversation works on its own or the person has always allowed that server's app, and is refused in Plan. Closing the app's frame withdraws its waiting card (`APP_CLOSED`).

**Why:** following the conversation's mode avoids a separate allow strip, and withdrawing a card left by a closed app prevents stale prompts.

**Turned down:** a per-app allow before any call. **Cost:** an app runs its server's read-only tools without a first yes; the tool calls Matter carries for it reach only that server. → [An agent's tools, skills, cards and MCP Apps](architecture/agent-tools.md)

### An agent's schedule needs the person's yes

An agent adds or removes a schedule of its own conversation only through a card the person accepts; what the card showed is what is saved. It changes and pauses one the same way ([an agent changes, pauses and runs its schedules as T3 Code's do](#an-agent-changes-pauses-and-runs-its-schedules-as-t3-codes-do)).

**Why:** agents can create schedules, with the person's approval before a schedule is saved.

**Cost:** each change by an agent waits on a card. → [Schedules](architecture/agent-schedules.md)

### Full access answers everything, the engine's safety checks included

When the person chose Works on its own, Matter allows each permission request once, unasked.

**Why:** allowing once never writes persistent "always" rules into the person's own engine setup.

**Turned down:** asking anyway for the engine's own safety checks. **Cost:** those pass unasked in that mode. → [The conversation and its engine session](architecture/agent-conversation.md)

### Every call into a quark passes one gate in main

`Router.into` checks each call before the quark sees it: the quark runs, the method is declared, the input fits its declared shape, its allowed action is on. A window's call, an agent's tool call and another quark's all pass it.

**Why:** a quark's handler is reached only through the host, so no quark can miss a check and no caller gets a different rule.

**Turned down:** checks a quark makes itself before using a permission. **Cost:** main keeps every running quark's schemas and compiles them. → [A call's path](architecture/calls.md)

### A tool call that waits for the person becomes a task

A call that waits for the person, or whose method allows more than 30 s and is still running after them, answers its agent with a task; a call with the default 30 s ends by its deadline (`QUARK_TIMEOUT`); an agent in Matter is told when it ends, and an outside agent asks `matter_task`; a request waits until it is answered or what asked stops, with no timeout.

**Why:** nothing holds a connection open meanwhile, and the person's time to decide isn't the agent's.

**Turned down:** a timeout on requests, which ends a request the person hasn't reached yet. **Cost:** a task's result comes later, not as the call's answer. → [A call's path](architecture/calls.md)

### An answer draws web images where they stand

An agent's answer may show an image from the web, drawn in the conversation; local images are read through main, and an SVG always draws as an image, never as markup.

**Why:** opening the page's policy to web images rather than fetching them in main lets quarks' windows load them too, accepting the image-URL fetch trade-off.

**Turned down:** images from the disk alone. **Cost:** a tricked agent can leak what it was told through an image's address when the image is drawn. → [What is trusted, and by whom](architecture/trust.md)

### Matter asks and refuses for every allowed action

A quark's permissions are shown as allowed actions, off until the person allows them; Matter refuses a call under one that is off, whoever calls, and a handler that needs a yes asks through Matter, which draws the card.

**Why:** one rule for anything that acts as the person: no quark can miss a check, and every card names who asks: the agent behind the call, or the quark itself (`Quark.confirm`).

**Turned down:** "switches" checked per caller. **Cost:** a quark acting later than just after a yes checks again before it acts. → [What is trusted, and by whom](architecture/trust.md)

### The person chooses how freely Matter's agent works

Three ways (Works on its own, Decides when to ask, Asks before each change), mapped once to each engine's modes, chosen with nothing preselected; a quark may start an agent read-only and never ask for more.

**Why:** a preselected choice is the one everyone takes, and a mode nobody chose is never applied.

**Turned down:** each engine's full-access mode by default. **Cost:** an agent with no choice waits for one. → [What is trusted, and by whom](architecture/trust.md)

### A switch of engine never raises access

The engine switched to starts in the mode matching the one the person chose (`carriedMode`), and one with no match holds the conversation until they pick.

**Why:** only the person changes how much an agent may do.

**Turned down:** a default mode on the new engine. **Cost:** a mode with no match stops the conversation until the person picks. → [The conversation and its engine session](architecture/agent-conversation.md)

### A secret an agent asks for goes from Matter's card to its store alone

`matter_secret_request` asks the person on Matter's own card; the value travels over trusted IPC to the installation's store, never through MCP, a log or the agent's answer. Only the quark's own backend then reads it. An outside agent's secret is typed on the waiting card.

**Why:** the value must never enter the conversation.

**Turned down:** a plaintext file of secrets. → [The endpoint](architecture/endpoint.md)

### A page an agent shows is held in on every side

The page draws in a `<webview>` with a session of its own that refuses every other request, a sandbox in its policy, and no preload.

**Why:** a content policy alone doesn't stop every navigation, and a frame in Matter's page can't have a session of its own, where a `<webview>` can.

**Turned down:** a frame in Matter's page. **Cost:** main admits each webview and passes on wheels over it. → [The endpoint](architecture/endpoint.md)

### A quark's stores belong to its installation

Secrets, grants and notification answers are keyed by installation; a process is bound to `{ id, installation, revision }` and never re-resolved by ID; removing a quark and installing it again mints a new installation, while installing the same source again is an update that keeps it.

**Why:** a late request or answer meant for a removed installation must not reach its successor.

**Turned down:** stores keyed by quark ID, with a claim-and-keep choreography. **Cost:** a quark removed and installed again starts with no grants or secrets. → [What is trusted, and by whom](architecture/trust.md)

### A replacement turns allowed actions off, but the person's own version keeps theirs

A quark replaced from another source (another author's quark, a list's, another folder) keeps its installation, and every allowed action that was on goes off before the new package is recorded; one the person kept off stays off. The person's own version of the same quark, a folder replacing the Git quark it records as its `upstream` (`ownVersion`, `src/home/registry.ts`), keeps their decisions for every action its package still declares under the same title: one it adds or calls something else starts off, and one it drops goes. The card the person accepts names each action that stays on, by title, whole at any width, before the rest of the card, and only those stay on; every replacement's answer to the agent says the same.

**Why:** a switch is a yes to one author's code, so code from somewhere else starts with none. The person's own version is their change to a quark they already allowed, made at their word and accepted on the card; turning everything off there made them allow the same actions again after each change.

**Turned down:** every replacement all off, as before; checking that the folder was made from the quark's own source. **Cost:** any folder an agent proposes under that ID counts as their version, so the card's list, by the titles they allowed, is what the person relies on; an action the person allowed runs the changed code without being asked again, on that card's yes alone. → [The endpoint](architecture/endpoint.md)

### Only the person changes how much an agent may do

The SDK gives a quark no way to change its agent's mode; modes change only over trusted IPC from Matter's window. A quark may make an agent read-only as it creates it (`access: "read"`) and never ask for more. The person picks one of three ways (Works on its own, Decides when to ask, Asks before each change), mapped once to each engine's modes and offered with nothing preselected.

**Why:** an engine's mode decides whether it asks before it acts, so it is the person's; a preselected choice is the one everyone takes, and a mode nobody chose is never applied.

**Turned down:** a quark setting its agent's mode, and each engine's full-access mode by default. **Cost:** an agent with no mode of its own waits (`needsAccess`) until the person chooses. → [What is trusted, and by whom](architecture/trust.md)

### A quark is downloaded, reviewed, then installed

Downloading puts a quark's code on the computer and runs nothing; installing builds exactly the commit the person reviewed.

**Why:** downloading a quark executes no code, and code that changed after review never runs.

**Turned down:** installing straight from a source. **Cost:** a review before every install from Git; a folder installs without one. → [What a built quark holds](architecture/packages.md)

### Only the person answers, and only over trusted IPC

A confirmation's answer travels only over Electron IPC from the trusted main frame; agents and quark processes may ask, never answer.

**Why:** an agent that was tricked can't approve its own request. → [What is trusted, and by whom](architecture/trust.md)

### A person's choice is used exactly, or fails visibly

Identity is explicit, never read from a string's shape, and a reference the person chose is used as chosen; when it fails, Matter returns a coded error and leaves a visible failure.

**Why:** the person decides: Matter never swaps in a default, rewrites a path or drops the item.

**Cost:** more failures shown, never hidden. → [What is trusted, and by whom](architecture/trust.md)

### A confirmation acts on exactly what was reviewed

Confirm-then-act carries the exact identifier or content the person saw to the write, and refuses on drift.

**Why:** the yes is about what the person saw, so requests, answers and writes stay bound to that record and revision through every hop (matter-build, Exact record). → [What is trusted, and by whom](architecture/trust.md)

## Agents and engines

### A usage limit holds what waits until its recovery decides

When a usage limit ends a turn, what waits in the queue doesn't go to the limited engine on its own: the fallback's word to go on, or the continuation at the reset, goes first and what waited follows in order. With neither, nothing is held. The person's Send now, Stop or another engine wins.

**Why:** a message that waited would go straight to the limited engine and fail there, and the fallback or the continuation would then never run, as the conversation had moved on.

**Turned down:** a message of the person's waiting beating the recovery. **Cost:** what the person sends while the limit holds waits too, until the reset or their Send now; a restart lets what waits go. → [Turns](architecture/agent-turns.md)

### Antigravity is a fifth engine, on the person's own agy, and forks nowhere

Antigravity is an engine beside the four (`AgentEngine`), run as the person's own `agy acp` with its default profile and the sign-in it keeps, over a client of Matter's own for the protocol's dozen messages `agy` sends (`acp-schemas.ts`). Its version is its answer to the protocol's greeting, and one older than 1.5 is refused there. It forks nowhere, a fork limit of `none` (`limits.fork`, `src/agent/engines.ts`; `AGENT_FORK_REFUSED`'s `unsupported`), so it offers no New chat from here and no side question. No agent from the ACP registry runs.

**Why:** Matter adds Antigravity for its models, as T3 Code has it. `agy` can't cut a conversation, and Matter never makes one by replaying words. `agy --version` unpacks the program before it answers.

**Cost:** reading what it offers leaves an empty conversation in `agy`'s history. → [Engines and drivers](architecture/agent-engines.md)

### Codex is installed by OpenAI's own installer; Matter downloads no engine

Where a person has no Codex, Install runs OpenAI's installer as it runs the others': `chatgpt.com/codex/install.sh` by bash, and on Windows `chatgpt.com/codex/install.ps1` by PowerShell, whose folder (`AppData\Local\Programs\OpenAI\Codex\bin`) Matter looks in. Update is `codex update` for the copy at its installer's place, as for the others. Matter downloads, checks and unpacks no engine release, and runs no copy downloaded into its home.

**Why:** Codex is installed by the person, matching how the other engines' own installers work.

**Turned down:** Matter's download of OpenAI's newest Codex release, with its hourly check and its tidy (Codex alone keeping Matter's download). → [Engines and drivers](architecture/agent-engines.md)

### A helper on another computer is named from its start until this computer lets it go

This computer makes the helper's ID and keeps it in `<home>/agent/helpers-elsewhere.json` before its row and before that computer is asked; every follow names it from then, and a `gone` changes nothing until its start has answered. Ended, it stays named, so a message reaches it again, and nothing is followed while all there have ended; it is let go only when that computer no longer has it, its conversation is gone, the computer is removed or unpaired, or a start past the 256 a follow names takes the place of the one that ended longest ago.

**Why:** on the other computer absence closes, and a start tells the follow's news before its own answer is written, so a list without the new helper would close it; and a closed tree refuses messages, while a local helper stays usable after its turn.

**Turned down:** dropping a helper once its end is taken, and holding follows back while a start is asked. → [Helpers this computer starts on another](architecture/agent-subagents.md#helpers-this-computer-starts-on-another)

### One follow per computer, a blocking read through this computer's server

The agent process keeps one follow of each computer at a time, asked by the server with the session `computers.json` keeps, backing off from 2 s with jitter to 5 minutes after a failure (`Schedule`, not `Poller`: it is a long-poll, not a pace); a change in what is held here ends the follow under way, there too, before the next is sent. Each end and question is told once by its change's ID, to a wait if one waits.

**Why:** the Upstream load rule (one blocking read, every waiter fed from it, stopped when idle), and the other computer never consumes a change, so a restart that takes it again tells nothing twice. → [Helpers this computer starts on another](architecture/agent-subagents.md#helpers-this-computer-starts-on-another)

### Another computer's helper is a tree of its own here, known by that computer's ID

Each helper a paired computer starts is the root of its own tree on this computer, started under the ID that computer made; what Helpers would tell its starter is kept in the tree's record until that computer takes it, and its follow carries the truth (bound, last change taken, Stop) both ways.

**Why:** a lost answer or a restart on either side then finds the same helper, and nothing is consumed by answering.

**Turned down:** one tree per computer, which lets one conversation's helper reach another's. → [Helpers another computer starts](architecture/agent-subagents.md#helpers-another-computer-starts)

### A follow closes what it doesn't name, only once decoded and alone; X names a helper before its start

A follow is applied only once its body decoded whole, one per device at a time, a later ending the earlier before anything of it is applied; X, the computer that starts the helper, names it in its list from before it asks its start, and takes a `gone` for it only once that start has answered.

**Why:** absence closes, so a cut body or two follows interleaving would close work the other computer holds; and only X knows which list was written before which start (a start tells the follow's news before its own answer is written).

**Turned down:** Y, the computer the helper runs on, guessing it, by sparing starts under way or answered after a follow arrived. → [Helpers another computer starts](architecture/agent-subagents.md#helpers-another-computer-starts)

### A quark's agent naming no engine reads Matter's agent's only when it is new

The agent process fills a descriptor's missing engine, from the person's choice for Matter's own agent, only for an agent not yet recorded; a recorded one opens on its own engine, and main passes the descriptor as its quark gave it.

**Why:** Code opens a thread's agent again, naming no engine, to send each message; filling the engine in main from Matter's whole snapshot first makes every first message fail `AGENT_NO_ENGINE` on an agent already on OpenCode whenever no agent is chosen in Matter.

**Turned down:** main reading Matter's snapshot, its journal included, on every open. → [Quarks' agents](architecture/quark-agents.md)

### Claude Code runs on Windows by its own `claude.exe`, or Anthropic's PowerShell installer

On Windows Matter looks for Claude Code's `claude.exe` alone, first on the person's PATH, then at `~/.local/bin/claude.exe`, where `claude install` puts it, as on macOS and Linux. Missing, Install fetches `claude.ai/install.ps1` as it fetches the bash installers, and `powershell.exe` reads it on its stdin as one script block, as `irm … | iex` does. `claude update` updates the copy at that place. OpenCode and Pi run on macOS and Linux only.

**Why:** Windows otherwise had Codex alone; supporting Claude Code gives Windows users both Claude Code and Codex while leaving Pi and OpenCode for macOS and Linux.

**Turned down:** Windows looking for none of the person's own programs and running no installer. **Cost:** only a real `.exe` counts, so a Claude Code installed by npm, whose `.cmd` the Claude SDK can't start, isn't found; Anthropic's installer is the way there. → [Engines and drivers](architecture/agent-engines.md)

### An agent's state means what T3 Code's thread states mean, with one Matter adds

How an agent stands is one field of the kit, `AgentStatus.standing`, computed by `agentStandingOf` (`src/sdk/agent-state.ts`) from its state, the first that holds: Failed (it can't go on), Pending approval (an approval, confirmation or form waits, its own or a helper's), Awaiting input (its question waits), Needs setup (Matter's own: its engine waits to be set up, signed in to, or given a choice), Working (its turn runs and does something), Connecting, Waiting (it waits on work it started: its turn ended, or only waits in Matter's wait or on its engine's own subagents, while a helper, a subagent or background work goes on), Plan ready. Its words are `AGENT_STANDING_WORDS`; Code, Projects, the mark's menu and the conversation read them, and a quark keeps only what the person hasn't looked at (Code's Completed, Projects' finished mark). Two facts join `AgentState` to tell them: `blocked` and `planReady`.

**Why:** aligning state semantics with T3 Code removes ambiguity: otherwise "Waiting" can mean waiting on the person, an agent waiting on its helpers reads Working, and each surface derives its own states.

**Turned down:** each quark's own states (Code's own four, Projects' "needs-you"), and "Waiting for you" on subagent rows. **Cost:** one more field every quark reads. → [Quarks' agents](architecture/quark-agents.md)

### Update runs the engine's own command, for the copy its installer put

Where the person's Claude Code, Codex or OpenCode is older than this Matter was tried with and is the file its own installer put under their home folder (the same file by its real path), its row in Settings → Agent offers Update, which runs that program's own update command (`claude update`, `codex update`, `opencode upgrade`) unseen, with Cancel and its last line, then looks for the program again. Any other copy, and Pi, which has no installer of its own, reads "Update it the way you installed it". No "latest" lookup, no Update for a program that isn't older, no Update all, no retry, and no tool for an agent to update a person's program.

**Why:** running the engine's own update command works cleanly for a copy where its own installer puts it, while working out how any other copy was installed is most of T3 Code's updater and unnecessary here. → [Engines and drivers](architecture/agent-engines.md)

### Matter runs the person's own engine

For Claude Code, Codex, OpenCode and Pi, Matter runs the program the person's terminal would run: the engine's command on their login PATH, never in Matter's home, else where the engine's own installer puts it. It reads the program's version (`--version`, once per file as it is) as each conversation starts, so an update is in use from the next one. Where the one found doesn't say its version, its row says what that program last said. The engine table holds one number per engine, the version its driver was built and recorded with: an older program runs, and Settings → Agent and the conversation say it is older; a newer one runs with no notice, and only a failure to start or read it names both versions. The engine's own updater is left on for the person's program.

**Why:** running the person's own engine CLI (as T3 Code does) is cleaner and lets the person get provider updates without waiting on a Matter release. With nothing installed, Matter uses the engine's own installer; Update runs the engine's own update command only for a copy at its installer's path and tells the person to update any other copy the way they installed it; an older engine runs with a warning; "works with Matter" is one number per engine in Matter's release; and Matter uses the first binary on PATH with no custom path setting.

**Turned down:** Matter running only its own copy, pinned by its release. **Cost:** an engine release reaches the person's conversations at once, and a driver meeting a protocol it wasn't written for needs a Matter release to mend. → [Engines and drivers](architecture/agent-engines.md)

### Matter's agents run on its own engines, never on agents from the ACP registry

An engine is one of Matter's own (`AgentEngine`), and nothing else: no agent added from the public ACP registry, and no driver, registry read, install, sign-in by protocol or sheet for one. A driver member every engine gives is required (`fork`, `generate`, `steer`, `compact`), with no branch for its absence. Nothing converts a record that names an `acp.` engine.

**Why:** ACP registry support is premature, and leaving it out keeps the engine layer lean.

**Turned down:** a registry agent as a helper, a registry agent that is the person's once they ask for it, and the registry's part of Settings showing the engines and the agents set up. **Cost:** a person who wants another agent uses it outside Matter, connected to Matter's endpoint. → [Engines and drivers](architecture/agent-engines.md)

### Codex's questions are question cards

Matter leaves Codex's question tools as the person's Codex has them. The one that waits is a card answered as Codex's own answer. The one asked without waiting is a card too, in the same store, answerable by the person or by a helper's starter: it stays past its turn's end and Stop, and its answer goes to Codex as Matter's message, into the running turn or as the next, drawing nothing beside the question's row. A decline sends nothing. The question shows once, on its card: Codex's own words of it, and a message of its turn saying no more than it, aren't drawn. The card goes with the connection, and the question with it.

**Why:** matching T3 Code, Codex's question asked without waiting answers itself at once and its answer is ordinary input, so it stalls no turn once someone can see and answer it.

**Turned down:** both tools switched off on every start, with developer instructions telling Codex to ask in its reply, which leaves the question asked without waiting reaching nobody. **Cost:** a card that goes with a Reconnect or a restart takes the question off the screen; a message still answers it. → [Engines](architecture/agent-engines.md)

### An agent starts a failed quark again, and turns one on or off on the person's card

`matter_quark_restart` starts a quark that failed, or whose build for this Matter failed, as the person's **Start again** does, with no card: it changes nothing the person chose, and one that hasn't failed is refused (`QUARK_NOT_FAILED`). `matter_quark_switch` turns a quark on or off: Matter's card names the quark, where it came from and, for off, what stops, and says so when the agent asking is that quark's own; the answer travels only over the trusted window's IPC, as every card's, and exactly the installation and package the card showed changes (`QUARK_CHANGED` otherwise). One tool with `on`, not two: a person calls it one thing, the switch on its row, and both ways share the card, the target and the refusal.

**Why:** agents can act on quarks just as people do, with turning a quark on or off requiring the person's confirmation.

**Turned down:** both acts in Settings → Quarks alone (`matter.quarks.setEnabled`, `startAgain`), with agents told "Only the person can turn it on". **Cost:** two tools, about 1,000 bytes of every listing. → [Quark processes](architecture/quark-processes.md)

### An agent changes, pauses and runs its schedules as T3 Code's do

`matter_schedule_set` without an `id` adds a schedule; with one it changes only the fields given, `on: false` pausing it and `on: true` resuming it, on the person's card as an add is, the card showing each changed field beside what it was and refused if the schedule changed since (`SCHEDULE_CHANGED`). `matter_schedule_run` sends one now, as the row's Run now does, with no card. Both reach only the caller's own conversation's schedules.

**Why:** matching T3 Code's `schedule_task` and `run_scheduled_task_now`: changing or pausing by ID updates only given fields, and Run now asks nothing because the message is already approved and no schedule changes.

**Turned down:** an agent that removes and adds again, each on a card, and no Run now. **Cost:** one more tool, and an `id` and an `on` in the set tool's input beside an add's. → [Schedules](architecture/agent-schedules.md)

### The person's pick of a helper's mode wins

A helper's box draws the mode control every conversation has, offering every mode its engine has. A mode the person picks there is the helper's mode from then, even broader than its tree's, until they pick again; its record says so (`chosenMode`, an optional key). A mode nobody picked stays held to the narrower of its start and the tree's bound. No agent sets or raises it by any path: the pick enters only as the person's act over the trusted window's IPC (`matterAgent.act`, `src/server/agent-handlers.ts`); the start, the send and every subagent tool take no mode, and an engine's own mode move is narrowed back before its next turn. A helper started by a helper the person raised is still bound by the tree's bound.

**Why:** matching T3 Code, the person's explicit pick of a helper's mode wins over the tree's bound.

**Turned down:** a helper's mode fixed at its start under its tree's bound (`HELPER_FIXED`). **Cost:** a helper the person raised runs broader than the conversation that started it. → [Subagents](architecture/agent-subagents.md)

### Every agent of a tree reads and sends to its helpers

`matter_subagent_read` and `_send` work on any helper of the caller's tree; `_stop` works for the helper's starter and for the tree's own agent; `_answer` and `_wait` stay the starter's. A send from an agent that didn't start the helper is named as that agent's, and the helper's ends still go to its starter. Another tree's helper answers as an unknown ID. A send is held to the receiving helper's own bound as any message is.

**Why:** T3 Code lets any agent read and write any thread no broader than itself, so every agent in a tree can read and send to its helpers.

**Turned down:** only its starter reaching a helper, the tree's own agent included. **Cost:** two agents may give one helper work; its answer goes to its starter alone. → [Subagents](architecture/agent-subagents.md)

### A helper runs on any engine, its starter's own included

`matter_subagent_start` takes every engine from every caller, the caller's own included. A helper on its starter's engine is a conversation of its own with a session of its own, as one on another engine is; the bound, `startedBy`, the starting choices and the wait are the same. An engine's own subagent tool stays, and the agent may use either.

**Why:** refusing a helper on its starter's own engine is an arbitrary limit: T3 Code lets an agent delegate to any provider, its own included, and a Pi agent (which has no native subagents) otherwise could not start a Pi helper at all.

**Turned down:** a helper only on another engine than its starter, each engine starting its own subagents and Matter opening the other. → [Subagents](architecture/agent-subagents.md)

### Helpers start their own: a flat tree with no cap

A helper starts helpers of its own with the same tools, and waits for them with a sixth, `matter_subagent_wait`. A tree is flat: every helper's address names the tree's conversation as its parent, and its record names the helper that started it (`startedBy`). No cap on how many or how deep. Every rule between a conversation and its helpers holds between a helper and its own: its end and its questions go to its starter, its row is in its starter's conversation, an agent acts only on the helpers it started (though any agent of the tree reads and sends, by [read and send for all](#every-agent-of-a-tree-reads-and-sends-to-its-helpers)), and its cards wait over the tree's box. The bound is carried by the start: a helper's helper keeps the narrower of what it asked and, at its start, the tree's bound and its starter's mode, and every turn runs at that within the tree's current bound.

**Why:** helpers are ordinary conversations and can spawn their own without artificial caps, matching T3 Code's single rule: "The target cannot run with broader modes than yours". Keeping the tree flat avoids recursive schemas, growing paths and kit changes, while cards and working status still resolve to the root.

**Turned down:** a helper that starts none, a cap of eight at once for a conversation, and "don't wait or poll". **Cost:** a careless agent can start many; a starter's own access is fixed when it starts a helper, so a later narrowing reaches that helper only through the tree's mode; the wait stays at most an hour, under what Codex, Pi and Claude Code let a call take as Matter sets them. → [Subagents](architecture/agent-subagents.md)

### A helper is started, sent to, stopped, answered and read by five tools on Matter's endpoint

`matter_subagent_start`, `_send`, `_stop`, `_answer` and `_read`, on Matter's endpoint, each doing one thing and answered for the caller's own conversation; only the start is always loaded on Claude Code, and its answer names the rest. A send is a message by the helper's ID alone: a helper runs on what it was started on. Every engine's agent starts one, OpenCode and Pi included; an outside agent doesn't, and a helper does ([helpers start their own](#helpers-start-their-own-a-flat-tree-with-no-cap)).

**Why:** Matter's MCP design favours focused, token-efficient tools with progressive discovery rather than one overloaded tool; and since people can read a helper while it works, agents should be able to read it too.

**Turned down:** subagent tools of each engine's own (an in-process server for Claude, dynamic tools for Codex), and more work given through the start with its own access and choices. **Cost:** every engine lists the subagent tools; on Claude only the start's loads first. → [Subagents](architecture/agent-subagents.md)

### A helper is a conversation of its own

A helper an agent starts is a conversation of its own, run as every conversation is: its own journal, lane, session, cards, mode and endpoint token, its files under its parent's (`helpers/<id>/`), linked to its parent and the call that started it, and listed nowhere on its own. Its row stays where it was started; `Helpers` is its row's only writer and the one place facts cross: its end tells its parent's agent, its cards wait over its parent's box too, more work is a message to it, and its parent's mode bounds it before each turn and again before its prompt. It outlives its parent's Reconnect, a switch of engine and Matter's restart; the engine's own subagents are left as they are.

**Why:** a helper run inside its parent's session can't be written to, stops when its parent's connection ends, and opens its engine again for more work. Adapting T3 Code's model gives each helper its own conversation while keeping Matter's core small.

**Turned down:** a helper run inside its parent's session, its work kept under the call in the parent's journal, with a connection's end stopping it and its asks waiting only while its parent's connection lives. **Cost:** a helper's row reads what its one writer last wrote, so one the person changes while it is closed reads anew only once it opens; its files go only with its parent's. → [Subagents](architecture/agent-subagents.md)

### Questions use choice rows and the message box for own words

A question is one foldable card with quiet radio or check rows and number keys. One nonsecret question that takes own words lends the empty message box to its answer; a draft stays a message, and other questions keep inline fields.

**Why:** a heavy question card reads as visually heavy; matching T3 Code's choice rows with the message box for free-form answers is lighter and cleaner.

**Turned down:** a heavier card with **Something else** inline for every own answer. **Cost:** the empty message box temporarily answers the question. → [How a conversation is drawn](architecture/agent-timeline.md)

### A running agent's tools follow its quarks

The endpoint announces tool-list changes through MCP. Claude Code, OpenCode and Pi list again themselves; Codex relists before a later prompt, retaining the thread's turns.

**Why:** otherwise an existing agent misses tool updates and has to fall back to `matter_quark_call` whenever a quark adds or removes tools.

**Turned down:** tools fixed for the session. **Cost:** Codex must let go of and resume its thread, and a thread not yet on disk waits for a later prompt. → [Engines and drivers](architecture/agent-engines.md)

### Matter's tools that stop reaching a conversation are connected again in place, or said

One watcher per live connection reads the engine's own status of its connection to Matter's endpoint, and alone writes what the conversation shows of it; the engine's news (its open, each turn's start, a failed call of Matter's) only asks it to look again. A connection still being made is waited on; a failed one is made again, three times about 1, 2 and 4 seconds apart; a status Matter can't read is a failed try. Then the conversation shows "Matter's tools aren't reaching this conversation." with **Reconnect**, which reads **Stop and reconnect** while work runs and stops it first. The line stays through a new connection, reading as reconnecting, until one says the tools reach it. The agent hears one line when they go and one when they are back, once per native session, kept in memory only. Codex shows the line from its startup report and has no in-place reconnect; OpenCode and Pi report nothing.

**Why:** an agent in Claude can lose every one of Matter's tools mid-task, with nothing in Matter saying so, the engine reading as ready and the agent asking the person for a new session. Once Claude Code marks its `matter` server failed, the tools stay gone when the endpoint returns, and only its own named reconnect brings them back. State written from several places races: a late reading overtakes a newer one, a connection still being made is made again, a refused read leaves nothing shown.

**Cost:** a look runs in the background on each piece of news while the tools don't reach the engine; nothing is kept across a restart of Matter; no health check of the endpoint from a conversation. → [Engines and drivers](architecture/agent-engines.md)

### The agent that started a subagent may answer its own question

A helper's question, including one from its engine's own native children, reaches its starter as well as the person's waiting card. The starter may answer when the answer follows from its task or the person's instructions; the first valid answer settles the question. The journal keeps who answered. Approvals, confirmations and MCP forms remain the person's alone.

**Why:** as in T3 Code, the calling agent often already knows what its subagent needs and can answer directly without interrupting the person.

**Turned down:** only the person answering, so a subagent waits while they are away. **Cost:** who answered is kept in the home's records, and a waiting condition is checked again before a queued message goes. Each producer names agent questions, server forms or human confirmations in a required request kind. → [Subagents](architecture/agent-subagents.md)

### What Matter's tools cost an agent is kept small, without a router

An agent that connects with only the starter installed reads about 21.3 KB; with no quark, about 20.6 KB. `tests/mcp-budget.test.ts` pins the exact counts on real output. Every description, Matter's and a quark's, says what the tool is for and when in two sentences and 240 bytes, refused past that by the check and the build. What an input means is in its field's description. Matter's instructions are about 0.5 KB, and the quarks' skills are read on demand through `matter_skill`. `matter_quark_guide` answers its index by default (about 1.6 KB), with building from the starter first. Matter's own tools answer within the bound a quark's do. Only what grows by a natural unit pages, `matter_log` by lines; one thing is answered whole, or cut with a note. A tool does one thing.

**Why:** a connection that pays for every skill's summary, the whole guide and long descriptions does so before it does anything. Paging applies only to data that naturally grows where the next call is obvious, with no super tools.

**Turned down:** the skills' summaries in the instructions, the guide's whole overview by default, descriptions carrying field rules and output shapes, `deadlineMs` and `$schema` in the tool list, `matter_log` by bytes, hiding quarks' tools behind a router, and paging inside Projects, PDF and Code. → [The endpoint](architecture/endpoint.md)

### `@` finds files by what is typed, in main

`@` asks main for the 12 best matches of what is typed (`files.find`), ranked as Git's list or the folder's walk is read, with no index and no cache, a newer search ending the older and its Git; past 200,000 names or 2 s the menu says the folder is too large to search through, and nothing more is tried. The placeholder says "@ files" wherever a conversation has a folder.

**Why:** a 10,000-entry snapshot of the folder can't find a file past it, and moves up to 0.5 MB to the window for every `@`; keeping `@` requires it to work reliably on large folders.

**Turned down:** a snapshot of the folder sent to the window and ranked there. **Cost:** a folder past the bound can't be searched; the person hears so. → [How a conversation is drawn](architecture/agent-timeline.md)

### Find searches what was said, not Matter's own status lines

Find searches the messages, the agent's words, its steps' text, plans and answers, and a failure's sentence, which may be the only place its words are; Matter's status lines ("Worked for …", compactions, forks, cut-offs, limits, its notes) are not searched (`find.ts`).

**Why:** nobody searches a conversation for Matter's status lines, and each would be built a second time by hand for Find, held in step with the drawn row by a test.

**Turned down:** Find covering every word the page draws, with a test keeping the copies in step. **Cost:** searching "Worked for" finds nothing. → [How a conversation is drawn](architecture/agent-timeline.md)

### A tool of Matter's that asks the person itself is asked once

A tool of Matter's endpoint that puts Matter's own card to the person on every call that acts is marked so on its table entry (`asksThePerson`), listed in tools/list as `_meta["matter/asksThePerson"]`, read by `askingTools` beside `readTools`, and answered for the person by the session's one `policy` in every mode but the read-only one, where nothing changes. Marked: adding and removing a schedule, a secret, removing a quark, adding and removing a marketplace, each checked to ask before it acts; not installing a quark (a folder install asks nothing) or `matter_quark_call` (as the operation inside does). A quark's tool says the same with `asks: true` on its `ToolSpec`, which the build lists as that `_meta` mark (`read` with it fails the build). `matter_quark_call` is judged as the operation its input names (`quarkCallTool`), from the request or, on OpenCode, its step.

**Why:** on every engine that asks, the person would meet two cards for one schedule, the engine's for the tool and then Matter's for the schedule; Matter's shows the exact content and still needs their yes, so the engine's adds nothing. Claude, Codex (its card carries the tool's name), OpenCode and Pi each send their ask through `policy` naming the tool, so one rule makes it one card.

**Turned down:** two cards in Asks before each change (and in Decides on Pi); Matter gating the call itself, which needs the same mark and a card of its own; an earlier yes answering the quark's card, which would confirm content the person never saw. **Cost:** Matter takes the quark's word, as for `read`; plan mode still asks to leave the plan first. → [A conversation's modes](architecture/agent-conversation.md#what-matter-answers-for-the-person)

### On Codex, Codex asks before each of Matter's tools, and the mode says who answers

The thread config Matter gives Codex for its server sets `default_tools_approval_mode: "writes"` and `tool_timeout_sec` (`src/agent/drivers/codex.ts`): Codex asks before each tool not marked read-only, and its approval policy for the mode answers, nobody in Works on its own, Codex's reviewer in Decides when to ask, the person in Asks before each change, through the session's one `policy`. The card shows the tool's title and input from the request's `_meta`, and for Matter's server offers Allow once and Deny only (`src/agent/drivers/codex-requests.ts`).

**Why:** on Codex's `read-only` preset a tool that changes something runs unasked, so Asks before each change wouldn't hold; asking through Codex keeps one deciding place and holds for a Codex subagent too.

**Turned down:** a gate at Matter's endpoint asking the agent process before each call; a rule that a destructive tool asks in Decides when to ask on Codex alone, a second meaning of the mode; Allow for this session and Always allow on such a card, which would write a rule into the person's Codex setup past the mode. **Cost:** the proof is a live look per Codex version. → [A conversation's modes](architecture/agent-conversation.md#what-matter-answers-for-the-person)

### The endpoint listens from Matter's start, and serves once what its tools ask is made

`EndpointAccess` (`src/quark-host/endpoint-access.ts`), in main's layer and needing only the home, owns the listener, its address, every token and the outside sessions, and listens as Matter starts; until `endpointLayer` attaches the routes, a request with a good token is answered `MATTER_STARTING` (503 for anything but a tool call) and runs nothing. Main attaches the routes once every owner Matter's tools ask is made, in a scope that closes before the host's.

**Why:** with the agent reaching the endpoint through the supervisor and the endpoint reaching the host through it, there is a cycle. The address and tokens get an owner below both, so the agent, the scheduler and a run's agents need nothing of the host, and no ask of main can arrive before its owner exists.

**Turned down:** an endpoint started on first use, and "Matter is still starting" refusals. **Cost:** an agent connecting in Matter's first seconds hears "starting" where it would have found nothing listening. → [The endpoint](architecture/endpoint.md)

### An agent's tool call is a fiber in Tasks' scope, and becoming a task only stops the request waiting

`Tasks` (`src/quark-host/tasks.ts`) runs each call as a fiber in its own scope from its start; the request waits on the first of its end, 30 s on the deadline wheel, or its first turn asking the person. Cancelling a task interrupts its fiber; quitting closes the scope, recording each running task `interrupted` before it is told to anyone, and a call asked after answers `MATTER_QUITTING`.

**Why:** one controller, a settle callback, a `closed` flag and a timer per call would keep the same facts the fiber, its scope and the Clock already keep, and a call quit while it asked could still become a task.

**Turned down:** a per-call `setTimeout`. **Cost:** a task's live status is read from its call's turns as it is asked, not kept in its record. → [The endpoint](architecture/endpoint.md#reference)

### Each of Matter's tools declares its failures, and asks main through one port

A tool's entry (`matterTool`, `src/quark-host/matter-tools/table.ts`) names the failures its Effect may fail with, so one it doesn't list doesn't compile; its asks of main go through `MainRequests` (`src/quark-host/ports.ts`), each bounded on the tools' deadline wheel and paused while the person decides (`boundedAsk`). An endpoint main gives nothing (`MainRequests.layerNone`) refuses each ask coded. Failures whose words name a value are classes too, as [one class for an expected failure](#one-class-for-an-expected-failure-in-matter-too) says, the value `unsent`.

**Why:** handlers that throw anything, and copies of a hand-kept pausable deadline, let a tool fail in ways no one has read.

**Turned down:** plain `Error`s for an endpoint with no main. → [The endpoint](architecture/endpoint.md#reference)

### matter-quark dev waits a minute for a Matter that is starting

When the address a Matter recorded on the home refuses the connection, or answers that it is starting, `dev` says it waits for Matter to start and asks again each second for a minute before it says Matter didn't answer (`sessionWith`, `src/sdk/build/cli.ts`).

**Why:** the person starts both on purpose; a `dev` started a moment before Matter would otherwise print "Matter didn't answer" and install nothing until the next edit.

**Turned down:** waiting with no bound, and waiting when no Matter ever recorded an address on the home, which says Matter isn't running.

### A tool that only reads runs unasked in every mode

Matter's own tools marked read-only and every quark tool declared `read: true` are answered without asking, in every mode, by the tool's exact name in the one policy (`policy`, `src/agent/engine-session.ts`), from the list main gives the agent process (`tool-reads`, `readTools`). `matter_quark_call` is judged as the operation its input names, including whether it only reads, as [a tool of Matter's that asks the person itself is asked once](#a-tool-of-matters-that-asks-the-person-itself-is-asked-once) says.

**Why:** the modes are about changes, and a card for each read teaches people to approve without reading; what an agent may read stays bounded by the quark's allowed actions.

**Turned down:** a card for each read-only quark tool under "Asks before each change" and in plan mode. **Cost:** Codex asks for none of them, by the setting Matter gives it ([its decision](#on-codex-codex-asks-before-each-of-matters-tools-and-the-mode-says-who-answers)). → [A conversation's modes](architecture/agent-conversation.md#what-matter-answers-for-the-person)

### A turn's worked time leaves out its waits on the person

The `answer` and `asked` records keep when their card was shown (`askedAt`, optional), and "Worked for", in the fold and held on the live line while a card waits, is the turn's end less its start less each answer's `at - askedAt` (`workedTime`, `src/ui/conversation/turn-lines.ts`). A journal without it reads as the turn's end minus its start, so no converter.

**Why:** counting the turn's end minus its start folded a 66 s build as "Worked for 3m 2s", the person's reading and choosing counted as the agent's work, and the live line counted on over a card waiting for them.

**Turned down:** the turn's end minus its start. **Cost:** a card withdrawn, or answered by Matter without asking, leaves no wait, and its time counts as worked. → [How a conversation is drawn](architecture/agent-timeline.md)

### A message Matter surely refused goes straight back into the box

A send Matter refused for sure goes back into the box at once, ahead of what was typed since, with its attachments and gluons, and its reason shows once over the box; the outbox holds only messages whose outcome is unknown, which keep Try again (`Outbox.refuse`, `src/ui/conversation/outbox.ts`).

**Why:** a failed row shows the one failure twice (a "Not delivered" row with a pencil, and the reason with Try again and a second Edit), and keeps its words in two places, the outbox and the kept draft merged at a restart. T3 Code's rule is one line (`restoreComposerDraft`): the draft is what persists.

**Turned down:** a failed row for a sure refusal, with its Edit and Try again, and merging the outbox and the draft at restart. **Cost:** no one-press Try again for a refusal; the person presses Send. → [How a conversation is drawn](architecture/agent-timeline.md)

### The quark drawing a conversation says how its paths open

`AgentConversation` takes an optional `onOpenFile({ path, line?, column? })`; given, a click on a path in an answer goes there and nowhere else, and without it Matter opens the file in the person's app. The line and column are read once, where paths are found (`filePathOf`, `src/ui/conversation/markdown/file-paths.ts`).

**Why:** Code opens a file in its own view at a line, and only the quark that draws a conversation knows where its files belong.

**Turned down:** a backend hook the person's editor quark serves, and an editor concept in Matter. **Cost:** a quark whose agents' paths should open elsewhere passes the prop in each window that draws them. → [Drawing its conversation](quark-contract.md#drawing-its-conversation)

### Matter's Pi signs in from its own path

Settings → Agent's Pi row, signed out, shows the command that opens the Pi Matter downloaded by its full path, quoted for this platform's shell, as a conversation's shell block (Copy, and Run where a quark serves the `Shell` hook); elsewhere, Matter sends the person to that row.

**Why:** "run pi in a terminal" fails for a person whose only Pi is Matter's: it is on no PATH.

**Turned down:** the bare `pi`. **Cost:** the Settings block is the one place Run acts on text the agent didn't write; it is Matter's own command. → [Resource lifecycle](architecture/lifecycle.md)

### A usage limit is its own turn's

A limited turn's reset is the reset of the limit that refused it, which its engine gives with the turn's end (Claude's refusing limits, Codex's plan windows), and the fallback acts on that turn alone, by its id and engine, doing nothing once the conversation moved on.

**Why:** taking the latest of every used-up window in the engine's latest reading lets a model's limit with no reset keep a plan from continuing; and a fallback read after the person switched engines would take over the person's new session.

**Turned down:** a reset taken over the engine's latest reading, and a fallback that acts on whatever session is current. **Cost:** an engine that names no limit gives no reset. → [Turns](architecture/agent-turns.md)

### A conversation not started is written in Matter's own box

`NewConversation` in `@matter/ui` is the conversation's own box, picker and draft before a quark's agent exists, reading the engines and their choices from Matter and handing the quark a `PersonMessage` with the engine and choices picked.

**Why:** quarks drawing a box of their own, or reading engines off Matter's agent's conversation, drift apart; one box keeps every message's draft, attachments and look the same.

**Turned down:** each quark's own start form, a second composer for no agent, and several targets at once (one engine per send). **Cost:** the conversation's inputs in the box are optional, and the pick lasts while the box is drawn. → [How a conversation is drawn](architecture/agent-timeline.md)

### Matter saves no provider keys; each engine signs in its own way

Matter keeps no key for a model provider. Claude and Codex sign in with their own commands, Pi uses the person's own providers, OpenCode its free models or its own sign-in, and a key in the environment Matter was started with is the engine's.

**Why:** a saved key can be carried out by many routes (the environment, Pi's extensions, its model configuration, its MCP configuration), and they are one cause: the real key lives inside a program the agent can configure.

**Turned down:** saved keys handed into Pi behind flags, and a forwarding endpoint at Matter that would add the key. **Cost:** without a Pi or OpenCode login of their own, a person can't give either a paid provider from inside Matter. → [Resource lifecycle](architecture/lifecycle.md)

### A session file is changed in one turn, never read and written apart

Whoever changes a session file, its own engine session included, reads and writes it in one turn of the file's lane (`changeSession`, `src/home/agent-sessions.ts`, over `HomeFiles.changeFile`, `src/home/home-files.ts`).

**Why:** with a read and a write apart, the usage-limit fallback read a session file, the person's switch carried a stricter mode into it, and the fallback then wrote back what it had read, mode and all.

**Turned down:** each writer loading the file and saving it whole, and the engine session's port of a read and a write. **Cost:** a change waits for every change of that file asked before it. → [The conversation](architecture/agent-conversation.md)

### An engine never moves itself past the person's mode

A mode the engine reports is followed only when it allows no more than the person's mode (the same, its read-only mode, a lower step, anything under full access); one that allows more stops the session at `needsChoice` in the person's mode. The person's mode is the saved one, else a read-only agent's read-only mode, else how they chose agents work; with none of those, only the read-only mode is followed, and an unreadable session file ends the connection.

**Why:** a session that takes the engine's reported mode as its own and answers prompts by it lets a read-only agent's report of full access allow its commands unasked.

**Turned down:** adopting every reported mode. **Cost:** an engine's own move to a mode off Matter's steps stops the session until the person picks. → [The conversation and its engine session](architecture/agent-conversation.md)

### A limit is said where it bites

No list of engines says what one can't do; each limit shows at the control it limits, and a person reads an agent by its own name, never "ACP".

**Why:** nobody acts on a limit while choosing an engine, and a list of them puts sentences of limits under every engine in several places.

**Turned down:** a list of limits per engine, an "(ACP)" suffix, and one muted tag per engine. **Cost:** a limit is met later, at the control it limits. → [Engines and drivers](architecture/agent-engines.md)

### Who an engine runs as is never guessed

An engine's row reads "Downloaded" until the engine says who it runs as; one that names no account is "ready", and one with no account to sign in to is never "signed in".

**Why:** a guess shows a signed-out OpenCode as "Signed in as OpenCode", and a working engine as "Not checked yet".

**Turned down:** the session putting the engine's title where an account's name goes. **Cost:** a row reads "Downloaded" until something shows who is signed in and so asks the engine (Settings → Agent does as it opens). → [Engines and drivers](architecture/agent-engines.md)

### Narrow, the picker's models come last

At a narrow width the picker stacks the engines, then effort and Restart, then the models; the arrow keys follow that order at every width.

**Why:** the models can run to hundreds, and between the engines and Restart they put 3,451 px of menu before Restart at 360 px.

**Turned down:** engines, then models, then the rest. **Cost:** narrow, the model list starts under Restart. → [Engines and drivers](architecture/agent-engines.md)

### An engine's install and its sign-in are each one fiber

Each runs as the one fiber of a handle in the engine's own scope; Cancel interrupts it, ending the engine ends it, and what it started (the sign-in's command) lives in its scope.

**Why:** a sign-in guarded by attempt tokens compared in five places is the shape that keeps producing stale-attempt bugs; a fiber that is interrupted can't act late.

**Turned down:** attempt tokens, an `AbortController`, a hand-kept list of what to end, and a cancel signal threaded through the installer. **Cost:** a caller that interrupts its own request doesn't stop the sign-in; only Cancel does. → [Engines and drivers](architecture/agent-engines.md)

### A tool call goes to the package it was resolved for

A tool call carries its quark's ID, installation and revision from the moment the tool is found to the gate, which refuses it (`QUARK_CHANGED`) when another runs under the ID by then.

**Why:** finding out who called waits on Matter's records, and a quark removed and installed again during that wait would get the old call. One check at the gate, after the last wait, covers every path into it.

**Turned down:** resolving the tool again by its ID after each wait. **Cost:** a call that waited across an update is refused, and the agent calls again. → [A call's path](architecture/calls.md)

### A request of a quark's agents ends with its process's run

Main's answer to a quark's request of its agents carries that process's run, and checks it in the same step that issues a token and opens the agent.

**Why:** a request that waits while its quark is removed would go on to issue a fresh endpoint token and open an agent for an installation that is gone. The run is the one identity that ends exactly when the process does.

**Turned down:** checking the installation once, before the waits, and making the quark's stop wait for the whole request, which can wait on Matter's own agent for as long as the person takes. → [Quarks' agents](architecture/quark-agents.md)

### A question's reply is a record of its own

When the person answers or declines an agent's question, the conversation keeps an `asked` record: what was asked and what they chose or said, in the words they read, under the call that asked when the driver named it.

**Why:** otherwise the answer exists only inside the engine's tool call, drawn as raw JSON and folded with the work, and another engine never hears it. Matter knows the reply itself, so it needs no engine's output to show it.

**Turned down:** the asking call's raw input and output as the only place the reply shows, and reading an engine's result text for what the person chose. **Cost:** one more record kind in the journal, with no format bump, so a Matter from before it that opens the same home (an update that falls back in its first starts) keeps each `asked` line unread and shows its "Part of this conversation couldn't be read" note, losing nothing; a secret keeps only that it was answered. → [The conversation and its engine session](architecture/agent-conversation.md)

### One question shape for every engine

A choice, or several, may take the person's own words (`own`), answered by the picked value, `{ own }` or `{ picked, own }`; each driver maps its engine's structured signal to that shape.

**Why:** three engines have three shapes for one fact, and a bare text field loses a question's options. Words told from a pick by shape can't be mistaken for an option that reads the same.

**Turned down:** each engine's own shape: a second field that "fills" the first (Claude), a note field beside an added "None of the above" (Codex), a text field (OpenCode). **Cost:** an answer's type is wider than a plain value. → [The conversation and its engine session](architecture/agent-conversation.md)

### A task answers the agent that started it

`matter_task` and `matter_task_cancel` find a task only for the agent it answers; to any other agent its ID names no task.

**Why:** an ID is eight hex digits and is written into the owner's conversation, and identity is never read from what a caller happens to hold. Otherwise Matter's agent could read and cancel an outside agent's task with it.

**Turned down:** any agent with a token reading or cancelling any task. **Cost:** agents outside Matter count as one caller, so one can read or cancel another's task: they all hold the person's one token, and a client that reconnects is a new session that must still reach the task it started. → [The endpoint](architecture/endpoint.md)

### An agent has one name for a quark's tool

An agent names a quark's operation by what follows the quark's prefix in its tool's name (`wait_for` of `matter_browser_wait_for`): `matter_quark_operations` lists that, and `matter_quark_call` takes that and nothing else. The palette and commands run an operation by its member.

**Why:** the name in the quark's code (`waitFor`) is the author's. Two names for one tool mean an agent that knows the tool has to learn a second spelling to call it another way.

**Turned down:** listing and calling by the member, with a sentence in two descriptions telling agents the difference. **Cost:** a `matter_quark_call` step saved under the member's name, of a tool whose member has a capital, reads in its conversation as Matter's own step, without the quark's name and icon. → [The endpoint](architecture/endpoint.md)

### A call belongs to one life of the agent that made it

The endpoint reads a quark agent's record once, as its call arrives, and the caller carries it; the call's task, its cards, a page it shows and a schedule it asks for all go to that life. A quark the call reaches is told that life or nothing: once the key holds another record the call ends (`AGENT_GONE`).

**Why:** a token names a key, and an agent deleted and made again under the key holds the same token. When each path reads the record again for itself, at its own moment, a task that finishes after the agent was made again reports to the new one and starts a turn there.

**Turned down:** reading the record when a card or page is about to go (`conversationOf`). **Cost:** one read of the agent's record per tool call. → [The endpoint](architecture/endpoint.md)

### Stop that gets no answer restarts the engine at 5 s

One rule: 5 s after a Stop it got no answer to, a turn has its engine started again by the turn's own timer (`STOP_SETTLE_MS`), with no Force stop button.

**Why:** it is the only rule that also covers a Stop nobody is watching (a quark stopping its agent, Send now, a closed window), and the person who pressed Stop has already decided.

**Turned down:** two rules, Force stop offered from 3 s and an automatic restart at 10 s. **Cost:** two more seconds of "Stopping…" than such a button gives. → [Turns](architecture/agent-turns.md)

### Quick answers run on the person's own model at its lowest effort

Unless the person picks, Claude's quick answers take its small-model alias (`haiku`), and every engine without one runs the person's own model at its lowest effort, never the cheapest model across providers.

**Why:** zero setup is the product's rule, and picking by a model's name is a heuristic the rules forbid. A quark's prompt goes only where the person chose: an engine's catalogue spans every provider it knows and free models cost nothing, so "cheapest" would send a diff or a thread's text to a provider the person never picked.

**Turned down:** making Codex users pick a model before anything generates, and the cheapest priced model. **Cost:** a run spends more of the person's plan than a small model would, and OpenCode makes two reads before each answer (its model list and its default model) to name its lowest variant. → [Resource lifecycle](architecture/lifecycle.md)

### Cut-off work carries on by itself once, and only within a day

While **Continue cut-off work** is on, a turn Matter's quit or crash cut off carries on once when Matter starts again, if it is the conversation's last turn and nothing waits after it, unless it was itself a carry-on that was cut off again, or was cut off more than a day ago (`CUT_OFF_MAX_AGE`, `src/sdk/cut-off.ts`); those offer Continue.

**Why:** otherwise a turn whose work crashes Matter carries on at every start.

**Turned down:** carrying on every cut-off turn. **Cost:** older work waits for the person. → [Turns](architecture/agent-turns.md)

### A quark tool's name is its member's in snake_case

A quark's tool is named `matter_<quark>_<member in snake_case>` (`toolName`, `src/sdk/tool-names.ts`).

**Why:** the SDK's members are camelCase, and taken as they are they give every multiword tool a capital, which breaks what people and outside clients saved by name and reads unlike other MCP tools.

**Turned down:** a name override per tool: one rule gives every tool its name with nothing for a quark to write. → [The endpoint](architecture/endpoint.md)

### Engines get processes only from Matter's one launcher

Every engine process starts through Matter's one `EngineLauncher`, which records every process the engine starts.

**Why:** one launcher gives every engine the same group, ledger entry and verified end.

**Turned down:** launchers of the drivers' own, which can leave processes unrecorded. → [Engines and drivers](architecture/agent-engines.md)

### Matter enforces read-only where the engine can't

For an engine marked `readOnlyBy: "matter"`, Matter refuses every permission request of a read-only agent but those for its own tools.

**Why:** Pi asks before nothing.

**Turned down:** drivers answering from the mode. → [Engines and drivers](architecture/agent-engines.md)

### One driver contract for every engine

Every engine is a driver of one Effect contract (`src/agent/drivers/engine.ts`); a driver translates, passes the approvals and questions Matter can show to `DriverHost` and declines or cancels the rest, and a session lives as long as its scope.

**Why:** frozen first, it let engines be built as new files, and Matter's modes and cards hold for every engine. What a session can do is the members it has, so nothing stores a second answer.

**Turned down:** a separate path per engine. **Cost:** a feature ships per engine only where that engine gives a structured signal. → [Engines and drivers](architecture/agent-engines.md)

### An engine that can't resume says the session is gone

No engine declares whether it resumes; one that can't take a session up again fails `open` with `ENGINE_SESSION_GONE`, as one that lost it does.

**Why:** the caller already handles a lost session by starting a new one and saying why (`SessionStart.resume`'s comment), so an engine that never resumes needs nothing more.

**Turned down:** an optional `resume` member. → [Engines and drivers](architecture/agent-engines.md)

### Quick answers run without a conversation

`Generate` gives a quark one structured answer from the person's default engine's fastest small model (Haiku on Claude), with no tools and nothing kept. Which model runs where no small model is marked is in [quick answers' model](#quick-answers-run-on-the-persons-own-model-at-its-lowest-effort).

**Why:** a quark that needs one answer shouldn't need a conversation of its own, and a quark's prompt goes only to the engine the person chose. → [Resource lifecycle](architecture/lifecycle.md)

### A usage limit goes on by itself

When a usage limit ends a turn, the person's fallback model takes the conversation over, or Matter continues it when the limit resets.

**Why:** a limit should cost the person a wait, not a press: the turn carries on without them, with a Cancel per conversation.

**Turned down:** Continue only on the person's press. **Cost:** with no usable fallback and no reset time named by the engine, nothing goes on, since Matter never guesses one. → [Turns](architecture/agent-turns.md)

### Only the person's words are marked as theirs

`speakerOf` (`src/agent/turns.ts`) says whose a message is, and drivers require it: what the person typed or scheduled is theirs; Matter's reports and quarks' or agents' messages are not.

**Why:** otherwise a slow tool's report, its output inside, reaches Claude as typed by the person.

**Turned down:** every message stamped as the person's. **Cost:** Codex has no such field, so there wording stays the only signal. → [The conversation and its engine session](architecture/agent-conversation.md)

### A scheduled run goes at its time, once, or is skipped

A run due before Matter started is skipped, however recent, and one found more than `MISSED_MS` (2 minutes) late, as after sleep, is skipped too, saying so, unless it was already waiting for its quark; a run once recorded as handled is never sent again.

**Why:** a plain rule in place of catch-up and retry machinery, with its loss stated.

**Turned down:** catch-up runs, retries with backoff, clock-change hooks and crash de-duplication. **Cost:** a missed run doesn't go. → [Schedules](architecture/agent-schedules.md)

### Send now interrupts the whole turn, and says so

Send now is one operation: interrupt the turn, settle what the engine took, then start the next turn with the messages that waited.

**Why:** neither engine stops one tool by itself, and Stop followed by a send would give back words the engine may already have read.

**Turned down:** `stop(); send(text)`. **Cost:** the turn's other work stops too. → [Turns](architecture/agent-turns.md)

### A fork is the engine's own fork

Matter keeps each finished turn's checkpoint as the engine names it and forks the engine's own session there.

**Why:** the fork reads the parent from the engine's cache: a measured Claude fork read 32,067 of 32,250 tokens from it.

**Turned down:** deriving the cut from Matter's own IDs. **Cost:** a fork is offered only after a finished turn, on engines that can cut. → [Turns](architecture/agent-turns.md)

### Each outside client that connects is an agent of its own, by a session Matter gives it

`initialize` gets a session key, and the session's public ID, which never leaves Matter, names the caller.

**Why:** a quark can tell outside agents apart without trusting what one says it is, and no client can take another's by naming it.

**Turned down:** one identity shared by every outside agent. → [The endpoint](architecture/endpoint.md)

### A subagent's row shows only what its engine reported

A subagent's model and effort are shown only as its engine reported them, never filled in from its parent.

**Why:** a wrong model is worse than none.

**Turned down:** the parent's values put in for what was missing. **Cost:** some rows show the engine alone. → [Subagents](architecture/agent-subagents.md)

### A schedule stores its rule and the slot its runs come after

A schedule's next run is worked out from its rule by the computer's clock when needed, never stored.

**Why:** a change of time zone rewrites nothing, and a handled slot never comes back.

**Turned down:** storing the next due time. **Cost:** a run follows the computer's clock, so travel moves it. → [Schedules](architecture/agent-schedules.md)

### Every change to a conversation runs in one lane

The engine's events, every message, the session's own steps and the session file's writes wait in one lane, one at a time, in the order asked. The journal orders its own writes, and a card's answer writes there directly. Stop, a card's answer and the engine's `open` act outside the lane.

**Why:** writes in one lane can't race, where a guard per race has to be found one at a time.

**Turned down:** guards per race. **Cost:** what acts at once guards its own races, and what the engine reports while it opens waits for the session (`Link.early`). → [The conversation and its engine session](architecture/agent-conversation.md)

### Steering only, no queue to manage

Everything sent during a turn joins it; what can't join waits for a turn of its own.

**Why:** steering alone keeps the conversation model simple without a separate queue UI to manage.

**Turned down:** a visible queue with controls. **Cost:** a message that can't join waits, faded. → [Turns](architecture/agent-turns.md)

### A quark's card is one of its views, drawn in Matter's page

In Matter a tool's card is the quark's own view drawn in the page from the call's record; outside Matter the same view is served as an MCP App.

**Why:** selection, focus and the theme work across a card as across the rest of the conversation. Find searches the call's record, not the card as drawn.

**Turned down:** drawing quarks' cards in frames. **Cost:** a card's look follows Matter's page. → [An agent's tools, skills, cards and MCP Apps](architecture/agent-tools.md)

### Each engine runs through its own interface

Claude runs on the Claude Agent SDK and Codex on its app server, each behind a driver.

**Why:** ACP adapters hide thinking, subagents' work, compaction and limits, and every new capability waits for an adapter's release.

**Turned down:** ACP adapters for both. **Cost:** each driver tracks its pinned engine's protocol. → [Engines and drivers](architecture/agent-engines.md)

### A steer reports what the engine did

A message sent into a running turn reports the engine's own word on it (`SteerOutcome`), and an engine that doesn't say has no `steer`.

**Why:** writing into Claude's input doesn't mean the message joined the turn: Claude may run it as a turn of its own.

**Turned down:** taking a written steer as delivered. → [Engines and drivers](architecture/agent-engines.md)

### A quark's agents do what Matter's agent does

A quark's agents get attachments, access switches, engine setup in place and the nucleus, as Matter's agent does.

**Why:** limits born of caution about files passing through quark code protect nothing, because an installed quark is trusted code.

**Turned down:** quark agents held to less. → [Quarks' agents](architecture/quark-agents.md)

### Matter keeps one agent; organising agents is a quark's job

Matter owns the agent building blocks and always keeps the Matter agent, one plain conversation; projects and chats are a quark (Projects).

**Why:** projects and conversations are a way to organise agents that belongs in quarks, while Matter's own agent is the entry point and the way to fix things.

**Turned down:** growing Matter's own interface toward many conversations. → [Agents and engines](architecture/agent.md)

### Outside agents get what Matter's agent gets

Quarks run only in Matter; an agent outside it connects to Matter's one endpoint with `<home>/mcp-token` and gets the same tools, allowed actions and confirmations.

**Why:** one endpoint means nothing is built for outside agents alone, and a quark isn't a plugin for other clients.

**Turned down:** a route per quark, and bridge files the build writes for other clients. **Cost:** the endpoint token is the one secret kept in plaintext (0600). → [The endpoint](architecture/endpoint.md)

### A conversation has one journal, whichever engine runs it

One `transcript.jsonl` per conversation is shared by every engine's session, and a `switch` record marks where the next engine took over.

**Why:** with a conversation per engine, switching between Claude and Codex keeps two conversations.

**Turned down:** a conversation per engine. **Cost:** the next engine reads only the latest messages that fit in 120,000 characters (`CATCH_UP_CHARS`), given to it oldest first, and of a longer newest message its first 120,000. → [Agents and engines](architecture/agent.md)

## Quarks and their processes

### On Windows a process is in its job from its assignment on, and Matter walks no process list

A process Matter starts on Windows is put in a Job Object of its own just after Node starts it; what it starts from then on is in the job, and that is the whole containment. Matter doesn't walk the system's process list to find what it started before.

**Why:** walking the process list can't close the gap it would be for: a process started and ended in that moment leaves its child where no walk reaches it.

**Turned down:** walks of the process list after each assignment (up to eight), with creation-time checks and a console-host exception. **Cost:** what a process starts in its first moment, before its job, outlives the group. → [What runs where](architecture/processes.md)

### A page's call is cancelled, and a page is asked, only by the frames

A page cancels a call by the frame's `cancel`, which its bridge sends when the caller's `AbortSignal` aborts, and the handler names what a call cancelled answers (`answer`'s `stopped`); the server asks Matter's window an agent's window request on its connection (`Connection.ask`, `WINDOW_REQUEST`), which the page answers through `answerWindows`; the one desk ticket is the only guard against a second desk.

**Why:** the frames already cancel by a call's number and let the server call any client, so hand-built pairs beside them only duplicate what they do.

**Turned down:** request IDs the page invents with a cancel call of their own and a second map of fibers per connection; a window-request push with its own reply call, a map of waiting replies and a scope per request; a close code of its own for a second desk. **Cost:** a window whose connection is closing as it is asked says `MATTER_WINDOW_GONE` rather than `MATTER_WINDOW_NOT_OPEN`. → [What runs where](architecture/processes.md)

### The server's program is one file, and Node keeps what it compiled

The server's entry is built with its packages in it (`serverProgram`, `scripts/build-steps.mjs`), koffi aside, and the shell forks it with `NODE_COMPILE_CACHE` at the home's compile cache, the quarks' processes' folder, named once in `home-path.ts`, which both sides read.

**Why:** its process spent about 240 ms loading modules before its own code ran; a second start on the built app, five runs, went from 358 ms (328–378) to 195 ms (171–224) from the fork to its answer, and from 722 ms to 567 ms to Matter drawn. Each alone was measured: the bundle took its load from 239 to 119 ms, the cache to 175 ms.

**Turned down:** packages loaded from `node_modules` as it runs, and no cache. **Cost:** the app carries 1.7 MB more of code and 10 MB more of source map; a first start after an update compiles afresh. → [What runs where](architecture/processes.md)

### The shell's life is the server's lifeline, and nothing restarts the server

The shell forks the server's program at its first moment and holds its process (`forkServer`, `src/shell/server-child.ts`): a quit closes its channel and waits for its exit with no clock of the shell's, the installer opens only after it exited in order, a Quit asked again after ten seconds ends its group first; a server that ends alone is a failed start before Matter's window opened and one box after ("Matter stopped working.", Reopen or Quit).

**Why:** one path ends the server whether the shell quit or died, and a relaunch through the loader is the whole of a recovery, since every turn, call and card died with the server.

**Turned down:** the server in Electron's main process; a restart in place, which would keep a window whose connections, cards and agents' turns are gone. **Cost:** a server that dies costs the person a relaunch. → [Resource lifecycle](architecture/lifecycle.md)

### The server's program is started with one argument and answers on the channel

The server's program (`src/server/server-process.ts`) takes its start values as its one argument, JSON decoded by `serverStartSchema`, and says once on Node's channel that it listens (the door's port, its desk's ticket, the start-up secret) or why it failed; the channel's close is its one signal to stop, and it bounds that stop itself at 30 s; with no parent it starts from defaults and prints one line.

**Why:** as Matter already forks its agent's and quarks' processes, an argument is there as the process exists so no start lacks its values, the secret travels only on the channel (never on a command line, in the environment or in output), and the bound ends a stop a dead shell can't.

**Turned down:** an envelope on stdin with the secret made by the shell, a printed "listening at" line, and the shell's own clock on the server's stop. **Cost:** the program's answer is Node's channel, so only a parent that forks it with one hears it. → [Processes](architecture/processes.md)

### One quit, in order, the window first

The first Quit hides Matter's windows at once, then stops the server (its pages' connections closed, then its quarks, with the quit marked for its agents, while the desk still answers, then the rest, Matter's agent's process among it), then disposes the shell, then hands over an Install's installer; each step settles before the next, and a Quit asked again after ten seconds of it ends Matter at once (`quitOwner`, `src/shell/end-matter.ts`; `QUIT_STALLED_MS`).

**Why:** modelled on T3 Code's quit (`DesktopLifecycle.ts`), Matter looks gone the moment the person quits, and a quit that hangs has a way out short of killing it.

**Turned down:** one runtime disposed at quit with the window on screen until the last owner settled, and a repeated Quit that does nothing. **Cost:** a Quit that ends Matter early leaves what it started to the next start, which ends it as after a crash. → [Lifecycle](architecture/lifecycle.md)

### The server starts from data alone

The server is a runtime of its own, started by one call with its start values, one schema of data (`serverStartSchema`, `src/contract/server.ts`: the home, the root, the program, development, the locale read once, the loader's version, Electron major and whether it takes updates), answering the door's port, its desk's ticket and the start-up secret once it listens, and stopped by one call (`startServer`, `src/server/server-start.ts`); the shell's runtime is made from those three values; the server keeps its own log; the release key stays in the loader, so the server has `latest.json` checked by the desk (`update.verify`).

**Why:** starting the server as its own program is a change to one entry point when no function, layer or service of one runtime belongs to the other.

**Turned down:** one graph whose shell reads `WindowDoor` and `StartSecret` out of the server's, and functions handed over in `OwnersConfig` (the log, the locale, the loader's `verify` and `archiveCheck`). **Cost:** with no desk, no update is checked, and what is ready to run is read only after Matter has started well. → [Processes](architecture/processes.md)

### The server never waits for a desk

The shell reaches the server only as the desk over the door's socket, and the server never waits for one: what both sides hold (the look the window is painted in, dictation's key) is the desk's first frame and a call at each change, which with no desk does nothing; an act with no desk fails `DESK_UNAVAILABLE` at once; the wait window is the shell's own (`src/server/window-door.ts`, `src/shell/shell-root.ts`, `src/shell/starting.ts`).

**Why:** a terminal start never has a desk, and the desk can't connect before the server's door is built, so any wait for it is a hang or a cycle.

**Turned down:** desk services called in the server's process, and a wait for the shell in the kit and the desk's table. **Cost:** what is only told while no desk is there (the Dock's count, a notification) is lost to it. → [Lifecycle](architecture/lifecycle.md)

### The desk is a connection of its own kind on the door's socket, called by one table

Electron's main reaches the server as the desk, a connection a ticket of its own admits, at most one at a time; the server calls it by `DESK`, where dictation's and the web surfaces' calls are too, and it tells the server its events as calls only a desk may make (`src/door/desk.ts`, `src/contract/desk-client.ts`).

**Why:** one door and one frame protocol serve every client, with the page's table refused to the desk and the desk's events refused to a page, failures crossing whole, and abandoned calls cancelled where they run.

**Turned down:** separate tables for dictation and the web, and a `failed` frame that carries only a code and words. **Cost:** with no desk connected a call fails `DESK_UNAVAILABLE`. → [Processes](architecture/processes.md)

### What the server asks of the desktop is data, in one table

Every call the server makes of the desktop and every event it raises is an entry of one table, `DESK` (`src/contract/desk.ts`), with a schema for its arguments and answer; the desk services' types come from it. What the desktop tells later is an event by an id the server gave (a notification clicked or closed), and the window's presence is reported at each change and held by the server (`DeskEvents`), never asked. The Electron side reads nothing of the server's.

**Why:** the desk is a client over the door's socket, which carries no function, Effect, `Response` or window, and a read of the window in the server's turn can't cross it.

**Turned down:** the server asking whether the window is on screen, and an Install handing the shell a `check` function rather than the size and sha256 the shell checks. **Cost:** an installer found changed at the end is removed at the next start, not at once.

### Dictation is two halves that pass each other data

The shell's half (`DictationShell`) answers the key in Electron's turn from what it holds (the key machine, the key as the server last said, where the key was), marks and writes the field and asks the microphone; the server's half (`Dictation`) owns the takes, the card, the model and the speech. The server calls the shell to mark the field for a take, write it once, end its listening and set the key; the shell tells it what the key did, another key, and the mic.

**Why:** the server's half reaches no Electron, and the key's answer never waits on it.

**Turned down:** one `Dictation` holding the window's `WebContents` and frames beside the speech. **Cost:** the take is named by an id on both sides, and the shell keeps the field of the latest take until it is written or another take marks one.

### What only a desktop can do is a desk service the handlers ask

The door's handlers import no Electron (`tests/contract-imports.test.ts`). Choosers, opening files and links, Matter's window's pixels and drafts, and restarting into an update are desk services (`ChooserDesk`, `OpenDesk`, `WindowDesk`, `UpdateDesk`), grouped by who asks them together, and given by Electron in the shell (`src/shell/electron-desks.ts`).

**Why:** the server's graph holds no Electron, keeping desktop-only actions behind a clean boundary. A desk service, not a handler, picks the window a chooser opens over.

**Turned down:** handlers calling `dialog`, `shell`, `app` and `session` themselves, or taking stand-in parameters for them.

### What is one client's lives in its connection's scope

`Connections` (`src/door/connections.ts`) holds the connections live now: Matter's window's, one per document of its page, and a socket's, one per client. What was the window's document is the asking connection's scope, read from the handler's context: its calls, subscriptions, gluons shown, quarks on screen and in front, reviews, app documents and shown pages. What everyone reads is the union (`perConnection`, `src/door/connection.ts`).

**Why:** in a server with several clients, one client's end must release only its own resources, and the desktop window is one client among them.

**Turned down:** what a client opened held for the one window's document, one quark in front, and closing every review when the page goes. **Cost:** what only a window answers (its requests, pages, web surfaces) goes to Matter's window's connection, found by its kind.

### A card is the server's

A card waits while no connection is there, shows in every connection, and the first answer wins; a connection's end closes nothing. It goes when its asker goes; the limits stay.

**Why:** every paired connection acts as the person: closing one tab must not close another window's card, and an agent's ask at night waits until answered.

**Turned down:** a card refused while no document has loaded, closed as the page reloads, and a notice's question held until the window loads. **Cost:** a card asked within the window's own call still goes when a reload cancels that call.

### A push says whom it goes to

Each push in the table is marked `everyone` (quarks, cards, schedules, updates, notices, the palette, logs, apps allowed) or `one` (a service's frames, gluon changes, what only Matter's window is asked). `Connections.everyone` takes only the first, a connection's `push` only the second.

**Why:** which clients hear a push is decided once, in the contract, and the compiler refuses a push sent the other way.

**Turned down:** one push that sends everything to the one window. **Cost:** a sound or a finished turn's card plays in every connection.

### The IPC table is the wire's contract, reached through one door

`IPC` (`src/contract/channels.ts`) is the contract every client speaks, in a folder nothing of Electron's reaches (`tests/contract-imports.test.ts`). Each request and read says where its act happens: the server, the device that asked, or a desktop. Every handler is reached through `dispatch(connection, path, args)` (`src/door/dispatch.ts`): the entry's schema, `allowed`, the handler.

**Why:** Matter is a server whose window is one client among others: one door, and no separate path for the app's own window.

**Turned down:** handlers registered on `ipcMain` behind the trust check. **Cost:** once a quit has begun, arguments that don't fit answer `ABORTED`, not `INVALID_INPUT`; replies and pushes keep TypeScript types only.

### The wire's values cross as CBOR, by `cbor2`

Frames are CBOR (RFC 8949) through `cbor2` 2.4.1 (MIT, 195 KB with its one dependency's 17 KB, `@cto.af/wtf8`, MIT). A wrapper of 30 lines (`src/contract/codec.ts`) makes an Error throw and sends Node's `Buffer` as bytes.

**Why:** it keeps what structured clone carried: `undefined` (`pickFile`'s optional argument, `readImage`'s empty answer), typed arrays by their kind, decoded into aligned buffers of their own (dictation's PCM is checked as `instanceof Float32Array`), and Map, Set and Date. It throws on a function.

**Turned down:** JSON, which writes `[undefined]` as `[null]`, which a strict schema refuses; `@msgpack/msgpack`, which writes `undefined` as nil before any extension sees it; `cbor-x`, which does what `cbor2` does at ten times the size, with an optional native addon.

### Calls go both ways on a connection

A connection's frames are call, reply, failure, cancel and push (`src/contract/frames.ts`), and each side numbers its own calls. The server calls a client by a path of the client's own (`Connection.ask`), as a client calls the table.

**Why:** what only a desktop does (pickers, web surfaces, the HTML tool) becomes a service the server calls on the desktop's connection, with no request and reply pair built by hand.

**Turned down:** a push and a request built by hand for each question the server asks. **Cost:** a client's reply to a call the server gave up is dropped; one to a call never made closes the connection.

### A held item in a conversation is a chip, and nothing pins it at the top

A held item in a conversation is a chip: the quark's icon, the item's name and state as its owner says them now, and an accent ring while it waits for the person. A press opens its peek, the owner's box small with Beside, Large and In the quark. The latest answer's items are open as one card each, the chip as its label over the owner's framed preview, which says only what the name and state don't: a Code thread at rest is its chip alone. A reply draws each item once, under the last call that brought it. The pane beside is the item in use (a thread's conversation). No strip of items sits over a conversation.

**Why:** otherwise a thread's name shows three times under every call, with three ways to open it and an empty pane beside, and a pinned strip repeats each reply's card, takes a row, and comes back after every restart.

**Turned down:** a bordered row per item, an older one's preview behind a chevron, which read heavy beside the words; a row that folds open into the owner's box with Open beside and Open in under it; and a strip of pinned items. **Cost:** an item from an early reply is reached by scrolling to it. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### Main is one layer graph, and its order is the quit order

Every owner in main is a service in one layer graph (`serverLayer`, `src/server/server-graph.ts`), built once into main's one runtime; starting is building it and quitting is disposing it, so each owner is released before what it uses. The window's page loads last, and the window is the first to go.

**Why:** a start that is one generator acquiring promise classes into a lifetime service's scopes needs a hand-kept stop order, forward `let`s for the owners made later, and checks for quitting between steps; a new owner could be stopped too early, and a request before its owner existed threw "still starting".

**Turned down:** a hand-kept stop order over a lifetime service's scopes. **Cost:** what Electron owns (sessions, windows, dialogs, notifications) comes in as layers `main.ts` passes in, so a test builds the rest on Node with stand-ins. → [Resource lifecycle](architecture/lifecycle.md)

### The window's requests live in a layer of their own, and a late one is refused quietly

Every request handler's fiber lives in the requests' layer (`mainRequestsLayer`), which quitting releases right after the window: what the window asked stops before the owners it uses, and a request after that is answered `ABORTED`, with no line in Matter's log. A handler is an Effect, in a file per domain; there is no promise form and no `unmoved` at the edge.

**Why:** disposing the runtime under a still-living window makes every late request (an `unwatch` per subscription) log "ManagedRuntime disposed", unbounded per quit, and a promise handler's work is neither stopped nor waited for.

**Turned down:** a flag that stops admitting requests as quit begins. **Cost:** none beyond the layer; the closed scope is the flag. → [Resource lifecycle](architecture/lifecycle.md#a-request-from-the-window)

### The installer stores through the change lane, which reads its progress from beneath it

`QuarkChanges` is built below the installer: the installer's store is one change of the running set through `InstallerHost.commit`, which `QuarkChanges.commit` provides, and the installer's progress (`InstallProgress`: its status and its failures' IDs) is a service beneath both, which the Quarks page's snapshot and a change's reply read. Building again after a change hears `QuarkChanges.ran`, an install of its own.

**Why:** the changes need the installer's status and the installer needs the change lane: a cycle, which forward `let`s would otherwise close. Owning the progress beneath both breaks it with no second copy.

**Turned down:** splitting the installer's build from its store. **Cost:** the one reaction outside the change's own sequence is building again, which is an install of its own. → [Quarks' updates](architecture/quark-updates.md)

### The host is a family of services in one layer, and a restart stays inside it

The quark host is ten services built by one layer (`hostLayer`, `src/quark-host/host-effect.ts`): `QuarkHost`, `QuarkSlots`, `Bindings`, `Router`, `AgentTools`, `CallAgents`, `SetupNeeds`, `Gluons`, `QuarkLaunch` and `QuarkLogs`, over `QuarkStates`, `Home`, the process ledger and the ports main gives it (`src/quark-host/ports.ts`). Main builds it once into a scope of its own and reaches it through `onHost`; restarting a quark, or all of them, happens inside the same services.

**Why:** a supervisor that rebuilds a whole host per restart and bridges its listeners across lets a log line, a watch or a confirmation fall between two hosts. One family, built once, has nothing to bridge, and tests run the same layer on Node with stand-in ports (`tests/host-fixture.ts`).

**Turned down:** a supervisor with a host per restart. **Cost:** a fault in a service's state isn't cleared by a restart; only Matter's quit ends it. → [Processes](architecture/processes.md)

### What a run hears lives in the run's scope

A run registers what it hears (its bindings, its agents' calls, its grants and the secrets and agents it waits on) and opens its pages and its states' follows in its own scope, so ending the run ends them all at once.

**Why:** listeners a run adds by hand, removed by hand, outlive a run that ended on a failure, and a later run hears the earlier one's answers. A scope can't forget one.

**Turned down:** a registry per service cleared as a run stops. **Cost:** each listener's lifetime is the run's, so one that should outlive a run needs a scope of its own. → [Processes](architecture/processes.md)

### An answer that says nothing ran is true

A request made in a call that had already ended is refused `ABORTED` with `mayHaveRun: false`. Once it began, the answer is what happened: a page's command is not raced against its call's end and answers what it did; a create that is stopped on its way says the item may have been made; any other stop says the call was stopped, and may have run.

**Why:** an agent that reads "nothing ran" tries again, and a command that did run then runs twice.

**Turned down:** racing every request against its call's end. **Cost:** a page's command finishes after its call ended, and its answer goes nowhere. → [Web surfaces](architecture/web-surfaces.md)

### A quark holds a provider's item by asking Matter for its reference

`Gluons.ref(version, kind, id)` answers the reference to an item of a provider the quark uses, of a kind that provider offers, as its owner describes it then; main writes whose it is, and a gone item or a provider not running is a coded refusal (`Gluons.ref`, `src/quark-host/gluon-hub.ts`). Holding grants no access.

**Why:** a contract answers plain data (Terminal's `open` gives an ID), and only Matter may write whose an item is, so a quark that made an item would have nothing it could hold. One explicit call keeps answers plain and checks the kind and the provider in one place.

**Turned down:** main stamping references it finds inside a contract's answer, by a mark in the schema or by walking the value. **Cost:** one more call, and a describe, for each item held. → [Gluons](quark-contract.md#gluons)

### The kit's check refuses a backend's Schedule, timers and Effect.run*, not a sleep

`matter-quark check` and the build refuse, in a quark's `src/` outside its tests, an import of `effect/Schedule`, a timer, and `Effect.run*`, each naming what to use (`src/sdk/build/backend-rules.ts`); a sleep is allowed, for a debounce, a delay before saying or ending something, or a bounded wait, and a check that repeats is `Poller.every`, which review holds.

**Why:** a check built to refuse sleeps too found ten in the shipped quarks, and all ten were debounces, delays, a page settling or bounded waits on something local; none paced an endless check of an upstream, and syntax can't tell one from a debounce (Terminal's checkpoint sits in `Effect.forever` after waiting for an event).

**Turned down:** refusing sleeps along with `Schedule`, timers and `runPromise`. **Cost:** a poll loop paced by a sleep passes the check, and only review finds it. → [Checking on a pace](quark-contract.md#checking-on-a-pace)

### On Windows a look at a process has three answers, and a refused one is never gone

Windows reads an ID as running since a creation time, no process with it, or Windows wouldn't say (`processIdentity`), and ends and reaps by the same standing as macOS and Linux; `endProcess` answers ended, gone or unknown.

**Why:** if a process Windows won't let Matter open reads as gone, an end is verified, and a record dropped, for a program that might still write in its folder.

**Turned down:** a check by creation time alone, which reads "can't open" as gone. **Cost:** a refused look keeps the record and holds the quark's agents (`unverified`) until Matter restarts. → [What runs where](architecture/processes.md)

### The installer is one service whose scopes are its lifetimes

`Installer` is an Effect service: a review is a scope held by its ID until accepted or closed, an agent's prepared install lives in its request's scope, a build owns its folder and processes, and builds wait for their turn interruptibly. The update check runs on `Poller`; a store interrupts a read in flight. The installer's file operations, kit, workshop, archive reads and writes, and site listing are Effects. Native promise APIs are wrapped where called; a tar visit and a build own their writes until those close. `InstallerHost` is the port to main's installed set, change lane and kit, with no promise adapter.

**Why:** an installer that keeps mutable fields (sets of copies and installs, a map of abort controllers, a generation counter, a memoised read) has to clean them up by hand, and a queued install can't be cancelled.

**Turned down:** an installer class with mutable fields cleaned up by hand. → [Quark updates](architecture/quark-updates.md)

### An install is one value from the ask to the registry

Every install carries an `InstallTarget` (`src/home/registry.ts`), the quark's ID and what held that ID when it was asked, and the registry stores a package only when both still hold.

**Why:** a folder's ID checked before its build and read again after lets another quark install; a queued update that reads the registry anew brings a removed quark back.

**Turned down:** an ID check before the build and a registry read at each turn. **Cost:** a folder asked with no review has two looser forms: it names no package, and one asked when nothing held its ID updates its own install asked just before. → [What is trusted, and by whom](architecture/trust.md)

### A group whose leader has gone is signalled only while its ID is free

On macOS and Linux, ending a group whose leader Node has reaped sends nothing when a process has the leader's ID (`groupOf`, `src/process-group.ts`); with the ID free, the group is signalled, to end what the leader left.

**Why:** an engine whose tree can't be ended (a process it can't identify) is then ended as a group by ID alone, and with the ID reused that signal reaches another program's group.

**Turned down:** an unconditional `kill(-pid)`, and reading the ID's start time, which can fail as the tree's did. **Cost:** a new group made under a reused ID in the instant between the check and the signal still receives it. → [What runs where](architecture/processes.md)

### Matter signals a recorded process only when it has seen it running

Matter signals a recorded process or its group only when a look in that same end has seen the recorded process itself running, by its start (`isRecorded`, `src/home/processes.ts`). At start, `reap` ends a record only when its one look sees that; a group or session whose leader is gone is forgotten. While Matter runs, a group whose ID no process has at its first look in an end is never signalled, only waited for, and an end it doesn't empty from isn't verified (`standing`, `src/agent/process-tree.ts`); one seen running there and gone at a later look, its leader ended under that end, is forced with its group. A record holds only its PID, start time and what ending it ends.

**Why:** once Matter's group has emptied, another program can take the ID, lead a group of its own and exit leaving members; no look tells that group from Matter's, and at start the first look is as old as the crash.

**Turned down:** ending a group or session whose leader is gone on its ID alone in the same boot, and keeping the boot in a record. **Cost:** after a force quit or a crashed engine, what that engine's tools left running (a dev server) isn't ended by Matter: while Matter runs, agents in that folder wait for a restart ("didn't stop… Restart Matter"), and after a restart it is simply left. An owner that holds the process does end its group by ID once the leader has just exited, while no process has the ID (`groupOf`). → [What runs where](architecture/processes.md)

### A program an agent ran that Matter can't identify is one it couldn't verify gone

One state says Matter doesn't know that it ended something an agent process ran: `unverified` (`src/server/agent/owned.ts`). What an end may do with each program is decided at its first look in that end and never raised by a later look (`standing`, `src/agent/process-tree.ts`): ours (running since its recorded start) may be signalled; another process on the ID, or a single process gone, is never signalled in that end; a first look that fails is never signalled, never gone, and fails the end `PROCESS_STOP_FAILED` at once, so the program joins `unverified`, its record kept for the next Matter. A later look that fails sends nothing and isn't gone.

**Why:** when each look decides alone, an ID unreadable when asked and absent when forced sends the kill to whatever group then has that ID, and the wait takes a later "absent" as gone.

**Turned down:** a second list of kept records (`kept`, `unidentified`), and a fresh decision at every look. **Cost:** when a program can't be identified, the person reads "A program Matter's agents ran didn't stop, so they can't start again. Restart Matter." and agents wait for the restart; and a group that was ours at the first look, whose whole group ended and whose ID another process then took and left within one grace, still reads as ours, which no look can tell apart. Reaping at start never blocks a start. → [The agent process](architecture/agent.md)

### A process Matter can't identify is never ended

Reaping what a crash left decides from three things it can see of a recorded ID: running since a known start, absent (the system says no process has it), or unknown. Unknown ends nothing and keeps the record (`leftover`, `src/home/processes.ts`).

**Why:** a failed read of a start time read as "its leader is gone" ends the group; with the ID reused by another process, that ends the wrong group.

**Turned down:** one reader that answers undefined both for "none runs" and for "couldn't tell". **Cost:** a leftover whose ID can't be read survives until a start that can read it. → [What runs where](architecture/processes.md)

### A stop that can't be verified holds its host

The supervisor lets a host go only once every process it started has verifiably exited; one that hasn't is held, and Restart quarks and every change answer `PROCESS_STOP_FAILED` until Matter restarts.

**Why:** a fresh host started beside a process that might still write lets that process's stores read as free to collect. The kill and its check can't be asked twice, so a second try would only report the same.

**Turned down:** clearing a host slot before its stop is known. **Cost:** one stuck process, or one whose check ran out on a loaded machine, keeps every quark from restarting until Matter does. Main's handle on the agent process follows the same rule for what an agent process ran: no agent process starts beside it, and the stop of the quark whose agent ran it fails. → [A quark's life](architecture/quark-processes.md)

### An end Matter couldn't verify is not the quark's bug

When a command or terminal can't be verified ended as its scope closes, the quark's log gets a warning and its call answers as it would have; main keeps the command, so the quark's stop says it didn't stop.

**Why:** a loaded machine can run the 5 s check out. The call would then read as an unexpected failure, as a bug in the quark does, with the cause dropped.

**Turned down:** an unverified end as a defect (`Effect.orDie`). **Cost:** the call that closed the scope doesn't say so; the log and the stop do. → [A quark's life](architecture/quark-processes.md)

### What a gluon list keeps for itself belongs to one list

`GluonList` draws an instance per `listKey`: a removal's Undo, the open picker and a dragged row start anew when a view shows another holder's list.

**Why:** an Undo that outlives its holder writes into the wrong one: removing from one project, opening another within five seconds and pressing Undo would write the first project's reference into the second.

**Turned down:** state kept across holders, with one piece reset by hand. **Cost:** an Undo is gone once the person leaves its list. → [Dependent quarks and gluons](architecture/dependencies-and-gluons.md)

### A window's foreign contract is found by the file it bundles

The build reads each file a window's bundle took in by the package that holds it, and refuses a value from another quark's contract (`windowContractRefusal`).

**Why:** a check of the import's text, `@matter/…`, misses an alias in the quark's own `package.json`, or a path, which bundles another quark's refs that then bind to the window's own same-named service.

**Turned down:** matching the import's text, and a resolver plugin that resolves each `@matter/` import twice. → [Dependent quarks and gluons](architecture/dependencies-and-gluons.md)

### Work a quark forks fails into its log, and the quark runs on

A failure of work run with `Quark.background` ends only that work and is written to the quark's Log.

**Why:** nothing waits on forked work, so otherwise its failure reaches nobody.

**Turned down:** failing the run, which stops every window of a quark for one background job. **Cost:** a quark that must show such a failure writes it to its state. → [A quark's life](architecture/quark-processes.md)

### Matter's core is Effect in three tiers: home, host, main

One layer graph per process, built bottom-up from home through the host to main; a quark's process is a scope; promises stay only at five edges; quit is the runtime's dispose (`main.ts`). A coded error's guidance may be a function of its fields, a switch turned off holds in memory when its save fails, a download's stall is bounded and said, and the endpoint's listener opens at start. What is not built yet is in [What is not done](not-done.md).

**Why:** Matter is written in Effect down to its core, and each tier builds on the one below it.

**Turned down:** main, the host, home, the installer and updates as promise classes, each owner keeping its promise API. **Cost:** promises stay at five edges. → [Resource lifecycle](architecture/lifecycle.md)

### A quark's row has its switch, and Remove is on its own page

Settings → Quarks gives each quark a switch that is on while it is on. Remove lives at the foot of the quark's own page, for a quark the person added, and takes the installation its dialog showed.

**Why:** a choice shows as its control, and two verb buttons a row squeezed each description to two clipped lines. A quark Matter comes with has no Remove anywhere.

**Turned down:** Turn off and Remove buttons on every row. **Cost:** removing is one more click, on a page an off quark opens too. → [The first open](architecture/first-open.md)

### Matter paces every check of an upstream

A quark checks what gives no push signal only through `Poller.every(gap, check, { tell? })`, which carries the pacing rule with no knobs: between automatic checks a gap, jittered backoff after a failure, never two at once, paused off screen unless it tells someone. Its `checkNow` starts one at once when none runs, whatever the gap or the screen.

**Why:** the rule against request storms is then written once, in the service every quark uses.

**Turned down:** each quark's own loop and timers. **Cost:** main keeps its own copy of the rule. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Interfaces between quarks carry a version and a fingerprint

Each public interface has versions and a fingerprint of its wire shape; a consumer pins its version, and a mismatch is refused, naming the quark to update, while the consumer runs without that provider.

**Why:** otherwise a changed answer or state passes, so a consumer built earlier reads new data as the old type. Additions stay free.

**Turned down:** public interface versions fixed at 1, with input shapes alone checked. **Cost:** a provider keeps an old version while a real consumer needs it. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### Every dependency between quarks is optional

A quark's `start` never waits for a provider; a provider missing, off, failed or not fitting leaves the consumer running without it.

**Why:** each call through a provider checks it then, so one quark's state never holds another back.

**Turned down:** required dependencies. **Cost:** every call to a provider can fail `DEPENDENCY_UNAVAILABLE`, and the consumer must show it. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### A quark's terminals are Matter's

A quark gets a PTY from Matter (`Processes.pty`); one helper process loads node-pty, and main records the PTY's session before its program runs.

**Why:** a PTY's shell starts a session of its own and leaves the quark's group, so only Matter can make sure a quark's shells end with it, crash included.

**Cost:** a patched node-pty that Matter carries. → [A quark's life](architecture/quark-processes.md)

### The search box searches a small index each quark keeps, in memory

Each quark publishes a bounded index (500 entries, 256 KB of their JSON) of titles, kinds and places, and Matter ranks it in memory.

**Why:** typing has to feel instant and results must never jump; over 4,000 entries a keystroke ranked in 1.9 ms (the median, on an Apple-silicon Mac).

**Turned down:** asking quarks per keystroke, as gluon search does, which runs the quark's code per query and cancels competing searches. **Cost:** what an index leaves out is found by the quark's own full search. → [The search box](architecture/palette.md)

### A gluon is drawn by its owner wherever it is held

A gluon is a live item one quark offers by its own ID; a holder keeps the reference, and the owner draws it live in the holder's window. Matter routes and stamps owners, and keeps no list of holders.

**Why:** gluons enable rich integrations between quarks without Matter owning any domain or a separate Share mechanism.

**Turned down:** a Share mechanism, its menu and its tool. **Cost:** a gluon's live description needs its owner to answer; while it can't, the reference stays and its box shows why. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### A gluon reference names the owner's installation

A reference carries `{ id, installation, title }` of its quark.

**Why:** a quark removed and installed again may reuse an item ID, and an old reference must not reach the new item.

**Turned down:** references by quark ID alone. **Cost:** after a reinstall, old references show as removed. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### Quarks reach each other only through the provider's contract

A consumer reaches a provider only through `@matter/<provider>`, the provider's `public/` package, which names its owner; main routes and checks every call against what the consumer declared.

**Why:** two providers' contracts with the same local name stay distinct, and adding a quark needs no change to Matter.

**Turned down:** reading a provider from the text before a service ID's first dot. → [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md)

### A changed quark stops and starts

An updated quark's process stops, its groups exit, and its new package starts in a new process; an interrupted call reports an uncertain effect and is never replayed.

**Why:** hot reload needs overlapping generations, tool gates, command leases and file hand-over, and every review found bugs in them.

**Turned down:** reloading the backend in place. **Cost:** an update ends a quark's open connections and shells. → [A quark's life](architecture/quark-processes.md)

### A change belongs in Matter only when it needs the host

Matter gains only what needs the host (process ownership, deadlines, caller identity, permissions, confirmations, streams to a window); code that only saves quarks work stays out.

**Why:** Matter is a frame, sturdy and out of the way. A Git runner or a folder watcher needs no host, so neither is in the kit.

**Turned down:** helpers every quark builder would want. **Cost:** quarks share such code themselves. → [How Matter works](architecture.md)

### A limit stays only when it protects the person

A limit that protects nothing goes; each one kept names what it protects, such as 64 KB of tool text for the agent's context.

**Why:** a non-technical person can't work around a limit as a developer would.

**Turned down:** limits kept by caution. **Cost:** whoever proposes a limit names what it protects. → [What is trusted, and by whom](architecture/trust.md)

### A quark's backend runs in a process of its own

Main runs the quark host and no quark code; each quark's backend runs in its own process, and main routes every call, subscription and dependency between them.

**Why:** a quark that crashes, hangs or goes silent is failed and its group ended while Matter goes on. The host needs nothing from Electron, so tests run it on Node.

**Cost:** a Node process for each running quark. → [What runs where](architecture/processes.md)

### Every process Matter starts leads a group that ends with its owner

Each process Matter owns leads a process group (a Job Object on Windows) through `src/process-group.ts`, recorded in `processes.json` by ID and start time; the next start ends whatever a crash left. A build's declaration reader leads its own group without a record, and a build's test run stays in its command's group.

**Why:** a quark's processes end with it, which protects the person's machine.

**Cost:** platform code per system, with Windows' Job Objects through koffi. → [Resource lifecycle](architecture/lifecycle.md)

## The SDK

### A save outlives the part that sent it, and the Controller is its computer's own window's

What a part made that must reach its run though the part goes (a save) is sent with `useLastingCall` (`@matter/sdk/window`), a call for the computer's quark the part is drawn for, which the part's unmount doesn't end (bound to its `on` and the run there is now, as [`on` is a computer's installation of the quark for the page's life](#on-is-a-computers-installation-of-the-quark-for-the-pages-life-and-a-lasting-call-is-its) says); a quark's Controller mounts only in Matter's own window of its computer (`isHere`, the fact `useHere` answers), never in a browser page of it, on a phone or for another computer's run.

**Why:** a board's edits kept in the page and sent from its Controller, which Matter mounts for the page's own computer only, save nothing drawn from another computer or the phone, and a window that moves keeps a copy that sends to the wrong computer; and a browser page of the computer would mount a second Controller, answering a backend's ask twice. `useCall` ends with its component, so sending from the window has no sender once it closes.

**Turned down:** a Controller mounted for every run a page draws: N×N mounts, a new meaning of "here" for Controllers, a quark's module state made per computer, and Matter and the quarks forced into one release. **Cost:** one export in the kit. → [The quark contract](quark-contract.md)

### A quark's settings start at their defaults

Matter runs no seed before a quark's settings rows: a quark's `settings.json` starts empty, every row at its default.

**Why:** a seed converts a quark's older file of its own into its rows, no quark uses one, and Matter keeps no converters.

**Turned down:** a quark seeding its rows once from what it kept itself. **Cost:** a quark that kept its own settings file before its rows would ask the person again; none does. → [Resource lifecycle](architecture/lifecycle.md)

### Action menus are Matter's own, shared by every quark

`ActionMenu` is the kit's one action menu for Matter and quarks, drawn by Matter with groups, dividers, submenus and key hints. A right click, the thing's button and the keyboard open the same menu. The rename action is **Generate name**.

**Why:** a custom shared menu gives consistent look and behaviour across platforms better than a native OS menu, and plain verb labels ("Generate name") replace chatty phrasing ("Name it for me").

**Turned down:** separate quark menus, a native OS menu, and **Name it for me**. **Cost:** Matter owns the menu's drawing and keyboard behaviour. → [The quark contract](quark-contract.md#ui-composition)

### MenuField is the one chooser for Matter and quarks

`MenuField` is the one way to choose one of several. It has no alias, and a quark's check and build refuse a raw `<select>`.

**Why:** beside Matter's menus a native select reads as a second family, as Browser's Sites settings showed. The kit has had no release.

**Turned down:** a second chooser kept for quarks beside `MenuField`. → [The quark contract](quark-contract.md#ui-composition)

### A quark can show its own end panel

`useSidebar().showEndPanel()` uses the header's action; already shown or absent, it does nothing.

**Why:** the person's action can lead into a panel they put away, such as a file path opening its file.

**Turned down:** needing a second press on the header. **Cost:** one hook action; the person still puts the panel away. → [The page's state](architecture/shell.md#window-panels)

### One class for an expected failure, in Matter too

Every expected failure in Matter is a `CodedError` class, as in a quark: its tag is its code and the class owns its words (`matterFailure`, `src/sdk/coded-error.ts`), in Effect code and promise code alike. A coded failure is known by one mark (`isCodedFailure`), with no second error class beside it. A field that only carries prose for the sentence is `unsent`, a family worded by a table is a class a code (`matterFailures`), and what arrived from another process or a record is raised again with `matterFailureOf`.

**Why:** two laws saying different things (one for `AGENTS.md`'s directories, another for `effect.md`'s), each true of a different directory, and failures worded where they are raised, under codes nothing checks.

**Turned down:** a second error class and its subclasses, the quark process's plain `{ code, message }` refusals, and makers that only word a failure. **Cost:** a class where a call was, so more lines; an engine driver's failures stay its own typed classes, made coded at the agent's edge, since reading them as coded where they are raised changes what about fifty places in the agent log, store or show. → [The SDK and the channel](architecture/sdk-and-channel.md#reference)

### A defect in any of a quark's fibers is in its log

The run's layer gives Effect's `FiberRuntimeMetrics` reference, read at every fiber's end and inherited by each fork, a listener that writes a fiber that died to the quark's log with its cause, once per defect (`src/quark-host/quark-run.ts`); the kit's check refuses no fork, and the guide prefers `Quark.background`.

**Why:** a publisher forked with plain `forkScoped` can die of a state write Matter refused, and the window then gets nothing more for the rest of the run, with nothing in its log. Effect 4.1.2 reports a failure only where something asks it to, and keeps no record of who joins a fiber, so the end of every fiber is the one place that sees them all.

**Turned down:** a defect logged only in `Quark.background`'s own work. **Cost:** a defect a parent joins is written where it first ended a fiber too; a quark that provides its own `FiberRuntimeMetrics` turns this off for what it runs. → [Quark processes](architecture/quark-processes.md)

### A command DevTools refuses is a coded failure

`Web.dispatch` fails with `WebFailed`, `reason: "WEB_COMMAND_FAILED"`, when DevTools itself refuses a command it was sent.

**Why:** Chromium refuses commands in ordinary use (a node that went, a context a navigation destroyed), and uncoded, the refusal reaches the quark as a defect, which a quark may neither catch nor declare. Browser tells an agent "nothing is there" from it.

**Turned down:** passing the rejection through as an uncoded error. **Cost:** every DevTools refusal has one reason, its words in `description` alone. → [Web surfaces](architecture/web-surfaces.md)

### Quarks share Effect's fiber collections

`FiberSet`, `FiberMap` and `FiberHandle` are among `HOST_EFFECT_MODULES`, the Effect modules a quark's backend may import.

**Why:** they are the lifetimes Matter's own code keeps fibers in (what ends together, one of a kind at a time, one per key). Without them a quark keeps the same lifetimes by hand, with scopes swapped in a `Ref`, which is the bookkeeping the standard forbids.

**Cost:** three more modules in the shared copy, loaded only by a process that imports them. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Generate fails only as it declares

Main's answer to `Generate.run` is read into its six failure classes; any other code of Matter's is `GENERATE_UNAVAILABLE`, whose `reason` is one the person can act on, and an answer with no code is a bug. A test runner with no `generate` answers `GENERATE_UNAVAILABLE`.

**Why:** with the six as a cast, a quark that catches them by tag misses the agent process not running; and one guidance, "sign in", doesn't fit every reason.

**Turned down:** a cast, a free-text reason, and a runner's defect for a missing option. **Cost:** an unscripted test meets the unavailable path instead of being told to pass `generate`. → [Resource lifecycle](architecture/lifecycle.md)

### A failure has one wire form, and arrives as its class

A failure class sends its fields but its `cause`, each encoded to JSON, and the same codec decodes them into the class again (`failureWire`); the build publishes that shape.

**Why:** when the sender sends decoded values and the receiver decodes with the whole class, a failure with a `cause` or a transformed field arrives as a nameless failure of Matter's, so `catchTag` on the class misses it.

**Turned down:** two shapes kept in step by hand. **Cost:** a failure that crossed has no `cause`; the sender's log has it. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A contract's ref says whose it is, and the test runners answer by Matter's rules

A contract version's member ref carries its provider. `runQuark` routes a call by it; `startQuark` finds the handler by route and provider, runs it in the run's scope, and reads its end with the process's own function (`expectedFailure`).

**Why:** runners with their own copies of Matter's rules get them wrong: the first quark serving a name takes the call, a versioned ref finds no handler, a stopped run still answers, and a bug beside a declared failure reads as that failure.

**Turned down:** routing by name, and a second failure mapper. **Cost:** `startQuark`'s failures cross the wire form, so a test reads no `cause`; a defect fails the test with its own. → [How a quark is built and tested](architecture/kit.md)

### Run is a hook a quark serves

Run on a shell code block calls Matter's `Shell` hook, which shows only while exactly one running quark serves it; main resolves the conversation's folder.

**Why:** as a prop a window could pass, Run reached no conversation, since no window in Matter or its quarks passed it. A hook gives Run to every conversation and keeps Terminal's code and words out of Matter.

**Turned down:** an `onRun` prop on `AgentConversation`. **Cost:** one hook, one request from the window, one host method; two quarks serving it means no Run until one is off. → [How a conversation is drawn](architecture/agent-timeline.md)

### A key named `__proto__` is data

A record keeps an own key named `__proto__` as any other key, or refuses it where the record's keys or values have a rule it breaks; code that builds an object from such keys builds it from entries.

**Why:** a skip of that key rebuilt by hand holds in some schemas and is lost in others. `JSON.parse` makes it an own property, which is how the delta engine already treats it.

**Turned down:** transformations that skip it, one of which walked every stored card on each read and write. **Cost:** a form field or a param may be called `__proto__`. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A schema failure is put into words in one place

`issuesText` (`src/sdk/problems.ts`) turns a value that failed its schema into one line: each problem at its field, in plain words, and for a value that fits none of several shapes the problems of the shape whose fields it names.

**Why:** with each place formatting these its own way, what a person or an agent reads is the library's wording ("Expected no excess property", "Missing key").

**Cost:** the page's first chunk must not import it (the bootstrap reads a failure's message itself). → [The SDK and the channel](architecture/sdk-and-channel.md)

### A quark's agent opens without its journal, and a list of them reads one stream

`Agents.open` answers where the agent stands and reads no journal; the handle's `changes` or `read` reads it when first used. `Agents.statuses` is where every agent the run opened stands, by key, the newer of an open's answer and main's news by journal sequence.

**Why:** an open that brings the whole conversation to the quark makes a list of threads read every conversation to draw a dot. A quark's agents close when its process ends, so the run's own opens and main's news are all there is to know.

**Turned down:** a journal per handle, read at open, a second kind of open, and a new request to main. **Cost:** `changes` can fail where it starts the read. → [Quarks' agents](architecture/quark-agents.md)

### A quark hands on the person's words as theirs

An agent's handle has `send(message)` beside `tell`: what the person wrote in the quark's window reaches the agent as their own message, once per id, attachments included. `personMessageSchema` is that message in its JSON form, which a method takes and state keeps.

**Why:** a quark may have to hold a first message while it prepares (a worktree made), with no window left open. Sent with `tell` it would read as a notice from the quark.

**Turned down:** `tell` for everything a quark sends, and one schema for both, since the message Matter sends trims a link and takes any params, which a quark's build refuses. **Cost:** an installed quark can speak as the person, which its window already could; and two forms of one message, held together by `send`'s type and a test. → [Quarks' agents](architecture/quark-agents.md)

### The agent behind a call carries no key and no installation

`Call.agent` of a quark's agent is its id, its name and the quark whose it is. Main carries who owns it beside what quarks hear, derives `Call.ownAgent` from that, and writes the agent to a quark by its schema, so no other key crosses. The `id` is written from the installation and key.

**Why:** with an installation and a key on every call, matching the key alone compiles and is wrong, beside the stamp that is right.

**Turned down:** `installation`, `key` and `record` on `CallAgent`. → [A call's path](architecture/calls.md)

### A member's name is refused only where its carrier has it

A service's member takes any camelCase name but those every object has. A contract's member also takes none its key or client has. Nothing lists them: the check asks the object the member goes on.

**Why:** a list shared by services and contracts refuses names (`use`, `call`, `name`, `key`…) on every service for a reason only a contract has, and some of them are on no key at all.

**Turned down:** one hand-kept list for services and contracts. **Cost:** a contract's refused names are whatever Effect's key has, which an upgrade can move. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A window's run says why it has no outcome, and the newest can win

A `useCall` run answers its value, its failure, or `reason`: `"busy"` when one was going, `"interrupted"` when a later run took its place or the component left. `useCall(ref, { latest: true })` lets the new run take the going one's place.

**Why:** when a dropped run and an interrupted one answer the same empty value, a press that never ran reads as a failure; and where the person's newest word must win, quarks would build their own keep-the-latest machines.

**Turned down:** `{ ok: false }` for both, and queueing runs. **Cost:** one option on the hook. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Effect is imported by module, never from its barrel

`matter-quark check` and the build refuse `from "effect"` in a quark's `src/`, `ui/` and `test/`, giving the module import in the message (`type-check.ts`); Matter's own lint refuses it in Matter's code (`biome.json`).

**Why:** Effect is shared by module, so the barrel bundles a second copy: 315 KB where a module is tens. A rewrite would need a table of the barrel's exports for each Effect version.

**Turned down:** rewriting the import, and in Matter's code a one-time codemod that nothing keeps. **Cost:** an author's first `import { Schema } from "effect"` fails. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Matter names a handler's span

Matter's dispatcher runs each handler in a span named `<service>.<member>` (`quark-process.ts`), so an author writes `Effect.fn(function* …)` unnamed.

**Why:** the dispatcher knows both names, and a string repeating them is checked by nothing.

**Turned down:** `Effect.fn("Service.method")` by hand, and `implement` taking bare generators as a second handler form. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A quark publishes its search entries, and a missing secret is a setup need Matter derives

`Palette.publish` takes targets by ref, a quark-wide action in the search box is a command, with its keys and a Shortcuts row, and a required secret with no value is a setup need Matter derives; `Setup.needs` stays for what only the quark knows.

**Why:** a command already brings keys and a row.

**Turned down:** search-box actions apart from commands, and quarks reporting an empty secret as a setup need themselves. → [The search box](architecture/palette.md)

### Matter stamps a call from a quark's own agent

`Call.ownAgent` holds the key of the agent behind a call when that agent is one of the quark's own, as main stamped it.

**Why:** a quark that matches an agent's key alone accepts another installation's agent with the same key. A stamp can't be half-checked, and no quark keeps an installation, which a reinstall would make stale.

**Turned down:** handing quarks their installation to compare. **Cost:** a call relayed through another quark still counts as the agent's own. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Asking the person needs a call

`Person.confirm` and `Windows.open` compile only inside a call; asking with no call running, as when a web page wants the camera, is `Quark.confirm`, whose card names the quark.

**Why:** inside a call Matter knows whose question it is. Asking with nobody waiting has to be a deliberate second word.

**Turned down:** one ask, usable anywhere. **Cost:** authors learn two words. → [What is trusted, and by whom](architecture/trust.md)

### Each quark's window carries its own SDK and Effect, for now

A quark's window bundle holds Matter's window SDK and the Effect it imports, and shares only React and `@matter/ui` with Matter's page (`sharedModules`, `src/sdk/react-modules.ts`). Sharing Effect is [decided and not built](#effect-is-one-module-every-window-shares).

**Why:** it is what the build does, and the live-state design rests on it: the atoms and their registry are in each quark's bundle, so Matter's page can't end what they keep, and the port keeps each watch and value instead. Sharing Effect would not change that, since the SDK's atoms would still be the quark's.

**Cost:** the Starter's window is 471 KB as built (unminified): 395 KB of Effect, 49 KB of Matter's SDK, 3 KB of the React atom hooks, 3 KB of its own. Each quark with a window carries about the same 447 KB. A quark built on an earlier kit keeps that kit's hooks until it is built again. → [Live state](architecture/live-state.md)

### Effect is one module every window shares

Windows share Effect by subpath, as they share React, and never in the first chunk, kept at 880 KB (880,000 B) or under; launch to the first window may grow at most 15%, and shared modules 500 KB over the released Matter's 1,759,933 B. Not built yet: see [What is not done](not-done.md).

**Why:** a window grew 79 KB because it carried a copy of Effect of its own; sharing it removes the cause, and the gates hold what a person feels.

**Turned down:** each window's build bundling the Effect it imports. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Matter and every quark are written in Effect

Matter and every quark are written in Effect 4, pinned exactly: main and each quark speak through Effect RPC, schemas are Effect Schema, and a quark's backend is an Effect program whose parts are services. The native, renderer and protected process-safety boundaries not yet moved are in [What is not done](not-done.md).

**Why:** with Matter and quarks on Effect, Matter's rules ride in types: uncoded failures don't build, and every process lives in a scope that ends with its owner.

**Turned down:** Chord, the library main and each quark spoke through, and zod. **Cost:** a package built for an older SDK is built again from its source ("Matter is building it again for this version of Matter"). → [The SDK and the channel](architecture/sdk-and-channel.md)

### A quark is a declaration, a backend, a window and a test

`src/service.ts` declares the backend's services, settings and commands, which `defineQuark` lists as it lists services, and `ui/views.ts` the window's places, passed on as refs; `src/index.ts` implements the first, `ui/index.tsx` draws the second, `test/` checks both, all through the same member refs.

**Why:** one name per thing, read by everything. Views stay apart because a quark with no backend has views and no `src/`.

**Turned down:** one file for everything, and `defineQuark` scanning a module's exports. **Cost:** two declaration files. → [The SDK and the channel](architecture/sdk-and-channel.md)

### One handler serves the window and agents

A method marked `tool` is also an agent tool, with the same handler, allowed action and input check for both callers.

**Why:** a rule kept in one path holds for every caller, and an agent can do through tools what the person does in windows.

**Turned down:** tools declared and implemented apart from services. **Cost:** a tool's words live in the declaration. → [A call's path](architecture/calls.md)

### Failures are classes that own their words

An expected failure is a `CodedError` class with its code, message and guidance, listed in the method's `errors`; at the boundary a defect becomes an unexpected failure with its cause logged, and interruption and deadlines get Matter's own codes.

**Why:** `implement` refuses any failure the method didn't declare, other than Matter's own (`MatterFailure`), so an uncoded one doesn't compile, and call sites pass data, never words.

**Turned down:** a coded error worded at each call site. **Cost:** a failure that wraps another declares `cause: Schema.Defect()`, logged and never sent. → [The SDK and the channel](architecture/sdk-and-channel.md)

### Settings and keys are Matter's, declared by the quark

A quark declares settings and commands; Matter keeps the values in the quark's `settings.json`, draws them as its own Settings rows in one search, and binds every command's keys in one Shortcuts registry. A quark may still draw a settings page of its own, and some secrets need one.

**Why:** one search finds any setting, Matter's or a quark's, and one registry sees when two commands claim the same keys.

**Turned down:** a quark's own forms for ordinary settings. **Cost:** declared settings look like Matter's. → [The first open](architecture/first-open.md)

### Main and a quark's process speak in fixed envelopes, the same for every quark

`QuarkRpcs` and `NativeRpcs` are two fixed groups, and a quark's own inputs and answers travel inside them as JSON; its states' frames travel as JSON events beside them.

**Why:** quarks are installed while Matter runs, so main can't import their types; main checks the JSON against the manifest.

**Turned down:** importing an installed quark's code into main. **Cost:** inside main, a quark's values are untyped JSON. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A quark's process runs one copy of Effect, which its backend shares

The backend bundle leaves Effect out and imports the process's copy, a module per name sharing chunks; a backend may import only `HOST_EFFECT_MODULES`.

**Why:** a second copy's services, schemas and failures would be strangers to the host's, and loading Effect as its separate files took a start from about 110 ms to 310 and 30 MiB more memory.

**Turned down:** each quark bundling its own Effect. **Cost:** a backend may use only the modules on Matter's list. → [The SDK and the channel](architecture/sdk-and-channel.md)

### A quark's tests run it two ways, with one interface

`runQuark` builds and runs it in real processes; `startQuark` runs `start` on the test's clock; both answer `call`, `read` and `until`.

**Why:** a test moves between them by its first line, and `until` follows a state instead of polling.

**Turned down:** tests that poll (`expect.poll`). **Cost:** commands, web pages, providers, gluons and enforced allowed actions are tested only under `runQuark`; `startQuark` scripts agents. → [How a quark is built and tested](architecture/kit.md)

### A quark says each fact once, and the build derives the rest

`quark.json` holds what a person writes; the build adds every field it reads from the code, and refuses a source that states one.

**Why:** one source per fact; the build imports the bundle and reads its declarations without running `start` (its top-level code runs).

**Turned down:** a build that runs each part's setup to record it. **Cost:** an author can't write a derived field by hand. → [What a built quark holds](architecture/packages.md)

### Matter offers whole experiences, not kits of parts

Matter owns how a conversation looks and behaves (`AgentConversation`); the quark says only who is in it, its messages and its rules.

**Why:** opening is cheap and closing breaks: removing an exported part breaks every quark that used it, and Matter should not be overengineered around one quark's layout.

**Turned down:** ten exported conversation parts. **Cost:** a quark can't rearrange the conversation's insides. → [Quarks' agents](architecture/quark-agents.md)

### A bad package fails its build

`completeManifest` parses the manifest it made with the schema Matter installs by.

**Why:** a problem shows to the author building, not at someone's install.

**Turned down:** finding the problem at install. **Cost:** every build parses the manifest it just wrote. → [What a built quark holds](architecture/packages.md)

## Home, updates and the kit

### A quit cuts an unpack, and a launch during a quit opens Matter after it

An unpack of Matter's own update stops where it is when Matter quits: it writes to a folder of its own (`<version>.unpacking`), which the next start removes (`keepRecent`), and the checked download stays for the next check to unpack, which reads the release's manifest from the site again but none of the archive; only its move into place, and saying so, is one step a quit doesn't cut (`place`, `src/updates/check.ts`). A second launch while Matter quits opens Matter again once the quit has ended, however it ends, once however many came, unless the quit opens Install's installer (`openAgain`, `src/shell/end-matter.ts`).

**Why:** a quit that waits for the unpack holds Matter for 20 to 28 s with its window gone, and a launch in that time hands over to the quitting Matter and opens nothing. The unpack runs after every download, so someone who quits within a minute of opening meets it.

**Turned down:** an unpack written as uninterruptible, which a quit waits for. **Cost:** a cut unpack is done again at the next start, 25 to 30 s of work after its check. → [Matter's updates](architecture/updates.md)

### Restart updates the other computers the person ticks

Where other computers are added, Restart into a release ready here opens one sheet that says what happens before anything does: the release, this computer restarting last with the agents working on it, and each other computer ticked where a press would work there, with why where it can't. Update, once every line is read, sends the existing press to each ticked computer, once; this computer restarts by itself once every press says it restarts, else when the person presses Restart now, which works at any moment, so no answer holds them and none is missed. Nothing is pressed or restarted unasked, and nothing is kept to press later ([updates](architecture/updates.md)). Each row's own Update stays.

**Why:** the person should always stay in control: as in T3 Code (`apps/web/src/components/sidebar/updateEverything.logic.ts`), nothing downloads or installs unasked, each connected machine updates with its state shown as it goes, skipped ones say why, and the local app restarts last.

**Turned down:** updating other computers without a press, an agent's tool for this, updating when idle. **Cost:** a computer away at Restart is updated later from its row.

### A page away from the computer restarts it into its ready update

Settings → About on a phone, a paired browser or another computer's window offers a computer's **Restart** where the update ready there is a restart: a press asks first with Update's line, the agents working there joining it once read, and a yes asks that computer to restart into exactly the version shown (`matter.updates.restart`, acting on the server). It takes nothing else and never installs; an install, which opens an installer on that computer's screen, stays its own window's ([updates](architecture/updates.md)).

**Why:** a person away from the computer with the update already downloaded should be able to take it, as T3 Code's phone app updates and restarts its server from Settings after a second tap (`apps/mobile-nitro/src/features/settings/EnvironmentSections.tsx`), and a paired device could already restart a computer into its update through `POST /computer/update`.

**Turned down:** moving `matter.updates.apply` to the server, which would let any page open an installer on the computer's screen; a native call of the phone apps. **Cost:** the mark's menu on such a page still says to update on the computer.

### The preferences are two records: the view's and the computer's agents'

How the person reads and drives Matter (notify, time format, Send with, tool activity, wrap code, shortcuts) is the view's record, `view-preferences.json`, which the page reads as the device's; what a computer's agents start and carry on with (resume, fallback, quick answers, the picker's stars and last models) is that computer's, `agent-preferences.json`, which a conversation's picker and Settings → Agent read from its own computer's connection. Each has its own save and its own Restore defaults.

**Why:** a page on a phone has no computer of its own, so the view can't live in one computer's file, and a computer's agents must read their half there.

**Turned down:** one `preferences.json` with one save. → [The home](architecture/home.md)

### One Matter to a home is a lock the home's graph holds

The graph that opens a home holds an exclusive SQLite transaction on `<home>/home.lock` from just after the format check to its end (`holdHome`, `src/home/home-lock.ts`); a second graph on the home is refused `HOME_IN_USE` before any store opens. The system releases it when the process dies, so no PID, polling or clean-up.

**Why:** the server needs one owner per home with no Electron; a second graph would write `processes.json` and the stores twice and end the first one's processes as a crash's leftovers. T3 Code holds its home the same way.

**Turned down:** Electron's single-instance lock as the only guard (it stays, for a second launch). **Cost:** deleting `home.lock` while Matter runs lets another in, since nothing watches the file. → [The home](architecture/home.md)

### A marketplace can be a list of repositories, each one quark

`quarks` in a marketplace's `marketplace.json` names Git URLs, each a repository with `quark.json` at its root; the list shows them in its order, and each installs and updates from its own repository. An entry that can't be read is its own tile's problem, with a code. No nesting: a listed repository that isn't one quark is refused. Matter's own marketplace is such a list, of Matter's repositories on GitHub; the site reads it and every repository it names in one more GraphQL query and sends each one's archive, and `via` sends a URL through the site only when the site says its list names it.

**Why:** giving each official quark its own repository keeps their history and releases separate, with `MatterManipulation/quarks` kept as the marketplace list.

**Turned down:** Matter's quarks as folders of one repository, whose root `package.json` lends consumers their providers' contracts; the kit lends installed providers' instead. **Cost:** a read per listed repository, and a site answer that names them. → [Quark updates and marketplaces](architecture/quark-updates.md)

### The first open warms later drawing and draws every frame from the story on

Warm the light-theme blend, mark and later story passes before the first word, waiting at most a second and finishing beside its first frames. Grains, bloom and the final composite first draw with the word. From the story through the cards, draw every display frame; cap only the initial wait at 60 a second.

**Why:** cold-cache measurements during first-open onboarding showed drawing stalls and stutter on particle animations and cards.

**Turned down:** first-use drawing during visible motion, and a 60-frame cap through the cards. **Cost:** up to a second before the word; warming reduces cold stalls without eliminating every hitch. → [The first open](architecture/first-open.md)

### Matter refuses other home formats unchanged

There are no home converters. An empty home starts at today's format; a home at that format opens; any other home is refused unchanged, including format 1's nonempty folder without `home.json`. Quarks' stored formats follow the same rule.

**Why:** starting cleanly without pre-release format converters keeps `src/home/` small and strict.

**Turned down:** converters, and the copies and reverse conversion used for fallback. **Cost:** the released home's folder must be handled by hand at the release. → [The home](architecture/home.md)

### File primitives compose as Effects and an atomic write finishes before cancellation

`replace`, `writeWhole`, `removeTree` and `removeLeftCopies` return Effects; Windows rename uses a finite Schedule with the same delays, and checked writes recheck before each rename. Native refusals retain their cause in `FileError` for callers' existing failures. The write, chmod, rename and failed-write cleanup are uninterruptible. `serial` allocates one Effect semaphore: waiting is interruptible and a running turn finishes before the next starts. `replaceSync` stays synchronous.

**Why:** wrappers around composed promise helpers conceal their order and lifetime. A scope removing staging files must wait until the native write or rename ends.

**Turned down:** promise file helpers and an abort-listener queue. **Cost:** internal callers compose Effects; promise-facing script edges run them once. → [The home](architecture/home.md)

### Settings' page list is grouped by what it holds

Updates and Shortcuts are parts of General, each found by Settings' search and the search box as a row is; Continue cut-off work, Quick answers and Fallback model fold under Agent's Advanced; the sidebar lists Matter's pages alone and each quark is listed once, on Quarks.

**Why:** ten pages, three of them rarely opened, and quarks listed twice (the Quarks page and the sidebar's own section) make the list longer than what it holds.

**Turned down:** Shortcuts and Updates pages of their own, the three rows on Agent's face, and a quarks section in the sidebar. **Cost:** a quark's page is two steps away (Quarks, then its row) or one search; a quark that needs setup is marked on its row and its tab, not beside it in the sidebar. → [The first open](architecture/first-open.md)

### The welcome's look step is the theme page only

The welcome's last card offers Matter's themes alone, with Later and Done. Fonts, backgrounds, how windows sit and glass stay in Settings → Appearance and the search box, which the card names.

**Why:** four pages of looks are four choices a newcomer has to make before Matter does anything for them; a theme is the one that changes how everything feels.

**Turned down:** four look cards (Themes, Font, Background, Windows) with their tabs, the backgrounds' miniatures, the glasses' row and the windows' ghosts behind the card. → [The first open](architecture/first-open.md)

### The kit's change notes start from nothing

`src/sdk/KIT-CHANGES.md` holds one section until Matter's first release, the kit as it is; each stamp before then renames that one heading, and no kit change writes a note. From the first release on, a version's `### Breaking` entries say what a quark changes (`tests/kit-version.test.ts` holds the newest heading to `KIT`). The file and the one line of `check` that points at it stay, for a change after the release that still compiles and behaves differently.

**Why:** the notes are for a quark in another repository catching up from an older kit, and pre-release Effect rebuilds have no external users to migrate. Keeping one baseline section until the first release avoids a note, place and check on every pre-release merge.

**Turned down:** a section of notes for each pre-release kit. → [The kit and its version](quark-contract.md#the-kit-and-its-version)

### The first open's greeting goes only on what the person told Matter

Matter's greeting asks its agent for a hello before any tool, one line on what a quark is, and three quarks for what the person does, going only on Matter's line about them; told nothing, it greets them, says the line and asks what they do. After a pick it builds what it described and ends with what to try first (`FIRST_OPEN_GREETING`, `src/sdk/first-open-greeting.ts`).

**Why:** with "go only on what you know", Claude read the person's own Claude settings aloud for ten seconds or minutes and greeted them by a name they never gave Matter; this text answers in 4.4 s with a question where that one took 13.5 s.

**Turned down:** the agent's licence to use what it could see about the person, and the quark defined only after the pick. **Cost:** a developer who skips About you doesn't get offers drawn from their own setup. → [The first open](architecture/first-open.md)

### Matter's copy of a repository goes only when what it holds is wrong

A Git copy or the marketplace's archive is deleted when git refuses what came or the copy can't be read; a cancel, a quit, a timeout or a host out of reach leaves it. A cancel is the read's interruption, never a failure with a code.

**Why:** every reader shares the copy, so one reader giving up would delete what the next one needs, and a check that timed out would throw away a marketplace's copy.

**Turned down:** deleting on any failure but quit. **Cost:** a lock a git left as it was ended is removed at the copy's next turn, which only Matter's lane takes. → [Quark updates](architecture/quark-updates.md)

### A failed kit never lets another runtime's package run

Which packages may run is read from `runtime` alone (`rebuilds`, `src/server/rebuilds.ts`). When the kit fails to prepare, each package built for another runtime stays unavailable with the kit's failure.

**Why:** a failed preparation that clears the mark lets a package from an older epoch or another Electron ABI reach the host.

**Turned down:** "no kit, no build, so they run as they were". **Cost:** those quarks wait until the kit is repaired. → [How a quark is built and tested](architecture/kit.md)

### Each of main's files in the home has one owner, a service

`Home` is the folder at today's format, `HomeFiles` owns each file's write lane, and each file main keeps has one owner service that reads it as main's layer is built (`src/home/services.ts`).

**Why:** an owner that needs `Home` can't read a file before the home is at its format, and one lane per file replaces several ways of ordering writes.

**Turned down:** store classes with their own write queues, the registry's functions over a module-level chain, and values main keeps in variables. **Cost:** every owner opens as Matter starts, before the window. → [The home](architecture/home.md)

### A change to the home holds once it is written, and a switch turned off holds at once

An owner writes, then keeps the new value; an allowed action turned off is off and told to the quarks before it is saved, and stays off when the save fails.

**Why:** a value kept before a failed save is one the next start won't find. Turning off is the one change that must not wait: an answer to an open confirmation could act on the grant meanwhile.

**Turned down:** owners changing memory first and saving after. **Cost:** a switch turned on takes a disk write before it holds, and a failed save of a switch turned off leaves memory off and the file on until Matter starts again. → [The home](architecture/home.md)

### An unreadable allowed actions, schedules, notifications or apps file starts as before anyone chose

A `permissions.json`, `schedules.json`, `notifications.json` or `app-servers.json` that Matter can't read doesn't end its start: it acts on the defaults (every allowed action off, Matter's own "Let agents see Matter's windows" with them since the person's choice is unknown, no schedule, no answer, no app trusted), never saves over the file, and says so to whoever tries to change it (`opened`, `held`, `src/home/home-files.ts`); Matter's own upkeep writes nothing over it and fails nothing.

**Why:** one damaged file shouldn't stop Matter entirely, and `preferences.json` already shows the safe way: defaults guard what the file guarded, since each default is the most closed choice.

**Turned down:** "Matter couldn't start" for these four, and a Restore defaults for each, which no place shows. **Cost:** until the file is repaired with Matter stopped, nothing the person changes there is kept, and each is told so only when they try. → [The home](architecture/home.md)

### A look or a first open that can't be read starts as new

An `appearance.json` or `onboarding.json` Matter can't read is the defaults or a first open, with the file left until the person's next choice replaces it; the look says so in Settings.

**Why:** neither file guards anything, so neither should stop Matter starting.

**Turned down:** a start that dies on either. **Cost:** someone already set up sees the first open once more, with why only in Matter's console. → [The home](architecture/home.md)

### Matter's updates are one service whose scope is their life

`Updates` is a service that holds where updates stand, checks on `Poller` from the moment main says Matter started well, and ends with its scope: a download stops where it is, and so does an unpack ([a quit cuts an unpack](#a-quit-cuts-an-unpack-and-a-launch-during-a-quit-opens-matter-after-it)).

**Why:** with the pace kept beside `Poller` (`pace.ts`) it has two owners, and quit as an abort signal is passed through every step by hand. A scope says it in the types.

**Turned down:** an updates service paced by main through a lifetime of its own. **Cost:** housekeeping runs once a start, not again at each check after it failed. → [Matter's updates](architecture/updates.md)

### A download fails after 30 seconds of silence

Matter's site may say nothing for 30 seconds, before its answer and between a body's bytes; past that the check or the download has failed, and what arrived stays for the next check to resume.

**Why:** a server that stops sending would hold the one check for good, so no update comes until Matter is restarted.

**Turned down:** reads with no bound, and a deadline on the whole download, which a slow connection would hit. **Cost:** a connection that pauses 30 s loses that try. → [Matter's updates](architecture/updates.md)

### matter-quark check refuses what the build refuses

`matter-quark check` builds the quark into scratch space and reads its declarations (`checkQuark`, `quark-build.ts`), so a wire refusal (`Schema.Number`, a `Date`, a deadline past an hour) fails at check.

**Why:** a check that runs only the type check lets those refusals arrive at install.

**Turned down:** check as the type check alone. **Cost:** check takes as long as a build. → [How a quark is built and tested](architecture/kit.md)

### A new Electron comes as an installer Matter opens

When a release needs another Electron, Matter downloads that platform's installer, checks it as it checks code, and offers Install, which quits Matter and opens the installer; Linux keeps the download page.

**Why:** Matter doesn't swap its own app with a helper that outlives it, and on Linux copying a `.deb` and probing dpkg proved fragile.

**Turned down:** a helper that swaps the app and outlives Matter, and a notice linking to the download page on every system. → [Matter's updates](architecture/updates.md)

### The intro is particles, not a story in text

One toy: a fixed number of particles that make every word and answer the pointer.

**Why:** a subatomic opening and story text are too abstract.

**Turned down:** a Big Bang opening and its story text. **Cost:** it plays only with WebGL2 and motion allowed, a still card elsewhere. → [The first open](architecture/first-open.md)

### Dependencies are bundled, except those a bundle can't hold

A dependency that loads a compiled addon travels whole in the package, found by its markers; `bundleExternals` lists the rare one the markers can't tell.

**Why:** a bundle can't hold an addon.

**Turned down:** listing every native package by hand in `bundleExternals`. **Cost:** carried packages must be installed with npm, whose hidden lockfile the build walks. → [What a built quark holds](architecture/packages.md)

### A package is built again only when it no longer does

A built package records `runtime`: `PACKAGE_EPOCH` (`src/installer/package-runtime.ts`), bumped by hand when old packages become insufficient, and the shared modules it was built against. Matter rebuilds when it differs.

**Why:** hashing declarations misses untyped boundaries and schema checks, and rebuilds for type changes that vanish at build.

**Turned down:** rebuilding on every kit digest or version change. **Cost:** whoever changes what packages rely on must remember the bump. → [How a quark is built and tested](architecture/kit.md)

### The first open ends on a quark of the person's own

The first open asks the person's name and ends on it, gets a working agent, lets Matter know who the person is, and ends with the agent offering a first quark, or asking what the person does when it doesn't know.

**Why:** the first open should show why Matter exists by leaving the person with a working quark of their own.

**Cost:** the greeting needs a connected agent, so without one it waits. → [The first open](architecture/first-open.md)

### Official quarks come from Matter's site without Git

The official marketplace installs and updates through Matter's site; its quarks keep Git's identity, and one decision by URL picks the transport.

**Why:** someone who doesn't code shouldn't need Git.

**Turned down:** Git for every marketplace. **Cost:** other marketplaces need Git. → [Quark updates and marketplaces](architecture/quark-updates.md)

### Matter downloads its code on top of the installed app

The installed app is Electron and a loader; Matter's code downloads into `<home>/app/<version>/`, signed and hashed, and the loader runs the newest good one, falling back when one fails to start twice.

**Why:** with no code signing, an update on the same Electron needs no new app, and a bad update can't stop Matter from starting.

**Turned down:** new downloads by hand. **Cost:** the loader changes only with a new app, which a new Electron needs ([its installer](#a-new-electron-comes-as-an-installer-matter-opens)). → [Matter's updates](architecture/updates.md)

### The kit has a date version a quark names

The kit's version is its UTC date-hour (`KIT`, `src/sdk/kit-version.ts`), a quark's `quark.json` names the `kit` it is written for, and one newer than this Matter's is refused (`QUARK_NEEDS_NEWER_MATTER`).

**Why:** a quark catches up by reading `KIT-CHANGES.md` from the version after its own, and a Matter never builds a quark meant for a newer one.

**Turned down:** an unversioned kit. **Cost:** every kit change gets a heading and a version. → [How a quark is built and tested](architecture/kit.md)

### The release key lives only in the loader

The public key is built into the loader, which a code update never changes, and only the loader verifies.

**Why:** a downloaded version can't change which key the next is checked with.

**Cost:** a new key reaches people only with a new app. → [Matter's updates](architecture/updates.md)

### One key dictates in every text field of Matter's window

Holding Option (Alt off a Mac) dictates in any of Matter's text boxes, a quark's window, an editor or a page.

**Why:** dictation should work in any of Matter's text fields as a built-in feature.

**Cost:** other apps get nothing, nor does an editor that draws its own text. → [Dictation](architecture/dictation.md)

### Any other key ends a take and writes what was heard

Escape is the only key that throws a take away; a shortcut or Matter losing focus offers the words to copy.

**Why:** a bumped key never loses minutes of hands-free speech, and a shortcut may have changed what the words would replace. → [Dictation](architecture/dictation.md)

### Dictation writes the final text once, as one edit

The card shows the words so far; the field gets the text once.

**Why:** live words belong on the card, and the field changes once.

**Turned down:** typing into the field live. **Cost:** the person reads the words on the card until they let go. → [Dictation](architecture/dictation.md)

### Rebuilds after an update work offline, in parallel, in-use first

Matter keeps each installed Git quark's files, builds `BUILD_SLOTS` at once, and builds what is on screen first.

**Why:** an update offline must not leave every Git quark unavailable, and the person's open quarks matter most.

**Turned down:** fetching each commit from its host, and starting a quark only when opened (8 of 10 backend quarks run background work). **Cost:** the home keeps a copy of every installed Git quark's files. → [How a quark is built and tested](architecture/kit.md)

### The installed Matter's kit is the only kit

Quark repositories carry no copy of Matter's kit; their editor links, checks, tests and builds use the kit of the installed Matter, which also installs them.

**Why:** a kit vendored in each repository leads installs to an overlay, a resolver and resolution bugs. With one kit, a quark is built and tested by the host that runs it.

**Turned down:** a vendored kit per repository. **Cost:** writing a quark needs Matter installed. → [How a quark is built and tested](architecture/kit.md)

### Each file in Matter's home has one owner and a strict format

Each of Matter's stores in the home has one owner holding its strict schema, its conversion to live types and its atomic write, a module of `src/home/` for most, and `src/updates/app-folder.ts` for a version's `start.json`; callers see live types. A quark's own files, caches and logs are not these.

**Why:** changing the code then doesn't change a file, so a format changes only on purpose.

**Turned down:** files written from the code's live types. **Cost:** each format and live type is kept apart, with a conversion between. → [The home](architecture/home.md)

### A marketplace is a Git repository

A marketplace is a Git repository of quarks, added by address; each Matter sees only its own list, and the official one comes with every Matter.

**Why:** friends share by making marketplaces of their own, and work quarks stay in a company's own repository, never shown outside it.

**Turned down:** no sharing between Matters. → [Quark updates and marketplaces](architecture/quark-updates.md)

### The intro goes from the name straight to the word

After the name, the dust gathers into "Matter" and "Yours to shape", the galaxy already at rest in the title bar, and Next shows about four seconds on. The still card says only the word and the line. With no story passes left to warm, only the page's blend and the mark are met before the word.

**Why:** the story held the person about fifty seconds before their agent.

**Turned down:** the story between them: picking a particle, the dive into it, a star's life to a galaxy, the galaxy's flight to the title bar, and its five lines. **Cost:** the particles no longer show what Matter is made of. → [The first open](architecture/first-open.md)
