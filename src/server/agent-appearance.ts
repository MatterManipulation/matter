import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Permissions } from "../home/permissions.ts";
import type { LookChange, LookReply } from "../quark-host/matter-tools/appearance.ts";
import {
  type Appearance,
  CHANGE_LOOK,
  GLASS_PRESETS,
  glassPreset,
  resolveTheme,
  type Themes,
} from "../sdk/appearance.ts";
import type { BackgroundRef } from "../sdk/backgrounds.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { withMode, withTheme } from "../sdk/look-choices.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import type { Looks } from "./themes.ts";

/** The person turned "Change Matter's look" off. */
class LookChangeOff extends matterFailure<LookChangeOff>()("LOOK_CHANGE_OFF", {
  message: "The person turned off agents changing Matter's look.",
  guidance: `Ask them to turn “${CHANGE_LOOK.title}” on in Settings → Allowed actions, or to choose in Settings → Appearance.`,
}) {}

/** The look saved couldn't be read: a change would write over it. */
class LookUnreadable extends matterFailure<LookUnreadable>()("LOOK_UNREADABLE", {
  message: "Matter can't read the person's appearance, so it changes nothing.",
  guidance: "They choose again in Settings → Appearance, which saves over it.",
}) {}

class UnknownBackground extends matterFailure<UnknownBackground>()("UNKNOWN_BACKGROUND", {
  fields: { background: Schema.String, installed: Schema.String },
  unsent: ["installed"],
  message: ({ background, installed }) =>
    `No background ${background} is installed here. ${installed}`,
  agentGuidance: `Choose one ${MATTER_TOOLS.appearance} lists, or null for none.`,
}) {}

class UnknownTheme extends matterFailure<UnknownTheme>()("UNKNOWN_THEME", {
  fields: { theme: Schema.String, installed: Schema.String },
  unsent: ["installed"],
  message: ({ theme, installed }) =>
    `No theme ${theme} is installed here. Installed: ${installed}.`,
  agentGuidance: `Choose one by its id, as ${MATTER_TOOLS.appearance} lists it.`,
}) {}

class ThemeModeMismatch extends matterFailure<ThemeModeMismatch>()("THEME_MODE_MISMATCH", {
  fields: { theme: Schema.String, mode: Schema.String },
  message: ({ theme, mode }) => `${theme} isn't a ${mode} theme.`,
  agentGuidance: "Leave mode out with a theme: the theme says its mode.",
}) {}

/** A background as an agent chooses it, with its title. */
interface Offered extends BackgroundRef {
  readonly title: string;
}

/** The backgrounds the enabled quarks here offer, each quark's in its
 * quark.json's order, as Settings → Appearance lists them. */
const offeredBy = (quarks: readonly QuarkDescriptor[]): Offered[] =>
  quarks
    .filter((quark) => quark.enabled)
    .flatMap(({ manifest }) =>
      (manifest.backgrounds ?? []).map(({ name, title }) => ({ quark: manifest.id, name, title })),
    );

/** The backgrounds offered, in words, a quark's after its ID. */
const installedWords = (offered: readonly Offered[]) => {
  const quarks = [...new Set(offered.map(({ quark }) => quark))];
  return quarks.length === 0
    ? "None is."
    : `Installed: ${quarks
        .map(
          (quark) =>
            `${quark}'s ${offered
              .filter((each) => each.quark === quark)
              .map(({ name }) => name)
              .join(", ")}`,
        )
        .join("; ")}.`;
};

/** `now` with `change` made of it, refused for anything Settings couldn't choose. */
const changed = (
  now: Appearance,
  change: LookChange,
  themes: Themes,
  offered: readonly Offered[],
) =>
  Effect.gen(function* () {
    const theme =
      change.theme === undefined ? undefined : themes.find(({ id }) => id === change.theme);
    if (change.theme !== undefined && !theme)
      return yield* new UnknownTheme({
        theme: change.theme,
        installed: themes.map(({ id }) => id).join(", "),
      });
    if (theme && change.mode !== undefined && theme.palette.mode !== change.mode)
      return yield* new ThemeModeMismatch({ theme: theme.name, mode: change.mode });
    const shown = resolveTheme({ themes }, now.theme).theme.palette.mode;
    // The mode it is in already keeps its theme, as Settings' own press does.
    const themed = theme
      ? withTheme(now, themes, theme.id)
      : change.mode !== undefined && change.mode !== shown
        ? withMode(now, themes, change.mode)
        : now;
    const asked = change.background;
    const background = asked
      ? offered.find(({ quark, name }) => quark === asked.quark && name === asked.name)
      : undefined;
    if (asked && !background)
      return yield* new UnknownBackground({
        background: `${asked.name} of ${asked.quark}`,
        installed: installedWords(offered),
      });
    const glass = GLASS_PRESETS.find(({ id }) => id === change.glass)?.glass;
    return {
      ...themed,
      ...(asked === undefined
        ? {}
        : { backdrop: background ? { quark: background.quark, name: background.name } : null }),
      ...(glass ? { glass: { ...glass } } : {}),
    } satisfies Appearance;
  });

/** The look as an agent reads it, the theme as it is shown. */
const lookOf = (look: Appearance, themes: Themes): LookReply => {
  const { theme } = resolveTheme({ themes }, look.theme);
  return {
    ok: true,
    background: look.backdrop,
    theme: theme.id,
    mode: theme.palette.mode,
    glass: glassPreset(look.glass)?.id ?? "custom",
  };
};

/**
 * An agent's `matter_appearance`: Settings → Appearance's background, theme,
 * mode and glass, read with what it offers here, and changed at once while
 * the person allows it (`changeLook`). A change is made of the look as it
 * is saved when its turn comes, so the look before it is exact, and that is
 * `told` to the person's windows, whose Undo saves it again.
 */
export const agentAppearance = ({
  looks,
  quarks,
  switches,
  told,
}: {
  looks: Pick<Looks["Service"], "painted" | "change">;
  /** The quarks installed here, as the window is told them. */
  quarks: Effect.Effect<readonly QuarkDescriptor[]>;
  switches: Pick<Permissions["Service"], "current">;
  told: (before: Appearance) => void;
}) => ({
  read: Effect.gen(function* () {
    const { appearance, themes } = yield* looks.painted;
    return {
      ...lookOf(appearance, themes),
      choices: {
        backgrounds: offeredBy(yield* quarks),
        themes: themes.map(({ id, name, palette }) => ({ id, name, mode: palette.mode })),
        modes: ["dark", "light"],
        glass: GLASS_PRESETS.map(({ id }) => id),
      },
    } satisfies LookReply;
  }),
  set: Effect.fn("AgentAppearance.set")(function* (change: LookChange) {
    const { themes } = yield* looks.painted;
    const offered = offeredBy(yield* quarks);
    // Asked as its turn comes: a switch turned off before then holds.
    const made = yield* looks.change((saved) =>
      Effect.gen(function* () {
        if ((yield* switches.current).changeLook === false) return yield* new LookChangeOff();
        if (saved.unread) return yield* new LookUnreadable();
        const next = yield* changed(saved.appearance, change, themes, offered);
        return isDeepStrictEqual(next, saved.appearance) ? Option.none() : Option.some(next);
      }),
    );
    if (Option.isNone(made))
      return {
        ...lookOf((yield* looks.painted).appearance, themes),
        next: "It was so already: nothing changed.",
      } satisfies LookReply;
    told(made.value.before);
    return {
      ...lookOf(made.value.after, themes),
      next: "Changed. Matter's window offers the person Undo.",
    } satisfies LookReply;
  }),
});
