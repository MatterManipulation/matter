/** What a tester can leave out of the first open, to measure it with and without on a real GPU
 * (docs/architecture/first-open.md, "Measuring it"). Before the page's own scripts run, a
 * debugger sets `window.matterFirstOpenTrial` to an object with any of these keys `false`.
 * Nothing in Matter sets it, so a person's first open always has them all. */
export interface FirstOpenTrial {
  /** Each pass the intro draws, drawn once before its word shows (`Renderer.warm`). */
  intro: boolean;
  /** The page multiplying the sky by the blank canvas before the word shows, as it does under a
   * light theme's card, and compositing the mark, unseen, beside it. */
  page: boolean;
  /** The particles drawn every frame from the story on; off, at 60 a second on the cards and at
   * the end, as before. */
  everyFrame: boolean;
}

/** The trial set for this page: all on unless a debugger turned one off. */
export function firstOpenTrial(): FirstOpenTrial {
  const set: unknown = Reflect.get(window, "matterFirstOpenTrial");
  const on = (key: keyof FirstOpenTrial) =>
    typeof set !== "object" || set === null || Reflect.get(set, key) !== false;
  return { intro: on("intro"), page: on("page"), everyFrame: on("everyFrame") };
}
