// The first open's intro, drawn by its own director and renderer at any moment, for checking
// it frame by frame (scripts/intro-frames.mjs serves it). ?at=<seconds from the name being given>
// holds it there, the particles stepped up to it (none: the word, waiting); ?play plays on from
// there; ?typed=<text> has typed that on the first screen; ?name=<text> is the name given (Ada
// unless given, none if empty); ?theme=<id> paints it in a theme Matter ships; ?still shows the
// card that stands in for it where it can't play.
// window.introReady says when the frame is drawn. Light themes read true only in Matter: a
// headless Chromium doesn't dim the sky under the intro's light.
import "../../src/renderer/index.css";
import { createRoot } from "react-dom/client";
import { applyAppearance } from "../../src/renderer/appearance.ts";
import { markNow } from "../../src/renderer/clock.ts";
import { streamInks } from "../../src/renderer/nucleus-streams.ts";
import { DARK, IntroDirector } from "../../src/renderer/onboarding/intro/director.ts";
import { IntroStill } from "../../src/renderer/onboarding/intro/IntroStill.tsx";
import { ASK, LINE, TITLE } from "../../src/renderer/onboarding/intro/timeline.ts";
import {
  DEFAULT_APPEARANCE,
  parsePalette,
  type ThemePalette,
  type ThemeRecord,
  themeVariables,
} from "../../src/sdk/appearance.ts";

const files = import.meta.glob(
  ["../../src/themes/*/colors.toml", "../../quarks/appearance/themes/*/colors.toml"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;
const themes = Object.entries(files).map(([path, text]): ThemeRecord => {
  const id = path.split("/").at(-2) ?? "theme";
  return { id, name: id, source: "built-in", palette: parsePalette(text) };
});
const query = new URLSearchParams(location.search);
const theme = themes.find((each) => each.id === (query.get("theme") ?? "tokyo-night"));
if (!theme || !themes[0]) throw new Error("No such theme");
const at = query.has("at") ? Number(query.get("at")) : null;
const root = document.documentElement;
document.body.style.margin = "0";
await applyAppearance(root, [themes[0], ...themes.slice(1)], {
  ...DEFAULT_APPEARANCE,
  theme: theme.id,
});

if (query.has("still")) showStill();
else await playIntro(theme.palette, at);

/** The card that stands in for the intro, as the flow hangs it from the galaxy (Onboarding.tsx). */
function showStill() {
  const card = document.createElement("section");
  card.className = "onboarding-card matter-glass";
  card.style.top = "80px";
  document.body.append(card);
  createRoot(card).render(<IntroStill onNext={() => {}} />);
  setTimeout(() => Object.assign(window, { introReady: true }), 800);
}

/** The intro, held at `at` seconds (or playing from it), as Intro.tsx lays it out. */
async function playIntro(palette: ThemePalette, at: number | null) {
  const holder = document.getElementById("intro") as HTMLElement;
  // Matter's window paints its backdrop on its root, under the intro (app-shell.css)
  holder.className = "app-root";
  holder.innerHTML = `
    <div class="intro-dim" style="opacity:${DARK}"></div>
    <div class="intro-stage"></div>
    <div class="intro-title"><h1>${TITLE}</h1><p class="intro-line">${at === null ? ASK : LINE}</p><div class="intro-way"></div></div>`;
  const dim = holder.querySelector<HTMLElement>(".intro-dim");
  const word = holder.querySelector("h1");
  const line = holder.querySelector(".intro-line");
  // the intro plays in the dark whatever the theme, so it takes its inks as a dark theme would (App.tsx)
  const night = { ...palette, mode: "dark" as const };
  const variables = themeVariables(night);
  const inks = streamInks(night, {
    warn: variables["--matter-warn"] ?? "#e0af68",
    danger: variables["--matter-danger"] ?? "#f7768e",
  });
  const font = getComputedStyle(root).getPropertyValue("--matter-font-display") || "sans-serif";
  await document.fonts.load(`600 40px ${font}`);
  const intro = new IntroDirector(inks, palette, font, () => ({
    word: word?.getBoundingClientRect() ?? null,
    line: line?.getBoundingClientRect() ?? null,
  }));
  const canvas = document.createElement("canvas");
  canvas.className = "intro-canvas";
  intro.attach(canvas);
  holder.querySelector(".intro-stage")?.append(canvas);
  const name = query.get("name") ?? "Ada";
  const typed = query.get("typed");
  const begun = markNow();
  let drawn = 0;
  let readied = false;
  let held = at;
  // A step forward at a time from any moment, for checking that nothing jumps.
  Object.assign(window, {
    seek: (to: number) => {
      held = to;
      drawn = 0;
      Object.assign(window, { introReady: false });
    },
  });
  const frame = () => {
    requestAnimationFrame(frame);
    // as the intro: its word shows once its shaders are ready
    if (intro.prepare({ page: false })) return;
    if (!readied) {
      readied = true;
      intro.show("");
      if (typed !== null) intro.typed(typed);
      if (at !== null) {
        intro.typed(name);
        intro.named(name);
        intro.hold(at);
      }
    }
    if (held !== null && !query.has("play")) intro.hold(held);
    const { dim: dark } = intro.draw();
    if (dim) dim.style.opacity = String(dark);
    drawn += 1;
    if (drawn >= 2 && (held !== null || begun + 3 < markNow()))
      Object.assign(window, { introReady: true });
  };
  requestAnimationFrame(frame);
}
