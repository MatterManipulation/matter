# UI

Any window, control or text a person sees, in Matter or a quark.

- **The bar.** Aim past the best product people know for the task. Verify in a dev Matter across dark and light themes, narrow and wide windows, phone width, every state (empty, waiting, failed, long content) and what an agent's tool call leaves in a conversation. Matter's phone app meets the same bar.
- **Design judgment.** Keep screens calm and uncluttered, with clear hierarchy and every agent's state visible at a glance. Put contextual actions in place (menus, popovers) instead of settings or extra windows. Previewing or hovering changes nothing until the person commits.

## Words

- **Plain user language.** State what happened and what the person can do next. Keep error codes, raw tool output, stack traces, file paths and developer jargon ("kit", "manifest") off screen; send raw detail in failure reports for logs and agents. Keep familiar domain terms ("context", "MCP", "upstream") plus Matter's own (`quark`, `gluon`).
- **Brief and clear.** Say each fact once, where the choice happens. Use plain verb-object labels ("Rename thread", "Generate name"), define unfamiliar terms in place, and avoid colliding with existing surface names.
- **Guided set-up.** When the person must act outside Matter (sign in, create a token, set up a network), explain what is needed and how, offer the agent for the rest, and never ask again once set up.

## Layout, craft and phone

- **Matter's design system.** Build from `@matter/ui` (`src/ui`) and `src/ui/icons.tsx`. Read colours, motion, shadows, tints and focus rings from `src/renderer/styles/tokens.css` instead of literals, and add new form-control primitives to Biome's `noLabelWithoutControl.inputComponents`. Let content lead on quiet surfaces with minimal framing, semantic accent and status colours, and zero layout jump as data arrives.
- **Hold up in every state.** Wrap or truncate long names with full text on hover; avoid sideways scroll, clipped text with spare room, and hover controls that shift rows. List every quark with its switch instead of hiding it. Omit placeholders for absent optional content, give every control a unique accessible name, and restore focus when overlays close. Growing lists need instant search, plus a type filter when entries have types.
- **Phone and touch.** Let width drive layout (`isCompact`) and pointer capability drive touch rules, never platform checks. On coarse pointers, keep targets at least 40 px (44 px menu rows) and fields at 16 px (prevents browser zoom), disable Return-to-send (`enterSends`), and show hover-only actions at rest or on tap under `hover: none`. Nothing requires a long press. Use `dvh` instead of `vh`, respect `env(safe-area-inset-*)`, and register overlays on the Escape stack (`useEscapeToClose`, `held` while active) so phone Back closes them (`touch.css`, `compact.css`).
- **Motion.** Keep animations smooth while active and free at rest; stop them when hidden and under `prefers-reduced-motion`.

## Implementation traps

- **`useCall` unmount trap.** `useCall` cancels on unmount, so a row that disappears on success (delete, archive, move) unmounts before its callback runs. Host the call in the parent list and pass each row its action (`templates/quark/ui/index.tsx`).
- **Live waiting feedback.** Never leave a press dead or a screen frozen. Show waiting state in place promptly, disable dependent actions until initial status loads, and show live progress on slow work. Use `ListState tone="loading"` (`WaitingLine`, `src/ui/waiting.tsx`) with `useShownWait` (`src/ui/shown-wait.ts`) to prevent flicker and layout jump; test waiting flows via `tests/waiting-lines.ts`.
- **Streamed answers.** Memoise parts redrawn per batch on their own inputs (announcements by text, code lines by tokens). Measure stream cost at phone width under 8x CPU throttling with a prior answer in the window.
- **Styles.** Put shell CSS in `src/renderer/styles/` (imported in order by `src/renderer/index.css`) and quark CSS in its package. Use inline `style={{}}` for per-instance values only; keep hover and focus in CSS and select parts by class instead of bare sibling tags (`span + span`).
