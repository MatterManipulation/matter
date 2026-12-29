import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { Listeners } from "../listeners.ts";
import { FIRST_OPEN, type Onboarding as Progress } from "../sdk/onboarding.ts";
import { onboardingSchema } from "../sdk/onboarding-schema.ts";
import { type Unsaved, writeStored } from "./file.ts";
import { type HomeFiles, held, opened } from "./home-files.ts";

const FILE = "onboarding.json";

/**
 * Where the person is in the first open. A
 * missing file is a first open; one that can't be read is too, and stays on
 * disk as it is until the first open's next step is saved over it.
 */
export class Onboarding extends Context.Service<
  Onboarding,
  {
    readonly current: Effect.Effect<Progress>;
    readonly heard: Listeners<Progress>["heard"];
    readonly save: (progress: Progress) => Effect.Effect<void, Unsaved>;
  }
>()("@matter/Onboarding") {
  static readonly layer: Layer.Layer<Onboarding, never, HomeFiles> = Layer.effect(
    Onboarding,
    Effect.gen(function* () {
      const { value } = yield* opened(FILE, onboardingSchema, FIRST_OPEN, () => undefined);
      const progress = yield* held(FILE, onboardingSchema, value, (progress) => progress);
      return {
        current: progress.current,
        heard: progress.heard,
        save: Effect.fn("Onboarding.save")((next) =>
          Effect.asVoid(progress.change(() => Effect.succeed(Option.some(next)))),
        ),
      };
    }),
  );
}

/** Writes the first open's progress into a home no Matter runs on, as the
 * kit's command does for a home it just made. */
export const saveOnboarding = (home: string, progress: Progress): Effect.Effect<void, Unsaved> =>
  writeStored(join(home, FILE), onboardingSchema, progress);
