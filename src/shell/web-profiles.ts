import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Session } from "electron";
import type { QuarkIdentity } from "../contract/desk-web.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { WEB_LIMITS, type WebProfile } from "../sdk/web.ts";
import { partitionOf } from "./web-rules.ts";
import { type Profile, profileKey, type Surface, WebTooMany } from "./web-surface.ts";

class WebClearFailed extends matterFailure<WebClearFailed>()("WEB_CLEAR_FAILED", {
  fields: { report: Schema.String },
  message: "The profile's browsing data couldn't all be cleared.",
  guidance: "Try clearing it again.",
}) {}

/** Why no page may open in a profile: it is clearing, or a clearing failed
 * and none has worked since. Shut, it has no page, and its record stays. */
type Shut =
  | { readonly kind: "clearing"; readonly done: Deferred.Deferred<void, WebClearFailed> }
  | { readonly kind: "failed"; readonly error: WebClearFailed };
interface Entry {
  readonly profile: Profile;
  readonly shut?: Shut;
}
type Entries = Ref.Ref<ReadonlyMap<string, Entry>>;

/** Everything a session kept: cookies, storage, cache, sign-ins and connections. */
const wipe = (ses: Session) =>
  Effect.gen(function* () {
    const cleared = (step: () => Promise<void>) =>
      Effect.tryPromise({
        try: step,
        catch: (error) =>
          new WebClearFailed({ report: error instanceof Error ? error.message : String(error) }),
      });
    yield* cleared(() => ses.clearStorageData());
    yield* cleared(() => ses.clearCache());
    yield* cleared(() => ses.clearAuthCache());
    yield* cleared(() => ses.clearHostResolverCache());
    yield* cleared(() => ses.closeAllConnections());
  });

/** A record for a profile, for its first page or its clearing. */
const record = (
  entries: Entries,
  sessionOf: (partition: string) => Effect.Effect<Session>,
  identity: QuarkIdentity,
  spec: WebProfile,
) =>
  Effect.gen(function* () {
    const partition = partitionOf(identity.installation, spec);
    const profile: Profile = {
      key: profileKey(identity, spec),
      identity,
      profile: spec,
      partition,
      session: yield* sessionOf(partition),
    };
    const entry: Entry = { profile };
    yield* Ref.update(entries, (all) => new Map(all).set(profile.key, entry));
    return entry;
  });

const setShut = (entries: Entries, profile: Profile, shut: Shut | undefined) =>
  Ref.update(entries, (all) => {
    if (all.get(profile.key)?.profile !== profile) return all;
    return new Map(all).set(profile.key, { profile, ...(shut ? { shut } : {}) });
  });

/** A profile with no page open and not shut no longer counts: its record goes. */
const retire = (
  entries: Entries,
  surfaces: Ref.Ref<ReadonlyMap<string, Surface>>,
  profile: Profile,
) =>
  Effect.gen(function* () {
    const used = [...(yield* Ref.get(surfaces)).values()].some(
      (surface) => surface.profile === profile,
    );
    const entry = (yield* Ref.get(entries)).get(profile.key);
    if (used || entry?.profile !== profile || entry.shut) return;
    yield* Ref.update(entries, (all) => {
      const rest = new Map(all);
      rest.delete(profile.key);
      return rest;
    });
  });

/** Clears a profile's browsing data, its pages closed first (`closeOf`). The
 * profile is shut from now until the clearing ends, open pages or none, and
 * stays shut if it failed; asked again meanwhile, it is the same clearing.
 * It runs to its end whatever happens to whoever asked. */
const clearing = (
  entries: Entries,
  entry: Entry,
  closeOf: (profile: Profile) => Effect.Effect<void>,
  retired: Effect.Effect<void>,
) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      if (entry.shut?.kind === "clearing") return yield* Deferred.await(entry.shut.done);
      const done = yield* Deferred.make<void, WebClearFailed>();
      yield* setShut(entries, entry.profile, { kind: "clearing", done });
      yield* closeOf(entry.profile);
      const wiped = yield* Effect.result(wipe(entry.profile.session));
      if (Result.isFailure(wiped)) {
        yield* setShut(entries, entry.profile, { kind: "failed", error: wiped.failure });
        yield* Deferred.fail(done, wiped.failure);
      } else {
        yield* setShut(entries, entry.profile, undefined);
        yield* Deferred.succeed(done, undefined);
      }
      yield* retired;
      return yield* Deferred.await(done);
    }),
  );

/** The profiles of open pages, their records and whether each is shut. */
export const makeProfiles = (
  surfaces: Ref.Ref<ReadonlyMap<string, Surface>>,
  sessionOf: (partition: string) => Effect.Effect<Session>,
) =>
  Effect.map(Ref.make<ReadonlyMap<string, Entry>>(new Map()), (entries) => ({
    retire: (profile: Profile) => retire(entries, surfaces, profile),
    /** Its profile's clearing is waited out, and any that began meanwhile:
     * how one ended is the profile's to say as the page is made. */
    clearedOf: (identity: QuarkIdentity, spec: WebProfile) =>
      Effect.gen(function* () {
        for (;;) {
          const shut = (yield* Ref.get(entries)).get(profileKey(identity, spec))?.shut;
          if (shut?.kind !== "clearing") return;
          yield* Effect.ignore(Deferred.await(shut.done));
        }
      }),
    /** The profile a page opens in: its record, or a new one of the profiles
     * its quark may have open; refused while a clearing has failed. */
    forPage: (identity: QuarkIdentity, spec: WebProfile) =>
      Effect.gen(function* () {
        const all = yield* Ref.get(entries);
        const found = all.get(profileKey(identity, spec));
        if (found?.shut?.kind === "failed") return yield* found.shut.error;
        if (found) return found.profile;
        const theirs = [...all.values()].filter(
          ({ profile }) => profile.identity.installation === identity.installation,
        );
        if (theirs.length >= WEB_LIMITS.profiles)
          return yield* new WebTooMany({ what: "profiles", most: WEB_LIMITS.profiles });
        return (yield* record(entries, sessionOf, identity, spec)).profile;
      }),
    clear: (
      identity: QuarkIdentity,
      spec: WebProfile,
      closeOf: (profile: Profile) => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        const entry =
          (yield* Ref.get(entries)).get(profileKey(identity, spec)) ??
          (yield* record(entries, sessionOf, identity, spec));
        return yield* clearing(entries, entry, closeOf, retire(entries, surfaces, entry.profile));
      }),
    /** Its quark's process ended: one a clearing failed in opens for its next
     * run; one still clearing stays shut until that ends. */
    released: (identity: QuarkIdentity) =>
      Effect.gen(function* () {
        for (const { profile, shut } of (yield* Ref.get(entries)).values()) {
          if (profile.identity.installation !== identity.installation) continue;
          if (shut?.kind === "failed") yield* setShut(entries, profile, undefined);
          yield* retire(entries, surfaces, profile);
        }
      }),
  }));

export type Profiles = Effect.Success<ReturnType<typeof makeProfiles>>;
