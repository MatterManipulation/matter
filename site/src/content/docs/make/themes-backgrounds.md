---
title: Themes and backgrounds
summary: Add colour themes or draw a background that follows the person's theme.
---

People choose both in **Settings → Appearance**, or find them by name in [Search](/docs/use/desktop#search-matter). Appearance, the quark Matter ships them in, is a full example: its source is in `workshop/examples/appearance` in [Matter's folder](/docs/use/data).

## Add a theme

A quark of only themes runs no code. It needs a `quark.json` and one `themes/<name>/colors.toml` per theme. The `theme` example's `themes/dusk/colors.toml`:

```toml
# A theme: its folder's name is its name, and it joins Appearance as <quark id>/<name>.
mode = "dark"

# The windows, what is set into them (fields, code), and the desktop behind them.
background = "#1b2033"
dark_background = "#151a2b"
darker_background = "#0e1220"
# Only lightens the tile of Matter's mark in a light theme.
lighter_background = "#2a3150"

# Text, and a brighter text for titles. Matter uses the text colour as given.
foreground = "#c9d1ea"
bright_foreground = "#e6ebfa"

# Primary buttons and what is chosen.
accent = "#8aa4ff"

# Success, warning, error and information. Cyan and magenta also tell categories
# apart. Matter adjusts each one so it reads on the background.
green = "#9ad19a"
yellow = "#e8c97a"
red = "#ef8f9a"
blue = "#8aa4ff"
cyan = "#86d0d6"
magenta = "#d39ae8"
```

![The thirteen colours of colors.toml become every colour role Matter paints windows with](figure:theme-roles)

- The build checks each theme. Matter makes every surface, border and level of text from these colours ([Colour roles](/docs/reference/colour-roles)).
- Themes show in the picker while the quark is turned on and installed without a failure. Folder names become titles: `tokyo-night` reads **Tokyo Night**.
- To check they read well, copy Appearance's `test/readable.test.ts` into your `test/`. Agents read its `matter-theme` skill before they make one.

## Backgrounds

A background is a React component the UI draws behind the windows. It needs no window and no backend.

1. Name each in `quark.json`, in the picker's order. Appearance's:

   ```json
   "backgrounds": [
     {
       "name": "space",
       "title": "Space"
     },
     {
       "name": "sky",
       "title": "Sky"
     },
     {
       "name": "solar-system",
       "title": "Solar system"
     }
   ],
   ```

2. Draw each by that name. Its `ui/index.tsx`:

   ```tsx
   import { defineUi } from "@matter/sdk/window";
   import { Sky } from "./Sky.tsx";
   import { SolarSystem } from "./SolarSystem.tsx";
   import { Space } from "./Space.tsx";
   import "./styles.css";

   export default defineUi({ backgrounds: { space: Space, sky: Sky, "solar-system": SolarSystem } });
   ```

The names must match, or the UI doesn't load and the **Overview** says so. Each component gets `BackgroundProps`:

| Prop | Holds |
| --- | --- |
| `palette` | The theme's colours |
| `viewport` | The area's `width` and `height`, in CSS pixels |
| `titleRow` | The top row's room clear of the window's buttons |
| `compact` | Matter shows one window under one row, as on a phone |
| `still` | The person asked for reduced motion |
| `clock` | Matter's animation clock: `ms` between steps, `now()` and `subscribe(listener)` |

## Keep it still when nothing happens

The clock steps at most eight times a second, and not while Matter's window is hidden. Never run a frame loop of your own.

- Paint what never changes once per palette and size.
- On each step, redraw only what moved.
- While `still`, paint one frame and stop.

Appearance's `ui/Sky.tsx` does all three.

## Draw in Matter's pixel style

`pixelArt` from `@matter/ui` is what Matter's own backgrounds use:

| Function | Does |
| --- | --- |
| `tinter(palette)` | Mixes shares of the theme's colours over its darkest ground |
| `threshold`, `ramp` | Dither between colours |
| `seeded`, `valueNoise`, `hash` | Variety that comes out the same every time |
| `paint` | Puts the pixels on a canvas |

Appearance's `matter-background` skill sets out the house style.

While a background can't draw (loading, its quark stopped, a failure), Matter shows the theme's plain background colour. If the chosen one is gone, **Settings → Appearance** says **The background you chose isn't available.**
