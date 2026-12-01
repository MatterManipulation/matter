import type { DesktopBridge } from "../sdk/desktop.ts";
import { GLUON_LIMITS, type GluonAddress, type GluonState, gluonKey } from "../sdk/gluons.ts";
import { type Problem, problemText } from "../sdk/problems.ts";

/** A gluon's state as Matter's page has it: main's, or why main doesn't watch it. */
export type PageGluonState = GluonState | { type: "unwatched"; problem: Problem };

/**
 * The gluons Matter's page shows, which main watches for it: each one shown
 * anywhere on the page, once however many places show it, and its state as
 * main last said, null until its owner answers. Main hears the whole set
 * once per change, after the page's changes of the moment. One main doesn't
 * watch, its watch refused, shows unwatched with why until a watch of it goes through.
 */
export class PageGluons {
  private shown = new Map<string, { gluon: GluonAddress; places: number }>();
  private states = new Map<string, PageGluonState | null>();
  /** What main watches, as the last watch that went through named it. */
  private watching = new Set<string>();
  private listeners = new Set<() => void>();
  private telling = false;
  /** Numbers each watch asked, so only the latest one's outcome counts. */
  private asked = 0;

  constructor(private bridge: Pick<DesktopBridge["gluons"], "watch" | "onChange">) {}

  /** Hears main's changes until the answer is called. */
  connect(): () => void {
    return this.bridge.onChange((changes) => {
      for (const { gluon, state } of changes) {
        const key = gluonKey(gluon);
        if (!this.shown.has(key)) continue;
        this.states.set(key, state);
      }
      this.changed();
    });
  }
  /** Shows `gluon` in one more place, until the answer is called. */
  show(gluon: GluonAddress): () => void {
    const key = gluonKey(gluon);
    const shown = this.shown.get(key) ?? { gluon, places: 0 };
    shown.places += 1;
    this.shown.set(key, shown);
    if (shown.places === 1) this.tell();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      shown.places -= 1;
      if (shown.places) return;
      this.shown.delete(key);
      this.tell();
    };
  }
  /** What main last said of `gluon`, or why it doesn't watch it: null while
   * its owner hasn't answered. */
  state = (gluon: GluonAddress): PageGluonState | null => this.states.get(gluonKey(gluon)) ?? null;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private changed() {
    for (const listener of [...this.listeners]) listener();
  }
  private tell() {
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      this.telling = false;
      // A state goes only with main's watch: one hidden and shown again
      // meanwhile keeps it, since main, told the same, says nothing new of it.
      for (const key of this.states.keys()) if (!this.shown.has(key)) this.states.delete(key);
      const shown = [...this.shown.values()].map(({ gluon }) => gluon);
      const asked = ++this.asked;
      // Main refuses a watch past the cap, which bounds one request: past it,
      // main keeps only what it watches that still shows, so what went out of
      // view stops, and each new one shows why.
      const over = shown.length > GLUON_LIMITS.watches;
      const gluons = over ? shown.filter((gluon) => this.watching.has(gluonKey(gluon))) : shown;
      if (over) this.refuse(WATCHES_FULL);
      this.bridge.watch(gluons).then(
        () => {
          if (asked !== this.asked) return;
          if (over) this.watching = new Set(gluons.map(gluonKey));
          else this.watched(gluons);
        },
        (error: unknown) => asked === this.asked && this.refuse(watchFailed(error)),
      );
    });
  }
  /** Main watches `gluons`: those unwatched open again, until main says. */
  private watched(gluons: readonly GluonAddress[]) {
    this.watching = new Set(gluons.map(gluonKey));
    const unwatched = [...this.states].filter(([, state]) => state?.type === "unwatched");
    if (!unwatched.length) return;
    for (const [key] of unwatched) this.states.delete(key);
    this.changed();
  }
  /** Main watches no other gluons than before: those shown that it doesn't
   * are unwatched, with `problem`. */
  private refuse(problem: Problem) {
    for (const key of this.shown.keys())
      if (!this.watching.has(key)) this.states.set(key, { type: "unwatched", problem });
    this.changed();
  }
}

const WATCHES_FULL: Problem = {
  code: "GLUON_WATCHES_FULL",
  message: `Matter's windows show more than ${GLUON_LIMITS.watches} gluons at once.`,
  guidance: "Close windows or fold lists you aren't reading: these open once fewer show.",
};
const watchFailed = (error: unknown): Problem => ({
  code: "GLUON_WATCH_FAILED",
  message: `Matter couldn't watch it: ${problemText(error)}`,
  guidance: "Close what shows it and open it again.",
});
