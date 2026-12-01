import { randomBytes } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { app, type Input, type WebPreferences } from "electron";
import type { MatterFailure } from "../sdk/coded-error.ts";
import { type Chord, type PagePress, parseShortcut } from "../sdk/shortcuts.ts";
import {
  WEB_LIMITS,
  type WebEvent,
  type WebHandle,
  type WebInputKind,
  type WebProfile,
  type WebRequest,
} from "../sdk/web.ts";
import { MainWindow } from "./main-window.ts";
import type { Recorders } from "./recorder.ts";
import { configure, dispatch } from "./web-commands.ts";
import { type WebDeskInput, WebDeskSaid } from "./web-desk.ts";
import { devTools } from "./web-devtools.ts";
import { type Downloads, makeDownloads } from "./web-downloads.ts";
import type { World } from "./web-guard.ts";
import { bindGuest } from "./web-guest.ts";
import { makeProfiles, type Profiles } from "./web-profiles.ts";
import { makeRecordings, type Recordings } from "./web-recording.ts";
import { makeAsks } from "./web-requests.ts";
import { matterPress, placeholderHandle, surfacePreferences } from "./web-rules.ts";
import { sessionsFor } from "./web-session.ts";
import {
  changed,
  firstState,
  type Profile,
  personal,
  type Run,
  type Surface,
  type SurfaceState,
  tell,
  update,
  WebSurfaceGone,
  WebTooMany,
} from "./web-surface.ts";

/** What the web surfaces ask of the shell: its window, and where to say what happened. */
type WebPagesNeed = MainWindow | WebDeskSaid | Recorders;

/** A quark's run as its surfaces know it, and the scope they live in, which
 * closes as the server says the run is gone. */
interface Opened {
  readonly run: Run;
  readonly scope: Scope.Closeable;
}

/**
 * Every web surface quarks show, owned by main: the guests of Matter's
 * window's `<webview>`s, their profiles' sessions and DevTools sessions,
 * what their pages ask for and their downloads. A quark's run opens at its
 * first request, and the server says when it is gone (`gone`): its surfaces close
 * with it; the quark reaches one only by the handle the shell minted for
 * it. Main applies what the quark configures as its page acts on its own,
 * under what it always refuses, and sends the quark's commands only to the
 * surface it owns, in the revision it expects; every browser policy is the
 * quark's.
 */
export class WebPages extends Context.Service<
  WebPages,
  {
    /** Everything a quark's run asks of its surfaces. Its first opens the
     * run, whose surfaces' events are said for it, in the turn they happen,
     * until it is gone. */
    readonly request: (input: WebDeskInput<"request">) => Effect.Effect<unknown, MatterFailure>;
    /** A quark's run ended: its surfaces close, and nothing of it is said again. */
    readonly gone: (run: string) => Effect.Effect<void>;
    /** Whether Matter's window may attach this `<webview>`, which names a
     * surface's placeholder partition: once, as that surface's guest, with its
     * profile's session and a surface's preferences whatever it asked for. Its
     * guest is the next web contents made, synchronously. */
    readonly admit: (
      preferences: WebPreferences,
      params: Record<string, string>,
    ) => Effect.Effect<boolean>;
    /** Matter's own shortcuts that work inside a page, as its page gives them. */
    readonly takeShortcuts: (keys: readonly string[]) => Effect.Effect<void>;
    /** The one of them a key pressed in any page is, an agent's page too: none
     * for a key up or a key that is none of them. */
    readonly shortcutOf: (input: Input) => Effect.Effect<PagePress | undefined>;
    /** Whether a place asks for a surface's page, as Matter's page says: a fact
     * for its quark, which changes neither its guest nor its revision. */
    readonly shown: (input: { handle: WebHandle; shown: boolean }) => Effect.Effect<void>;
    /** The person's input on a surface's cover (`WebSurface`), from Matter's page. */
    readonly take: (input: { handle: WebHandle; kind: WebInputKind }) => Effect.Effect<void>;
  }
