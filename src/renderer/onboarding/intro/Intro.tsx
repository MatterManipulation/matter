import { useAtomValue } from "@effect/atom-react/Hooks";
import { Button, TextField } from "@matter/ui";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ThemePalette } from "../../../sdk/appearance.ts";
import { PERSON_LIMITS } from "../../../sdk/person.ts";
import type { StreamInks } from "../../nucleus-streams.ts";
import { lettersOf } from "../../particles/ink.ts";
import { useComputerId } from "../../shell/connection.tsx";
import { onboardingAtom } from "../../shell/onboarding.ts";
import { personAtom } from "../../shell/person.ts";
import { firstOpenTrial } from "../first-open-trial.ts";
import { CONTEXT_FRAMES, DARK, IntroDirector } from "./director.ts";
import {
  ASK,
  LINE,
  PICK_WAIT,
  pickLine,
  spokenAt,
  T,
  TITLE,
  TITLE_FORMS,
  TOUR,
} from "./timeline.ts";

/** Whether this window can play the intro: motion isn't reduced, and it
 * knows WebGL2. Otherwise the first open shows it still (IntroStill). Its GPU
 * may not be ready at the first paint, so the intro itself waits for a context. */
export function canPlayIntro(): boolean {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  return typeof WebGL2RenderingContext !== "undefined";
}

/** How often it draws while it only waits for the person to begin (`IntroDirector.waiting`), just
 * under 60 frames a second's gap. */
const WAITING_MS = 15;
/** The most letters they can write at the end, which fit across a window. */
const WRITTEN_LETTERS = 24;
/** How long what the person wrote at the end takes to settle back before the first card drops. */
const LETTING_GO_MS = 700;

/** Where a card lies, as it comes to rest: not where its drop has it now. */
const restingRect = (card: HTMLElement) =>
  new DOMRect(card.offsetLeft, card.offsetTop, card.offsetWidth, card.offsetHeight);

/** A theme colour, `#rrggbb`, in linear light. */
const rgb = (color: string) => {
  const value = Number.parseInt(color.slice(1), 16);
  const linear = (part: number) => (part / 255) ** 2.2;
  return [linear((value >> 16) & 255), linear((value >> 8) & 255), linear(value & 255)] as const;
};
/** How the particles look lying on a theme's own sky. */
const cardLook = (palette: ThemePalette) => ({
  ink: rgb(palette.accent),
  glint: rgb(palette.mode === "light" ? palette.magenta : palette.cyan),
  darkening: palette.mode === "light",
});

type Stage = "asking" | "picking" | "story" | "ending";

/**
 * The first open, as particles. The word "Matter" gathers and asks what to call the person; what
 * they type reshapes it into their name, and they pick one of its particles. The view moves in on
 * it until it is one point of light: that's a quark. The view draws back out of the cloud a star
 * forms in, and the star's life plays on to a galaxy of theirs, which flies home to the title bar;
 * what is left writes "Matter" and "Yours to shape", which wait, and take whatever they type. The
 * particles stay, lying across the window under each card, until the first open ends.
 *
 * It says when the galaxy in the title bar should take over (`onHandOff`), when the first card drops
 * (`onCard`), and when it is over (`onEnd`).
 */
