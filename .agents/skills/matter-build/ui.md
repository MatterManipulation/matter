# UI

Any window, control or text a person sees, in Matter or a quark.

- **The bar.** Match and aim past the best product people know for the task: polish, small details, quality of life. Done means putting your name on it after looking at it in a development Matter: dark and light, narrow and wide, phone width, every state, and what an agent's tool call leaves in a conversation. Matter's phone app is held to the same bar.
- **Beside T3 Code.** For what a person does with agents (a conversation, thread list, what waits for them, picker, settings row), T3 Code is the benchmark Matter measures itself against. Read its source for that surface first and adapt its parts, places and density in Matter's look. Never name it on screens or the site.
- **Maintainer feedback is a philosophy, not literal directions:** apply it broadly, never literally. Calm, tight, one thing at a time, every agent's state at a glance. Carry it to screens that have not been named.

## Words

- **The person's words.** Say what happened and what they can do plainly. Keep codes, raw tool output, stack traces, paths, reports, units and developer vocabulary (Git verbs, "kit", "manifest") off screen: the plain line is the failure's own message, and raw output travels in its report for agents and logs. No reassurance line under a failure.
- **One short line, said once.** A card, row or option carries one line with the needed fact; a line plus an example is too much text. Never repeat text on a screen, restate a control, or show counts, versions or timers nobody acts on.
- **A label is a plain verb and its object** ("Rename thread", "Generate name"), never coined or chatty ("Bring back", "Name it for me"). Name kinds by what people know ("iOS simulators", not "Simulators"). Never collide with an existing surface name (a "Devices" page beside the Devices quark confuses).
- **A heading uses the text face**, never spaced small capitals.
- **Shared vocabulary stays:** field terms ("context", "compact", "MCP" in AI apps; git's "upstream", "stash" in developer tools) and Matter's own, quark and gluon. Read every screen as someone non-technical would.
- **Said where needed.** Define unfamiliar terms where the choice is made, and state a non-obvious control's effect where it opens, not only on hover.
- **Set-up says how.** Where the person must act outside Matter (make a token, sign in, set up a network), subtly explain what is needed and how, and offer the agent for the rest so the person does only what only they can. Once set up, it works every time with no friction: a paired device never meets a page that asks again.

## Controls and layout

- **Small, well-placed controls.** Big buttons are ugly. Persistent actions (new, search, filter, window pages) are small tooltip icons in the head or foot; worded buttons fit their words and sit where the eye is. At most one filled button per screen; keep words for rare, risky or primary actions. Adjacent controls share height, kind and baseline.
- **In place.** Open contextual actions as menus or popovers where the person is, not in Settings or a separate window.
- **Looking is not choosing.** Opening or previewing (models, hovered themes) changes nothing; pressing commits, and Escape or leaving puts the page back.
- **A choice shows as its control.** Show changeable settings in the control that changes them (menu, switch), not as a label beside a verb button.
- **Holds up.** Wrap long names and content, or truncate with full text on hover; never clip with spare room, scroll sideways or jump as data arrives. Hover controls lie over room that was free, so reaching for a row moves nothing in it. Every control gets a unique accessible name, and focus returns where it came from when a panel closes.
- **Long work shows live progress**, updating visible state first with slow work behind it (wait rules under Code). Keep dependent actions disabled until the first status probe resolves.
- **Quiet by default.** Messages from Matter, quarks and other agents show as one expandable line; tool steps and agent-to-agent messages start collapsed. Absent optional content leaves no placeholder or empty frame.
- **Growing lists** get instant keyword search and, when entries have types, a type filter.
- **Every quark in view.** List every quark with its switch; shipped quarks can be turned off, not removed. Reduce noise with a label or quieter look, never by hiding a quark.
- **A phone in hand.** Room decides layout (`isCompact`) and pointer decides touch rules, never "is this the app": a narrow window with a mouse is compact without them. Coarse pointers use 40 px control targets and 44 px menu rows (glyph size unchanged), 16 px fields (prevents browser zoom), and Return does not send (`enterSends`). Show hover-only controls at rest or on tap under `hover: none`; nothing waits for a long press. Respect `env(safe-area-inset-*)` and use `dvh`, never `vh`. Register overlays on Escape's stack (`useEscapeToClose`, `held` while active), which is also phone Back. `touch.css` and `compact.css` hold the frame's rules.
- **Shortcuts are deliberate.** Ship a keyboard shortcut or hint only after maintainer approval. Enter and Escape in fields are plain behaviour.

## Matter's look

- **Matter's own.** Draw from Matter's language: pixel sky, dotted mark, glass windows, theme colour roles and fonts, holding in light themes too. Quarks build from `@matter/ui` (`src/ui`); add new form-control primitives to Biome's `noLabelWithoutControl.inputComponents`.
- **Sides and the page are one surface.** `SidebarLayout` panels lie on the window ground separated by one quiet line (`--matter-border-subtle`), with the chosen row marking location. No slab, tint or second line beside a side; only an overlay drawer is raised.
- **A frame is the least that shows grouping**, subtle but clear. Content comes first on a hairline or soft shadow; its tools sit quiet beside it and light on reach. No ring round a ring, and no box where air already separates two things.
- **Glyphs** come only from `src/ui/icons.tsx` at 12, 14 or 16 px. At rest a glyph matches surrounding text colour; accent marks only what is chosen or on, status colour only a status, and glyphs repeating adjacent words go.
- **Particles are Matter speaking.** First-open words and tips use subtle particles from and back to the mark: crisp text with faint dust, plain words under reduced motion. Agent and quark copy stay ordinary UI.
- **Animations** are smooth while active and cost nothing at rest. Finite animations may draw every frame if smooth on a modest GPU; idle animations step on Matter's clock, a few frames a second. All stop while hidden and under reduced motion. Two deliberate exceptions: the intro may fall short on a weak GPU, and the mark turns at rest at most 30 frames a second.

## Settings pages

Every settings page, quarks' too, stays uncluttered and without unneeded explanation.

- One narrow column, about 680 px, centred in its pane as every capped column is, so names stay close to controls with no empty half.
- One-line row (name and control) with one short quiet effect line underneath; a self-evident name stands alone.
- Group headings use `SettingsCard` titles, with an icon where the group has one. Rows of different owners share one card with quiet labels, never a second heading. Accent marks chosen or pressed, and nothing repeats the page name.
- Many choices use a menu rather than a wall of tiles, each shown as itself and previewed on pointer or arrow navigation.

## Code

- **A call lives in what outlasts its change.** `useCall` ends on unmount, so a row that disappears on success (deleted, archived, moved) unmounts before the answer arrives and loses its success callback. Put the call in the list and hand each row its action (`templates/quark/ui/index.tsx`).
- **Styles.** Shell CSS lives in `src/renderer/styles/`, imported in order by `src/renderer/index.css`; quark CSS lives in its package. Durations, easings, shadows, hover and press tints and the focus ring come from `src/renderer/styles/tokens.css`, never a literal. Inline `style={{}}` holds per-instance values only; hover and focus live in CSS. Never end a selector in a bare tag after `+` or `~` (`span + span`); name parts by class.
- **Streamed answers.** Memoise parts redrawn per batch on their own inputs (announcements by text, code lines by tokens). Measure stream cost at phone width under eight times CPU throttling with an earlier answer in the same window.
- **No wait without a sign of it.** Wherever a person waits (start, connection, window opening, slow press, send before first word, return from background), show a waiting state in place within a blink of the press: never a still screen, never a word standing unchanged for seconds, and a press never looks like nothing. Measure press to first visible change on a real phone. Text waits use `ListState tone="loading"` (`WaitingLine`, `src/ui/waiting.tsx`) with Matter's stepping dots instead of a spinner wherever the line or the thing's shape will do, following `useShownWait` (`src/ui/shown-wait.ts`): show after 400 ms, stay at least 400 ms, keep its room meanwhile so nothing jumps, and replace immediately when data arrives. Pass `atOnce` for a press's own wait (its control gone) or a continuation of a visible line; the delay is for waits nobody pressed (page or list reads). Test via `tests/waiting-lines.ts`, never only for words. Wait phrases end in "…"; in `WaitingLine` the dots take its place.
