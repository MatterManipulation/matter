import { type ComponentType, useLayoutEffect, useMemo, useRef } from "react";
import type { ThemePalette } from "../sdk/appearance.ts";
import {
  type BackgroundClock,
  type BackgroundProps,
  type BackgroundRef,
  backgroundKey,
} from "../sdk/backgrounds.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { currentTick, onTick, TICK_MS } from "./clock.ts";
import { ContributionBoundary, QuarkScope, type Runtime } from "./quark-runtime.tsx";
import { sameSource } from "./same-source.ts";
import { useStill } from "./use-media.ts";

/** A background an enabled quark offers. `key` names it in keys and
 * controls only; `label` is how pickers name it: its title, and its quark's
 * once more than one quark offers backgrounds, unless that quark comes with
 * Matter, whose backgrounds are Matter's own, as its themes are. */
export interface BackgroundChoice {
  ref: BackgroundRef;
  key: string;
  title: string;
  label: string;
  quark: QuarkDescriptor;
}

const offers = (quark: QuarkDescriptor) =>
  quark.enabled && (quark.manifest.backgrounds?.length ?? 0) > 0;

/** Every background the enabled quarks offer, quark by quark, each in its
 * quark.json's order, and once however many computers have its quark. The
 * shell knows backgrounds only by these. */
export function backgroundChoices(quarks: readonly QuarkDescriptor[]): BackgroundChoice[] {
  const offering = quarks.filter(offers);
  const several = new Set(offering.map((quark) => quark.manifest.id)).size > 1;
  const choices = new Map<string, BackgroundChoice>();
  for (const quark of offering)
    for (const { name, title } of quark.manifest.backgrounds ?? []) {
      const ref = { quark: quark.manifest.id, name };
      const key = backgroundKey(ref);
      if (choices.has(key)) continue;
      const label =
        several && quark.source.kind !== "matter" ? `${title} · ${quark.manifest.title}` : title;
      choices.set(key, { ref, key, title, label, quark });
    }
  return [...choices.values()];
}

/** One copy that can draw: its choice, and the component of its loaded UI. */
interface DrawnCopy {
  choice: BackgroundChoice;
  Draw: ComponentType<BackgroundProps>;
}

/** How the person's background stands: none chosen; drawn by its quark's
 * UI; loading, its UI on its way or a computer that may have it not connected
 * yet; or not available. Nothing stands in for a choice that can't be drawn:
 * the stage stays plain, and Appearance says why once it isn't available. */
export type Background =
  | { kind: "none" }
  | { kind: "loading" }
  /** By the first of `copies`, every computer's that can draw now. */
  | { kind: "drawn"; copies: readonly [DrawnCopy, ...DrawnCopy[]] }
  | { kind: "unavailable"; ref: BackgroundRef };

/** What a background's component threw, while the UI that drew it is loaded. */
interface BackgroundFailure {
  error: string;
  ui: object;
}

/** What each copy of a background last threw, by `copyKey`. */
export type BackgroundFailures = ReadonlyMap<string, BackgroundFailure>;

/** One computer's copy of a background: each fails on its own. */
export const copyKey = ({ key, quark }: BackgroundChoice) => `${quark.installation} ${key}`;

/** The backgrounds the person can pick from, how any one stands, and where
 * one that threw is reported, wherever it was drawn. */
export interface BackgroundCatalogue {
  choices: readonly BackgroundChoice[];
  of(ref: BackgroundRef | null): Background;
  report(choice: BackgroundChoice, error: Error): void;
}

/** The catalogue for `quarks`, with what each background threw and `report`,
 * which hears the next. Of several computers' copies of one, the first in
 * `quarks` that can draw does. `awaited`: a computer not connected may have
 * one that no quark here offers. */
export function backgroundCatalogue(
  quarks: readonly QuarkDescriptor[],
  runtimes: Readonly<Record<string, Runtime | undefined>>,
  failures: BackgroundFailures,
  report: (choice: BackgroundChoice, error: Error) => void,
  awaited = false,
): BackgroundCatalogue {
  return {
    choices: backgroundChoices(quarks),
    of: (ref) => backgroundOf(ref, quarks, runtimes, failures, awaited),
    report,
  };
}

/** The chosen background's standing: each copy's in turn, the first drawn. */
function backgroundOf(
  ref: BackgroundRef | null,
  quarks: readonly QuarkDescriptor[],
  runtimes: Readonly<Record<string, Runtime | undefined>>,
  failures: BackgroundFailures,
  awaited: boolean,
): Background {
  if (ref === null) return { kind: "none" };
  const key = backgroundKey(ref);
  const copies = quarks
    .filter((quark) => quark.manifest.id === ref.quark)
    .flatMap((quark) => backgroundChoices([quark]).filter((choice) => choice.key === key));
  const standings = copies.map((choice) => copyOf(choice, runtimes, failures));
  const [first, ...rest] = standings.filter((copy) => typeof copy === "object");
  if (first) return { kind: "drawn", copies: [first, ...rest] };
  return standings.includes("loading") || (copies.length === 0 && awaited)
    ? { kind: "loading" }
    : { kind: "unavailable", ref };
}

