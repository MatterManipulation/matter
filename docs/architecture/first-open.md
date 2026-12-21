# The first open

Matter's first open plays the particle intro, shows one card to pick an agent, and lands the person in a working workspace. If an [engine](../glossary.md#engine) is already installed, one press of Next connects it; otherwise choosing one starts its installer and continues into Matter's conversation. Once connected, the agent greets the person once and explains what they can do.

```mermaid
stateDiagram-v2
    [*] --> intro: no onboarding.json
    intro --> agent
    agent --> done
    note right of done: Matter's agent is asked to greet
    done --> [*]
```

Only an empty home or a home in the current format reaches first open; incompatible home versions are refused earlier ([The home](home.md)). Each completed step is saved immediately so quitting resumes on the card the person left.

## Rules

- **First open owns the screen.** Windows, pending requests, install/update notices, notifications, toasts, the mark's menu, the search box, shortcuts, and the tray stay hidden and pending until first open finishes (`workspaceShows`, `src/renderer/onboarding/use-first-open.ts`).
- **One pure step order and one persistence owner.** `stepAfter` (`src/renderer/onboarding/first-open.ts`) defines the sequence (`intro` → `agent` → `done`); Later skips only the current step. `<home>/onboarding.json` is owned exclusively by `src/home/onboarding.ts`.
- **Pressed is not saved; untouched state is never sent.** With no saved engine or mode, the agent card proposes the first installed engine (`ENGINE_CHOICES`) and `PROPOSED_ACCESS` without persisting anything until Next or an explicit pick. On a replay where choices already exist, untouched values are never re-sent; Later persists nothing.
- **Serialized, answer-driven sends.** Each engine pick or Next sends at most one ordered sequence (`set-access`, then `choose`) while disabling card controls until settled. Next advances only on `applied` (staying on `queued`, `superseded`, or refusal). After `CHOICE_SLOW_MS` (8 s), Later unlocks so a stalled engine never traps the person.
- **Next needs an engine choice, not a finished install.** Choosing an uninstalled engine kicks off its installer and allows entering the workspace. While installing, the message box stays open for drafting (Send disabled with reason); only steps requiring user action (sign-in, failed install, unavailable model) block the box (`readinessOf`, `src/renderer/engine-standing.ts`).
- **One-shot greeting.** Once first open finishes and the agent is ready, `greet` runs once into an empty conversation (`greetingDue`). `greeted` is recorded before asking so a failed greeting or a person messaging first permanently spends the greeting—greeting instructions never ride along on a user turn.
- **Minimal personal info and two-file preferences.** First open asks only for a name (skipped on the still fallback); Settings → You (`<home>/person.json`) is optional and injected as one `personLine` into Matter's sessions (and outside agents' endpoint instructions). Preferences are split into two sparse files (`<home>/view-preferences.json` per device/UI and `<home>/agent-preferences.json` per computer/engine) so an unreadable half falls back to defaults and refuses overwrites (`PREFERENCES_UNREADABLE`) without affecting the other.
- **Replay restores windows without re-greeting.** Settings → Appearance → Welcome hides open windows during replay and restores them afterward; `greeted` stays spent.

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| No WebGL2, reduced motion, or lost GPU context | Still fallback card (or recovers on context restore; falls back after 1 s) | Continues through the same step order. |
| Agent choice refused or slow (>8 s) | Card stays with reason; Later unlocks after 8 s | Sends nothing further; Next retries. |
| Engine still installing after first open | Install progress with Cancel in the conversation; box accepts drafts with Send disabled | Holds typed draft until the engine is ready. |
| Install fails, or Pi is missing | Failure/host message with Try again, or Pi terminal command with Check again | Retries on press; never runs manual commands itself. |
| Greeting turn fails | Failure line in Matter's conversation | Marks `greeted` anyway and starts a fresh session on the person's next message (excluding the failed greeting from catch-up). |
| Agent card skipped | Conversation prompts to pick an engine | Greets once an engine connects to the empty conversation. |
| `onboarding.json` or `person.json` unreadable | Starts as `FIRST_OPEN` / empty profile | Logs the error; keeps corrupt `onboarding.json` until the next step writes over it. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Step order, gating, agent card, WebGL2 intro | `src/renderer/onboarding/first-open.ts`, `use-first-open.ts`, `intro/`, `src/renderer/EngineCards.tsx` |
| Engine readiness and message-box gating | `src/renderer/engine-standing.ts` |
| Onboarding, person, and split preference stores | `src/home/onboarding.ts`, `src/home/person.ts`, `src/home/preferences.ts` |
| Greeting prompt and preference schemas | `src/sdk/first-open-greeting.ts`, `src/sdk/person.ts`, `src/sdk/preferences.ts` |