>()("@matter/WebPages") {
  /** `home` is Matter's home, where downloads and recordings are staged. */
  static readonly layer = (home: string): Layer.Layer<WebPages, never, WebPagesNeed> =>
    Layer.effect(
      WebPages,
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const downloads = yield* makeDownloads(home, world.start);
        const recordings = yield* makeRecordings(world, home);
        const profiles = yield* makeProfiles(world.surfaces, yield* sessionsFor(world, downloads));
        /** The surface whose `<webview>` attaches now: its guest is the next made. */
        const attaching = yield* Ref.make<Surface | undefined>(undefined);
        // Registered once for Matter's process: Electron gives no way to remove it.
        app.on("web-contents-created", (_event, contents) => {
          const surface = world.now(Ref.get(attaching));
          if (!surface || contents.getType() !== "webview") return;
          world.now(Ref.set(attaching, undefined));
          world.start(bindGuest(world, surface, contents));
        });
        const parts: Parts = {
          world,
          downloads,
          recordings,
          profiles,
          closeSurface: closingWith(world, downloads, profiles.retire),
        };
        const surfaceAt = (handle: WebHandle) =>
          Effect.map(Ref.get(world.surfaces), (all) => all.get(handle));
        const layerScope = yield* Effect.scope;
        const runs = yield* Ref.make<ReadonlyMap<string, Opened>>(new Map());
        /** `run`, opened at its first request. */
        const opening = Effect.fn("WebPages.open")(function* (
          run: string,
          identity: WebDeskInput<"request">["identity"],
        ) {
          const found = (yield* Ref.get(runs)).get(run);
          if (found) return found;
          const scope = yield* Scope.fork(layerScope);
          // Added before any surface: it runs after they have all closed.
          yield* Scope.addFinalizer(scope, profiles.released(identity));
          const heard = (event: WebEvent) => world.said({ type: "web", run, event });
          const opened: Opened = { run: { identity, heard }, scope };
          yield* Ref.update(runs, (all) => new Map(all).set(run, opened));
          return opened;
        });
        return WebPages.of({
          request: ({ run, identity, request, person }) =>
            Effect.flatMap(opening(run, identity), (opened) =>
              requesting(parts, opened.run, opened.scope)(request, person),
            ),
          gone: Effect.fn("WebPages.gone")(function* (run) {
            const opened = yield* Ref.modify(runs, (all) => {
              const rest = new Map(all);
              rest.delete(run);
              return [all.get(run), rest] as const;
            });
            if (opened) yield* Scope.close(opened.scope, Exit.void);
          }),
          admit: (preferences, params) => admitting(world, attaching, preferences, params),
          takeShortcuts: (keys) =>
            Ref.set(
              world.chords,
              keys.flatMap((text) => {
                const chord = parseShortcut(text);
                return typeof chord === "string" ? [] : [chord];
              }),
            ),
          shortcutOf: (input) =>
            Effect.map(Ref.get(world.chords), (chords) =>
              input.type === "keyDown"
                ? matterPress(chords, input, process.platform === "darwin")
                : undefined,
            ),
          shown: ({ handle, shown }) =>
            Effect.flatMap(surfaceAt(handle), (surface) =>
              surface
                ? update(surface, (now) => (now.shown === shown ? now : { ...now, shown }))
                : Effect.void,
            ),
          take: ({ handle, kind }) =>
            Effect.flatMap(surfaceAt(handle), (surface) =>
              surface ? personal(surface, { kind, from: "cover" }) : Effect.void,
            ),
        });
      }),
    );
}

/** What a quark's requests reach, built once in the layer. */
interface Parts {
  readonly world: World;
  readonly downloads: Downloads;
  readonly recordings: Recordings;
  readonly profiles: Profiles;
  readonly closeSurface: ReturnType<typeof closingWith>;
}

/** A surface a quark's process asked for, of its own. */
const surfaceOf = (world: World, run: Run, handle: WebHandle) =>
  Effect.flatMap(Ref.get(world.surfaces), (all) => {
    const surface = all.get(handle);
    return surface && surface.run.identity.installation === run.identity.installation
      ? Effect.succeed(surface)
      : Effect.fail(new WebSurfaceGone());
  });

/** A page a quark's process asks for, in its scope: once its profile's
 * clearing is waited out, nothing is awaited as it is checked and made. */
const creating = Effect.fn("WebPages.create")(function* (
  { world, profiles, closeSurface }: Parts,
  run: Run,
  within: Scope.Scope,
  spec: WebProfile,
) {
  yield* profiles.clearedOf(run.identity, spec);
  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const own = [...(yield* Ref.get(world.surfaces)).values()].filter(
        (surface) => surface.run.identity.installation === run.identity.installation,
      );
      if (own.length >= WEB_LIMITS.surfaces)
        return yield* new WebTooMany({ what: "pages", most: WEB_LIMITS.surfaces });
      const profile = yield* profiles.forPage(run.identity, spec);
      const scope = yield* Scope.fork(within);
      const surface: Surface = {
        handle: randomBytes(16).toString("hex"),
        run,
        profile,
        state: yield* Ref.make(firstState),
        scope,
        beat: yield* Scope.provide(scope)(FiberHandle.make()),
      };
      yield* Scope.addFinalizer(scope, closeSurface(surface, "stopping"));
      yield* Ref.update(world.surfaces, (all) => new Map(all).set(surface.handle, surface));
      yield* changed(surface);
      return surface.handle;
    }),
  );
});