/** One copy's standing. */
function copyOf(
  choice: BackgroundChoice,
  runtimes: Readonly<Record<string, Runtime | undefined>>,
  failures: BackgroundFailures,
): DrawnCopy | "loading" | "failed" {
  const { ref, quark } = choice;
  const runtime = runtimes[quark.installation];
  if (quark.error || runtime?.phase === "error") return "failed";
  // Only while the UI that threw is loaded: a new one draws again.
  const failed = failures.get(copyKey(choice));
  if (failed && failed.ui === runtime?.ui) return "failed";
  const Draw = runtime?.ui?.module.default.backgrounds?.[ref.name];
  return Draw ? { choice, Draw } : "loading";
}

/** The background drawn, in its quark's scope, so its styles reach it; a
 * throw, as it renders or on a later step of the clock, takes it down to the
 * plain stage and reports to `onError`. While `covered`, nothing of the stage
 * shows and its clock doesn't step. */
export function BackgroundLayer({
  background,
  onError,
  ...stage
}: {
  background: Background;
  palette: ThemePalette;
  viewport: { width: number; height: number };
  titleRow: { left: number; right: number };
  compact: boolean;
  covered: boolean;
  onError?: (choice: BackgroundChoice, error: Error) => void;
}) {
  const kept = useRef<DrawnCopy | null>(null);
  const copies = background.kind === "drawn" ? background.copies : [];
  const [first] = copies;
  // Another computer's copy of the same source goes on with what the last one
  // painted, so nothing on the stage is drawn anew, while the last one can
  // still draw: its quark and its loaded UI are the page's, and it hasn't failed.
  const was = kept.current;
  const keeps =
    first !== undefined &&
    was !== null &&
    was.choice.key === first.choice.key &&
    was.choice.quark.installation !== first.choice.quark.installation &&
    sameSource(was.choice.quark, first.choice.quark) &&
    copies.some(
      ({ choice, Draw }) =>
        Draw === was.Draw && choice.quark.installation === was.choice.quark.installation,
    );
  const code = keeps ? was : (first ?? null);
  useLayoutEffect(() => {
    kept.current = code;
  }, [code]);
  if (!code) return null;
  const { choice } = code;
  const failed = (error: Error) => onError?.(choice, error);
  return (
    <ContributionBoundary
      key={copyKey(choice)}
      quark={choice.quark.installation}
      title={choice.title}
      fallback={null}
      onError={failed}
    >
      <QuarkScope quark={choice.quark} className="matter-backdrop">
        <Drawn Draw={code.Draw} {...stage} onError={failed} />
      </QuarkScope>
    </ContributionBoundary>
  );
}

/** Matter's clock as one background steps on it: never under reduced motion
 * (`still`), whatever it asks, and not while the stage is covered, whose
 * first step is the one due as it shows again. A step that throws ends its
 * listener and reports it, and the clock's other listeners step on. */
function stageClock(still: boolean, report: (error: Error) => void) {
  type Listener = Parameters<BackgroundClock["subscribe"]>[0];
  const listeners = new Set<Listener>();
  let covered = false;
  let off: (() => void) | undefined;
  const step = (tick: number) => {
    for (const listener of [...listeners])
      try {
        listener(tick);
      } catch (error) {
        listeners.delete(listener);
        sync();
        report(error instanceof Error ? error : new Error(String(error)));
      }
  };
  const sync = () => {
    const wanted = listeners.size > 0 && !covered;
    if (wanted) off ??= onTick(step);
    else {
      off?.();
      off = undefined;
    }
  };
  const clock: BackgroundClock = {
    ms: TICK_MS,
    now: currentTick,
    subscribe: (listener) => {
      if (still) return () => {};
      // One entry a call, so a listener given twice ends once each.
      const entry: Listener = (tick) => listener(tick);
      listeners.add(entry);
      sync();
      return () => {
        listeners.delete(entry);
        sync();
      };
    },
  };
  const cover = (next: boolean) => {
    const shows = covered && !next;
    covered = next;
    sync();
    if (shows) step(currentTick());
  };
  return { clock, cover };
}

/** One background on Matter's clock (`stageClock`). */
function Drawn({
  Draw,
  covered,
  onError,
  ...stage
}: {
  Draw: ComponentType<BackgroundProps>;
  palette: ThemePalette;
  viewport: { width: number; height: number };
  titleRow: { left: number; right: number };
  compact: boolean;
  covered: boolean;
  onError: (error: Error) => void;
}) {
  const still = useStill();
  // Read at a step, so a parent's new callback or object needs no new clock;
  // the boundary's key mounts a new one for another background.
  const report = useRef(onError);
  report.current = onError;
  const { clock, cover } = useMemo(
    () => stageClock(still, (error) => report.current(error)),
    [still],
  );
  useLayoutEffect(() => cover(covered), [cover, covered]);
  return <Draw {...stage} still={still} clock={clock} />;
}
