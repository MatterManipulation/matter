import * as Schema from "effect/Schema";
// Not in `pages.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
import { COLOR_ROLES, type ColorRole } from "./appearance.ts";
import { PAGE_HTML_LIMIT, PAGE_TITLE_MAX, PAGE_WIDTH } from "./pages.ts";

/** The theme's variables an agent colours and sets type with, named in full. */
const PAGE_COLOURS = [
  "--matter-text",
  "--matter-text-secondary",
  "--matter-text-faint",
  "--matter-accent",
  "--matter-on-accent",
  "--matter-raised",
  "--matter-sunken",
  "--matter-border",
  "--matter-border-subtle",
  "--matter-ok",
  "--matter-warn",
  "--matter-danger",
] as const satisfies readonly ColorRole[];

export const pageInputSchema = Schema.Struct({
  html: Schema.String.check(Schema.isBetweenCodePoints(1, PAGE_HTML_LIMIT)).annotate({
    description: `One self-contained HTML document: styles, scripts, fonts and images inline (data: URLs). It stands in your reply on the conversation's background, ${PAGE_WIDTH} px wide (about 360 in a narrow pane): fluid widths; no page background, outer card, border, banner title or side padding. A box needing its own ground: 16 px padding, var(--matter-radius). A chart: a fixed px height. The content sets the height: no vh, no height: 100% on html or body. Colours: ${PAGE_COLOURS.join(", ")}, --matter-hue-1 to --matter-hue-6. Fonts: --matter-font, --matter-font-mono.`,
  }),
  title: Schema.optionalKey(
    Schema.Trim.check(Schema.isBetweenCodePoints(1, PAGE_TITLE_MAX)),
  ).annotate({ description: "Its name, under it when opened full size." }),
});
const color = Schema.String.check(Schema.isPattern(/^[\w\s#(),.%/-]{1,128}$/));
export const pageThemeSchema = Schema.Struct({
  ...(Object.fromEntries(COLOR_ROLES.map((role) => [role, color])) as Record<
    ColorRole,
    typeof color
  >),
  "color-scheme": Schema.Literals(["light", "dark"]),
});
export type PageTheme = typeof pageThemeSchema.Type;
