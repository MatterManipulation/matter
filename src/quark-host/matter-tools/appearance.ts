import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ON_FIELD, onComputerField } from "../../agent/subagents.ts";
import { GLASS_PRESETS } from "../../sdk/appearance.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import type { PortFailure } from "../ports.ts";
import { answeredMain, askMain, type MainSilent } from "./main-requests.ts";
import { matterTool } from "./table.ts";
import { appearanceThere, computerNamed } from "./there.ts";

const MODES = ["dark", "light"] as const;
type GlassPreset = (typeof GLASS_PRESETS)[number]["id"];
const GLASS_IDS: readonly GlassPreset[] = GLASS_PRESETS.map(({ id }) => id);

/** What an agent changes of the look, each as Settings → Appearance
 * chooses it: a background an enabled quark here offers, or none; a theme
 * here; dark or light, which takes that mode's last theme; a glass preset. */
export type LookChange = Omit<typeof lookInput.Type, typeof ON_FIELD>;

/** The look as an agent reads it: the background chosen (null for none),
 * the theme shown, its mode, and the glass's preset (`custom` while set by
 * its sliders). A read adds what Settings → Appearance offers here
 * (`choices`); a change says what became of it (`next`). */
export type LookReply = typeof lookReplySchema.Type;

const backgroundRef = Schema.Struct({ quark: Schema.String, name: Schema.String });
const lookReplySchema = Schema.Struct({
  ok: Schema.Literal(true),
  background: Schema.NullOr(backgroundRef),
  theme: Schema.String,
  mode: Schema.Literals(MODES),
  glass: Schema.String,
  choices: Schema.optionalKey(
    Schema.Struct({
      backgrounds: Schema.Array(
        Schema.Struct({ quark: Schema.String, name: Schema.String, title: Schema.String }),
      ),
      themes: Schema.Array(
        Schema.Struct({ id: Schema.String, name: Schema.String, mode: Schema.Literals(MODES) }),
      ),
      modes: Schema.Array(Schema.Literals(MODES)),
      glass: Schema.Array(Schema.String),
    }),
  ),
  next: Schema.optionalKey(Schema.String),
});

/** One read, or one write of the home. */
const LOOK_MS = 10_000;

const lookInput = Schema.Struct({
  background: Schema.optionalKey(
    Schema.NullOr(backgroundRef).annotate({ description: "As listed; null: none." }),
  ),
  theme: Schema.optionalKey(Schema.String.annotate({ description: "An id as listed." })),
  mode: Schema.optionalKey(Schema.Literals(MODES)),
  glass: Schema.optionalKey(Schema.Literals(GLASS_IDS)),
  [ON_FIELD]: onComputerField,
});

/** Matter's tool for its look, as Settings → Appearance shows and changes
 * it: each computer's own. A change applies at once, and Matter's window
 * offers the person its Undo. */
export const appearanceTools = {
  [MATTER_TOOLS.appearance]: matterTool<PortFailure | MainSilent | Schema.SchemaError>()({
    description:
      "This computer's look and what's installed to choose from. Give any of it to change it at once, as Settings → Appearance does; the person gets Undo.",
    input: lookInput,
    // No card: the person's switch is the gate, and Undo puts it back.
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    run: ({ on, ...asked }, _request, kit) =>
      Effect.gen(function* () {
        // Another computer's look is its own, read and changed there.
        const computer = yield* computerNamed(on);
        if (computer) return yield* appearanceThere(computer, asked);
        const changes = Object.keys(asked).length > 0;
        return answeredMain(
          yield* askMain(kit, LOOK_MS, lookReplySchema, (main) =>
            changes ? main.appearanceSet(asked) : main.appearance,
          ),
        );
      }),
  }),
};
