// The oldest web view Matter's page runs in, and what the page says below it.
// Read by the page's first chunk before anything else of it loads, so this
// file imports nothing. Its one owner in the docs: `docs/architecture/shell.md`,
// "The web views Matter's page runs in".

/** The lowest versions that have all the page needs: Chrome 118 and Safari
 * 17.4, where CSS `@scope` arrived, which every quark's stylesheet is wrapped
 * in (`src/sdk/build/style-scope.ts`): below it a quark draws with no styles
 * at all. The one function newer than these is given where missing
 * (`standard-gaps.ts`). */
const FLOOR = { chrome: 118, safari: [17, 4] } as const;

/** What the page says in place of itself below the floor. */
export interface BelowFloor {
  readonly code: "MATTER_WEB_VIEW_TOO_OLD";
  readonly message: string;
  readonly guidance: string;
}

const below = (guidance: string): BelowFloor => ({
  code: "MATTER_WEB_VIEW_TOO_OLD",
  message: "Matter can't run here yet",
  guidance,
});

/** Whether this page lacks what the floor's versions all have and the page
 * calls or draws with: the functions newer than its old floor, and CSS
 * `@scope`, which every quark's stylesheet is wrapped in. */
const lacksWhatThePageNeeds = (): boolean =>
  typeof (AbortSignal as { any?: unknown }).any !== "function" ||
  typeof (Object as { groupBy?: unknown }).groupBy !== "function" ||
  typeof (Map as { groupBy?: unknown }).groupBy !== "function" ||
  !("CSSScopeRule" in globalThis);

/**
 * Whether the browser or web view `userAgent` names is below the floor, and
 * then what to update, with the version found: Android's System WebView, an
 * iPhone's or iPad's system (whose web view is its Safari), Chrome, or
 * Safari. Any other engine, or one whose version can't be read, is checked
 * for what the page needs (`lacks`), and told to update when it lacks any.
 */
export function belowFloor(
  userAgent: string,
  lacks: () => boolean = lacksWhatThePageNeeds,
): BelowFloor | null {
  const ios = /(iPhone|iPad|iPod).* OS (\d+)_(\d+)/.exec(userAgent);
  if (ios) {
    const found = [Number(ios[2]), Number(ios[3])] as const;
    return older(found, FLOOR.safari)
      ? below(
          `Update iOS in Settings → General → Software Update: this ${ios[1]} has iOS ${found.join(".")}, and Matter needs ${FLOOR.safari.join(".")}.`,
        )
      : null;
  }
  const chrome = /(?:Chrome|Chromium)\/(\d+)\./.exec(userAgent);
  if (chrome) {
    const found = Number(chrome[1]);
    if (found >= FLOOR.chrome) return null;
    return /Android/.test(userAgent) && /; wv\)/.test(userAgent)
      ? below(
          `Update Android System WebView in the Play Store: this phone has version ${found}, and Matter needs ${FLOOR.chrome}.`,
        )
      : below(
          `Update this browser: it is version ${found}, and Matter needs Chrome ${FLOOR.chrome}.`,
        );
  }
  const safari = /Version\/(\d+)\.(\d+).*Safari\//.exec(userAgent);
  if (safari) {
    const found = [Number(safari[1]), Number(safari[2])] as const;
    return older(found, FLOOR.safari)
      ? below(
          `Update Safari: it is version ${found.join(".")}, and Matter needs ${FLOOR.safari.join(".")}.`,
        )
      : null;
  }
  return lacks() ? below("Update this browser: it is older than Matter needs.") : null;
}

const older = (found: readonly [number, number], floor: readonly number[]) =>
  found[0] < (floor[0] ?? 0) || (found[0] === floor[0] && found[1] < (floor[1] ?? 0));
