---
name: matter-theme
description: Use when the person wants a new colour theme for Matter, or wants one tuned. Covers what Matter paints with each colour and how to choose colours that read well and look good together. Not for backgrounds (matter-background).
---

# Making a theme for Matter

A theme is a `colors.toml`:
- `mode = "dark"` or `"light"`;
- the thirteen colours below, as `"#rrggbb"`.

Keys other than these are kept but unused. A theme always comes in a quark, the person's own as much as one to share: `themes/<name>/colors.toml` in a quark with no code. Start from `examples/theme` in Matter's workshop (`matter_quark_guide` gives its path), which comments each colour's job:
- copy it to a folder of your own, and change `id`, `title` and `description` in `quark.json`;
- replace its theme with yours;
- copy `examples/appearance/test/readable.test.ts` into its `test/`: it checks every theme.
Install with `matter_quark_install_folder({folder})`; its themes show as `<quark>/<name>`.

Apply it with `matter_appearance` (`theme: "<quark>/<name>"`): the person gets Undo, and can pick it in Settings → Appearance → Theme too. Look with `matter_screenshot` (no `id`).

## What Matter paints with each colour

| Key | Where it shows |
| --- | --- |
| `background` | every window's glass |
| `darker_background` | the stage behind the windows; every background paints over it, so its art is shares of your colours over this |
| `dark_background` | sunken wells (inputs, code) |
| `lighter_background` | the mark's tile on a light theme, and any ground a background lifts |
| `foreground` | text; borders and raised surfaces are it mixed into `background` |
| `bright_foreground` | strong text and titles |
| `accent` | buttons, focus, selection, links, the mark's glow |
| `green`, `yellow`, `red`, `blue` | ok, warn, danger, info |
| `cyan`, `yellow`, `green`, `magenta`, `red`, `blue` | category hues 1–6, for things with no status meaning |

Matter lifts text levels, the accent and the hues until they reach APCA Lc 60 for secondary text and Lc 45 for the rest, but never past what `foreground` reaches on `background`. So a weak `foreground` weakens everything.

A status colour counts only inside its OKLCH hue window, with chroma ≥ 0.04:
- green 100–170°;
- yellow 45–100°;
- red 345–45°;
- blue 175–290°.

Outside its window it falls back to neutral text, and the glyph alone carries the meaning.

## Choosing colours

Work in OKLCH (lightness L 0–1, chroma C, hue H°), not HSL: equal HSL lightness looks unequal, with yellow glaring and blue dim.

1. **Lightness carries contrast, not hue.** `foreground` on `background` reaches at least WCAG 4.5:1, and aim for 7. `accent` on `background` reaches at least 3:1.
2. **Never pure black or white.** Grounds take a whisper of the theme's hue, chroma 0.005–0.03. Matter's own themes step them about 0.03–0.04 L apart; under 0.02 they merge, and much over 0.06 they look like holes.
   - Dark: `darker_background` L≈0.17–0.20, `dark_background` ≈0.20–0.24, `background` ≈0.23–0.28, `lighter_background` ≈0.28–0.34.
   - Light: `background` is the lightest, ≈0.96–0.99, then `dark_background` ≈0.92–0.95, `lighter_background` ≈0.91–0.94 (a hover's step, below the window) and `darker_background` ≈0.88–0.91.
3. **Text.** `foreground` at the ground's hue and low chroma: L≈0.77–0.90 in dark mode, 0.2–0.45 in light mode. `bright_foreground` sits a step further from the ground.
4. **Accents differ by mode.**
   - Dark mode: L 0.70–0.80, C 0.06–0.14. Lighter and calmer, because saturated colour vibrates on dark.
   - Light mode: L 0.48–0.62, C 0.07–0.20.
   - Never reuse one mode's values in the other: dark-mode values look pastel on light, and light-mode values look neon on dark.
5. **Hues about 60° apart.** Use the status windows above, near red 25°, yellow 90°, green 145°, cyan 200°, blue 255°, magenta 330°. Keep them in one lightness and chroma band (±0.06 L), and let yellow sit lighter than blue.
6. **Colour-blind safe.** Make green at least 0.08 L lighter than red, or lean green toward teal and red toward orange. Never let red and green differ by hue alone.
7. **One identity.** The accent is the theme's own hue, or one of its six. Its hue also tints the grounds.
8. **Backgrounds paint from you.** Matter's pixel backgrounds mix your colours over `darker_background`. Moderate chroma keeps their mixes from going muddy or neon.

**From one hue H:**
1. Grounds at H with C≈0.015, stepped as in rule 2.
2. Text at H with C≈0.01.
3. The accent at H, by rule 4.
4. The six hues by rule 5, then widen red and green apart by rule 6.
5. Check every text colour on `background` and `lighter_background`, and nudge L until it passes.
6. Look at it in grayscale.

## Before showing the person

- The build checks every key is there; `matter-quark test` runs the copied `test/readable.test.ts`, which checks both ratios. Matter's own themes are in `examples/appearance/themes/`.
- Screenshot Matter with a window or two open over a background, in this theme. Check that text, the accent and the four statuses read at a glance, and that the whole feels like one place.
- Make it its own: compare its ground and accent in OKLCH with the installed themes', and move it if both sit near one of them. A theme made for a background is judged with that background behind it.
- Say in a sentence where its colours come from (a place, a material, an hour of the day). A theme with a story is easier to judge, and to keep.
