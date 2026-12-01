import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type { BrowserWindow, Session, WebContents } from "electron";
import type { QuarkIdentity } from "../contract/desk-web.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { WebEvent, WebHandle, WebInputKind, WebProfile, WebSurfaceState } from "../sdk/web.ts";
import type { WebPage } from "./web-page.ts";
import { type Shortcut, siteOf } from "./web-rules.ts";

// What every part of main's web surfaces shares: one surface's record, its
// quark's run, a profile, and the failures a quark can meet.

export class WebSurfaceGone extends matterFailure<WebSurfaceGone>()("WEB_SURFACE_GONE", {
  message: "That page isn't open any more.",
  guidance: "Open it again.",
}) {}
export class WebTooMany extends matterFailure<WebTooMany>()("WEB_TOO_MANY", {
  fields: { what: Schema.Literals(["pages", "profiles"]), most: Schema.Number },
  message: ({ what, most }) => `At most ${most} ${what} are open at once.`,
  guidance: ({ what }) => (what === "pages" ? "Close one first." : "Close the pages of one first."),
}) {}

/** A quark's process as its web surfaces know it: who it is, and how it
 * hears what happens to them, in the turn it happens. */
export interface Run {
  readonly identity: QuarkIdentity;
  readonly heard: (event: WebEvent) => void;
}

/** A profile's record: the partition its pages share. */
export interface Profile {
  readonly key: string;
  readonly identity: QuarkIdentity;
  readonly profile: WebProfile;
  readonly partition: string;
  readonly session: Session;
}

export const profileKey = (identity: QuarkIdentity, profile: WebProfile) =>
  `${identity.installation}/${profile.id}`;

/** A surface's guest as its `<webview>` attached, with the DevTools session
 * that lives as long as it does (`scope`). */
interface Guest {
  readonly contents: WebContents;
  readonly page: WebPage;
  readonly scope: Scope.Closeable;
}

/** What a surface is now. */
export interface SurfaceState {
  /** What its quark set (`WebDirectives`), applied as the page acts on its own:
   * sites the page goes to by itself, all but `except`, or only `sites`. */
  readonly navigation:
    | { readonly kind: "any"; readonly except: ReadonlySet<string> }
    | { readonly kind: "sites"; readonly sites: ReadonlySet<string> };
  readonly popups: "tab" | "window";
  /** `${permission} ${site}` the page may use without asking. */
  readonly permitted: ReadonlySet<string>;
  /** The key combinations its quark takes from the page. */
  readonly shortcuts: readonly Shortcut[];
  /** The last press in the page: a command's or the person's, and where a
   * mouse pressed in the surface's own box. */
  readonly press: { readonly byCommand: boolean; readonly at?: { x: number; y: number } };
  /** Since a command's press or tap, until the person's own: the page takes
   * none of the person's keys. A wheel of theirs doesn't open it. */
  readonly keysClosed: boolean;
  /** Moves on with each new guest or document, a crash, the person's input,
   * privacy: a command expecting an earlier one isn't sent. */
  readonly revision: number;
  readonly guest?: Guest;
  /** A recording of the page under way, since `startedAt`. */
  readonly recording?: { readonly id: string; readonly startedAt: number };
  /** The page's inspector while it is open: a scope inside its guest's. */
  readonly inspector?: Scope.Closeable;
  readonly crashed?: string;
  readonly find?: WebSurfaceState["find"];
  readonly audible: boolean;
  readonly shown: boolean;
  readonly windows: readonly BrowserWindow[];
}

/** One web surface a quark shows, for as long as its scope lasts. */
export interface Surface {
  readonly handle: WebHandle;
  readonly run: Run;
  readonly profile: Profile;
  readonly state: Ref.Ref<SurfaceState>;
  /** Its life: closing it closes its guest, popups and requests. */
  readonly scope: Scope.Closeable;
  /** Its state goes to its quark once per turn of changes. */
  readonly beat: FiberHandle.FiberHandle;
}

export const firstState: SurfaceState = {
  navigation: { kind: "any", except: new Set() },
  popups: "tab",
  permitted: new Set(),
  shortcuts: [],
  press: { byCommand: false },
  keysClosed: false,
  revision: 0,
  audible: false,
  shown: false,
  windows: [],
};

/** Tells a surface's quark what happened to it. */
export const tell = (surface: Surface, event: WebEvent) =>
  Effect.sync(() => surface.run.heard(event));

/** The guest's page while it lives. */
export const liveGuest = (state: SurfaceState) =>
  state.guest && !state.guest.contents.isDestroyed() ? state.guest : undefined;

/** Whether the quark's navigation directive lets the page go to `url`. */
export const permits = (state: SurfaceState, url: string): boolean => {
  const site = siteOf(url);
  if (state.navigation.kind === "any") return !site || !state.navigation.except.has(site);
  return !!site && state.navigation.sites.has(site);
};

/** The surface as its quark reads it. */
const stateOf = (surface: Surface) =>
  Effect.gen(function* () {
    const state = yield* Ref.get(surface.state);
    const guest = liveGuest(state);
    return {
      handle: surface.handle,
      profile: surface.profile.profile,
      attached: !!guest,
      shown: state.shown,
      revision: `${state.revision}`,
      ...(guest ? { document: yield* guest.page.document } : {}),
      zoom: guest?.contents.getZoomFactor() ?? 1,
      audible: state.audible,
      ...(state.crashed ? { crashed: state.crashed } : {}),
      ...(state.recording ? { recording: { ...state.recording } } : {}),
      ...(state.find ? { find: state.find } : {}),
    } satisfies WebSurfaceState;
  });

/** The person's own input in the page or on its cover, as its event counts it. */
export interface PersonInput {
  readonly kind: WebInputKind;
  readonly from: "page" | "cover";
  readonly at?: { x: number; y: number };
}

/** The end of this turn of changes: a microtask, which its fiber resumes in. */
const turnEnds = Effect.promise(() => Promise.resolve());

/** Its state goes to its quark once per turn of changes, while it is open. */
export const changed = (surface: Surface) =>
  FiberHandle.run(
    surface.beat,
    turnEnds.pipe(
      Effect.andThen(stateOf(surface)),
      Effect.flatMap((state) => tell(surface, { type: "state", state })),
    ),
    { onlyIfMissing: true },
  ).pipe(Effect.asVoid);

/** Its revision moves on: a command expecting an earlier one isn't sent. */
export const moveOn = (surface: Surface) =>
  Ref.update(surface.state, (now) => ({ ...now, revision: now.revision + 1 })).pipe(
    Effect.andThen(changed(surface)),
  );

/** The person's own input in the page or on its cover: what the quark
 * expected of the surface no longer holds. Its event says what was counted. */
export const personal = (surface: Surface, input: PersonInput) =>
  moveOn(surface).pipe(
    Effect.andThen(tell(surface, { type: "input", handle: surface.handle, ...input })),
  );

/** Changes a surface's state, then tells its quark once this turn ends. */
export const update = (surface: Surface, change: (state: SurfaceState) => SurfaceState) =>
  Ref.update(surface.state, change).pipe(Effect.andThen(changed(surface)));
