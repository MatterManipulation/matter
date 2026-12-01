import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Listeners } from "../listeners.ts";
import { NOBODY, type Person as Said } from "../sdk/person.ts";
import { personSchema } from "../sdk/person-schema.ts";
import { fileFailure, STRICT, type Unsaved } from "./file.ts";
import { HomeFiles, held } from "./home-files.ts";

const FILE = "person.json";
const said = Schema.optional(Schema.String.check(Schema.isMinLength(1)));
const formatSchema = Schema.Struct({
  name: said,
  work: said,
  codes: Schema.optional(Schema.Boolean),
});
const toFormat = ({ name, work, codes }: Said): typeof formatSchema.Type => ({
  ...(name === undefined ? {} : { name }),
  ...(work === undefined ? {} : { work }),
  ...(codes === undefined ? {} : { codes }),
});

/**
 * Who the person said they are, which every agent hears; a missing file
 * means nothing said yet. One that can't be read stays on disk as it is, and
 * agents hear nothing about the person until they say it again.
 */
export class Person extends Context.Service<
  Person,
  {
    readonly current: Effect.Effect<Said>;
    readonly heard: Listeners<Said>["heard"];
    /** Answers what was saved. */
    readonly save: (said: Said) => Effect.Effect<Said, Unsaved>;
  }
>()("@matter/Person") {
  static readonly layer: Layer.Layer<Person, never, HomeFiles> = Layer.effect(
    Person,
    Effect.gen(function* () {
      const files = yield* HomeFiles;
      const read = yield* files.read(FILE, formatSchema).pipe(
        // As the window may say it: a name past its limit isn't one Matter reads.
        Effect.flatMap((format) =>
          Schema.decodeUnknownEffect(personSchema)(format ?? NOBODY, STRICT).pipe(
            Effect.mapError((error) => fileFailure(FILE, error)),
          ),
        ),
        Effect.catch((unreadable) =>
          Effect.as(
            Effect.logWarning(`person.json couldn't be read: ${unreadable.report}`),
            NOBODY,
          ),
        ),
      );
      const person = yield* held<Said, typeof formatSchema.Type>(
        FILE,
        formatSchema,
        read,
        toFormat,
      );
      return {
        current: person.current,
        heard: person.heard,
        save: Effect.fn("Person.save")((said) =>
          Effect.as(
            person.change(() => Effect.succeed(Option.some(said))),
            said,
          ),
        ),
      };
    }),
  );
}
