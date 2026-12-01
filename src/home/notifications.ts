import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import type { Unsaved } from "./file.ts";
import { type HomeFiles, held, opened } from "./home-files.ts";

const FILE = "notifications.json";
const answersSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)),
  Schema.Boolean,
);
type Answers = Readonly<Record<string, boolean>>;

/** `notifications.json` couldn't be read as Matter started: no quark has an
 * answer, and none is saved over it. */
export class NotificationAnswersUnreadable extends matterFailure<NotificationAnswersUnreadable>()(
  "NOTIFICATION_ANSWERS_UNREADABLE",
  {
    message:
      "Matter can't read which quarks may notify you, so each asks again and it won't save over them.",
    agentGuidance:
      "notifications.json can only be edited or restored with Matter stopped: tell the person.",
  },
) {}

/**
 * Whether each quark may notify the person, as they answered when its first
 * notification asked, or as its switch in Settings left it; a quark never
 * asked has no answer. Main is the one owner. A missing file means nobody was
 * asked. An answer holds once it is written.
 */
export class NotificationAnswers extends Context.Service<
  NotificationAnswers,
  {
    /** Each quark's answer, by installation. */
    readonly current: Effect.Effect<Answers>;
    readonly set: (
      installation: string,
      allowed: boolean,
    ) => Effect.Effect<void, Unsaved | NotificationAnswersUnreadable>;
    /** Collects answers belonging to removed installations. Over a file
     * Matter couldn't read there are none to collect. */
    readonly collect: (
      installed: (installation: string) => boolean,
    ) => Effect.Effect<void, Unsaved | NotificationAnswersUnreadable>;
  }
>()("@matter/NotificationAnswers") {
  static readonly layer: Layer.Layer<NotificationAnswers, never, HomeFiles> = Layer.effect(
    NotificationAnswers,
    Effect.gen(function* () {
      const read = yield* opened(
        FILE,
        answersSchema,
        {},
        () => new NotificationAnswersUnreadable(),
      );
      const answers = yield* held<
        Answers,
        typeof answersSchema.Type,
        NotificationAnswersUnreadable
      >(FILE, answersSchema, read.value, (answers) => answers, read.refused);
      return {
        current: answers.current,
        set: Effect.fn("NotificationAnswers.set")((installation, allowed) =>
          Effect.asVoid(
            answers.change((now) =>
              Effect.succeed(Option.some({ ...now, [installation]: allowed })),
            ),
          ),
        ),
        collect: Effect.fn("NotificationAnswers.collect")((installed) =>
          answers.change((now) => {
            const kept = Object.entries(now).filter(([id]) => installed(id));
            return Effect.succeed(
              kept.length === Object.keys(now).length
                ? Option.none()
                : Option.some(Object.fromEntries(kept)),
            );
          }),
        ),
      };
    }),
  );
}
