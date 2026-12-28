import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { problemText } from "../sdk/errors.ts";
import type { SaidNeed } from "../sdk/setup.ts";
import { SecretRequests, unthrown } from "./ports.ts";
import { QuarkLogs } from "./quark-log.ts";
import { QuarkStates } from "./quark-states.ts";

/**
 * What each quark needs set up: what main's store says it lacks (a required
 * secret unset), which outlives its runs, and what its running process says
 * it still needs, which goes with that process. A quark's descriptor shows
 * both, main's first. Reads of the store are by installation, and the latest
 * wins: a newer read interrupts the one before, which never publishes.
 */
export class SetupNeeds extends Context.Service<
  SetupNeeds,
  {
    /** Reads again what main's store says `identity` needs, and publishes it
     * once read, unless a newer read took its place or the quark changed. */
    readonly refresh: (identity: QuarkIdentity) => Effect.Effect<void>;
    /** Changes a quark's descriptor; a field patched to undefined goes. Its
     * `setup` is what its process says, joined to what the store says. */
    readonly patch: (id: string, patch: Partial<QuarkDescriptor>) => Effect.Effect<void>;
  }
>()("@matter/SetupNeeds") {
  static readonly layer: Layer.Layer<SetupNeeds, never, QuarkStates | QuarkLogs | SecretRequests> =
    Layer.effect(
      SetupNeeds,
      Effect.gen(function* () {
        const states = yield* QuarkStates;
        const logs = yield* QuarkLogs;
        const secrets = yield* SecretRequests;
        /** By installation: needs derived from main's store, independent of the quark's run. */
        const derived = yield* Ref.make<ReadonlyMap<string, readonly SaidNeed[]>>(new Map());
        /** By quark ID: what its process last said. */
        const said = yield* Ref.make<ReadonlyMap<string, readonly SaidNeed[]>>(new Map());
        const reads = yield* FiberMap.make<string>();
        const patch = (id: string, given: Partial<QuarkDescriptor>) =>
          Effect.gen(function* () {
            let change = given;
            if ("setup" in change) {
              yield* Ref.update(said, (all) => new Map(all).set(id, change.setup ?? []));
              const quark = (yield* Ref.get(states.installed)).find(
                (each) => each.manifest.id === id,
              );
              const needs = [
                ...(quark ? ((yield* Ref.get(derived)).get(quark.installation) ?? []) : []),
                ...(change.setup ?? []),
              ];
              change = { ...change, setup: needs.length ? needs : undefined };
            }
            yield* states.update((state) => ({
              ...state,
              quarks: state.quarks.map((quark) => {
                if (quark.manifest.id !== id) return quark;
                const next: Record<string, unknown> = { ...quark, ...change };
                for (const [field, value] of Object.entries(change))
                  if (value === undefined) delete next[field];
                return next as unknown as QuarkDescriptor;
              }),
            }));
          });
        /** One read of the store for `identity`'s quark, as installed now. */
        const read = (identity: QuarkIdentity) =>
          Effect.gen(function* () {
            const quark = (yield* Ref.get(states.installed)).find(
              (each) =>
                each.installation === identity.installation && each.revision === identity.revision,
            );
            if (!quark) return;
            const needs: SaidNeed[] = [];
            const savedSecretRows: string[] = [];
            for (const row of quark.manifest.settingRows ?? []) {
              if (row.kind !== "secret" || !row.secret) continue;
              const present = yield* secrets
                .request(identity, { action: "get", key: row.secret })
                .pipe(
                  Effect.map((value) => ({ present: Boolean(value) })),
                  Effect.catch((error) =>
                    Effect.as(
                      logs.write(identity.id, "warn", UNREADABLE, problemText(unthrown(error))),
                      { present: false, detail: UNREADABLE },
                    ),
                  ),
                );
              if (present.present) savedSecretRows.push(row.key);
              else if (row.required || "detail" in present)
                needs.push({
                  setting: row.key,
                  label: `Set up ${row.title}`,
                  ...("detail" in present ? { detail: present.detail } : {}),
                  ...(row.required === true
                    ? {}
                    : { holds: row.required ? [...row.required] : [] }),
                });
            }
            // The quark changed while it was read: what it read is no one's.
            if (!(yield* Ref.get(states.installed)).includes(quark)) return;
            yield* Ref.update(derived, (all) => new Map(all).set(identity.installation, needs));
            yield* patch(identity.id, {
              savedSecretRows: savedSecretRows.length ? savedSecretRows : undefined,
              setup: (yield* Ref.get(said)).get(identity.id) as SaidNeed[] | undefined,
            });
          });
        return SetupNeeds.of({
          refresh: (identity) =>
            Effect.gen(function* () {
              const fiber = yield* FiberMap.run(reads, identity.installation, read(identity));
              // One a newer read interrupted answers as done: the newer one publishes.
              yield* Fiber.await(fiber);
            }),
          patch,
        });
      }),
    );
}

/** What a quark's settings say of a secret Matter couldn't read. */
const UNREADABLE = "Matter couldn't read this secret. Set it again in Settings.";
