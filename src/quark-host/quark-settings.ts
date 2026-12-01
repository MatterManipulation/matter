import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as Stream from "effect/Stream";
import type { Implementation, QuarkDefinition } from "../sdk/backend/quark.ts";
import { type Settings, State } from "../sdk/backend/services.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { NotListed } from "../sdk/failures.ts";
import { matterService } from "../sdk/service.ts";
import { type SettingRef, settingsService } from "../sdk/settings.ts";
import { projectedState, watchedOf } from "./quark-state.ts";

/** A schema's own message, without Effect's generated diagnosis. A row
 * without one says in plain words that it can't take the value. */
const settingMessages = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: (issue) => SchemaIssue.defaultCheckHook(issue) ?? "",
  leafHook: (issue) => {
    const annotations = "annotations" in issue ? issue.annotations : issue.ast.annotations;
    const message = annotations?.message;
    return typeof message === "string" ? message : "";
  },
});

class SettingValueInvalid extends matterFailure<SettingValueInvalid>()("INVALID_INPUT", {
  fields: { title: Schema.String, reason: Schema.optionalKey(Schema.String) },
  unsent: ["title", "reason"],
  message: ({ title, reason }) => (reason ? `${title}: ${reason}` : `${title} can't be that.`),
}) {}

/** Invalid values from an older definition read as defaults, but remain in
 * the file until the person sets or resets that key. Only overrides are
 * saved: a value set back to its default is removed, as Reset removes it, so
 * a default an update changes reaches whoever never chose another. */
export const quarkSettings = Effect.fn("Settings.start")(function* (definition: QuarkDefinition) {
  const service = settingsService(definition.settings);
  const refs = Object.values(definition.settings).filter(
    (ref): ref is SettingRef<unknown> => ref.kind === "setting",
  );
  const storeRef = matterService("settings-store", {
    values: Schema.Record(Schema.String, Schema.Json),
  }).values;
  const store = service
    ? yield* State.stored(storeRef, {
        file: "settings.json",
        initial: {},
      })
    : undefined;
  const handles = new Map<SettingRef<unknown>, object>();
  const handlers: Record<string, unknown> = {};
  for (const ref of refs) {
    const handle = projectedState(store as object, (snapshot) => {
      const value = (snapshot as Record<string, unknown>)[ref.key];
      return Schema.is(ref.spec.schema)(value) ? value : ref.spec.default;
    });
    handles.set(ref, handle);
    handlers[ref.key] = handle;
  }
  const listed = (ref: SettingRef<unknown>) => {
    const handle = handles.get(ref);
    return handle
      ? Effect.succeed(handle)
      : Effect.fail(new NotListed({ field: "settings", key: ref.key }));
  };
  const changes = (handle: object) =>
    Stream.callback<unknown>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const watched = watchedOf(handle);
          if (!watched) throw new TypeError("Missing setting state");
          const subscription = watched.watch((ops) => {
            for (const op of ops) if (op[0] === "r") Queue.offerUnsafe(queue, op[1]);
          });
          Queue.offerUnsafe(queue, subscription.snapshot);
          return subscription.stop;
        }),
        (stop) => Effect.sync(stop),
      ),
    );
  const settings: typeof Settings.Service = {
    get: Effect.fn("Settings.get")(function* (ref) {
      const handle = yield* listed(ref);
      const watched = watchedOf(handle);
      if (!watched) throw new TypeError("Missing setting state");
      return watched.snapshot;
    }),
    changes: (ref) => Stream.unwrap(Effect.map(listed(ref), changes)),
  };
  if (service && store) {
    handlers.set = Effect.fn("Settings.set")(function* ({
      key,
      value,
    }: {
      key: string;
      value: unknown;
    }) {
      const ref = refs.find((ref) => ref.key === key);
      if (!ref) return yield* new NotListed({ field: "settings", key });
      const checked = Schema.decodeUnknownResult(Schema.toType(ref.spec.schema))(value);
      if (Result.isFailure(checked)) {
        const reason = settingMessages(checked.failure.issue)
          .issues.map(({ message }) => message)
          .filter(Boolean)
          .join("; ");
        return yield* new SettingValueInvalid({
          title: ref.spec.row.title,
          reason: reason || undefined,
        });
      }
      yield* store.change((draft) => {
        if (value === ref.spec.default) delete draft[key];
        else draft[key] = value as typeof Schema.Json.Type;
      });
    });
    handlers.reset = Effect.fn("Settings.reset")(function* ({ key }: { key: string }) {
      yield* store.change((draft) => {
        delete draft[key];
      });
    });
  }
  return {
    settings,
    implementation: service
      ? ({ service, handlers } as unknown as Implementation<typeof service, never>)
      : undefined,
  };
});
