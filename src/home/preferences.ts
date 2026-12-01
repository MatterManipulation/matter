import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { type Listeners, listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemOf, problemText } from "../sdk/errors.ts";
import {
  type AgentPreferences as AgentChosen,
  type Preferences as AnyChosen,
  type PreferenceKey,
  type PreferencesSnapshot,
  type PreferenceValue,
  preference,
  sparsePreferences,
  type ViewPreferences as ViewChosen,
} from "../sdk/preferences.ts";
import { agentPreferencesSchema, viewPreferencesSchema } from "../sdk/preferences-schema.ts";
import type { Stored, Unsaved } from "./file.ts";
import { Home } from "./home.ts";
import { HomeFiles } from "./home-files.ts";

/** The view's half: how the person reads and drives Matter in this computer's window. */
const VIEW_FILE = "view-preferences.json";
/** The computer's half: what its agents start and carry on with. An older
 * Matter's one `preferences.json` is left where it is and never read: both
 * halves start from their defaults once. */
const AGENT_FILE = "agent-preferences.json";

/** What this computer's agents start and carry on with, for the agent
 * process; a missing file is every default. Main holds them in
 * `AgentPreferences`. */
export const loadAgentPreferences = Effect.fn("loadAgentPreferences")((home: string) =>
  HomeFiles.use((files) =>
    Effect.map(
      files.readFile(join(home, AGENT_FILE), agentPreferencesSchema),
      (chosen): AgentChosen => sparsePreferences(chosen ?? {}),
    ),
  ),
);

/** Matter can't read the person's settings, so it won't write over them. */
class PreferencesUnreadable extends matterFailure<PreferencesUnreadable>()(
  "PREFERENCES_UNREADABLE",
  { message: "Matter can't read your settings, so it won't save over them." },
) {}
/** The defaults go only over a file that can't be read. */
class PreferencesReadable extends matterFailure<PreferencesReadable>()("PREFERENCES_READABLE", {
  message: "Matter can read your settings now.",
}) {}
class PreferencesNotRestored extends matterFailure<PreferencesNotRestored>()(
  "PREFERENCES_NOT_RESTORED",
  { fields: { report: Schema.String }, message: "Matter couldn't put your settings back" },
) {}

/** Main's one copy of one half of the preferences (`ViewPreferences`,
 * `AgentPreferences`). */
export interface PreferencesStore<P extends AnyChosen> {
  readonly snapshot: Effect.Effect<PreferencesSnapshot<P>>;
  readonly heard: Listeners<PreferencesSnapshot<P>>["heard"];
  readonly value: <Key extends keyof P & PreferenceKey>(
    key: Key,
  ) => Effect.Effect<PreferenceValue<Key>>;
  /** Saves what differs from the defaults. */
  readonly save: (preferences: P) => Effect.Effect<void, PreferencesUnreadable | Unsaved>;
  readonly restoreDefaults: Effect.Effect<
    PreferencesSnapshot<P>,
    PreferencesReadable | PreferencesNotRestored
  >;
}

/**
 * One half of the preferences, read once at start from `file`. While the
 * file can't be read, Matter acts as it does before anyone chose (`value`), a
 * save is refused so the person's file stays as it is, and `restoreDefaults`,
 * which the person picks, removes it: no file is every default, so nothing
 * of the one that couldn't be read (its mode, say) outlives it.
 */
const store = <P extends AnyChosen>(file: string, schema: Stored<P>) =>
  Effect.gen(function* () {
    const home = yield* Home;
    const files = yield* HomeFiles;
    const read = yield* files.read(file, schema).pipe(
      Effect.map(
        (chosen): PreferencesSnapshot<P> => ({
          ok: true,
          preferences: sparsePreferences(chosen ?? ({} as P)),
        }),
      ),
      Effect.catch((unreadable) =>
        Effect.as(Effect.logWarning(`${file} couldn't be read: ${unreadable.report}`), {
          ok: false,
          problem: problemOf(unreadable),
        } satisfies PreferencesSnapshot<P>),
      ),
    );
    // Its own lock orders the changes; each is kept once it is on disk.
    const snapshot = yield* Ref.make<PreferencesSnapshot<P>>(read);
    const lane = yield* Semaphore.make(1);
    const kept = listeners<PreferencesSnapshot<P>>();
    yield* Effect.addFinalizer(() => lane.withPermit(Effect.void));
    const change = <E>(
      write: (now: PreferencesSnapshot<P>) => Effect.Effect<PreferencesSnapshot<P>, E>,
    ) =>
      lane
        .withPermit(
          Effect.gen(function* () {
            const next = yield* write(yield* Ref.get(snapshot));
            yield* Ref.set(snapshot, next);
            yield* kept.tell(next);
            return next;
          }),
        )
        .pipe(Effect.uninterruptible);
    return {
      snapshot: Ref.get(snapshot),
      heard: kept.heard,
      value: (key) =>
        Effect.map(Ref.get(snapshot), (now) =>
          preference(now.ok ? now.preferences : ({} as P), key),
        ),
      save: Effect.fn("Preferences.save")((chosen: P) =>
        Effect.asVoid(
          change(
            Effect.fnUntraced(function* (now) {
              if (!now.ok) return yield* new PreferencesUnreadable();
              const preferences = sparsePreferences(chosen);
              yield* files.write(file, schema, preferences);
              return { ok: true, preferences } satisfies PreferencesSnapshot<P>;
            }),
          ),
        ),
      ),
      // Only over a file that can't be read: what the person chose is saved one by one.
      restoreDefaults: change(
        Effect.fnUntraced(function* (now) {
          if (now.ok) return yield* new PreferencesReadable();
          const path = join(home.path, file);
          yield* Effect.tryPromise({
            try: () => rm(path, { force: true }),
            catch: (error) =>
              new PreferencesNotRestored({ report: `${path}: ${problemText(error)}` }),
          });
          return { ok: true, preferences: {} as P } satisfies PreferencesSnapshot<P>;
        }),
      ).pipe(Effect.withSpan("Preferences.restoreDefaults")),
    } satisfies PreferencesStore<P>;
  });

/** The view's half of the preferences, as this computer's window keeps it. */
export class ViewPreferences extends Context.Service<
  ViewPreferences,
  PreferencesStore<ViewChosen>
>()("@matter/ViewPreferences") {
  static readonly layer: Layer.Layer<ViewPreferences, never, Home | HomeFiles> = Layer.effect(
    ViewPreferences,
    store(VIEW_FILE, viewPreferencesSchema),
  );
}

/** The computer's half of the preferences, which its agents read. */
export class AgentPreferences extends Context.Service<
  AgentPreferences,
  PreferencesStore<AgentChosen>
>()("@matter/AgentPreferences") {
  static readonly layer: Layer.Layer<AgentPreferences, never, Home | HomeFiles> = Layer.effect(
    AgentPreferences,
    store(AGENT_FILE, agentPreferencesSchema),
  );
}