export function Intro({
  inks,
  palette,
  markWidth,
  home,
  onName,
  onHandOff,
  onCard,
  onEnd,
}: {
  inks: StreamInks;
  /** The theme, whose colours its nebulae glow in, and the particles on the cards as it changes. */
  palette: ThemePalette;
  /** The galaxy's width at rest in the title bar. */
  markWidth: number;
  /** Where the galaxy's middle is on the page: the particles go home there at the end. */
  home: { x: number; y: number };
  /** What the person is called, if they said. */
  onName(name: string): void;
  onHandOff(): void;
  onCard(): void;
  onEnd(): void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const spoken = useRef<HTMLParagraphElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLHeadingElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const [formed, setFormed] = useState(false);
  const [now, setNow] = useState<Stage>("asking");
  const computer = useComputerId();
  const { step } = useAtomValue(onboardingAtom(computer));
  const { name } = useAtomValue(personAtom(computer));
  const [said, setSaid] = useState(name ?? "");
  const shadow = useRef<HTMLDivElement>(null);
  const tellHandOff = useEffectEvent(onHandOff);
  const tellCard = useEffectEvent(onCard);
  const tellEnd = useEffectEvent(onEnd);
  // Its colours for the story are the theme's as it starts; the first open has no other yet.
  const firstInks = useRef(inks);
  const firstPalette = useRef(palette);
  const firstName = useRef(name ?? "");
  // The mark it flies home to may change size while it plays: it follows, without starting over.
  const firstMarkWidth = useRef(markWidth);
  const director = useRef<IntroDirector | null>(null);
  const skipNow = useRef<() => void>(() => {});
  const goOn = useRef<() => void>(() => {});
  const stageNow = useRef<Stage>("asking");
  stageNow.current = now;
  useEffect(() => director.current?.setMarkWidth(markWidth), [markWidth]);

  useEffect(() => {
    const holder = stage.current;
    if (!holder) return;
    const font =
      getComputedStyle(document.documentElement).getPropertyValue("--matter-font-display") ||
      "sans-serif";
    const intro = new IntroDirector(
      firstInks.current,
      firstPalette.current,
      firstMarkWidth.current,
      font,
      () => ({
        word: word.current?.getBoundingClientRect() ?? null,
        line: line.current?.getBoundingClientRect() ?? null,
      }),
    );
    director.current = intro;
    const trial = firstOpenTrial();
    let frame = 0;
    let alive = true;
    const said = { formed: false, handOff: false, card: false, end: false, ending: false };
    const say = (beat: keyof typeof said, run: () => void) => {
      if (said[beat]) return;
      said[beat] = true;
      run();
    };
    // A resize lays the bodies out again once, at the next frame, however many events it sends.
    let laidOut = true;
    const step = (stamp?: number) => {
      // a context lost and not given back goes on as where there was none
      if (intro.withoutContext()) return giveUp();
      // The word shows once its shaders are ready and all the story draws has been drawn once (or a
      // second on, the rest drawn beside it), so the story's moments aren't lost to the GPU
      // meeting something new.
      const preparing = intro.prepare(trial);
      // The page composites the mark only while the blank canvas multiplies the sky: never once
      // the word may show, however the preparing ended (its second's wait included).
      holder.toggleAttribute("data-darkening", preparing?.darkening === true);
      if (preparing) return;
      intro.show(firstName.current);
      if (intro.titleTime() >= TITLE_FORMS) say("formed", () => setFormed(true));
      if (!laidOut) {
        intro.layout();
        laidOut = true;
      }
      // the story's time, and the tour's within it
      const t = intro.elapsed();
      const tour = t - TOUR;
      const {
        dim: dark,
        hole,
        darkening,
      } = intro.draw(stamp === undefined ? undefined : stamp / 1000);
      holder.toggleAttribute("data-darkening", darkening);
      if (dim.current) dim.current.style.opacity = String(dark);
      const disc = shadow.current;
      if (disc) {
        disc.style.opacity = hole ? String(hole.alpha) : "0";
        if (hole)
          disc.style.transform = `translate(${hole.x - hole.radius}px, ${hole.y - hole.radius}px) scale(${hole.radius / 100})`;
      }
      const words = t < 0 ? "" : spokenAt(t);
      if (spoken.current && t >= 0 && spoken.current.textContent !== words)
        spoken.current.textContent = words;
      if (tour >= T.rise + T.riseFor - T.handOff) say("handOff", tellHandOff);
      // its last frame drawn empty, it ends
      if (intro.gone()) say("end", tellEnd);
      if (tour >= T.next)
        say("ending", () => {
          stageNow.current = "ending";
          setNow("ending");
        });
    };
    const fail = () => {
      say("handOff", tellHandOff);
      say("end", tellEnd);
    };
    const giveUp = () => {
      alive = false;
      cancelAnimationFrame(frame);
      fail();
    };
    const run = (stamp?: number) => {
      try {
        step(stamp);
      } catch (cause) {
        console.error("The intro couldn't play:", cause);
        giveUp();
      }
    };
    // The particles are never still, so it draws until the first open ends.
    let drawnAt = 0;
    const draw = (stamp: number) => {
      if (!alive) return;
      frame = requestAnimationFrame(draw);
      if (intro.waiting(trial.everyFrame) && stamp - drawnAt < WAITING_MS) return;
      drawnAt = stamp;
      run(stamp);
    };
    // A canvas whose context can't be had yet is left for a fresh one next frame.
    let tries = 0;
    const attach = () => {
      if (!alive) return;
      const canvas = document.createElement("canvas");
      canvas.className = "intro-canvas";
      try {
        intro.attach(canvas);
      } catch {
        tries += 1;
        if (tries < CONTEXT_FRAMES) frame = requestAnimationFrame(attach);
        else fail();
        return;
      }
      holder.append(canvas);
      frame = requestAnimationFrame(draw);
    };
    // The words are set in the display font: it must be there before they are measured.
    // A font that won't load leaves them in the one it falls back to.
    void document.fonts.load(`600 40px ${font}`).then(attach, attach);
    const resize = () => {
      laidOut = false;
    };
    skipNow.current = () => {
      intro.skip();
      say("handOff", tellHandOff);
      say("card", tellCard);
    };
    goOn.current = () => {
      intro.letGo();
      window.setTimeout(() => say("card", tellCard), LETTING_GO_MS);
    };
    const moved = (event: PointerEvent) => {
      intro.pointAt({ x: event.clientX, y: event.clientY }, stageNow.current === "picking");
    };
    const left = () => {
      intro.pointAt(null, false);
    };
    window.addEventListener("pointermove", moved);
    document.documentElement.addEventListener("pointerleave", left);
    window.addEventListener("resize", resize);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", moved);
      document.documentElement.removeEventListener("pointerleave", left);
      window.removeEventListener("resize", resize);
      intro.dispose();
      holder.replaceChildren();
      director.current = null;
    };
  }, []);

  // What they type reshapes the word, from the first key.
  useEffect(() => {
    director.current?.typed(said);
  }, [said]);

  // Told to pick, it waits a while, then picks for them.
  const pick = (spot: { x: number; y: number } | null) => {
    if (stageNow.current !== "picking") return;
    stageNow.current = "story";
    director.current?.pick(spot);
    setNow("story");
  };
  const pickForThem = useEffectEvent(() => pick(null));
  useEffect(() => {
    if (now !== "picking") return;
    const timer = window.setTimeout(() => pickForThem(), PICK_WAIT * 1000);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Enter" && !event.repeat) pickForThem();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", key);
    };
  }, [now]);

  // At the end, and only there, what they type reshapes the word, in a field of its own that nothing
  // shows but the word: so a dead key, AltGr, a paste or an input method all work as anywhere.
  const onCards = step !== "intro";
  const landed = useRef(false);
  const [letting, setLetting] = useState(false);
  const [written, setWritten] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (now !== "ending" || onCards) return;
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.key === "Tab" || event.key === "Enter") return;
      if (document.activeElement !== field.current) field.current?.focus();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [now, onCards]);

  // The theme's colours, as the first card lands; where the galaxy is as it ends.
  const paletteNow = useEffectEvent(() => palette);
  const homeNow = useEffectEvent(() => home);
  // Once the first card has come, the particles lie across the window, under it as anywhere.
  useEffect(() => {
    if (!onCards) return;
    if (step === "done") {
      // they go home into the galaxy, and the intro ends with its last frame empty (`gone`)
      director.current?.leave(homeNow());
      return;
    }
    if (landed.current) return;
    const frame = requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(".onboarding-card");
      if (!card) return;
      director.current?.toCards(restingRect(card), cardLook(paletteNow()));
      landed.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [onCards, step]);
  // On the cards, they take the theme's colours as it changes.
  useEffect(() => {
    if (!onCards) return;
    director.current?.cardLook(cardLook(palette));
  }, [onCards, palette]);

  const asking = now === "asking" && !onCards;
  const ending = now === "ending" && !onCards;
  const finishing = letting || onCards;
  return (
    <>
      <div ref={dim} className="intro-dim" style={{ opacity: DARK }} />
      <div ref={shadow} className="intro-shadow" />
      <div ref={stage} />
      <p ref={spoken} className="intro-spoken" aria-live="polite" />
      {now === "picking" && !onCards && (
        <button
          type="button"
          className="intro-pick"
          aria-label={pickLine(said.trim())}
          onClick={(event) => pick({ x: event.clientX, y: event.clientY })}
        />
      )}
      {/* The words are drawn in particles where these set them; the words themselves are for reading aloud. */}
      <div className="intro-title" data-hidden={now === "story" || finishing ? "" : undefined}>
        <h1 ref={word}>{TITLE}</h1>
        <p ref={line} className="intro-line">
          {now === "ending" ? LINE : ASK}
        </p>
        <div className="intro-way">
          {formed && now !== "ending" && (
            <form
              className="intro-ask"
              data-gone={asking ? undefined : ""}
              onSubmit={(event) => {
                event.preventDefault();
                if (!asking) return;
                const given = said.trim();
                if (given) onName(given);
                director.current?.named(given);
                stageNow.current = "picking";
                setNow("picking");
              }}
            >
              <TextField
                aria-label={ASK}
                value={said}
                maxLength={PERSON_LIMITS.name}
                placeholder="Your name"
                autoComplete="given-name"
                autoFocus
                disabled={!asking}
                onChange={(event) => setSaid(event.target.value)}
              />
              <Button type="submit" variant="primary" disabled={!asking}>
                Next
              </Button>
            </form>
          )}
          {now === "ending" && (
            <form
              className="intro-end"
              onSubmit={(event) => {
                event.preventDefault();
                if (letting) return;
                setLetting(true);
                goOn.current();
              }}
            >
              <TextField
                ref={field}
                className="intro-end-field"
                aria-label="Write anything here, in particles"
                value={written}
                autoFocus
                tabIndex={ending ? 0 : -1}
                onChange={(event) => {
                  const kept = lettersOf(event.target.value).slice(0, WRITTEN_LETTERS).join("");
                  setWritten(kept);
                  if (!letting) director.current?.typed(kept);
                }}
              />
              <Button type="submit" variant="primary" disabled={letting}>
                Next
              </Button>
            </form>
          )}
        </div>
      </div>
      <button
        type="button"
        className="intro-skip matter-glass"
        data-gone={now === "ending" || finishing ? "" : undefined}
        disabled={now === "ending" || finishing}
        onClick={() => {
          const given = said.trim();
          if (given) onName(given);
          setLetting(true);
          skipNow.current();
        }}
      >
        Skip
      </button>
    </>
  );
}