/** Everything a quark's process asks of its surfaces. */
const requesting =
  (parts: Parts, run: Run, within: Scope.Scope) =>
  (asked: WebRequest, person: boolean): Effect.Effect<unknown, MatterFailure> =>
    Effect.gen(function* () {
      const { world, downloads, recordings, profiles, closeSurface } = parts;
      switch (asked.op) {
        case "create":
          return yield* creating(parts, run, within, asked.profile);
        case "close": {
          const surface = yield* surfaceOf(world, run, asked.handle);
          yield* closeSurface(surface, "closed");
          yield* Scope.close(surface.scope, Exit.void);
          return undefined;
        }
        case "clear-profile":
          return yield* profiles.clear(run.identity, asked.profile, (profile) =>
            closeAllOf(world, closeSurface, profile),
          );
        case "dispatch":
          return yield* dispatch(yield* surfaceOf(world, run, asked.handle), asked.dispatch);
        case "configure":
          yield* configure(yield* surfaceOf(world, run, asked.handle), asked.directives);
          return undefined;
        case "answer":
          yield* world.asks.answer(run.identity, asked.id, asked.answer);
          return undefined;
        case "cancel-download":
          return yield* downloads.cancel(run.identity, asked.id);
        case "record": {
          const { op: _, handle, ...options } = asked;
          return yield* recordings.record(yield* surfaceOf(world, run, handle), options);
        }
        case "stop-recording":
          return yield* recordings.stop(run.identity, asked.id);
        case "discard-recording":
          return yield* recordings.discard(run.identity, asked.id);
        case "devtools":
          return yield* devTools(yield* surfaceOf(world, run, asked.handle), asked, person);
      }
    });

/** Admits a surface's `<webview>`, once, under a surface's preferences. */
const admitting = (
  world: World,
  attaching: Ref.Ref<Surface | undefined>,
  preferences: WebPreferences,
  params: Record<string, string>,
) =>
  Effect.gen(function* () {
    const handle = placeholderHandle(preferences.partition ?? params.partition);
    const surface = handle === undefined ? undefined : (yield* Ref.get(world.surfaces)).get(handle);
    if (!surface || (yield* Ref.get(surface.state)).guest) return false;
    for (const key of Object.keys(preferences))
      delete (preferences as Record<string, unknown>)[key];
    Object.assign(preferences, surfacePreferences(surface.profile.partition), {
      disablePopups: false,
    });
    for (const key of Object.keys(params)) delete params[key];
    params.src = "about:blank";
    yield* Ref.set(attaching, surface);
    return true;
  });

/** What every part shares, in the layer's scope. */
const makeWorld = Effect.gen(function* () {
  const world: World = {
    window: yield* MainWindow,
    said: (yield* WebDeskSaid).said,
    surfaces: yield* Ref.make<ReadonlyMap<string, Surface>>(new Map()),
    contents: yield* Ref.make<ReadonlyMap<number, Surface>>(new Map()),
    asks: yield* makeAsks,
    chords: yield* Ref.make<readonly Chord[]>([]),
    start: yield* FiberSet.makeRuntime<never>(),
    now: Effect.runSyncWith(yield* Effect.context<never>()),
  };
  return world;
});

/** Closes a surface, for `reason`: its requests end, its popups and
 * downloads go, its guest closes, its quark hears so, and its profile no
 * longer counts if nothing else holds it. Once: a surface closed already is
 * left as it is. */
const closingWith =
  (
    world: World,
    downloads: Pick<Downloads, "endOf">,
    retire: (profile: Profile) => Effect.Effect<void>,
  ) =>
  (surface: Surface, reason: "closed" | "profile-cleared" | "stopping") =>
    Effect.gen(function* () {
      const open = yield* Ref.modify(world.surfaces, (all) => {
        const rest = new Map(all);
        rest.delete(surface.handle);
        return [all.has(surface.handle), rest];
      });
      if (!open) return;
      yield* world.asks.endOf(surface);
      const state = yield* Ref.getAndUpdate(surface.state, (now): SurfaceState => {
        const { guest: _, ...rest } = now;
        return rest;
      });
      for (const popup of state.windows) if (!popup.isDestroyed()) popup.destroy();
      yield* downloads.endOf(surface);
      if (state.guest) {
        yield* Scope.close(state.guest.scope, Exit.void);
        if (!state.guest.contents.isDestroyed()) state.guest.contents.close();
      }
      yield* tell(surface, { type: "closed", handle: surface.handle, reason });
      yield* retire(surface.profile);
    });

/** Closes every page of a profile as its data is cleared. */
const closeAllOf = (world: World, closeSurface: ReturnType<typeof closingWith>, profile: Profile) =>
  Effect.gen(function* () {
    for (const surface of (yield* Ref.get(world.surfaces)).values())
      if (surface.profile === profile) {
        yield* closeSurface(surface, "profile-cleared");
        yield* Scope.close(surface.scope, Exit.void);
      }
  });
